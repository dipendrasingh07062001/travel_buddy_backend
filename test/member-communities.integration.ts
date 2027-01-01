import { randomUUID } from 'node:crypto';

import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../src/app.js';
import type * as EnvModule from '../src/config/env.js';
import { database } from '../src/database/client.js';
import { Prisma } from '../src/generated/prisma/client.js';
import type { AuthenticatedUser } from '../src/modules/auth/auth.types.js';
import { processAccountErasures } from '../src/modules/account-deletion/account-erasure.js';
import { createAccountDataExport } from '../src/modules/data-export/data-export.repository.js';
import { removeUnusedPostImages } from '../src/modules/communities/community-image.repository.js';
import type {
  ObjectStorage,
  PutObjectInput,
} from '../src/storage/object-storage.js';

vi.mock('../src/config/env.js', async (original) => {
  const { env } = await original<typeof EnvModule>();
  return { env: { ...env, R2_PUBLIC_BASE_URL: 'https://media.example.test' } };
});

const run = randomUUID().slice(0, 8);
const people = {
  owner: randomUUID(),
  member: randomUUID(),
  guestlike: randomUUID(),
  busy: randomUUID(),
  racer: randomUUID(),
  leaver: randomUUID(),
  admin: randomUUID(),
};
type Person = keyof typeof people;

function user(person: Person): AuthenticatedUser {
  return {
    id: people[person],
    displayName: `Person ${person}`,
    birthDate: null,
    status: 'ACTIVE',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    profile: {
      profilePhotoStorageKey: null,
      homeCity: 'Delhi',
      homeRegion: null,
      biography: null,
      languages: [],
      travelInterests: [],
      pastTripsVisibility: 'MEMBERS_ONLY',
      communityActivityVisibility: 'PUBLIC',
    },
  };
}

const objects = new Map<string, PutObjectInput>();
// Runs once, while the next file is being stored.
let whileStoring: (() => Promise<unknown>) | undefined;
const storage: ObjectStorage = {
  async putObject(input) {
    objects.set(input.key, input);
    const change = whileStoring;
    whileStoring = undefined;
    await change?.();
  },
  async getObject(_bucket, key) {
    return objects.get(key)?.body ?? null;
  },
  async deleteObject(_bucket, key) {
    objects.delete(key);
  },
  async signedPrivateUrl(key) {
    return key;
  },
};

const app = buildApp({
  logger: false,
  storage,
  auth: {
    tokenVerifier: {
      async verify(token) {
        return { subject: token, emailVerified: true };
      },
    },
    repository: {
      async bootstrapFirebaseUser(identity) {
        return { user: user(identity.subject as Person), created: false };
      },
      async findFirebaseUser(subject) {
        return subject in people ? user(subject as Person) : null;
      },
    },
  },
});

async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  person?: Person,
  payload?: object,
) {
  const response = await app.inject({
    method,
    url: `/api/v1${url}`,
    ...(person && { headers: { authorization: `Bearer ${person}` } }),
    ...(payload && { payload }),
  });
  const body = response.body ? response.json() : null;
  return {
    status: response.statusCode,
    data: body?.data,
    code: body?.error?.code as string | undefined,
  };
}

const create = (person: Person, name: string, more: object = {}) =>
  call('POST', '/communities', person, {
    name,
    description: 'Weekend walks for people who like hills.',
    ...more,
  });

async function upload(
  method: 'POST' | 'PUT',
  url: string,
  person: Person,
  image: Buffer,
  field?: [string, string],
) {
  const form = new FormData();
  if (field) form.append(...field);
  form.append(
    'image',
    new Blob([new Uint8Array(image)], { type: 'image/jpeg' }),
    'photo.jpg',
  );
  const request = new Request('http://localhost', {
    method: 'POST',
    body: form,
  });
  const response = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      authorization: `Bearer ${person}`,
      'content-type': request.headers.get('content-type')!,
    },
    payload: Buffer.from(await request.arrayBuffer()),
  });
  return {
    status: response.statusCode,
    data: response.json().data,
    code: response.json().error?.code as string | undefined,
  };
}

const logger = app.log;

/**
 * Makes `change` while `request` is already running: the request waits for the
 * locked row and then has to see what changed.
 */
async function during<T>(
  table: 'communities' | 'community_posts',
  id: string,
  request: () => Promise<T>,
  change: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<T> {
  let answer: Promise<T> | undefined;
  await database.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM ${Prisma.raw(table)} WHERE id = ${id}::uuid FOR UPDATE
    `;
    answer = request();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await change(tx);
  });
  return answer!;
}
const cleanups = (key: string) =>
  database.accountCleanupTask.findMany({ where: { target: key } });
const coverKey = async (id: string) =>
  (await database.community.findUniqueOrThrow({ where: { id } }))
    .coverImageStorageKey!;
let photo: Buffer;
let community: { id: string; slug: string; version: number };

beforeAll(async () => {
  await app.ready();
  await database.user.createMany({
    data: (Object.keys(people) as Person[]).map((person) => ({
      id: people[person],
      displayName: `Person ${person}`,
      staffRole: person === 'admin' ? ('ADMIN' as const) : ('USER' as const),
    })),
  });
  photo = await sharp({
    create: { width: 2400, height: 1200, channels: 3, background: '#a53' },
  })
    .withExif({ IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '28/1 36/1 0/1' } })
    .jpeg()
    .toBuffer();
});

afterAll(async () => {
  await app.close();
  const ids = Object.values(people);
  const communities = (
    await database.communityAdminAction.findMany({
      where: { actorId: { in: ids } },
      select: { communityId: true },
    })
  ).map((action) => action.communityId);
  const inside = { communityId: { in: communities } };
  await database.moderationAction.deleteMany({
    where: { actorId: { in: ids } },
  });
  await database.report.deleteMany({ where: { reporterId: { in: ids } } });
  await database.notification.deleteMany({
    where: { recipientId: { in: ids } },
  });
  await database.trip.deleteMany({ where: { ownerId: { in: ids } } });
  await database.communityPostImage.deleteMany({
    where: { uploaderId: { in: ids } },
  });
  await database.accountCleanupTask.deleteMany({
    where: { userId: { in: ids } },
  });
  await database.accountRestriction.deleteMany({
    where: { userId: { in: ids } },
  });
  await database.accountDataRequest.deleteMany({
    where: { userId: { in: ids } },
  });
  await database.communityPost.deleteMany({ where: inside });
  await database.communityAdminAction.deleteMany({
    where: { actorId: { in: ids } },
  });
  await database.community.deleteMany({ where: { id: { in: communities } } });
  await database.user.deleteMany({ where: { id: { in: ids } } });
  await database.$disconnect();
});

describe('creating and running a community', () => {
  it('is public at once, owned and joined by its creator', async () => {
    const created = await create('owner', `  Hill   Wälkers ${run} `, {
      region: 'Uttarakhand',
      rules: 'Be kind.',
    });
    expect(created.status).toBe(201);
    expect(created.data).toMatchObject({
      name: `Hill Wälkers ${run}`,
      slug: `hill-walkers-${run}`,
      region: 'Uttarakhand',
      rules: 'Be kind.',
      version: 1,
      owner: { id: people.owner, displayName: 'Person owner' },
      activity: { followers: 1, posts: 0, upcomingTrips: 0 },
    });
    community = created.data;
    const seen = async (person?: Person) =>
      (await call('GET', `/communities/${community.slug}`, person)).data.viewer;
    expect(await seen('owner')).toEqual({ joined: true, isOwner: true });
    expect(await seen('member')).toEqual({ joined: false, isOwner: false });
    expect(await seen()).toBeNull();
  });

  it('refuses guests, bad details and a name that is in use', async () => {
    expect(
      (await call('POST', '/communities', undefined, { name: 'x' })).status,
    ).toBe(400);
    expect(
      (
        await call('POST', '/communities', undefined, {
          name: 'Guest group',
          description: 'A description that is long enough.',
        })
      ).status,
    ).toBe(401);
    expect((await create('member', ' !! ')).code).toBe(
      'INVALID_COMMUNITY_NAME',
    );
    expect((await create('member', `hill wälkers  ${run}`)).code).toBe(
      'COMMUNITY_NAME_TAKEN',
    );
    expect((await create('member', `Call 9876543210 ${run}`)).code).toBe(
      'PUBLIC_TEXT_PRIVACY_VIOLATION',
    );
  });

  it('gives names without Latin letters, and equal slugs, their own address', async () => {
    const hindi = await create('member', `पहाड़ी यात्री ${run}`);
    expect(hindi.status).toBe(201);
    const same = await create('member', `Hill-Walkers! ${run}`);
    expect(same.status).toBe(201);
    expect(same.data.slug).toMatch(
      new RegExp(`^hill-walkers-${run}-[a-z]{6}$`),
    );
  });

  it('keeps the limit and the name when many requests come at once', async () => {
    const many = await Promise.all(
      Array.from({ length: 7 }, (_, n) => create('busy', `Busy ${n} ${run}`)),
    );
    expect(many.filter(({ status }) => status === 201)).toHaveLength(5);
    expect(
      many.filter(({ code }) => code === 'COMMUNITY_LIMIT_REACHED'),
    ).toHaveLength(2);
    const raced = await Promise.all([
      create('racer', `Same Name ${run}`),
      create('guestlike', `same name ${run}`),
    ]);
    expect(raced.map(({ status }) => status).sort()).toEqual([201, 409]);
  });

  it('can be changed only by its owner, from the version they saw', async () => {
    const url = `/communities/${community.id}`;
    const change = {
      expectedVersion: 1,
      description: 'New text for the group.',
    };
    expect((await call('PATCH', url, 'member', change)).code).toBe(
      'COMMUNITY_OWNER_REQUIRED',
    );
    const changed = await call('PATCH', url, 'owner', {
      ...change,
      rules: null,
    });
    expect(changed.data).toMatchObject({
      description: 'New text for the group.',
      rules: null,
      version: 2,
      region: 'Uttarakhand',
    });
    expect((await call('PATCH', url, 'owner', change)).code).toBe(
      'COMMUNITY_VERSION_CONFLICT',
    );
    expect(
      (await call('PATCH', url, 'owner', { expectedVersion: 2 })).code,
    ).toBe('NO_COMMUNITY_CHANGES');
  });

  it('does not put a phone number in the address', async () => {
    const { data } = await create('guestlike', `Hills ${run}x 98765/43210`);
    expect(data.slug).toMatch(/^community/);
    // Nor an identity number, which the random ending could complete.
    const name = (signs: string) => `${run} Passport ${signs} 1234`;
    const first = (await create('guestlike', name('.'))).data;
    expect(first.slug).toBe(`${run}-passport-1234`);
    const second = (await create('guestlike', name('!'))).data;
    expect(second.slug).toMatch(/^community-[a-z]{6}$/);
    for (const { id } of [data, first, second]) {
      await call('DELETE', `/communities/${id}`, 'guestlike');
    }
  });

  it('takes a cover from the owner and deletes the one it replaces', async () => {
    const url = `/communities/${community.id}/cover-image`;
    expect(
      (await upload('PUT', url, 'member', photo, ['expectedVersion', '2']))
        .code,
    ).toBe('COMMUNITY_OWNER_REQUIRED');
    const first = await upload('PUT', url, 'owner', photo, [
      'expectedVersion',
      '2',
    ]);
    expect(first.data.coverImageUrl).toContain(
      `https://media.example.test/community-covers/${community.id}/`,
    );
    const firstKey = await coverKey(community.id);
    expect(await cleanups(firstKey)).toEqual([]);
    const second = await upload('PUT', url, 'owner', photo, [
      'expectedVersion',
      '3',
    ]);
    expect(second.data.version).toBe(4);
    expect(
      (await upload('PUT', url, 'owner', photo, ['expectedVersion', '3'])).code,
    ).toBe('COMMUNITY_VERSION_CONFLICT');
    expect(await cleanups(firstKey)).toHaveLength(1);
    expect(await cleanups(await coverKey(community.id))).toEqual([]);
    // The refused one is deleted too, whatever happens to this request.
    expect(await cleanups([...objects.keys()].at(-1)!)).toHaveLength(1);
  });

  it('checks the account again after a cover was stored', async () => {
    const mine = (await create('guestlike', `Cover Race ${run}`)).data;
    whileStoring = () =>
      database.accountRestriction.create({
        data: {
          userId: people.guestlike,
          feature: 'COMMUNITY_POSTING',
          reason: 'Made during an upload.',
          createdById: people.admin,
          startsAt: new Date(),
        },
      });
    const refused = await upload(
      'PUT',
      `/communities/${mine.id}/cover-image`,
      'guestlike',
      photo,
      ['expectedVersion', '1'],
    );
    expect(refused.code).toBe('FEATURE_RESTRICTED');
    expect(await coverKey(mine.id)).toBeNull();
    await database.accountRestriction.deleteMany({
      where: { userId: people.guestlike },
    });
  });

  it('can be closed only while nobody else uses it', async () => {
    const mine = (await create('racer', `Short Lived ${run}`)).data;
    const url = `/communities/${mine.id}`;
    await call('POST', `${url}/follow`, 'member');
    expect((await call('DELETE', url, 'racer')).code).toBe(
      'COMMUNITY_NOT_EMPTY',
    );
    await call('DELETE', `${url}/follow`, 'member');
    expect((await call('DELETE', url, 'member')).code).toBe(
      'COMMUNITY_OWNER_REQUIRED',
    );
    expect((await call('DELETE', url, 'racer')).status).toBe(204);
    expect((await call('GET', `/communities/${mine.slug}`)).status).toBe(404);
    // The name is free again.
    expect((await create('racer', `Short Lived ${run}`)).status).toBe(201);
  });
});

describe('joining and posting stories', () => {
  let post: { id: string };

  it('needs joining first, for posts and for comments', async () => {
    const url = `/communities/${community.id}/posts`;
    expect((await call('POST', url, 'member', { body: 'Hi all' })).code).toBe(
      'COMMUNITY_MEMBERSHIP_REQUIRED',
    );
    await call('POST', `/communities/${community.id}/follow`, 'member');
    const created = await call('POST', url, 'member', { body: 'Hi all' });
    expect(created.status).toBe(201);
    expect(created.data).toMatchObject({
      title: '',
      body: 'Hi all',
      type: 'DISCUSSION',
      images: [],
      commentCount: 0,
      helpfulCount: 0,
      viewerHelpful: false,
    });
    post = created.data;
    const comments = `/community-posts/${post.id}/comments`;
    expect(
      (await call('POST', comments, 'guestlike', { body: 'Hello' })).code,
    ).toBe('COMMUNITY_MEMBERSHIP_REQUIRED');
    expect(
      (await call('POST', comments, 'owner', { body: 'Welcome!' })).status,
    ).toBe(201);
  });

  it('refuses an empty story and too short a title', async () => {
    const url = `/communities/${community.id}/posts`;
    expect((await call('POST', url, 'member', { body: '  ' })).code).toBe(
      'INVALID_POST_BODY',
    );
    expect((await call('POST', url, 'member', {})).code).toBe(
      'INVALID_POST_BODY',
    );
    expect(
      (await call('POST', url, 'member', { title: 'Hey', body: 'Hello' })).code,
    ).toBe('INVALID_POST_TITLE');
  });

  it('keeps the owner from leaving', async () => {
    expect(
      (await call('DELETE', `/communities/${community.id}/follow`, 'owner'))
        .code,
    ).toBe('COMMUNITY_OWNER_CANNOT_LEAVE');
  });

  it('publishes photos without their location, each in one post only', async () => {
    const url = `/communities/${community.id}/posts`;
    const first = (await upload('POST', '/community-images', 'member', photo))
      .data;
    const second = (await upload('POST', '/community-images', 'member', photo))
      .data;
    expect(first).toMatchObject({ width: 1600, height: 800 });
    const key = first.url.replace('https://media.example.test/', '');
    const stored = await sharp(Buffer.from(objects.get(key)!.body)).metadata();
    expect(stored.exif).toBeUndefined();

    // Someone else's photo.
    expect(
      (await call('POST', url, 'owner', { imageIds: [first.id] })).code,
    ).toBe('INVALID_POST_IMAGES');
    const created = await call('POST', url, 'member', {
      imageIds: [second.id, first.id],
    });
    expect(created.status).toBe(201);
    expect(created.data.body).toBe('');
    expect(
      created.data.images.map((image: { id: string }) => image.id),
    ).toEqual([second.id, first.id]);
    // Used already; nothing of the refused post may stay.
    const count = await database.communityPost.count();
    expect(
      (await call('POST', url, 'member', { imageIds: [first.id] })).code,
    ).toBe('INVALID_POST_IMAGES');
    expect(await database.communityPost.count()).toBe(count);
    // Its text stays optional, a story without photos needs some.
    expect(
      (
        await call('PATCH', `/community-posts/${created.data.id}`, 'member', {
          body: '',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call('PATCH', `/community-posts/${post.id}`, 'member', {
          body: '',
        })
      ).code,
    ).toBe('INVALID_POST_BODY');

    const feed = await call('GET', `/communities/${community.slug}/feed`);
    expect(feed.data[0].post.images).toHaveLength(2);
    const activity = await call(
      'GET',
      `/users/${people.member}/community-posts`,
    );
    expect(activity.data.map(({ title }: { title: string }) => title)).toEqual([
      'Photo',
      'Hi all',
    ]);

    // Removing the post deletes its files, but not while a report is open.
    const reported = await call('POST', '/reports', 'owner', {
      targetType: 'COMMUNITY_POST',
      targetId: created.data.id,
      reason: 'OTHER',
      details: 'This photo needs a look by a moderator, please.',
    });
    expect(reported.status).toBe(201);
    await call('DELETE', `/community-posts/${created.data.id}`, 'member');
    await removeUnusedPostImages(logger);
    const rows = { where: { postId: created.data.id } };
    expect(await database.communityPostImage.count(rows)).toBe(2);
    await database.report.updateMany({
      where: { reportedCommunityPostId: created.data.id },
      data: { status: 'DISMISSED' },
    });
    await removeUnusedPostImages(logger);
    expect(await database.communityPostImage.count(rows)).toBe(0);
    expect(
      await database.accountCleanupTask.count({
        where: { kind: 'PUBLIC_OBJECT', target: key },
      }),
    ).toBe(1);
  });

  it('keeps nothing of a photo that could not be stored', async () => {
    const mine = { where: { uploaderId: people.member } };
    const before = await database.communityPostImage.count(mine);
    whileStoring = () => Promise.reject(new Error('Storage is down.'));
    const failed = await upload('POST', '/community-images', 'member', photo);
    expect(failed.status).toBe(500);
    expect(await database.communityPostImage.count(mine)).toBe(before);
    expect(await cleanups([...objects.keys()].at(-1)!)).toHaveLength(1);
  });

  it('hides a number that two lines of a story make together', async () => {
    const { id } = (
      await call('POST', `/communities/${community.id}/posts`, 'member', {
        body: '98765\n43210',
      })
    ).data;
    await call('POST', `/community-posts/${id}/comments`, 'member', {
      body: 'My own comment',
    });
    const user = `/users/${people.member}`;
    const posts = await call('GET', `${user}/community-posts`);
    const comments = await call('GET', `${user}/community-comments`);
    expect(posts.data[0].title).toBe('[Hidden for privacy]');
    expect(comments.data[0].post.title).toBe('[Hidden for privacy]');
    await call('DELETE', `/community-posts/${id}`, 'member');
  });

  it('deletes a photo that was never posted, after a day', async () => {
    const { data } = await upload('POST', '/community-images', 'member', photo);
    const row = { where: { id: data.id } };
    await removeUnusedPostImages(logger);
    expect(await database.communityPostImage.count(row)).toBe(1);
    await removeUnusedPostImages(
      logger,
      new Date(Date.now() + 25 * 60 * 60 * 1000),
    );
    expect(await database.communityPostImage.count(row)).toBe(0);
  });

  it('counts "helpful" once per member and never for the author', async () => {
    const url = `/community-posts/${post.id}/helpful`;
    const marks = await Promise.all([
      call('POST', url, 'owner'),
      call('POST', url, 'owner'),
    ]);
    expect(marks.map(({ status }) => status)).toEqual([200, 200]);
    expect((await call('POST', url, 'guestlike')).data.helpfulCount).toBe(2);
    expect((await call('POST', url, 'member')).code).toBe('OWN_POST');
    const shown = async (person?: Person) =>
      (await call('GET', `/community-posts/${post.id}`, person)).data;
    expect(await shown('owner')).toMatchObject({
      helpfulCount: 2,
      viewerHelpful: true,
      commentCount: 1,
    });
    expect((await shown()).viewerHelpful).toBe(false);
    expect((await call('DELETE', url, 'owner')).data).toEqual({
      postId: post.id,
      helpfulCount: 1,
      viewerHelpful: false,
    });
  });

  it('lets the owner remove posts and comments, and tells the author', async () => {
    const comments = `/community-posts/${post.id}/comments`;
    const comment = (await call('POST', comments, 'member', { body: 'Spam' }))
      .data;
    const url = `/community-comments/${comment.id}`;
    expect((await call('DELETE', url, 'guestlike')).status).toBe(404);
    expect((await call('DELETE', url, 'owner')).status).toBe(204);
    expect(
      (await call('DELETE', `/community-posts/${post.id}`, 'guestlike')).status,
    ).toBe(404);
    expect(
      (await call('DELETE', `/community-posts/${post.id}`, 'owner')).status,
    ).toBe(204);
    expect(
      (await call('DELETE', `/community-posts/${post.id}`, 'owner')).status,
    ).toBe(404);
    const told = await database.notification.findMany({
      where: { recipientId: people.member },
      orderBy: { createdAt: 'asc' },
    });
    expect(told.map(({ type }) => type)).toEqual([
      'COMMUNITY_COMMENT_REMOVED',
      'COMMUNITY_POST_REMOVED',
    ]);
  });

  it('attaches the same photos once when two posts race for them', async () => {
    for (let round = 0; round < 3; round += 1) {
      const ids = [
        (await upload('POST', '/community-images', 'member', photo)).data.id,
        (await upload('POST', '/community-images', 'member', photo)).data.id,
      ];
      const url = `/communities/${community.id}/posts`;
      const posts = await Promise.all([
        call('POST', url, 'member', { imageIds: ids }),
        call('POST', url, 'member', { imageIds: ids.toReversed() }),
      ]);
      expect(posts.map(({ status }) => status).sort()).toEqual([201, 400]);
      const winner = posts.find(({ status }) => status === 201)!;
      expect(winner.data.images).toHaveLength(2);
    }
  });

  it('does not act on a post that moved or went while it waited', async () => {
    const posted = async () =>
      (
        await call('POST', `/communities/${community.id}/posts`, 'member', {
          body: 'Racing story',
        })
      ).data.id as string;
    const other = (await create('racer', `Merge Target ${run}`)).data;
    const moved = await posted();
    const comment = (
      await call('POST', `/community-posts/${moved}/comments`, 'member', {
        body: 'Stays',
      })
    ).data;
    const merge = (tx: Prisma.TransactionClient) =>
      Promise.all([
        tx.communityPost.update({
          where: { id: moved },
          data: { communityId: other.id },
        }),
        tx.community.update({
          where: { id: community.id },
          data: { status: 'ARCHIVED' },
        }),
      ]);
    const requests = await during(
      'communities',
      community.id,
      () =>
        Promise.all([
          call('DELETE', `/community-posts/${moved}`, 'owner'),
          call('DELETE', `/community-comments/${comment.id}`, 'owner'),
          call('POST', `/community-posts/${moved}/comments`, 'owner', {
            body: 'Too late',
          }),
        ]),
      merge,
    );
    expect(requests.map(({ status }) => status)).toEqual([404, 404, 404]);
    await database.community.update({
      where: { id: community.id },
      data: { status: 'ACTIVE' },
    });

    const removed = await posted();
    const report = await during(
      'community_posts',
      removed,
      () =>
        call('POST', '/reports', 'owner', {
          targetType: 'COMMUNITY_POST',
          targetId: removed,
          reason: 'OTHER',
          details: 'Sent while the author removes it.',
        }),
      (tx) =>
        tx.communityPost.update({
          where: { id: removed },
          data: { status: 'REMOVED', removedAt: new Date() },
        }),
    );
    expect(report.code).toBe('REPORT_TARGET_NOT_FOUND');
  });

  it('hides people who blocked each other', async () => {
    const shown = async (person?: Person) =>
      (await call('GET', `/communities/${community.slug}`, person)).data;
    const before = await shown('member');
    expect(before.owner.id).toBe(people.owner);
    const { id } = (
      await call('POST', `/communities/${community.id}/posts`, 'owner', {
        body: 'From the owner',
      })
    ).data;
    await call('POST', `/community-posts/${id}/helpful`, 'member');
    for (const [blockerId, blockedId] of [
      [people.owner, people.member],
      [people.member, people.owner],
    ] as const) {
      await database.userBlock.create({ data: { blockerId, blockedId } });
      const now = await shown('member');
      expect(now.owner).toBeNull();
      expect(now.activity.followers).toBe(before.activity.followers - 1);
      const followed = await call('GET', '/me/followed-communities', 'member');
      expect(followed.data[0].community.owner).toBeNull();
      const post = await call('GET', `/community-posts/${id}`, 'owner');
      expect(post.data.helpfulCount).toBe(0);
      expect((await shown()).owner.id).toBe(people.owner);
      await database.userBlock.deleteMany({ where: { blockerId, blockedId } });
    }
  });

  it('exports what the account owns', async () => {
    const { activity } = (await createAccountDataExport(people.owner))!;
    expect(activity.ownedCommunities.map(({ id }) => id)).toEqual([
      community.id,
    ]);
    expect(activity.communityPostHelpful).toEqual([]);
  });
});

describe('staff', () => {
  it('take down a member community with content and can bring it back', async () => {
    const data = {
      ownerId: people.member,
      communityId: community.id,
      originCity: 'Delhi',
      startDate: new Date('2099-01-01'),
      endDate: new Date('2099-01-03'),
      durationDays: 3,
      desiredGroupSize: 4,
      status: 'PUBLISHED' as const,
      publishedAt: new Date(),
    };
    const trip = await database.trip.create({
      data: { ...data, destinationName: 'Chopta' },
    });
    const legacy = await database.trip.create({ data });
    const change = async (action: string, version: number) =>
      call('POST', `/admin/communities/${community.id}/${action}`, 'admin', {
        expectedVersion: version,
        reason: 'Spam reported by members.',
      });
    const archived = await change('archive', 4);
    expect(archived.status).toBe(200);
    expect(archived.data).toMatchObject({
      status: 'ARCHIVED',
      memberCreated: true,
      ownerId: people.owner,
    });
    expect((await call('GET', `/communities/${community.slug}`)).status).toBe(
      404,
    );
    const shown = await call('GET', `/trips/${trip.id}`);
    expect(shown.data.sharedCommunity).toBeNull();
    expect(shown.data.destination.name).toBe('Chopta');
    // As before: a trip going to the community itself is hidden meanwhile.
    expect((await call('GET', `/trips/${legacy.id}`)).status).toBe(404);
    expect((await change('reactivate', 5)).status).toBe(200);
    const restored = (await call('GET', `/trips/${trip.id}`)).data;
    expect(restored.sharedCommunity.id).toBe(community.id);
    const back = (await call('GET', `/trips/${legacy.id}`)).data;
    expect(back.destination.slug).toBe(community.slug);
  });

  it('bring one back only with a free name and room for its owner', async () => {
    const reactivate = (id: string) =>
      call('POST', `/admin/communities/${id}/reactivate`, 'admin', {
        expectedVersion: 2,
        reason: 'The owner asked for it.',
      });
    const closed = (await create('guestlike', `Return ${run}`)).data;
    await call('DELETE', `/communities/${closed.id}`, 'guestlike');
    const copy = (await create('racer', `return ${run}`)).data;
    expect((await reactivate(closed.id)).code).toBe('COMMUNITY_NAME_TAKEN');
    await call('DELETE', `/communities/${copy.id}`, 'racer');
    expect((await reactivate(closed.id)).status).toBe(200);
    expect(
      (await call('GET', `/communities/${closed.slug}`, 'guestlike')).data
        .viewer,
    ).toEqual({ joined: true, isOwner: true });

    const [old] = await database.community.findMany({
      where: { ownerId: people.busy },
    });
    await call('DELETE', `/communities/${old!.id}`, 'busy');
    expect((await create('busy', `Busy again ${run}`)).status).toBe(201);
    expect((await reactivate(old!.id)).code).toBe('COMMUNITY_LIMIT_REACHED');

    // One place left for two, while the owner is suspended.
    await database.community.update({
      where: {
        slug: (
          await database.community.findFirstOrThrow({
            where: { ownerId: people.busy, name: `Busy again ${run}` },
          })
        ).slug,
      },
      data: { status: 'ARCHIVED', version: 2 },
    });
    await database.user.update({
      where: { id: people.busy },
      data: { status: 'SUSPENDED' },
    });
    const closedOnes = await database.community.findMany({
      where: { ownerId: people.busy, status: 'ARCHIVED' },
    });
    expect(closedOnes).toHaveLength(2);
    const both = await Promise.all(closedOnes.map(({ id }) => reactivate(id)));
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
  });

  it('merge without touching posts before every community is locked', async () => {
    const [a, b, c] = await Promise.all(
      ['First', 'Second', 'Third'].map(async (name) => {
        const { data } = await call('POST', '/admin/communities', 'admin', {
          slug: `merge-${name.toLowerCase()}-${run}`,
          name: `Merge ${name} ${run}`,
        });
        return data as { id: string };
      }),
    );
    const post = await database.communityPost.create({
      data: {
        communityId: a!.id,
        authorId: people.member,
        title: '',
        body: 'Moves twice',
        type: 'DISCUSSION',
        status: 'PUBLISHED',
        publishedAt: new Date(),
      },
    });
    const merge = (from: string, to: string, version: number) =>
      call('POST', `/admin/communities/${from}/merge`, 'admin', {
        targetCommunityId: to,
        expectedVersion: version,
        expectedTargetVersion: 1,
        reason: 'These are duplicates.',
      });
    expect((await merge(a!.id, b!.id, 1)).status).toBe(200);
    // Erasing the owner of the first one holds that community and then wants
    // the post; the second merge must wait without holding the post.
    const second = await during(
      'communities',
      a!.id,
      () => merge(b!.id, c!.id, 2),
      (tx) => tx.$queryRaw`
        SELECT id FROM community_posts WHERE id = ${post.id}::uuid
        FOR UPDATE NOWAIT
      `,
    );
    expect(second.status).toBe(200);
    expect(
      await database.community.count({ where: { mergedIntoId: c!.id } }),
    ).toBe(2);
  });

  it('can bring one back while its owner is being erased', async () => {
    const mine = (await create('leaver', `Left Behind ${run}`)).data;
    await database.communityPost.create({
      data: {
        communityId: mine.id,
        authorId: people.leaver,
        title: '',
        body: 'Mine',
        type: 'DISCUSSION',
        status: 'PUBLISHED',
        publishedAt: new Date(),
      },
    });
    await database.community.update({
      where: { id: mine.id },
      data: { status: 'ARCHIVED', version: 2 },
    });
    await database.user.update({
      where: { id: people.leaver },
      data: { status: 'PENDING_DELETION', statusBeforeDeletion: 'ACTIVE' },
    });
    await database.accountDataRequest.create({
      data: {
        userId: people.leaver,
        type: 'ACCOUNT_DELETION',
        scheduledFor: new Date(Date.now() - 1000),
      },
    });
    const [, back] = await Promise.all([
      processAccountErasures({ storage, logger }),
      call('POST', `/admin/communities/${mine.id}/reactivate`, 'admin', {
        expectedVersion: 2,
        reason: 'The members asked for it.',
      }),
    ]);
    expect(back.status).toBe(200);
    expect(
      await database.user.findUniqueOrThrow({
        where: { id: people.leaver },
        select: { status: true, ownedCommunities: true },
      }),
    ).toEqual({ status: 'DELETED', ownedCommunities: [] });
  });

  it('can keep an account from creating communities and adding photos', async () => {
    await database.accountRestriction.create({
      data: {
        userId: people.guestlike,
        feature: 'COMMUNITY_POSTING',
        reason: 'Repeated spam in several communities.',
        createdById: people.admin,
        startsAt: new Date(),
      },
    });
    expect((await create('guestlike', `Blocked ${run}`)).code).toBe(
      'FEATURE_RESTRICTED',
    );
    const before = objects.size;
    expect(
      (await upload('POST', '/community-images', 'guestlike', photo)).code,
    ).toBe('FEATURE_RESTRICTED');
    expect(objects.size).toBe(before);
  });
});
