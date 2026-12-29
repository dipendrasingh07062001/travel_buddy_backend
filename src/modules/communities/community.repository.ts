import { database } from '../../database/client.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  publicTripInclude,
  publicTripStatuses,
  utcStartOfToday,
} from '../trips/trip.types.js';
import { lockActiveCommunity } from './community-lock.js';
import type {
  CommunityFeedItem,
  CommunityRepository,
  CommunitySummaryRecord,
} from './community.types.js';

const communitySelect = {
  id: true,
  slug: true,
  name: true,
  region: true,
  countryCode: true,
  description: true,
  coverImageStorageKey: true,
} satisfies Prisma.CommunitySelect;

type BaseCommunityRecord = Prisma.CommunityGetPayload<{
  select: typeof communitySelect;
}>;

const publicPostSelect = {
  id: true,
  communityId: true,
  type: true,
  title: true,
  body: true,
  publishedAt: true,
  createdAt: true,
  updatedAt: true,
  author: { select: { id: true, displayName: true } },
  community: {
    select: {
      id: true,
      slug: true,
      name: true,
      region: true,
      countryCode: true,
    },
  },
} satisfies Prisma.CommunityPostSelect;

function visiblePostAuthor(viewerId?: string): Prisma.UserWhereInput {
  return {
    status: 'ACTIVE',
    deletedAt: null,
    OR: [
      { profile: null },
      { profile: { communityActivityVisibility: 'PUBLIC' } },
    ],
    ...notBlocked(viewerId),
  };
}

function notBlocked(viewerId?: string): Prisma.UserWhereInput {
  return viewerId
    ? {
        blocksCreated: { none: { blockedId: viewerId } },
        blocksReceived: { none: { blockerId: viewerId } },
      }
    : {};
}

function visiblePosts(viewerId?: string): Prisma.CommunityPostWhereInput {
  return {
    community: { status: 'ACTIVE' },
    status: 'PUBLISHED',
    removedAt: null,
    author: visiblePostAuthor(viewerId),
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
): Promise<CommunitySummaryRecord[]> {
  const communityIds = communities.map((community) => community.id);
  if (communityIds.length === 0) return [];

  const [followers, trips, posts] = await database.$transaction([
    database.communityFollow.groupBy({
      by: ['communityId'],
      where: {
        communityId: { in: communityIds },
        user: { status: 'ACTIVE', deletedAt: null },
      },
      _count: { _all: true },
    }),
    database.trip.groupBy({
      by: ['communityId'],
      where: {
        communityId: { in: communityIds },
        ...upcomingTrips(),
      },
      _count: { _all: true },
    }),
    database.communityPost.groupBy({
      by: ['communityId'],
      where: {
        communityId: { in: communityIds },
        status: 'PUBLISHED',
        removedAt: null,
        author: visiblePostAuthor(),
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

  return communities.map((community) => ({
    ...community,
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
      // Communities are curated by administrators, so ranking the full active
      // set in memory stays small and reuses the exact counts shown publicly.
      // The sort is stable, so ties keep the name order.
      const ranked = (
        await addActivityCounts(
          await database.community.findMany({
            where,
            select: communitySelect,
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
          }),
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
        select: communitySelect,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      database.community.count({ where }),
    ]);
    return {
      communities: await addActivityCounts(communities),
      totalItems,
    };
  },

  async findActiveBySlug(slug) {
    const community = await database.community.findUnique({
      where: { slug },
      select: {
        ...communitySelect,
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
              select: communitySelect,
            })
          : null;
    return canonical
      ? ((await addActivityCounts([canonical]))[0] ?? null)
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
        select: publicPostSelect,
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
          select: publicPostSelect,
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
      const result = await transaction.communityFollow.deleteMany({
        where: { communityId, userId },
      });
      return result.count > 0;
    });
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
          community: { select: communitySelect },
        },
        orderBy: [{ followedAt: 'desc' }, { communityId: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      database.communityFollow.count({ where }),
    ]);
    const summaries = await addActivityCounts(
      follows.map((follow) => follow.community),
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
