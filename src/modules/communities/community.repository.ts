import { database } from '../../database/client.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  publicTripInclude,
  publicTripStatuses,
  utcStartOfToday,
} from '../trips/trip.types.js';
import { lockActiveCommunity } from './community-lock.js';
import {
  communityPostSelect,
  nobody,
  notBlocked,
  visibleAuthor,
} from './community-post.select.js';
import type {
  CommunityFeedItem,
  CommunityRepository,
  CommunitySummaryRecord,
} from './community.types.js';

function communitySelect(viewerId = nobody) {
  return {
    id: true,
    slug: true,
    name: true,
    region: true,
    countryCode: true,
    description: true,
    rules: true,
    coverImageStorageKey: true,
    version: true,
    owner: {
      select: {
        id: true,
        displayName: true,
        status: true,
        blocksCreated: {
          where: { blockedId: viewerId },
          select: { blockedId: true },
        },
        blocksReceived: {
          where: { blockerId: viewerId },
          select: { blockerId: true },
        },
      },
    },
  } satisfies Prisma.CommunitySelect;
}

type BaseCommunityRecord = Prisma.CommunityGetPayload<{
  select: ReturnType<typeof communitySelect>;
}>;

function visiblePosts(viewerId?: string): Prisma.CommunityPostWhereInput {
  return {
    community: { status: 'ACTIVE' },
    status: 'PUBLISHED',
    removedAt: null,
    author: visibleAuthor(viewerId),
  };
}

function upcomingTrips(viewerId?: string): Prisma.TripWhereInput {
  return {
    status: { in: [...publicTripStatuses] },
    moderationRemovedAt: null,
    owner: { status: 'ACTIVE', deletedAt: null, ...notBlocked(viewerId) },
    endDate: { gte: utcStartOfToday() },
  };
}

async function addActivityCounts(
  communities: BaseCommunityRecord[],
  viewerId?: string,
): Promise<CommunitySummaryRecord[]> {
  const communityIds = communities.map((community) => community.id);
  if (communityIds.length === 0) return [];

  const [followers, trips, posts] = await database.$transaction([
    database.communityFollow.groupBy({
      by: ['communityId'],
      where: {
        communityId: { in: communityIds },
        user: { status: 'ACTIVE', deletedAt: null, ...notBlocked(viewerId) },
      },
      _count: { _all: true },
    }),
    database.trip.groupBy({
      by: ['communityId'],
      where: {
        communityId: { in: communityIds },
        ...upcomingTrips(viewerId),
      },
      _count: { _all: true },
    }),
    database.communityPost.groupBy({
      by: ['communityId'],
      where: {
        communityId: { in: communityIds },
        status: 'PUBLISHED',
        removedAt: null,
        author: visibleAuthor(viewerId),
      },
      _count: { _all: true },
    }),
  ]);

  const followerCounts = new Map(
    followers.map((item) => [item.communityId, item._count._all]),
  );
  const tripCounts = new Map(
    trips.map((item) => [item.communityId, item._count._all]),
  );
  const postCounts = new Map(
    posts.map((item) => [item.communityId, item._count._all]),
  );

  return communities.map(({ owner, ...community }) => ({
    ...community,
    // People who blocked each other do not see each other here either.
    owner:
      owner && !owner.blocksCreated.length && !owner.blocksReceived.length
        ? owner
        : null,
    followerCount: followerCounts.get(community.id) ?? 0,
    upcomingTripCount: tripCounts.get(community.id) ?? 0,
    postCount: postCounts.get(community.id) ?? 0,
  }));
}

export const prismaCommunityRepository: CommunityRepository = {
  async listActive(query) {
    const where: Prisma.CommunityWhereInput = {
      status: 'ACTIVE',
      ...(query.search && {
        OR: [
          { name: { contains: query.search, mode: 'insensitive' } },
          { slug: { contains: query.search, mode: 'insensitive' } },
          { region: { contains: query.search, mode: 'insensitive' } },
        ],
      }),
    };
    if (query.sort === 'activity') {
      // Ranking the full active set in memory reuses the exact counts shown
      // publicly. Each member can own only a few communities, so the set stays
      // small for now; move this to SQL before there are thousands.
      // The sort is stable, so ties keep the name order.
      const ranked = (
        await addActivityCounts(
          await database.community.findMany({
            where,
            select: communitySelect(query.viewerId),
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
          }),
          query.viewerId,
        )
      ).sort(
        (left, right) =>
          right.upcomingTripCount - left.upcomingTripCount ||
          right.postCount - left.postCount,
      );
      const start = (query.page - 1) * query.pageSize;
      return {
        communities: ranked.slice(start, start + query.pageSize),
        totalItems: ranked.length,
      };
    }
    const [communities, totalItems] = await database.$transaction([
      database.community.findMany({
        where,
        select: communitySelect(query.viewerId),
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      database.community.count({ where }),
    ]);
    return {
      communities: await addActivityCounts(communities, query.viewerId),
      totalItems,
    };
  },

  async findActiveBySlug(slug, viewerId) {
    const community = await database.community.findUnique({
      where: { slug },
      select: {
        ...communitySelect(viewerId),
        status: true,
        mergedIntoId: true,
      },
    });
    if (!community) return null;
    const canonical =
      community.status === 'ACTIVE'
        ? community
        : community.mergedIntoId
          ? await database.community.findFirst({
              where: { id: community.mergedIntoId, status: 'ACTIVE' },
              select: communitySelect(viewerId),
            })
          : null;
    return canonical
      ? ((await addActivityCounts([canonical], viewerId))[0] ?? null)
      : null;
  },

  async listPublishedPosts(communityId, query) {
    const where: Prisma.CommunityPostWhereInput = {
      ...(communityId && { communityId }),
      ...visiblePosts(query.viewerId),
      ...(query.type && { type: query.type }),
    };
    const [posts, totalItems] = await database.$transaction([
      database.communityPost.findMany({
        where,
        select: communityPostSelect(query.viewerId),
        orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      database.communityPost.count({ where }),
    ]);
    return {
      posts: posts.flatMap((post) =>
        post.publishedAt ? [{ ...post, publishedAt: post.publishedAt }] : [],
      ),
      totalItems,
    };
  },

  async listFeed(communityId, query) {
    const tripWhere = {
      communityId,
      publishedAt: { not: null },
      ...upcomingTrips(query.viewerId),
    } satisfies Prisma.TripWhereInput;
    const postWhere = {
      communityId,
      publishedAt: { not: null },
      ...visiblePosts(query.viewerId),
    } satisfies Prisma.CommunityPostWhereInput;
    // The page can only hold rows among the newest `end` of each kind, so
    // merge those keys and load full rows for the page alone. The route caps
    // the page number, which bounds the keys read.
    const start = (query.page - 1) * query.pageSize;
    const end = start + query.pageSize;
    const newest = {
      select: { id: true, publishedAt: true },
      orderBy: [{ publishedAt: 'desc' as const }, { id: 'asc' as const }],
      take: end,
    };
    return database.$transaction(
      async (transaction) => {
        const tripKeys = await transaction.trip.findMany({
          where: tripWhere,
          ...newest,
        });
        const postKeys = await transaction.communityPost.findMany({
          where: postWhere,
          ...newest,
        });
        const totalItems =
          (await transaction.trip.count({ where: tripWhere })) +
          (await transaction.communityPost.count({ where: postWhere }));
        const keys = [...tripKeys, ...postKeys]
          .sort(
            (left, right) =>
              right.publishedAt!.getTime() - left.publishedAt!.getTime() ||
              (left.id < right.id ? -1 : 1),
          )
          .slice(start, end);
        const ids = keys.map((key) => key.id);
        const trips = await transaction.trip.findMany({
          where: { ...tripWhere, id: { in: ids } },
          include: publicTripInclude,
        });
        const posts = await transaction.communityPost.findMany({
          where: { ...postWhere, id: { in: ids } },
          select: communityPostSelect(query.viewerId),
        });
        const items = new Map<string, CommunityFeedItem>();
        for (const trip of trips) {
          const publishedAt = trip.publishedAt!;
          items.set(trip.id, { type: 'TRIP', publishedAt, trip });
        }
        for (const post of posts) {
          const publishedAt = post.publishedAt!;
          items.set(post.id, {
            type: 'POST',
            publishedAt,
            post: { ...post, publishedAt },
          });
        }
        return { items: ids.map((id) => items.get(id)!), totalItems };
      },
      // One snapshot, so a row cannot vanish between its key and its load.
      { isolationLevel: 'RepeatableRead' },
    );
  },

  follow(userId, communityId) {
    return database.$transaction(async (transaction) => {
      if (!(await lockActiveCommunity(transaction, communityId))) return null;
      // An upsert with an empty update reads before inserting, so a double-tap
      // raced into a unique-key error. Insert-or-ignore is atomic, and the read
      // returns the first follow with its original time.
      await transaction.communityFollow.createMany({
        data: { communityId, userId },
        skipDuplicates: true,
      });
      return transaction.communityFollow.findUniqueOrThrow({
        where: { communityId_userId: { communityId, userId } },
      });
    });
  },

  unfollow(userId, communityId) {
    return database.$transaction(async (transaction) => {
      if (!(await lockActiveCommunity(transaction, communityId))) return null;
      // An owner who left could no longer post in, or be found in, their own
      // community.
      if (
        (await transaction.community.count({
          where: { id: communityId, ownerId: userId },
        })) > 0
      )
        return 'OWNER';
      const result = await transaction.communityFollow.deleteMany({
        where: { communityId, userId },
      });
      return result.count > 0;
    });
  },

  async isFollowing(userId, communityId) {
    return (
      (await database.communityFollow.count({
        where: { userId, communityId },
      })) === 1
    );
  },

  async listFollowed(userId, query) {
    const where: Prisma.CommunityFollowWhereInput = {
      userId,
      community: { status: 'ACTIVE' },
    };
    const [follows, totalItems] = await database.$transaction([
      database.communityFollow.findMany({
        where,
        select: {
          followedAt: true,
          community: { select: communitySelect(userId) },
        },
        orderBy: [{ followedAt: 'desc' }, { communityId: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      database.communityFollow.count({ where }),
    ]);
    const summaries = await addActivityCounts(
      follows.map((follow) => follow.community),
      userId,
    );
    return {
      follows: follows.flatMap((follow, index) => {
        const community = summaries[index];
        return community ? [{ followedAt: follow.followedAt, community }] : [];
      }),
      totalItems,
    };
  },
};
