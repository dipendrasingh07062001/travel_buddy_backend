import { database } from '../../database/client.js';
import { AppError } from '../../errors/app-error.js';
import { Prisma, type CommunityStatus } from '../../generated/prisma/client.js';
import {
  communityNameKey,
  requireFreeCommunityName,
} from './community-lock.js';
import {
  lockAccount,
  maximumOwnedCommunities,
} from './member-community.repository.js';

export interface CommunityMetadata {
  name: string;
  region: string | null;
  countryCode: string;
  description: string | null;
}

export type CommunityMetadataPatch = Partial<CommunityMetadata>;

const adminCommunityInclude = {
  _count: {
    select: { trips: true, posts: true, followers: true, mergedFrom: true },
  },
} satisfies Prisma.CommunityInclude;

function stateConflict(): AppError {
  return new AppError(
    409,
    'COMMUNITY_VERSION_CONFLICT',
    'The community changed. Refresh it before trying again.',
  );
}

function requireCommunity<T>(community: T | null): T {
  if (!community)
    throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Community not found.');
  return community;
}

export async function listAdminCommunities(
  status: CommunityStatus | undefined,
  search: string | undefined,
  page: number,
  pageSize: number,
) {
  const where: Prisma.CommunityWhereInput = {
    ...(status && { status }),
    ...(search && {
      OR: [
        { name: { contains: search, mode: 'insensitive' } },
        { slug: { contains: search, mode: 'insensitive' } },
        { region: { contains: search, mode: 'insensitive' } },
      ],
    }),
  };
  const [communities, totalItems] = await database.$transaction([
    database.community.findMany({
      where,
      include: adminCommunityInclude,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    database.community.count({ where }),
  ]);
  return { communities, totalItems };
}

export async function findAdminCommunity(id: string) {
  return requireCommunity(
    await database.community.findUnique({
      where: { id },
      include: adminCommunityInclude,
    }),
  );
}

export async function createAdminCommunity(
  actorId: string,
  slug: string,
  metadata: CommunityMetadata,
) {
  try {
    return await database.$transaction(async (transaction) => {
      await requireFreeCommunityName(transaction, metadata.name, null);
      const community = await transaction.community.create({
        data: { slug, ...metadata },
        include: adminCommunityInclude,
      });
      await transaction.communityAdminAction.create({
        data: {
          actorId,
          communityId: community.id,
          action: 'CREATED',
          reason: 'Administrator created a destination community.',
          details: { slug, ...metadata },
        },
      });
      return community;
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new AppError(
        409,
        'COMMUNITY_SLUG_TAKEN',
        'A community already uses this slug.',
      );
    }
    throw error;
  }
}

export async function updateAdminCommunity(
  actorId: string,
  id: string,
  expectedVersion: number,
  metadata: CommunityMetadataPatch,
  reason: string,
) {
  return database.$transaction(async (transaction) => {
    const before = await lockCommunity(transaction, id);
    if (before.status !== 'ACTIVE' || before.version !== expectedVersion)
      throw stateConflict();
    if (
      metadata.name !== undefined &&
      communityNameKey(metadata.name) !== communityNameKey(before.name)
    ) {
      await requireFreeCommunityName(transaction, metadata.name, id);
    }
    const changed = await transaction.community.updateMany({
      where: { id, status: 'ACTIVE', version: expectedVersion },
      data: { ...metadata, version: { increment: 1 } },
    });
    if (changed.count !== 1) throw stateConflict();
    const after = await transaction.community.findUniqueOrThrow({
      where: { id },
      include: adminCommunityInclude,
    });
    await transaction.communityAdminAction.create({
      data: {
        actorId,
        communityId: id,
        action: 'UPDATED',
        reason,
        details: {
          before: {
            name: before.name,
            region: before.region,
            countryCode: before.countryCode,
            description: before.description,
          },
          after: metadata,
        },
      },
    });
    return after;
  });
}

export async function changeCommunityStatus(
  actorId: string,
  id: string,
  expectedVersion: number,
  targetStatus: 'ACTIVE' | 'ARCHIVED',
  reason: string,
) {
  return database.$transaction(async (transaction) => {
    const owned =
      targetStatus === 'ACTIVE' &&
      (await transaction.community.findUnique({
        where: { id },
        select: { ownerId: true },
      }));
    // Before the community, as when the owner creates another one.
    if (owned && owned.ownerId) await lockAccount(transaction, owned.ownerId);
    // FOR UPDATE serializes status changes with new trips, follows, posts, and
    // duplicate merges. New content takes a shared lock on the same row.
    const before = await lockCommunity(transaction, id);
    if (before.version !== expectedVersion || before.status === targetStatus)
      throw stateConflict();
    if (targetStatus === 'ACTIVE' && before.mergedIntoId) {
      throw new AppError(
        409,
        'COMMUNITY_ALREADY_MERGED',
        'A merged community cannot be reactivated.',
      );
    }
    // A community a member made can be taken down with everything in it:
    // merging spam into another community is no answer.
    if (
      targetStatus === 'ARCHIVED' &&
      !before.memberCreated &&
      (before._count.trips > 0 ||
        before._count.posts > 0 ||
        before._count.followers > 0 ||
        before._count.mergedFrom > 0)
    ) {
      throw new AppError(
        409,
        'COMMUNITY_NOT_EMPTY',
        'Merge or relocate content and followers before archiving this community.',
      );
    }
    if (targetStatus === 'ACTIVE') {
      await requireFreeCommunityName(transaction, before.name, id);
      if (before.ownerId) {
        const active = await transaction.community.count({
          where: { ownerId: before.ownerId, status: 'ACTIVE' },
        });
        if (active >= maximumOwnedCommunities) {
          throw new AppError(
            409,
            'COMMUNITY_LIMIT_REACHED',
            `The owner already runs ${maximumOwnedCommunities} communities.`,
          );
        }
        // Closing it removed the owner's own follow.
        await transaction.communityFollow.createMany({
          data: { communityId: id, userId: before.ownerId },
          skipDuplicates: true,
        });
      }
    }
    const after = await transaction.community.update({
      where: { id },
      data: { status: targetStatus, version: { increment: 1 } },
      include: adminCommunityInclude,
    });
    await transaction.communityAdminAction.create({
      data: {
        actorId,
        communityId: id,
        action: targetStatus === 'ACTIVE' ? 'REACTIVATED' : 'ARCHIVED',
        reason,
        details: { previousStatus: before.status, newStatus: targetStatus },
      },
    });
    return after;
  });
}

export async function mergeAdminCommunities(
  actorId: string,
  sourceId: string,
  targetId: string,
  expectedSourceVersion: number,
  expectedTargetVersion: number,
  reason: string,
) {
  if (sourceId === targetId) {
    throw new AppError(
      400,
      'SAME_COMMUNITY',
      'Source and target must be different communities.',
    );
  }
  return database.$transaction(
    async (transaction) => {
      // Consistent lock order avoids a deadlock when two admins merge at once,
      // or an owner's account is erased. Communities merged into the source
      // are redirected below, so they are locked here too; a new one would
      // have changed the version of the source.
      await transaction.$queryRaw`
        SELECT id FROM communities
        WHERE id IN (${sourceId}::uuid, ${targetId}::uuid)
          OR merged_into_id = ${sourceId}::uuid
        ORDER BY id FOR UPDATE
      `;
      const [foundSource, foundTarget] = await Promise.all([
        transaction.community.findUnique({ where: { id: sourceId } }),
        transaction.community.findUnique({ where: { id: targetId } }),
      ]);
      const source = requireCommunity(foundSource);
      const target = requireCommunity(foundTarget);
      if (
        source.status !== 'ACTIVE' ||
        target.status !== 'ACTIVE' ||
        source.version !== expectedSourceVersion ||
        target.version !== expectedTargetVersion
      ) {
        throw stateConflict();
      }

      const targetFollowersBefore = await transaction.communityFollow.count({
        where: { communityId: targetId },
      });
      const sourceFollowers = await transaction.communityFollow.count({
        where: { communityId: sourceId },
      });
      // Keep the earliest follow timestamp when a user follows both hubs.
      await transaction.$executeRaw`
        INSERT INTO community_follows (community_id, user_id, followed_at)
        SELECT ${targetId}::uuid, user_id, followed_at
        FROM community_follows WHERE community_id = ${sourceId}::uuid
        ON CONFLICT (community_id, user_id) DO UPDATE
        SET followed_at = LEAST(community_follows.followed_at, EXCLUDED.followed_at)
      `;
      await transaction.communityFollow.deleteMany({
        where: { communityId: sourceId },
      });
      const targetFollowersAfter = await transaction.communityFollow.count({
        where: { communityId: targetId },
      });
      // Community locks come first everywhere. Lock trips in a stable order
      // before taking snapshots so a simultaneous edit cannot be misattributed.
      await transaction.$queryRaw`
        SELECT id FROM trips WHERE community_id = ${sourceId}::uuid ORDER BY id FOR UPDATE
      `;
      const movedTrips = await transaction.trip.findMany({
        where: { communityId: sourceId },
        select: { id: true, version: true, communityId: true },
      });
      const trips = await transaction.trip.updateMany({
        where: { communityId: sourceId },
        data: { communityId: targetId, version: { increment: 1 } },
      });
      await transaction.tripChange.createMany({
        data: movedTrips.map((trip) => ({
          tripId: trip.id,
          version: trip.version + 1,
          actorId,
          action: 'COMMUNITY_MERGED',
          changes: {
            communityId: { before: trip.communityId, after: targetId },
          },
        })),
      });
      const posts = await transaction.communityPost.updateMany({
        where: { communityId: sourceId },
        data: { communityId: targetId },
      });
      const aliases = await transaction.community.updateMany({
        where: { mergedIntoId: sourceId },
        data: { mergedIntoId: targetId, version: { increment: 1 } },
      });
      await transaction.community.update({
        where: { id: sourceId },
        data: {
          status: 'ARCHIVED',
          mergedIntoId: targetId,
          version: { increment: 1 },
        },
      });
      const canonical = await transaction.community.update({
        where: { id: targetId },
        data: { version: { increment: 1 } },
        include: adminCommunityInclude,
      });
      await transaction.communityAdminAction.create({
        data: {
          actorId,
          communityId: sourceId,
          targetCommunityId: targetId,
          action: 'MERGED',
          reason,
          details: {
            tripsMoved: trips.count,
            postsMoved: posts.count,
            followersMoved: sourceFollowers,
            duplicateFollows:
              sourceFollowers - (targetFollowersAfter - targetFollowersBefore),
            aliasesRedirected: aliases.count,
          },
        },
      });
      return canonical;
    },
    { timeout: 30_000 },
  );
}

export interface CoverImageHooks {
  // Test-only: runs inside the transaction after both writes.
  beforeCoverCommit?: () => Promise<void>;
}

async function lockCommunity(
  transaction: Prisma.TransactionClient,
  id: string,
) {
  await transaction.$queryRaw`
    SELECT id FROM communities WHERE id = ${id}::uuid FOR UPDATE
  `;
  return requireCommunity(
    await transaction.community.findUnique({
      where: { id },
      include: adminCommunityInclude,
    }),
  );
}

// The lock orders an upload with archive, reactivate and merge, which take the
// same row lock, so a stale version always loses.
export async function setCommunityCoverImage(
  actorId: string,
  id: string,
  expectedVersion: number,
  key: string,
  reason: string,
  hooks: CoverImageHooks = {},
) {
  return database.$transaction(async (transaction) => {
    const before = await lockCommunity(transaction, id);
    if (before.status !== 'ACTIVE' || before.version !== expectedVersion)
      throw stateConflict();
    const community = await transaction.community.update({
      where: { id },
      data: { coverImageStorageKey: key, version: { increment: 1 } },
      include: adminCommunityInclude,
    });
    // The details never hold the key or URL; the community row has them.
    await transaction.communityAdminAction.create({
      data: {
        actorId,
        communityId: id,
        action: 'COVER_IMAGE_SET',
        reason,
        details: { replaced: before.coverImageStorageKey !== null },
      },
    });
    await hooks.beforeCoverCommit?.();
    return { community, previousKey: before.coverImageStorageKey };
  });
}

// Works in any status so an archived community's public object can still be
// taken down. Whether the object was deleted is only known after the commit,
// so the action starts as unknown (null) and is finalized separately.
export async function removeCommunityCoverImage(
  actorId: string,
  id: string,
  expectedVersion: number,
  reason: string,
) {
  return database.$transaction(async (transaction) => {
    const before = await lockCommunity(transaction, id);
    if (before.version !== expectedVersion) throw stateConflict();
    const previousKey = before.coverImageStorageKey;
    if (previousKey === null) {
      throw new AppError(
        409,
        'COMMUNITY_COVER_MISSING',
        'This community has no cover image.',
      );
    }
    const community = await transaction.community.update({
      where: { id },
      data: { coverImageStorageKey: null, version: { increment: 1 } },
      include: adminCommunityInclude,
    });
    const action = await transaction.communityAdminAction.create({
      data: {
        actorId,
        communityId: id,
        action: 'COVER_IMAGE_REMOVED',
        reason,
        details: { objectDeleted: null },
      },
      select: { id: true },
    });
    return { community, previousKey, actionId: action.id };
  });
}

export async function recordCoverObjectDeletion(
  actionId: string,
  deleted: boolean,
): Promise<void> {
  await database.communityAdminAction.update({
    where: { id: actionId },
    data: { details: { objectDeleted: deleted } },
  });
}

export async function listCommunityAdminActions(
  communityId: string | undefined,
  page: number,
  pageSize: number,
) {
  const where: Prisma.CommunityAdminActionWhereInput = communityId
    ? { communityId }
    : {};
  const [actions, totalItems] = await database.$transaction([
    database.communityAdminAction.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    database.communityAdminAction.count({ where }),
  ]);
  return { actions, totalItems };
}
