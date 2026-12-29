import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { database } from '../src/database/client.js';
import type { TokenVerifier } from '../src/modules/auth/auth.types.js';

const run = randomUUID();
const roles = ['owner', 'viewer', 'restricted'] as const;
type Role = (typeof roles)[number];
const subject = (role: Role) => `share-trip-${role}-${run}`;
const userIds = {} as Record<Role, string>;
const tripIds: string[] = [];
// A group of people and a place: a trip may be shared with either.
const communities = {
  riders: { id: randomUUID(), name: `Himalayan Bike Riders ${run}` },
  manali: { id: randomUUID(), name: `Manali ${run}` },
  feed: { id: randomUUID(), name: `Feed ${run}` },
  archived: { id: randomUUID(), name: `Archived ${run}` },
};
const communityIds = Object.values(communities).map(({ id }) => id);
const slug = (id: string) => `share-trip-${id}`;
const leh = `Leh ${run}`;

const tokenVerifier: TokenVerifier = {
  async verify(token) {
    return {
      subject: subject(token as Role),
      displayName: `Share ${token}`,
      emailVerified: false,
    };
  },
};
const app = buildApp({ logger: false, auth: { tokenVerifier } });

function api(
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  role?: Role,
  payload?: object,
) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    ...(role && { headers: { authorization: `Bearer ${role}` } }),
    ...(payload && { payload }),
  });
}

const dateIn = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

function create(placement: object, role: Role = 'owner') {
  return api('POST', '/trips', role, {
    ...placement,
    originCity: 'Jaipur',
    startDate: dateIn(30),
    endDate: dateIn(34),
    desiredGroupSize: 4,
  });
}

async function publishedTrip(placement: object) {
  const created = await create(placement);
  expect(created.statusCode, created.body).toBe(201);
  const id = created.json().data.id as string;
  tripIds.push(id);
  const published = await api('POST', `/trips/${id}/publish`, 'owner', {
    expectedVersion: 1,
    confirmsPersonalPlan: true,
  });
  expect(published.statusCode, published.body).toBe(200);
  return id;
}

async function edit(id: string, payload: object) {
  const { version } = await database.trip.findUniqueOrThrow({
    where: { id },
    select: { version: true },
  });
  return api('PATCH', `/trips/${id}`, 'owner', {
    expectedVersion: version,
    ...payload,
  });
}

async function listed(url: string) {
  const response = await api('GET', url);
  expect(response.statusCode, response.body).toBe(200);
  return response.json().data.map((trip: { id: string }) => trip.id);
}
const inCommunity = (id: string) =>
  listed(`/communities/${slug(id)}/trips?pageSize=100`);

beforeAll(async () => {
  for (const [key, { id, name }] of Object.entries(communities)) {
    await database.community.create({
      data: {
        id,
        slug: slug(id),
        name,
        status: key === 'archived' ? 'ARCHIVED' : 'ACTIVE',
      },
    });
  }
  await app.ready();
  for (const role of roles) {
    const response = await api('POST', '/auth/bootstrap', role);
    userIds[role] = response.json().data.id;
    await database.userProfile.create({
      data: {
        userId: userIds[role],
        homeCity: 'Jaipur',
        communityActivityVisibility: 'PUBLIC',
      },
    });
  }
  await database.accountRestriction.create({
    data: {
      userId: userIds.restricted,
      feature: 'COMMUNITY_POSTING',
      reason: 'Integration test restriction.',
      createdById: userIds.owner,
    },
  });
});

afterAll(async () => {
  await app.close();
  const ids = Object.values(userIds);
  await database.userBlock.deleteMany({ where: { blockerId: { in: ids } } });
  await database.accountRestriction.deleteMany({
    where: { userId: { in: ids } },
  });
  await database.communityPost.deleteMany({
    where: { communityId: { in: communityIds } },
  });
  await database.trip.deleteMany({ where: { ownerId: { in: ids } } });
  await database.community.deleteMany({ where: { id: { in: communityIds } } });
  await database.user.deleteMany({ where: { id: { in: ids } } });
  await database.$disconnect();
});

describe('sharing a trip with a community', () => {
  it('shares a trip with any community, whatever its destination', async () => {
    const id = await publishedTrip({
      destinationName: leh,
      sharedCommunityId: communities.riders.id,
    });
    const detail = (await api('GET', `/trips/${id}`)).json().data;
    expect(detail.destination).toMatchObject({ id: null, name: leh });
    expect(detail.sharedCommunity).toMatchObject({
      id: communities.riders.id,
      name: communities.riders.name,
    });
    expect(await inCommunity(communities.riders.id)).toContain(id);
    expect(await inCommunity(communities.manali.id)).not.toContain(id);
  });

  it('does not share a trip unless asked, but keeps it in search', async () => {
    const id = await publishedTrip({
      destinationName: communities.manali.name.toUpperCase(),
    });
    const detail = (await api('GET', `/trips/${id}`)).json().data;
    expect(detail.sharedCommunity).toBeNull();
    expect(await inCommunity(communities.manali.id)).not.toContain(id);
    // Destination search follows the place, not the sharing.
    expect(
      await listed(`/trips?destination=${slug(communities.manali.id)}`),
    ).toContain(id);
  });

  it('does not treat the shared community as the destination in search', async () => {
    const id = await publishedTrip({
      destinationName: leh,
      sharedCommunityId: communities.riders.id,
    });
    expect(
      await listed(`/trips?destination=${slug(communities.riders.id)}`),
    ).not.toContain(id);
  });

  it('shares, moves and unshares later without changing the destination', async () => {
    const id = await publishedTrip({ destinationName: leh });
    for (const target of [communities.riders.id, communities.manali.id]) {
      const shared = await edit(id, { sharedCommunityId: target });
      expect(shared.statusCode, shared.body).toBe(200);
      expect(shared.json().data.sharedCommunity.id).toBe(target);
      expect(shared.json().data.destination.name).toBe(leh);
    }
    const moved = await edit(id, { destinationName: `Kargil ${run}` });
    expect(moved.json().data).toMatchObject({
      destination: { name: `Kargil ${run}` },
      sharedCommunity: { id: communities.manali.id },
    });
    const unshared = await edit(id, { sharedCommunityId: null });
    expect(unshared.statusCode, unshared.body).toBe(200);
    expect(unshared.json().data.sharedCommunity).toBeNull();
    expect(await inCommunity(communities.manali.id)).not.toContain(id);
    expect((await api('GET', `/trips/${id}`)).statusCode).toBe(200);
  });

  it('keeps the older communityId request working', async () => {
    const id = await publishedTrip({ communityId: communities.manali.id });
    const before = (await api('GET', `/trips/${id}`)).json().data;
    expect(before.destination.id).toBe(communities.manali.id);
    expect(before.sharedCommunity.id).toBe(communities.manali.id);

    const same = await edit(id, { sharedCommunityId: communities.manali.id });
    expect(same.json().data.destination.id).toBe(communities.manali.id);

    // The destination came from the community, so its name must survive.
    const moved = await edit(id, { sharedCommunityId: communities.riders.id });
    expect(moved.json().data).toMatchObject({
      destination: { id: null, name: communities.manali.name },
      sharedCommunity: { id: communities.riders.id },
    });
  });

  it.each([
    ['an unknown community', { sharedCommunityId: randomUUID() }],
    ['an archived community', { sharedCommunityId: communities.archived.id }],
  ])('refuses to share with %s', async (_case, sharing) => {
    const response = await create({ destinationName: leh, ...sharing });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_COMMUNITY');
  });

  it('refuses sharing, but not the trip, while posting is restricted', async () => {
    const shared = await create(
      {
        destinationName: leh,
        sharedCommunityId: communities.riders.id,
      },
      'restricted',
    );
    expect(shared.statusCode).toBe(403);
    expect(shared.json().error.code).toBe('FEATURE_RESTRICTED');

    const plain = await create({ destinationName: leh }, 'restricted');
    expect(plain.statusCode).toBe(201);
    const later = await api(
      'PATCH',
      `/trips/${plain.json().data.id}`,
      'restricted',
      { expectedVersion: 1, sharedCommunityId: communities.riders.id },
    );
    expect(later.statusCode).toBe(403);
  });
});

describe('community feed', () => {
  const url = `/communities/${slug(communities.feed.id)}/feed`;
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute));

  async function post(minute: number) {
    const { id } = await database.communityPost.create({
      data: {
        communityId: communities.feed.id,
        authorId: userIds.owner,
        type: 'DISCUSSION',
        title: 'Which pass opens first?',
        body: 'Looking for recent road conditions from other riders.',
        status: 'PUBLISHED',
        publishedAt: at(minute),
      },
    });
    return id;
  }
  async function trip(minute: number) {
    const id = await publishedTrip({
      destinationName: leh,
      sharedCommunityId: communities.feed.id,
    });
    await database.trip.update({
      where: { id },
      data: { publishedAt: at(minute) },
    });
    return id;
  }

  it('mixes trips and posts, newest first, across pages', async () => {
    const oldest = await trip(1);
    const older = await post(2);
    const newer = await trip(3);
    const newest = await post(4);
    const draft = await create({
      destinationName: leh,
      sharedCommunityId: communities.feed.id,
    });
    expect(draft.statusCode).toBe(201);

    const seen: Array<[string, string]> = [];
    for (const page of [1, 2]) {
      const response = await api('GET', `${url}?page=${page}&pageSize=3`);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().pagination).toMatchObject({
        totalItems: 4,
        totalPages: 2,
      });
      for (const item of response.json().data) {
        const [shown, other] =
          item.type === 'TRIP'
            ? [item.trip, item.post]
            : [item.post, item.trip];
        expect(other).toBeNull();
        seen.push([item.type, shown.id]);
      }
    }
    expect(seen).toEqual([
      ['POST', newest],
      ['TRIP', newer],
      ['POST', older],
      ['TRIP', oldest],
    ]);
  });

  it('hides trips and posts of blocked people from a signed-in viewer', async () => {
    await database.userBlock.create({
      data: { blockerId: userIds.viewer, blockedId: userIds.owner },
    });
    const response = await api('GET', url, 'viewer');
    expect(response.json()).toMatchObject({
      data: [],
      pagination: { totalItems: 0 },
    });
  });

  it('returns 404 for an unknown community and 400 beyond the page limit', async () => {
    const missing = await api('GET', '/communities/no-such-group/feed');
    expect(missing.statusCode).toBe(404);
    expect((await api('GET', `${url}?page=101`)).statusCode).toBe(400);
  });
});
