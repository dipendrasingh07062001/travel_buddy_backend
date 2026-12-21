import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import type { FastifyInstance } from 'fastify';
import sharp from 'sharp';
import { afterAll, describe, expect, it, vi } from 'vitest';

import type * as EnvModule from '../src/config/env.js';
import type { TokenVerifier } from '../src/modules/auth/auth.types.js';
import type { CommunityAdminRouteOptions } from '../src/modules/communities/community-admin.routes.js';

vi.mock('../src/config/env.js', async (importOriginal) => {
  const original = await importOriginal<typeof EnvModule>();
  return {
    ...original,
    env: { ...original.env, R2_PUBLIC_BASE_URL: 'https://media.example.test' },
  };
});

const { buildApp } = await import('../src/app.js');
const { database } = await import('../src/database/client.js');
const { AppError } = await import('../src/errors/app-error.js');
const { MemoryStorage } = await import('./helpers/memory-storage.js');
const { multipartParts } = await import('./helpers/multipart.js');

const run = randomUUID().slice(0, 8);
const baseUrl = 'https://media.example.test';
const reason = 'A fresh cover for this destination.';

class TestStorage extends MemoryStorage {
  failDeletes = false;

  override async deleteObject(bucket: 'public' | 'private', key: string) {
    if (this.failDeletes) throw new Error('Storage unavailable');
    return super.deleteObject(bucket, key);
  }

  covers(communityId: string): string[] {
    return this.keys('public').filter((key) =>
      key.startsWith(`community-covers/${communityId}/`),
    );
  }
}

// Tokens are account subjects. "revoked" passes the local check used by the
// rate limiter but fails the fresh check that staff routes make.
const revokedSubject = `cover-revoked-${run}`;
const tokenVerifier: TokenVerifier = {
  async verify(token, options) {
    if (token === 'invalid') {
      throw new AppError(401, 'UNAUTHENTICATED', 'Invalid token.');
    }
    if (token === 'revoked') {
      if (options?.checkRevoked) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Token revoked.');
      }
      return { subject: revokedSubject, emailVerified: false };
    }
    return { subject: token, emailVerified: false };
  },
};

const userIds: string[] = [];
const communityIds: string[] = [];
const tripIds: string[] = [];
const postIds: string[] = [];
const apps: FastifyInstance[] = [];

async function newUser(
  label: string,
  staffRole: 'USER' | 'MODERATOR' | 'ADMIN',
): Promise<{ id: string; token: string }> {
  const id = randomUUID();
  const token = `cover-${label}-${run}-${randomUUID()}`;
  userIds.push(id);
  await database.user.create({
    data: {
      id,
      displayName: `Cover ${label}`,
      staffRole,
      authAccounts: {
        create: { provider: 'FIREBASE', providerSubject: token },
      },
    },
  });
  return { id, token };
}

// Each group gets a fresh admin: the upload limit is 20 an hour per account.
const newAdmin = (label: string) => newUser(label, 'ADMIN');

async function newCommunity(
  label: string,
  data: { status?: 'ACTIVE' | 'ARCHIVED' } = {},
) {
  const id = randomUUID();
  communityIds.push(id);
  return database.community.create({
    data: {
      id,
      slug: `cover-${label}-${id}`,
      name: `Cover ${label} ${run}`,
      ...data,
    },
  });
}

async function harness(
  options: {
    storage?: TestStorage | null;
    communityAdmin?: CommunityAdminRouteOptions;
  } = {},
) {
  const logs: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      logs.push(String(chunk));
      callback();
    },
  });
  const storage =
    options.storage === undefined ? new TestStorage() : options.storage;
  const app = buildApp({
    logger: { level: 'info', stream },
    auth: { tokenVerifier },
    storage,
    ...(options.communityAdmin && { communityAdmin: options.communityAdmin }),
  });
  apps.push(app);
  await app.ready();
  return { app, storage: storage as TestStorage, logs };
}

async function picture(format: 'jpeg' | 'png' | 'webp' = 'jpeg') {
  const image = sharp({
    create: { width: 1200, height: 1200, channels: 3, background: '#3366cc' },
  });
  return image[format]()
    .withExif({
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '28/1 36/1 0/1' },
    })
    .toBuffer();
}

const coverUrl = (communityId: string) =>
  `/api/v1/admin/communities/${communityId}/cover-image`;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function upload(
  app: FastifyInstance,
  token: string,
  communityId: string,
  expectedVersion: number | string,
  options: { image?: Buffer; reason?: string; contentType?: string } = {},
) {
  const body = multipartParts([
    { name: 'expectedVersion', value: String(expectedVersion) },
    { name: 'reason', value: options.reason ?? reason },
    {
      name: 'image',
      file: options.image ?? (await picture()),
      contentType: options.contentType ?? 'image/jpeg',
    },
  ]);
  return app.inject({
    method: 'PUT',
    url: coverUrl(communityId),
    headers: { ...bearer(token), ...body.headers },
    payload: body.payload,
  });
}

function remove(
  app: FastifyInstance,
  token: string,
  communityId: string,
  expectedVersion: number,
) {
  return app.inject({
    method: 'DELETE',
    url: coverUrl(communityId),
    headers: bearer(token),
    payload: { expectedVersion, reason },
  });
}

async function stored(communityId: string) {
  const community = await database.community.findUniqueOrThrow({
    where: { id: communityId },
  });
  const actions = await database.communityAdminAction.findMany({
    where: { communityId },
    orderBy: { createdAt: 'asc' },
  });
  return { community, actions };
}

function logged(logs: string[], message: string) {
  return logs
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.msg === message);
}

afterAll(async () => {
  for (const app of apps) await app.close();
  await database.communityAdminAction.deleteMany({
    where: {
      OR: [
        { communityId: { in: communityIds } },
        { targetCommunityId: { in: communityIds } },
      ],
    },
  });
  await database.communityFollow.deleteMany({
    where: { communityId: { in: communityIds } },
  });
  await database.communityPost.deleteMany({ where: { id: { in: postIds } } });
  await database.trip.deleteMany({ where: { id: { in: tripIds } } });
  await database.community.updateMany({
    where: { id: { in: communityIds } },
    data: { mergedIntoId: null },
  });
  await database.community.deleteMany({ where: { id: { in: communityIds } } });
  await database.user.deleteMany({ where: { id: { in: userIds } } });
  await database.$disconnect();
});

describe('who can change a cover', () => {
  it('rejects missing, invalid and revoked tokens, users and moderators', async () => {
    const { app } = await harness();
    const community = await newCommunity('callers');
    const member = await newUser('member', 'USER');
    const moderator = await newUser('moderator', 'MODERATOR');

    for (const method of ['PUT', 'DELETE'] as const) {
      // A valid body, so the missing token is the only problem.
      const none = await app.inject({
        method,
        url: coverUrl(community.id),
        ...(method === 'PUT'
          ? multipartParts([
              { name: 'expectedVersion', value: '1' },
              { name: 'reason', value: reason },
              { name: 'image', file: await picture() },
            ])
          : { payload: { expectedVersion: 1, reason } }),
      });
      expect(none.statusCode).toBe(401);
      for (const token of ['invalid', 'revoked']) {
        const response =
          method === 'PUT'
            ? await upload(app, token, community.id, 1)
            : await remove(app, token, community.id, 1);
        expect(response.statusCode).toBe(401);
      }
      const user =
        method === 'PUT'
          ? await upload(app, member.token, community.id, 1)
          : await remove(app, member.token, community.id, 1);
      expect(user.statusCode).toBe(403);
      expect(user.json().error.code).toBe('STAFF_ONLY');
      const staff =
        method === 'PUT'
          ? await upload(app, moderator.token, community.id, 1)
          : await remove(app, moderator.token, community.id, 1);
      expect(staff.statusCode).toBe(403);
      expect(staff.json().error.code).toBe('ADMIN_ONLY');
    }
    expect((await stored(community.id)).community.version).toBe(1);
  });
});

describe('uploading a cover', () => {
  it('stores a 1600x900 WebP without metadata for JPEG, PNG and WebP', async () => {
    const { app, storage } = await harness();
    const admin = await newAdmin('upload');
    for (const format of ['jpeg', 'png', 'webp'] as const) {
      const community = await newCommunity(`upload-${format}`);
      const response = await upload(app, admin.token, community.id, 1, {
        image: await picture(format),
        contentType: `image/${format}`,
      });
      expect(response.statusCode).toBe(200);

      const [key] = storage.covers(community.id);
      expect(key).toMatch(
        new RegExp(`^community-covers/${community.id}/[0-9a-f-]{36}\\.webp$`),
      );
      const object = storage.objects.get(`public:${key}`)!;
      expect(object.cacheControl).toBe('public, max-age=31536000, immutable');
      expect(object.contentType).toBe('image/webp');
      const metadata = await sharp(object.body).metadata();
      expect(metadata).toMatchObject({
        format: 'webp',
        width: 1600,
        height: 900,
      });
      expect(metadata.exif).toBeUndefined();

      expect(response.json().data).toMatchObject({
        id: community.id,
        version: 2,
        coverImageUrl: `${baseUrl}/${key}`,
      });
      const { community: row, actions } = await stored(community.id);
      expect(row.coverImageStorageKey).toBe(key);
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({
        action: 'COVER_IMAGE_SET',
        actorId: admin.id,
        reason,
        details: { replaced: false },
      });
      expect(JSON.stringify(actions[0]!.details)).not.toContain(key!);
    }
  });

  it('replaces a cover and deletes the old object', async () => {
    const { app, storage } = await harness();
    const admin = await newAdmin('replace');
    const community = await newCommunity('replace');
    expect((await upload(app, admin.token, community.id, 1)).statusCode).toBe(
      200,
    );
    const [first] = storage.covers(community.id);
    const second = await upload(app, admin.token, community.id, 2);
    expect(second.statusCode).toBe(200);

    const keys = storage.covers(community.id);
    expect(keys).toHaveLength(1);
    expect(keys[0]).not.toBe(first);
    const { community: row, actions } = await stored(community.id);
    expect(row).toMatchObject({ coverImageStorageKey: keys[0], version: 3 });
    expect(actions.map((action) => action.details)).toEqual([
      { replaced: false },
      { replaced: true },
    ]);
  });

  it('rejects files that are not a usable image without changing anything', async () => {
    const { app, storage } = await harness();
    const admin = await newAdmin('unsupported');
    const community = await newCommunity('unsupported');
    const jpeg = await picture();
    const gif = await sharp({
      create: { width: 40, height: 30, channels: 3, background: '#3366cc' },
    })
      .gif()
      .toBuffer();
    for (const image of [
      Buffer.from('definitely not an image'),
      jpeg.subarray(0, Math.floor(jpeg.length / 2)),
      gif,
    ]) {
      const response = await upload(app, admin.token, community.id, 1, {
        image,
      });
      expect(response.statusCode).toBe(415);
      expect(response.json().error.code).toBe('UNSUPPORTED_IMAGE');
    }
    const { community: row, actions } = await stored(community.id);
    expect(row).toMatchObject({ version: 1, coverImageStorageKey: null });
    expect(actions).toHaveLength(0);
    expect(storage.covers(community.id)).toEqual([]);
  });

  it('checks the reason length in characters', async () => {
    const { app } = await harness();
    const admin = await newAdmin('reason');
    const community = await newCommunity('reason');
    const longest = await upload(app, admin.token, community.id, 1, {
      reason: 'ह'.repeat(1000),
    });
    expect(longest.statusCode).toBe(200);
    for (const tooLong of ['ह'.repeat(1001), 'too short']) {
      const response = await upload(app, admin.token, community.id, 2, {
        reason: tooLong,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('INVALID_ADMIN_REASON');
    }
  });
});

describe('when the database step fails', () => {
  it('deletes the new object and returns the original error', async () => {
    const { app, storage, logs } = await harness();
    const admin = await newAdmin('database');
    const stale = await newCommunity('stale');
    const archived = await newCommunity('archived', { status: 'ARCHIVED' });
    const unknown = randomUUID();

    const staleResponse = await upload(app, admin.token, stale.id, 2);
    expect(staleResponse.statusCode).toBe(409);
    expect(staleResponse.json().error.code).toBe('COMMUNITY_VERSION_CONFLICT');
    const archivedResponse = await upload(app, admin.token, archived.id, 1);
    expect(archivedResponse.statusCode).toBe(409);
    expect(archivedResponse.json().error.code).toBe(
      'COMMUNITY_VERSION_CONFLICT',
    );
    const unknownResponse = await upload(app, admin.token, unknown, 1);
    expect(unknownResponse.statusCode).toBe(404);
    expect(unknownResponse.json().error.code).toBe('COMMUNITY_NOT_FOUND');
    for (const id of [stale.id, archived.id, unknown]) {
      expect(storage.covers(id)).toEqual([]);
    }
    expect((await stored(stale.id)).actions).toHaveLength(0);

    storage.failDeletes = true;
    const leftBehind = await upload(app, admin.token, stale.id, 2);
    expect(leftBehind.statusCode).toBe(409);
    expect(leftBehind.json().error.code).toBe('COMMUNITY_VERSION_CONFLICT');
    expect(storage.covers(stale.id)).toHaveLength(1);
    expect(logged(logs, 'Could not delete stored object')).toHaveLength(1);
  });

  it('rolls back an unexpected failure inside the transaction', async () => {
    const { app, storage, logs } = await harness({
      communityAdmin: {
        coverHooks: {
          async beforeCoverCommit() {
            throw new Error(`forced cover failure ${run}`);
          },
        },
      },
    });
    const admin = await newAdmin('rollback');
    const community = await newCommunity('rollback');

    for (const failDeletes of [false, true]) {
      storage.failDeletes = failDeletes;
      const response = await upload(app, admin.token, community.id, 1);
      expect(response.statusCode).toBe(500);
      expect(response.json().error).toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred.',
      });
      const failures = logged(logs, 'Request failed');
      expect(JSON.stringify(failures.at(-1))).toContain(
        `forced cover failure ${run}`,
      );
      const { community: row, actions } = await stored(community.id);
      expect(row).toMatchObject({ version: 1, coverImageStorageKey: null });
      expect(actions).toHaveLength(0);
    }
    // The first object was cleaned up; the second was left behind and logged.
    expect(storage.covers(community.id)).toHaveLength(1);
    expect(logged(logs, 'Could not delete stored object')).toHaveLength(1);
    expect(logged(logs, 'Request failed')).toHaveLength(2);
  });

  it('gives 503 without storage and keeps the cover', async () => {
    const { app } = await harness({ storage: null });
    const admin = await newAdmin('nostorage');
    const community = await newCommunity('nostorage');
    await database.community.update({
      where: { id: community.id },
      data: {
        coverImageStorageKey: `community-covers/${community.id}/kept.webp`,
      },
    });
    for (const response of [
      await upload(app, admin.token, community.id, 1),
      await remove(app, admin.token, community.id, 1),
    ]) {
      expect(response.statusCode).toBe(503);
      expect(response.json().error.code).toBe('STORAGE_UNAVAILABLE');
    }
    expect((await stored(community.id)).community).toMatchObject({
      version: 1,
      coverImageStorageKey: `community-covers/${community.id}/kept.webp`,
    });
  });
});

describe('removing a cover', () => {
  it('clears the cover, deletes the object and records the outcome', async () => {
    const { app, storage } = await harness();
    const admin = await newAdmin('remove');
    const community = await newCommunity('remove');
    await upload(app, admin.token, community.id, 1);

    const response = await remove(app, admin.token, community.id, 2);
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      version: 3,
      coverImageUrl: null,
    });
    expect(storage.covers(community.id)).toEqual([]);
    const { community: row, actions } = await stored(community.id);
    expect(row.coverImageStorageKey).toBeNull();
    expect(actions.at(-1)).toMatchObject({
      action: 'COVER_IMAGE_REMOVED',
      reason,
      details: { objectDeleted: true },
    });

    const missing = await remove(app, admin.token, community.id, 3);
    expect(missing.statusCode).toBe(409);
    expect(missing.json().error.code).toBe('COMMUNITY_COVER_MISSING');
    const stale = await remove(app, admin.token, community.id, 2);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('COMMUNITY_VERSION_CONFLICT');

    const audit = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/community-actions?communityId=${community.id}`,
      headers: bearer(admin.token),
    });
    expect(
      audit.json().data.map((action: { action: string }) => action.action),
    ).toEqual(['COVER_IMAGE_REMOVED', 'COVER_IMAGE_SET']);
  });

  it('removes the cover of an archived community', async () => {
    const { app, storage } = await harness();
    const admin = await newAdmin('remove-archived');
    const community = await newCommunity('remove-archived');
    await upload(app, admin.token, community.id, 1);
    const archived = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/communities/${community.id}/archive`,
      headers: bearer(admin.token),
      payload: { expectedVersion: 2, reason },
    });
    expect(archived.statusCode).toBe(200);

    const response = await remove(app, admin.token, community.id, 3);
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      status: 'ARCHIVED',
      coverImageUrl: null,
    });
    expect(storage.covers(community.id)).toEqual([]);
  });

  it('keeps the removal when the object delete fails', async () => {
    const { app, storage, logs } = await harness();
    const admin = await newAdmin('remove-fail');
    const community = await newCommunity('remove-fail');
    await upload(app, admin.token, community.id, 1);
    storage.failDeletes = true;

    const response = await remove(app, admin.token, community.id, 2);
    expect(response.statusCode).toBe(200);
    expect(response.json().data.coverImageUrl).toBeNull();
    expect(storage.covers(community.id)).toHaveLength(1);
    expect(logged(logs, 'Could not delete stored object')).toHaveLength(1);
    const { community: row, actions } = await stored(community.id);
    expect(row.coverImageStorageKey).toBeNull();
    expect(actions.at(-1)!.details).toEqual({ objectDeleted: false });
  });

  it('keeps the removal when recording the outcome fails', async () => {
    const { app, storage, logs } = await harness({
      communityAdmin: {
        async recordCoverObjectDeletion() {
          throw new Error('audit update failed');
        },
      },
    });
    const admin = await newAdmin('remove-audit');
    const community = await newCommunity('remove-audit');
    await upload(app, admin.token, community.id, 1);

    const response = await remove(app, admin.token, community.id, 2);
    expect(response.statusCode).toBe(200);
    expect(storage.covers(community.id)).toEqual([]);
    const { community: row, actions } = await stored(community.id);
    expect(row.coverImageStorageKey).toBeNull();
    const removal = actions.at(-1)!;
    expect(removal.details).toEqual({ objectDeleted: null });
    const [warning] = logged(logs, 'Could not record cover object deletion');
    expect(warning).toMatchObject({
      communityId: community.id,
      actionId: removal.id,
    });
  });
});

describe('where covers appear', () => {
  it('shows coverImageUrl on public community responses only', async () => {
    const { app, storage } = await harness();
    const admin = await newAdmin('public');
    const follower = await newUser('follower', 'USER');
    const community = await newCommunity('public');
    await database.communityFollow.create({
      data: { communityId: community.id, userId: follower.id },
    });
    const tripId = randomUUID();
    tripIds.push(tripId);
    await database.trip.create({
      data: {
        id: tripId,
        ownerId: follower.id,
        communityId: community.id,
        originCity: 'Delhi',
        startDate: new Date(Date.now() + 30 * 86_400_000),
        endDate: new Date(Date.now() + 33 * 86_400_000),
        durationDays: 4,
        desiredGroupSize: 2,
        description: 'A public trip for cover image testing.',
        status: 'PUBLISHED',
        publishedAt: new Date(),
      },
    });
    const postId = randomUUID();
    postIds.push(postId);
    await database.communityPost.create({
      data: {
        id: postId,
        communityId: community.id,
        authorId: follower.id,
        type: 'DISCUSSION',
        status: 'PUBLISHED',
        title: 'Cover question',
        body: 'A published discussion for the cover image test.',
        publishedAt: new Date(),
      },
    });
    await upload(app, admin.token, community.id, 1);
    const url = `${baseUrl}/${storage.covers(community.id)[0]}`;

    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/communities?search=${encodeURIComponent(community.slug)}`,
    });
    expect(list.json().data).toEqual([
      expect.objectContaining({ id: community.id, coverImageUrl: url }),
    ]);
    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/communities/${community.slug}`,
    });
    expect(detail.json().data.coverImageUrl).toBe(url);
    const followed = await app.inject({
      method: 'GET',
      url: '/api/v1/me/followed-communities',
      headers: bearer(follower.token),
    });
    expect(followed.json().data).toEqual([
      expect.objectContaining({
        community: expect.objectContaining({ coverImageUrl: url }),
      }),
    ]);

    const trips = await app.inject({
      method: 'GET',
      url: `/api/v1/communities/${community.slug}/trips`,
    });
    expect(trips.json().data).toHaveLength(1);
    expect(trips.json().data[0].destination).not.toHaveProperty(
      'coverImageUrl',
    );
    const posts = await app.inject({
      method: 'GET',
      url: `/api/v1/community-posts?community=${community.slug}`,
    });
    expect(posts.json().data).toHaveLength(1);
    expect(posts.json().data[0].community).not.toHaveProperty('coverImageUrl');
    for (const response of [list, detail, followed, trips, posts]) {
      expect(response.payload).not.toContain('coverImageStorageKey');
    }
  });

  it('shows coverImageUrl on every admin community response', async () => {
    const { app } = await harness();
    const admin = await newAdmin('admin-responses');
    const source = await newCommunity('admin-source');
    const target = await newCommunity('admin-target');
    const headers = bearer(admin.token);
    const responses = [];

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/communities',
      headers,
      payload: { slug: `cover-created-${randomUUID()}`, name: 'Cover Created' },
    });
    expect(created.statusCode).toBe(201);
    communityIds.push(created.json().data.id);
    responses.push(created);
    responses.push(await upload(app, admin.token, source.id, 1));
    responses.push(
      await app.inject({
        method: 'GET',
        url: `/api/v1/admin/communities?search=${source.id}`,
        headers,
      }),
      await app.inject({
        method: 'GET',
        url: `/api/v1/admin/communities/${source.id}`,
        headers,
      }),
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/communities/${source.id}`,
        headers,
        payload: { expectedVersion: 2, reason, name: 'Cover Source Renamed' },
      }),
      await app.inject({
        method: 'POST',
        url: `/api/v1/admin/communities/${target.id}/archive`,
        headers,
        payload: { expectedVersion: 1, reason },
      }),
      await app.inject({
        method: 'POST',
        url: `/api/v1/admin/communities/${target.id}/reactivate`,
        headers,
        payload: { expectedVersion: 2, reason },
      }),
      await app.inject({
        method: 'POST',
        url: `/api/v1/admin/communities/${source.id}/merge`,
        headers,
        payload: {
          targetCommunityId: target.id,
          expectedVersion: 3,
          expectedTargetVersion: 3,
          reason,
        },
      }),
      await remove(app, admin.token, source.id, 4),
    );
    for (const response of responses) {
      expect(response.statusCode, response.payload).toBeLessThan(300);
      expect(response.payload).not.toContain('coverImageStorageKey');
      const data = response.json().data;
      for (const community of Array.isArray(data) ? data : [data]) {
        expect(community).toHaveProperty('coverImageUrl');
      }
    }
  });
});

describe('covers through archive, reactivate and merge', () => {
  it('keeps the cover while archived and shows it again on reactivation', async () => {
    const { app, storage } = await harness();
    const admin = await newAdmin('lifecycle');
    const headers = bearer(admin.token);
    const community = await newCommunity('lifecycle');
    await upload(app, admin.token, community.id, 1);
    const [key] = storage.covers(community.id);

    await app.inject({
      method: 'POST',
      url: `/api/v1/admin/communities/${community.id}/archive`,
      headers,
      payload: { expectedVersion: 2, reason },
    });
    expect((await stored(community.id)).community.coverImageStorageKey).toBe(
      key,
    );
    const hidden = await app.inject({
      method: 'GET',
      url: `/api/v1/communities?search=${encodeURIComponent(community.slug)}`,
    });
    expect(hidden.json().data).toEqual([]);

    // An upload with the version from before the archive loses.
    const late = await upload(app, admin.token, community.id, 2);
    expect(late.statusCode).toBe(409);
    expect(storage.covers(community.id)).toEqual([key]);

    await app.inject({
      method: 'POST',
      url: `/api/v1/admin/communities/${community.id}/reactivate`,
      headers,
      payload: { expectedVersion: 3, reason },
    });
    const shown = await app.inject({
      method: 'GET',
      url: `/api/v1/communities/${community.slug}`,
    });
    expect(shown.json().data.coverImageUrl).toBe(`${baseUrl}/${key}`);
  });

  it('keeps both covers on merge and serves the canonical one', async () => {
    const { app, storage } = await harness();
    const admin = await newAdmin('merge');
    const source = await newCommunity('merge-source');
    const target = await newCommunity('merge-target');
    await upload(app, admin.token, source.id, 1);
    await upload(app, admin.token, target.id, 1);
    const [sourceKey] = storage.covers(source.id);
    const [targetKey] = storage.covers(target.id);

    const merged = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/communities/${source.id}/merge`,
      headers: bearer(admin.token),
      payload: {
        targetCommunityId: target.id,
        expectedVersion: 2,
        expectedTargetVersion: 2,
        reason,
      },
    });
    expect(merged.statusCode).toBe(200);
    expect((await stored(source.id)).community.coverImageStorageKey).toBe(
      sourceKey,
    );
    expect((await stored(target.id)).community.coverImageStorageKey).toBe(
      targetKey,
    );
    const oldSlug = await app.inject({
      method: 'GET',
      url: `/api/v1/communities/${source.slug}`,
    });
    expect(oldSlug.json().data).toMatchObject({
      id: target.id,
      coverImageUrl: `${baseUrl}/${targetKey}`,
    });

    // The target's version moved on with the merge, so this upload loses.
    const late = await upload(app, admin.token, target.id, 2);
    expect(late.statusCode).toBe(409);
    expect(storage.covers(target.id)).toEqual([targetKey]);

    const sourceVersion = (await stored(source.id)).community.version;
    const removed = await remove(app, admin.token, source.id, sourceVersion);
    expect(removed.statusCode).toBe(200);
    expect(storage.covers(source.id)).toEqual([]);
    expect((await stored(target.id)).community.coverImageStorageKey).toBe(
      targetKey,
    );
  });
});

describe('limits and constraints', () => {
  it('lets only one of two simultaneous uploads win', async () => {
    const { app, storage } = await harness();
    const admin = await newAdmin('race');
    const community = await newCommunity('race');
    const [first, second] = await Promise.all([
      upload(app, admin.token, community.id, 1),
      upload(app, admin.token, community.id, 1),
    ]);
    expect([first!.statusCode, second!.statusCode].sort()).toEqual([200, 409]);
    expect(storage.covers(community.id)).toHaveLength(1);
    const { community: row, actions } = await stored(community.id);
    expect(row.version).toBe(2);
    expect(actions).toHaveLength(1);
  });

  it('limits uploads to 20 an hour per administrator', async () => {
    const { app } = await harness();
    const admin = await newAdmin('rate');
    const community = await newCommunity('rate');
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await app.inject({
        method: 'PUT',
        url: coverUrl(community.id),
        headers: bearer(admin.token),
        payload: { expectedVersion: 1 },
      });
      expect(response.statusCode).toBe(415);
    }
    const limited = await upload(app, admin.token, community.id, 1);
    expect(limited.statusCode).toBe(429);
  });

  it('rejects a blank storage key in the database', async () => {
    const community = await newCommunity('check');
    await expect(
      database.$executeRaw`
        UPDATE communities SET cover_image_storage_key = '   '
        WHERE id = ${community.id}::uuid
      `,
    ).rejects.toThrow(/communities_cover_image_storage_key_check/);
  });
});
