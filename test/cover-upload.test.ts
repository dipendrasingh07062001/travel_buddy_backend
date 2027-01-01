import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type * as EnvModule from '../src/config/env.js';
import { AppError } from '../src/errors/app-error.js';
import { multipartParts, type Part } from './helpers/multipart.js';

const settings = vi.hoisted(() => ({
  publicBaseUrl: undefined as string | undefined,
}));
vi.mock('../src/config/env.js', async (importOriginal) => {
  const original = await importOriginal<typeof EnvModule>();
  return {
    ...original,
    env: {
      ...original.env,
      get R2_PUBLIC_BASE_URL() {
        return settings.publicBaseUrl;
      },
    },
  };
});

const { readFieldsAndFile, readSingleUpload, processCommunityCover } =
  await import('../src/storage/uploads.js');
const { parseExpectedVersion } =
  await import('../src/modules/communities/community-admin.service.js');
const { presentAdminCommunity } =
  await import('../src/modules/communities/community-admin.routes.js');
const { presentCommunity } =
  await import('../src/modules/communities/community.presenter.js');

const maximumFileBytes = 10 * 1024 * 1024;
const image = Buffer.from('image bytes');
const version = { name: 'expectedVersion', value: '3' };
const reason = { name: 'reason', value: 'A fresh cover for the destination.' };
const file = { name: 'image', file: image };

const app = Fastify({ logger: false });

beforeAll(async () => {
  // The same global limits as src/app.ts, so the per-request ones are tested.
  await app.register(multipart, {
    limits: { fileSize: maximumFileBytes, files: 1, fields: 0, parts: 1 },
  });
  app.setErrorHandler(async (error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({ code: error.code });
    }
    return reply.code(500).send({ code: 'UNEXPECTED', error: String(error) });
  });
  app.post('/cover', async (request) => {
    const upload = await readFieldsAndFile(request, {
      fieldNames: ['expectedVersion', 'reason'],
      fileField: 'image',
      maximumFileBytes,
      maximumFieldBytes: 4000,
      invalid: () =>
        new AppError(400, 'INVALID_COVER_UPLOAD', 'Invalid cover upload.'),
    });
    return {
      fields: Object.fromEntries(upload.fields),
      fileBytes: upload.file.length,
    };
  });
  app.post('/single', async (request) => {
    const body = await readSingleUpload(request, 'photo', 5 * 1024 * 1024);
    return { fileBytes: body.length };
  });
  await app.ready();
});

afterAll(async () => app.close());

async function sendCover(parts: Part[]) {
  return app.inject({
    method: 'POST',
    url: '/cover',
    ...multipartParts(parts),
  });
}

describe('reading the cover upload', () => {
  it('accepts the two fields in either order, followed by the image', async () => {
    for (const parts of [
      [version, reason, file],
      [reason, version, file],
    ]) {
      const response = await sendCover(parts);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        fields: { expectedVersion: '3', reason: reason.value },
        fileBytes: image.length,
      });
    }
  });

  it('accepts a field of exactly 4000 bytes', async () => {
    const response = await sendCover([
      version,
      { name: 'reason', value: 'ह'.repeat(1333) + 'a' },
      file,
    ]);
    expect(response.statusCode).toBe(200);
    expect(Buffer.byteLength(response.json().fields.reason)).toBe(4000);
  });

  it.each([
    ['a missing field', [version, file]],
    ['a duplicated field', [version, version, file]],
    ['an unknown field', [version, { name: 'credit', value: 'x' }, file]],
    ['a field after the file', [version, file, reason]],
    ['a second file', [version, reason, file, file]],
    ['a fourth part', [version, reason, file, version]],
    [
      'three fields before the file',
      [version, reason, { name: 'extra', value: 'x' }, file],
    ],
    [
      'a value over 4000 bytes',
      [version, { name: 'reason', value: 'a'.repeat(4001) }, file],
    ],
    [
      'a malformed JSON field',
      [
        version,
        { name: 'reason', value: '{"broken', contentType: 'application/json' },
        file,
      ],
    ],
    [
      'an oversized JSON field',
      [
        version,
        {
          name: 'reason',
          value: JSON.stringify('a'.repeat(4001)),
          contentType: 'application/json',
        },
        file,
      ],
    ],
    [
      'a JSON field that is not a string',
      [
        version,
        { name: 'reason', value: '{"a":1}', contentType: 'application/json' },
        file,
      ],
    ],
    [
      'a prototype field name',
      [version, { name: '__proto__', value: 'x' }, file],
    ],
  ] as Array<[string, Part[]]>)(
    'rejects %s with INVALID_COVER_UPLOAD',
    async (_label, parts) => {
      const response = await sendCover(parts);
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('INVALID_COVER_UPLOAD');
    },
  );

  it('uses the existing upload errors', async () => {
    const plain = await app.inject({
      method: 'POST',
      url: '/cover',
      payload: { expectedVersion: 3 },
    });
    expect(plain.statusCode).toBe(415);
    expect(plain.json().code).toBe('UPLOAD_REQUIRED');

    const noFile = await sendCover([version, reason]);
    expect(noFile.statusCode).toBe(400);
    expect(noFile.json().code).toBe('UPLOAD_MISSING');

    const otherName = await sendCover([
      version,
      reason,
      { name: 'photo', file: image },
    ]);
    expect(otherName.statusCode).toBe(400);
    expect(otherName.json().code).toBe('UPLOAD_MISSING');

    const large = await sendCover([
      version,
      reason,
      { name: 'image', file: Buffer.alloc(maximumFileBytes + 1) },
    ]);
    expect(large.statusCode).toBe(413);
    expect(large.json().code).toBe('UPLOAD_TOO_LARGE');
  });

  it.each([
    [
      'a duplicated field before it',
      [version, version],
      'image',
      'INVALID_COVER_UPLOAD',
    ],
    [
      'the file arriving before the fields',
      [version],
      'image',
      'INVALID_COVER_UPLOAD',
    ],
    [
      'the file under another name',
      [version, reason],
      'photo',
      'UPLOAD_MISSING',
    ],
  ] as Array<[string, Part[], string, string]>)(
    'reports %s, not the size of an oversized file',
    async (_label, before, fileName, code) => {
      const response = await sendCover([
        ...before,
        { name: fileName, file: Buffer.alloc(maximumFileBytes + 1) },
      ]);
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe(code);
    },
  );

  it('answers a rejected body followed by a large chunked file', async () => {
    for (const parts of [
      [version, { name: 'credit', value: 'x' }],
      [version, reason, { name: 'extra', value: 'x' }],
    ]) {
      const body = multipartParts([
        ...parts,
        { name: 'image', file: Buffer.alloc(2 * 1024 * 1024, 7) },
      ]);
      const chunks: Buffer[] = [];
      for (let offset = 0; offset < body.payload.length; offset += 8192) {
        chunks.push(body.payload.subarray(offset, offset + 8192));
      }
      const response = await app.inject({
        method: 'POST',
        url: '/cover',
        headers: body.headers,
        payload: Readable.from(chunks),
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('INVALID_COVER_UPLOAD');
    }
  });

  it('leaves the global limits in place for other upload routes', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/single',
      ...multipartParts([
        { name: 'note', value: 'x' },
        { name: 'photo', file: image },
      ]),
    });
    expect(response.statusCode).not.toBe(200);
    const single = await app.inject({
      method: 'POST',
      url: '/single',
      ...multipartParts([{ name: 'photo', file: image }]),
    });
    expect(single.statusCode).toBe(200);
  });
});

describe('expected version', () => {
  it.each([
    ['1', 1],
    ['2147483647', 2147483647],
    ['01', 1],
    ['0000000000002147483647', 2147483647],
  ])('accepts %j', (raw, expected) => {
    expect(parseExpectedVersion(raw)).toBe(expected);
  });

  it.each([
    '0',
    '000',
    '-1',
    '1.5',
    'abc',
    ' 1',
    '1e3',
    '',
    '2147483648',
    '1\n',
  ])('rejects %j', (raw) => {
    expect(() => parseExpectedVersion(raw)).toThrow(
      expect.objectContaining({
        statusCode: 400,
        code: 'INVALID_COVER_UPLOAD',
      }),
    );
  });
});

describe('cover processing', () => {
  function picture(width: number, height: number) {
    return sharp({
      create: { width, height, channels: 3, background: '#3366cc' },
    });
  }

  it('crops to a 1600x900 WebP and strips location metadata', async () => {
    const original = await picture(1200, 1200)
      .jpeg()
      .withExif({
        IFD0: { Copyright: 'Test camera' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '28/1 36/1 0/1' },
      })
      .toBuffer();
    expect((await sharp(original).metadata()).exif).toBeDefined();

    const cover = await processCommunityCover(original);
    const metadata = await sharp(cover.body).metadata();

    expect(cover).toMatchObject({
      contentType: 'image/webp',
      extension: 'webp',
    });
    expect(metadata).toMatchObject({
      format: 'webp',
      width: 1600,
      height: 900,
    });
    expect(metadata.exif).toBeUndefined();
  });

  it('rejects files that are not a decodable JPEG, PNG or WebP', async () => {
    const jpeg = await picture(400, 300).jpeg().toBuffer();
    for (const body of [
      Buffer.from('definitely not an image'),
      jpeg.subarray(0, Math.floor(jpeg.length / 2)),
      await picture(40, 30).gif().toBuffer(),
    ]) {
      await expect(processCommunityCover(body)).rejects.toMatchObject({
        statusCode: 415,
        code: 'UNSUPPORTED_IMAGE',
      });
    }
  });
});

describe('cover URLs', () => {
  const record = {
    id: randomUUID(),
    slug: 'manali',
    name: 'Manali',
    region: null,
    countryCode: 'IN',
    description: null,
    rules: null,
    coverImageStorageKey: 'community-covers/a/b.webp',
    version: 1,
    owner: null,
    followerCount: 0,
    upcomingTripCount: 0,
    postCount: 0,
  };

  it('gives null without a public base URL and never exposes the key', () => {
    settings.publicBaseUrl = undefined;
    expect(presentCommunity(record).coverImageUrl).toBeNull();
    const admin = presentAdminCommunity(record);
    expect(admin.coverImageUrl).toBeNull();
    expect(admin).not.toHaveProperty('coverImageStorageKey');
  });

  it('gives the public URL when one is configured', () => {
    settings.publicBaseUrl = 'https://media.example.test';
    try {
      expect(presentCommunity(record).coverImageUrl).toBe(
        'https://media.example.test/community-covers/a/b.webp',
      );
      expect(presentAdminCommunity(record).coverImageUrl).toBe(
        'https://media.example.test/community-covers/a/b.webp',
      );
    } finally {
      settings.publicBaseUrl = undefined;
    }
  });
});
