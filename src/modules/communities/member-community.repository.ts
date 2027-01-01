import { randomBytes } from 'node:crypto';

import { database } from '../../database/client.js';
import { AppError } from '../../errors/app-error.js';
import { Prisma } from '../../generated/prisma/client.js';
import { requireFeatureAllowed } from '../moderation/restriction.repository.js';
import { containsSensitivePublicText } from '../../privacy/public-text.js';
import { queueAccountCleanup } from '../account-deletion/account-cleanup.js';
import {
  communityNameKey,
  requireFreeCommunityName,
} from './community-lock.js';

export const maximumOwnedCommunities = 5;

export interface MemberCommunityDetails {
  name: string;
  description: string;
  region: string | null;
  rules: string | null;
}

// Addresses the website uses for its own pages.
const reservedSlugs = new Set(['new', 'create', 'edit', 'search']);

function slugBase(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 80)
    .replace(/^-+|-+$/g, '');
  // Names in other scripts have no letters left.
  return slug || 'community';
}

// Suspensions, restrictions and deletions of an account lock the same row, so
// none of them slips in between. Locked before any community.
export async function lockAccount(
  transaction: Prisma.TransactionClient,
  userId: string,
): Promise<boolean> {
  const rows = await transaction.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM users
    WHERE id = ${userId}::uuid AND status = 'ACTIVE' AND deleted_at IS NULL
    FOR NO KEY UPDATE
  `;
  return rows.length === 1;
}

async function requireAccount(
  transaction: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  if (!(await lockAccount(transaction, userId))) {
    throw new AppError(403, 'ACCOUNT_DISABLED', 'This account is disabled.');
  }
}

async function lockOwned(
  transaction: Prisma.TransactionClient,
  ownerId: string,
  id: string,
) {
  await transaction.$queryRaw`
    SELECT id FROM communities WHERE id = ${id}::uuid FOR UPDATE
  `;
  const community = await transaction.community.findUnique({ where: { id } });
  if (!community || community.status !== 'ACTIVE') {
    throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Community not found.');
  }
  if (community.ownerId !== ownerId) {
    throw new AppError(
      403,
      'COMMUNITY_OWNER_REQUIRED',
      'Only the owner of this community can do that.',
    );
  }
  return community;
}

function versionConflict(): AppError {
  return new AppError(
    409,
    'COMMUNITY_VERSION_CONFLICT',
    'The community changed. Refresh it before trying again.',
  );
}

function create(
  ownerId: string,
  slug: string,
  details: MemberCommunityDetails,
): Promise<string> {
  return database.$transaction(async (transaction) => {
    // One at a time per member, so the limit below holds.
    await requireAccount(transaction, ownerId);
    await requireFeatureAllowed(transaction, ownerId, 'COMMUNITY_POSTING');
    const owned = await transaction.community.count({
      where: { ownerId, status: 'ACTIVE' },
    });
    if (owned >= maximumOwnedCommunities) {
      throw new AppError(
        409,
        'COMMUNITY_LIMIT_REACHED',
        `You can run up to ${maximumOwnedCommunities} communities at a time.`,
      );
    }
    await requireFreeCommunityName(transaction, details.name, null);
    const community = await transaction.community.create({
      data: {
        ...details,
        slug,
        ownerId,
        memberCreated: true,
        followers: { create: { userId: ownerId } },
      },
      select: { id: true },
    });
    await transaction.communityAdminAction.create({
      data: {
        actorId: ownerId,
        communityId: community.id,
        action: 'CREATED',
        reason: 'A member created this community.',
        details: { slug, ...details },
      },
    });
    return slug;
  });
}

/** Creates it and answers the slug. */
export async function createMemberCommunity(
  ownerId: string,
  details: MemberCommunityDetails,
): Promise<string> {
  const name = slugBase(details.name);
  // Turning signs into hyphens can make a harmless name read like a phone
  // number, and the address stays after a rename.
  const base = containsSensitivePublicText(name) ? 'community' : name;
  // Letters only, so they cannot complete a number in the name either.
  const withEnding = () =>
    `${base}-${Array.from(randomBytes(6), (byte) => String.fromCharCode(97 + (byte % 26))).join('')}`;
  const isTaken =
    reservedSlugs.has(base) ||
    (await database.community.count({ where: { slug: base } })) > 0;
  try {
    return await create(ownerId, isTaken ? withEnding() : base, details);
  } catch (error) {
    // Another name with the same slug came first.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      return create(ownerId, withEnding(), details);
    }
    throw error;
  }
}

export function updateMemberCommunity(
  ownerId: string,
  id: string,
  expectedVersion: number,
  changes: Partial<MemberCommunityDetails>,
): Promise<string> {
  return database.$transaction(async (transaction) => {
    await requireAccount(transaction, ownerId);
    await requireFeatureAllowed(transaction, ownerId, 'COMMUNITY_POSTING');
    const before = await lockOwned(transaction, ownerId, id);
    if (before.version !== expectedVersion) throw versionConflict();
    if (
      changes.name !== undefined &&
      communityNameKey(changes.name) !== communityNameKey(before.name)
    ) {
      await requireFreeCommunityName(transaction, changes.name, id);
    }
    await transaction.community.update({
      where: { id },
      data: { ...changes, version: { increment: 1 } },
    });
    await transaction.communityAdminAction.create({
      data: {
        actorId: ownerId,
        communityId: id,
        action: 'UPDATED',
        reason: 'The owner changed this community.',
        details: {
          before: {
            name: before.name,
            region: before.region,
            description: before.description,
            rules: before.rules,
          },
          after: changes,
        },
      },
    });
    return before.slug;
  });
}

/** Refuses early, before a photo is read and stored. */
export async function requireOwnedCommunity(
  ownerId: string,
  id: string,
): Promise<void> {
  await database.$transaction(async (transaction) => {
    await requireFeatureAllowed(transaction, ownerId, 'COMMUNITY_POSTING');
    await lockOwned(transaction, ownerId, id);
  });
}

// An upload takes minutes at most.
const abandonedUploadMs = 60 * 60 * 1000;

/**
 * Notes a cover before it is stored. Unless `setOwnCover` uses it, the
 * account cleanup deletes the file, whatever went wrong in between.
 */
export async function expectCoverUpload(
  ownerId: string,
  key: string,
): Promise<void> {
  await database.$transaction((transaction) =>
    queueAccountCleanup(
      transaction,
      ownerId,
      [{ kind: 'PUBLIC_OBJECT', target: key }],
      new Date(Date.now() + abandonedUploadMs),
    ),
  );
}

export function setOwnCover(
  ownerId: string,
  id: string,
  expectedVersion: number,
  key: string,
): Promise<string> {
  return database.$transaction(async (transaction) => {
    // All checked again: storing the photo took a while.
    await requireAccount(transaction, ownerId);
    await requireFeatureAllowed(transaction, ownerId, 'COMMUNITY_POSTING');
    const before = await lockOwned(transaction, ownerId, id);
    if (before.version !== expectedVersion) throw versionConflict();
    const kept = await transaction.accountCleanupTask.deleteMany({
      where: { kind: 'PUBLIC_OBJECT', target: key, claimedAt: null },
    });
    if (kept.count !== 1) throw versionConflict();
    await transaction.community.update({
      where: { id },
      data: { coverImageStorageKey: key, version: { increment: 1 } },
    });
    if (before.coverImageStorageKey) {
      await queueAccountCleanup(
        transaction,
        ownerId,
        [{ kind: 'PUBLIC_OBJECT', target: before.coverImageStorageKey }],
        new Date(),
      );
    }
    await transaction.communityAdminAction.create({
      data: {
        actorId: ownerId,
        communityId: id,
        action: 'COVER_IMAGE_SET',
        reason: 'The owner changed the cover image.',
        details: { replaced: before.coverImageStorageKey !== null },
      },
    });
    return before.slug;
  });
}

export function closeMemberCommunity(
  ownerId: string,
  id: string,
): Promise<void> {
  return database.$transaction(async (transaction) => {
    await requireAccount(transaction, ownerId);
    await lockOwned(transaction, ownerId, id);
    // The lock keeps new followers, posts and trips out meanwhile.
    const others = [
      await transaction.communityFollow.count({
        where: { communityId: id, userId: { not: ownerId } },
      }),
      await transaction.communityPost.count({
        where: {
          communityId: id,
          authorId: { not: ownerId },
          status: 'PUBLISHED',
        },
      }),
      await transaction.trip.count({
        where: { communityId: id, ownerId: { not: ownerId } },
      }),
    ];
    if (others.some((count) => count > 0)) {
      throw new AppError(
        409,
        'COMMUNITY_NOT_EMPTY',
        'Other people already joined or posted here, so it cannot be closed.',
      );
    }
    await transaction.communityFollow.deleteMany({
      where: { communityId: id },
    });
    await transaction.community.update({
      where: { id },
      data: { status: 'ARCHIVED', version: { increment: 1 } },
    });
    await transaction.communityAdminAction.create({
      data: {
        actorId: ownerId,
        communityId: id,
        action: 'ARCHIVED',
        reason: 'The owner closed this community.',
        details: { previousStatus: 'ACTIVE', newStatus: 'ARCHIVED' },
      },
    });
  });
}
