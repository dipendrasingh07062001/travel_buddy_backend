import type { FastifyBaseLogger } from 'fastify';

import { database } from '../../database/client.js';
import { AppError } from '../../errors/app-error.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { queueAccountCleanup } from '../account-deletion/account-cleanup.js';
import { requireFeatureAllowed } from '../moderation/restriction.repository.js';
import { postImageSelect } from './community-post.select.js';

const unusedAfterMs = 24 * 60 * 60 * 1000;
const batchSize = 100;

// An upload takes minutes at most.
const abandonedUploadMs = 60 * 60 * 1000;

/**
 * Notes a file before it is stored. Unless `keepUpload` takes the note away
 * again, the account cleanup deletes the file, whatever went wrong.
 */
export async function expectUpload(userId: string, key: string): Promise<void> {
  await database.$transaction(async (transaction) => {
    await requireFeatureAllowed(transaction, userId, 'COMMUNITY_POSTING');
    await queueAccountCleanup(
      transaction,
      userId,
      [{ kind: 'PUBLIC_OBJECT', target: key }],
      new Date(Date.now() + abandonedUploadMs),
    );
  });
}

/** Call it in the transaction that starts to use the stored file. */
export async function keepUpload(
  transaction: Prisma.TransactionClient,
  key: string,
): Promise<void> {
  const noted = await transaction.accountCleanupTask.deleteMany({
    where: { kind: 'PUBLIC_OBJECT', target: key, claimedAt: null },
  });
  if (noted.count !== 1) {
    throw new AppError(
      409,
      'UPLOAD_EXPIRED',
      'The upload took too long. Please try again.',
    );
  }
}

export function createPostImage(
  uploaderId: string,
  storageKey: string,
  size: { width: number; height: number },
) {
  return database.$transaction(async (transaction) => {
    await requireFeatureAllowed(transaction, uploaderId, 'COMMUNITY_POSTING');
    await keepUpload(transaction, storageKey);
    return transaction.communityPostImage.create({
      data: {
        uploaderId,
        storageKey,
        width: size.width,
        height: size.height,
      },
      select: postImageSelect,
    });
  });
}

// Photos nobody can see any more: never posted, or of a removed post. A
// moderator still needs them while a report about the post is open.
function unusedImages(now: Date): Prisma.CommunityPostImageWhereInput {
  return {
    OR: [
      {
        postId: null,
        createdAt: { lte: new Date(now.getTime() - unusedAfterMs) },
      },
      {
        post: {
          status: 'REMOVED',
          reports: {
            none: { status: { in: ['SUBMITTED', 'UNDER_REVIEW'] } },
          },
        },
      },
    ],
  };
}

/**
 * Forgets unused photos and queues their files for deletion, which is retried
 * until it works. Runs with the account cleanup.
 */
export async function removeUnusedPostImages(
  logger: FastifyBaseLogger,
  now = new Date(),
): Promise<void> {
  const images = await database.communityPostImage.findMany({
    where: unusedImages(now),
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: batchSize,
    select: { id: true, uploaderId: true, storageKey: true },
  });
  for (const image of images) {
    await database.$transaction(async (transaction) => {
      // Checked again: it may have been posted in the meantime.
      const removed = await transaction.communityPostImage.deleteMany({
        where: { id: image.id, ...unusedImages(now) },
      });
      if (removed.count !== 1) return;
      await queueAccountCleanup(
        transaction,
        image.uploaderId,
        [{ kind: 'PUBLIC_OBJECT', target: image.storageKey }],
        now,
      );
    });
  }
  if (images.length > 0) {
    logger.info({ photos: images.length }, 'Unused post photos removed');
  }
}
