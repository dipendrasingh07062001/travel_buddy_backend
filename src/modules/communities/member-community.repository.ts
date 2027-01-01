import { randomBytes } from 'node:crypto';

import { database } from '../../database/client.js';
import { AppError } from '../../errors/app-error.js';
import { Prisma } from '../../generated/prisma/client.js';
import { requireFeatureAllowed } from '../moderation/restriction.repository.js';
import { keepDestinationNames } from './community-lock.js';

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

// Holds the name until the transaction ends, so two members cannot take it at
// the same moment.
async function requireFreeName(
  transaction: Prisma.TransactionClient,
  name: string,
  exceptId: string | null,
): Promise<void> {
  await transaction.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtext('community-name'), hashtext(lower(${name})))
  `;
  const taken = await transaction.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM communities
    WHERE status = 'ACTIVE' AND lower(name) = lower(${name})
      AND id IS DISTINCT FROM ${exceptId}::uuid
    LIMIT 1
  `;
  if (taken.length > 0) {
    throw new AppError(
      409,
      'COMMUNITY_NAME_TAKEN',
      'A community with this name already exists. Join it, or choose another name.',
    );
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

function create(
  ownerId: string,
  slug: string,
  details: MemberCommunityDetails,
): Promise<string> {
  return database.$transaction(async (transaction) => {
    // One at a time per member, so the limit below holds.
    await transaction.$queryRaw`
      SELECT id FROM users WHERE id = ${ownerId}::uuid FOR UPDATE
    `;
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
    await requireFreeName(transaction, details.name, null);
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
  const base = slugBase(details.name);
  const withEnding = () => `${base}-${randomBytes(3).toString('hex')}`;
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
    await requireFeatureAllowed(transaction, ownerId, 'COMMUNITY_POSTING');
    const before = await lockOwned(transaction, ownerId, id);
    if (before.version !== expectedVersion) {
      throw new AppError(
        409,
        'COMMUNITY_VERSION_CONFLICT',
        'The community changed. Refresh it before trying again.',
      );
    }
    if (
      changes.name !== undefined &&
      changes.name.toLowerCase() !== before.name.toLowerCase()
    ) {
      await requireFreeName(transaction, changes.name, id);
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

export function closeMemberCommunity(
  ownerId: string,
  id: string,
): Promise<void> {
  return database.$transaction(async (transaction) => {
    const community = await lockOwned(transaction, ownerId, id);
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
    await keepDestinationNames(transaction, community);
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
