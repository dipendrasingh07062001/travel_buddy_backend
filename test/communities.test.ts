import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { Prisma } from '../src/generated/prisma/client.js';
import type {
  AuthenticatedUser,
  AuthRepository,
  TokenVerifier,
} from '../src/modules/auth/auth.types.js';
import type {
  CommunityFollowRecord,
  CommunityPostRecord,
  CommunityRepository,
  CommunitySummaryRecord,
} from '../src/modules/communities/community.types.js';
import type {
  PublicTripRecord,
  TripRepository,
} from '../src/modules/trips/trip.types.js';

const userId = 'a1000000-0000-4000-8000-000000000001';
const communityId = 'b1000000-0000-4000-8000-000000000001';
const archivedCommunityId = 'b1000000-0000-4000-8000-000000000002';

const currentUser: AuthenticatedUser = {
  id: userId,
  displayName: 'Community Explorer',
  birthDate: new Date('1995-05-10T00:00:00.000Z'),
  status: 'ACTIVE',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  profile: null,
};

const community: CommunitySummaryRecord = {
  id: communityId,
  slug: 'manali',
  name: 'Manali',
  region: 'Himachal Pradesh',
  countryCode: 'IN',
  description: 'Mountain trips and destination discussions.',
  rules: null,
  coverImageStorageKey: null,
  version: 1,
  owner: null,
  followerCount: 2,
  upcomingTripCount: 1,
  postCount: 1,
};

const post: CommunityPostRecord = {
  id: 'c1000000-0000-4000-8000-000000000001',
  communityId,
  type: 'QUESTION',
  title: 'Local transport options',
  body: 'What are the practical transport options around Manali?',
  author: { id: userId, displayName: currentUser.displayName },
  community: {
    id: communityId,
    slug: 'manali',
    name: 'Manali',
    region: 'Himachal Pradesh',
    countryCode: 'IN',
  },
  images: [],
  helpful: [],
  _count: { comments: 0, helpful: 0 },
  editedAt: null,
  publishedAt: new Date('2026-09-20T08:00:00.000Z'),
  createdAt: new Date('2026-09-20T07:00:00.000Z'),
  updatedAt: new Date('2026-09-20T08:00:00.000Z'),
};

const publicTrip: PublicTripRecord = {
  id: 'd1000000-0000-4000-8000-000000000001',
  ownerId: userId,
  communityId,
  destinationName: null,
  originCity: 'Delhi',
  startDate: new Date('2027-01-10T00:00:00.000Z'),
  endDate: new Date('2027-01-15T00:00:00.000Z'),
  dateMode: 'EXACT',
  weekendsOnly: false,
  flexibilityDays: 2,
  durationDays: 6,
  budgetMin: new Prisma.Decimal(12000),
  budgetMax: new Prisma.Decimal(18000),
  currency: 'INR',
  currentGroupSize: 2,
  desiredGroupSize: 5,
  transport: 'BUS',
  description: 'A complete public trip description for Manali.',
  status: 'PUBLISHED',
  version: 1,
  publishedAt: new Date('2026-09-20T08:00:00.000Z'),
  publishConfirmedAt: null,
  publishConfirmationVersion: null,
  moderationRemovedAt: null,
  createdAt: new Date('2026-09-20T07:00:00.000Z'),
  updatedAt: new Date('2026-09-20T08:00:00.000Z'),
  owner: { id: userId, displayName: currentUser.displayName },
  community: {
    id: communityId,
    slug: 'manali',
    name: 'Manali',
    region: 'Himachal Pradesh',
    countryCode: 'IN',
    status: 'ACTIVE',
  },
};

const tokenVerifier: TokenVerifier = {
  async verify(token) {
    return { subject: token, emailVerified: true };
  },
};

const authRepository: AuthRepository = {
  async bootstrapFirebaseUser() {
    return { user: currentUser, created: false };
  },
  async findFirebaseUser(subject) {
    return subject === 'user-token' ? currentUser : null;
  },
};

const follows = new Map<string, CommunityFollowRecord>();
let capturedCommunityQuery:
  Parameters<CommunityRepository['listActive']>[0] | undefined;
let capturedPostCommunityId: string | null | undefined;

const communityRepository: CommunityRepository = {
  async listActive(query) {
    capturedCommunityQuery = query;
    const matches = !query.search || community.name.includes(query.search);
    return {
      communities: matches ? [community] : [],
      totalItems: matches ? 1 : 0,
    };
  },
  async findActiveBySlug(slug) {
    return slug === community.slug ? community : null;
  },
  async listPublishedPosts(id, query) {
    capturedPostCommunityId = id;
    const posts = !query.type || query.type === post.type ? [post] : [];
    return { posts, totalItems: posts.length };
  },
  async listFeed(id) {
    capturedPostCommunityId = id;
    return {
      items: [
        {
          type: 'TRIP',
          publishedAt: publicTrip.publishedAt!,
          trip: publicTrip,
        },
        { type: 'POST', publishedAt: post.publishedAt, post },
      ],
      totalItems: 2,
    };
  },
  async follow(id, idOfCommunity) {
    if (idOfCommunity !== communityId) return null;
    const key = `${idOfCommunity}:${id}`;
    const existing = follows.get(key);
    if (existing) return existing;
    const record = {
      communityId: idOfCommunity,
      userId: id,
      followedAt: new Date('2026-09-22T09:00:00.000Z'),
    };
    follows.set(key, record);
    return record;
  },
  async unfollow(id, idOfCommunity) {
    if (idOfCommunity === archivedCommunityId) return null;
    return follows.delete(`${idOfCommunity}:${id}`);
  },
  async isFollowing(id, idOfCommunity) {
    return follows.has(`${idOfCommunity}:${id}`);
  },
  async listFollowed(id) {
    const matching = [...follows.values()].filter((item) => item.userId === id);
    return {
      follows: matching.map((item) => ({
        followedAt: item.followedAt,
        community,
      })),
      totalItems: matching.length,
    };
  },
};

let capturedTripQuery: Parameters<TripRepository['listPublic']>[0] | undefined;
const tripRepository: TripRepository = {
  async listPublic(query) {
    capturedTripQuery = query;
    return { trips: [publicTrip], totalItems: 1 };
  },
  async findPublicById() {
    return null;
  },
};

const app = buildApp({
  logger: false,
  health: { checkReadiness: async () => undefined },
  auth: { tokenVerifier, repository: authRepository },
  communities: { repository: communityRepository, tripRepository },
});

const headers = { authorization: 'Bearer user-token' };

beforeAll(async () => app.ready());
afterAll(async () => app.close());

describe('community HTTP contract', () => {
  it('allows guests to browse and search active communities', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/communities?search=Manali&page=1&pageSize=10',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data[0]).toMatchObject({
      id: communityId,
      slug: 'manali',
      coverImageUrl: null,
      activity: { followers: 2, upcomingTrips: 1, posts: 1 },
    });
    expect(response.json().data[0]).not.toHaveProperty('coverImageStorageKey');
    expect(response.json().pagination.totalItems).toBe(1);
    expect(capturedCommunityQuery?.sort).toBe('name');
  });

  it('forwards the transparent activity sort', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/communities?sort=activity&pageSize=6',
    });
    expect(response.statusCode).toBe(200);
    expect(capturedCommunityQuery).toMatchObject({
      sort: 'activity',
      page: 1,
      pageSize: 6,
    });
  });

  it('rejects an unknown community sort', async () => {
    capturedCommunityQuery = undefined;
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/communities?sort=followers',
    });
    expect(response.statusCode).toBe(400);
    expect(capturedCommunityQuery).toBeUndefined();
  });

  it('returns a stable not-found error for unknown communities', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/communities/unknown-place',
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('COMMUNITY_NOT_FOUND');
  });

  it('scopes public trip filters to the requested community', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/communities/MANALI/trips?origin=Delhi&transport=BUS&sort=departure_asc',
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data[0].destination.slug).toBe('manali');
    expect(capturedTripQuery).not.toHaveProperty('destination');
    expect(capturedTripQuery).toMatchObject({
      community: 'manali',
      origin: 'Delhi',
      transport: 'BUS',
      sort: 'departure_asc',
    });
  });

  it('lists shared trips and posts together in the community feed', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/communities/manali/feed',
    });
    expect(response.statusCode).toBe(200);
    expect(capturedPostCommunityId).toBe(communityId);
    expect(response.json().data).toMatchObject([
      {
        type: 'TRIP',
        trip: { id: publicTrip.id, sharedCommunity: { slug: 'manali' } },
        post: null,
      },
      { type: 'POST', trip: null, post: { id: post.id } },
    ]);
  });

  it('validates community trip ranges before querying the database', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/communities/manali/trips?minBudget=20000&maxBudget=10000',
    });
    expect(response.statusCode).toBe(400);
  });

  it('forwards the same duration, availability and date-overlap options', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/communities/MANALI/trips?minDuration=2&maxDuration=7&availableOnly=true&sort=date_overlap&departureFrom=2027-04-10&departureTo=2027-04-15',
    });
    expect(response.statusCode).toBe(200);
    expect(capturedTripQuery).toMatchObject({
      community: 'manali',
      minDuration: 2,
      maxDuration: 7,
      availableOnly: true,
      sort: 'date_overlap',
      departureFrom: '2027-04-10',
      departureTo: '2027-04-15',
    });
  });

  it.each([
    'minDuration=7&maxDuration=3',
    'maxDuration=366',
    'availableOnly=yes',
    'sort=date_overlap',
    'sort=date_overlap&departureTo=2027-04-15',
  ])('rejects an invalid community trip query: %s', async (query) => {
    capturedTripQuery = undefined;
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/communities/manali/trips?${query}`,
    });
    expect(response.statusCode).toBe(400);
    expect(capturedTripQuery).toBeUndefined();
  });

  it('filters public community posts by their declared type', async () => {
    const matching = await app.inject({
      method: 'GET',
      url: '/api/v1/communities/manali/posts?type=QUESTION',
    });
    const empty = await app.inject({
      method: 'GET',
      url: '/api/v1/communities/manali/posts?type=EXPERIENCE',
    });
    expect(matching.statusCode).toBe(200);
    expect(matching.json().data[0]).toMatchObject({
      id: post.id,
      type: 'QUESTION',
      author: { id: userId },
    });
    expect(matching.json().data[0]).not.toHaveProperty('community');
    expect(empty.json().data).toEqual([]);
  });

  it('lets guests browse recent posts across every community', async () => {
    capturedPostCommunityId = undefined;
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/community-posts',
    });
    expect(response.statusCode).toBe(200);
    expect(capturedPostCommunityId).toBeNull();
    expect(response.json().data[0]).toMatchObject({
      id: post.id,
      communityId,
      community: {
        id: communityId,
        slug: 'manali',
        name: 'Manali',
        region: 'Himachal Pradesh',
        countryCode: 'IN',
      },
    });
    expect(response.json().pagination).toEqual({
      page: 1,
      pageSize: 20,
      totalItems: 1,
      totalPages: 1,
    });
  });

  it('limits recent posts to one destination and type', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/community-posts?community=MANALI&type=EXPERIENCE',
    });
    expect(response.statusCode).toBe(200);
    expect(capturedPostCommunityId).toBe(communityId);
    expect(response.json().data).toEqual([]);
  });

  it('returns not found for an unknown destination filter', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/community-posts?community=unknown-place',
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('COMMUNITY_NOT_FOUND');
  });

  it.each([
    'community=not%20a%20slug',
    'type=REVIEW',
    'page=0',
    'pageSize=101',
  ])('rejects an invalid recent post query: %s', async (query) => {
    capturedPostCommunityId = undefined;
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/community-posts?${query}`,
    });
    expect(response.statusCode).toBe(400);
    expect(capturedPostCommunityId).toBeUndefined();
  });

  it('requires authentication and follows idempotently', async () => {
    const unauthenticated = await app.inject({
      method: 'POST',
      url: `/api/v1/communities/${communityId}/follow`,
    });
    expect(unauthenticated.statusCode).toBe(401);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const followed = await app.inject({
        method: 'POST',
        url: `/api/v1/communities/${communityId}/follow`,
        headers,
      });
      expect(followed.statusCode).toBe(200);
      expect(followed.json().data.following).toBe(true);
    }

    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/me/followed-communities',
      headers,
    });
    expect(list.json().data).toHaveLength(1);
  });

  it('unfollows idempotently and hides archived communities', async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await app.inject({
        method: 'DELETE',
        url: `/api/v1/communities/${communityId}/follow`,
        headers,
      });
      expect(response.statusCode).toBe(204);
    }
    const archived = await app.inject({
      method: 'DELETE',
      url: `/api/v1/communities/${archivedCommunityId}/follow`,
      headers,
    });
    expect(archived.statusCode).toBe(404);

    const unknown = await app.inject({
      method: 'POST',
      url: `/api/v1/communities/${randomUUID()}/follow`,
      headers,
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error.code).toBe('COMMUNITY_NOT_FOUND');
  });
});
