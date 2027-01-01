import type { FastifyBaseLogger } from 'fastify';

import { database } from '../../database/client.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { queueAccountCleanup } from '../account-deletion/account-cleanup.js';
import { requireFeatureAllowed } from '../moderation/restriction.repository.js';
import { postImageSelect } from './community-post.select.js';

const unusedAfterMs = 24 * 60 * 60 * 1000;
const batchSize = 100;

export function createPostImage(
  uploaderId: string,
  storageKey: string,
  size: { width: number; height: number },
) {
  return database.$transaction(async (transaction) => {
    await requireFeatureAllowed(transaction, uploaderId, 'COMMUNITY_POSTING');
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
