import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';

import { AppError } from '../../errors/app-error.js';
import {
  deleteObjectQuietly,
  requireStorage,
  type ObjectStorage,
} from '../../storage/object-storage.js';
import {
  processCommunityCover,
  processPostImage,
  readFieldsAndFile,
  readSingleUpload,
} from '../../storage/uploads.js';
import { authenticateRequest } from '../auth/auth.service.js';
import type { AuthRouteDependencies } from '../auth/auth.types.js';
import { setCommunityCoverImage } from './community-admin.repository.js';
import { parseExpectedVersion } from './community-admin.service.js';
import { requireCommunityProfile } from './community-content.service.js';
import { createPostImage } from './community-image.repository.js';
import { postImageSchema } from './community-post.schema.js';
import { presentCommunity, presentPostImage } from './community.presenter.js';
import { prismaCommunityRepository } from './community.repository.js';
import { communitySchema } from './community.routes.js';
import { requireActiveCommunity } from './community.service.js';
import {
  closeMemberCommunity,
  requireOwnedCommunity,
} from './member-community.repository.js';
import {
  changeCommunity,
  startCommunity,
  type MemberCommunityBody,
  type MemberCommunityChanges,
} from './member-community.service.js';

interface CommunityParams {
  communityId: string;
}

const maximumImageBytes = 10 * 1024 * 1024;
// Every upload gets a new key, so the file never changes in place.
const cacheForever = 'public, max-age=31536000, immutable';

const nullableText = (maxLength: number) =>
  ({ anyOf: [{ type: 'string', maxLength }, { type: 'null' }] }) as const;

const detailProperties = {
  name: { type: 'string', maxLength: 60 },
  description: { type: 'string', maxLength: 1000 },
  region: nullableText(120),
  rules: nullableText(2000),
} as const;

const communityParams = {
  type: 'object',
  required: ['communityId'],
  properties: { communityId: { type: 'string', format: 'uuid' } },
} as const;

const oneCommunity = {
  type: 'object',
  required: ['data'],
  properties: { data: communitySchema },
} as const;

async function communityResponse(slug: string) {
  return {
    data: presentCommunity(
      await requireActiveCommunity(slug, prismaCommunityRepository),
    ),
  };
}

/** Communities that members make and run themselves, and photos for posts. */
export async function registerMemberCommunityRoutes(
  app: FastifyInstance,
  auth: AuthRouteDependencies,
  storage: ObjectStorage | null,
): Promise<void> {
  app.post<{ Body: MemberCommunityBody }>(
    '/communities',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 day' } },
      schema: {
        tags: ['Communities'],
        summary: 'Create a community that you own',
        description:
          'It is public at once, and you join it automatically. One member can run up to 5.',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'description'],
          properties: detailProperties,
        },
        response: { 201: oneCommunity },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, auth);
      await app.policyGate.require(user.id, 'creating a community');
      const slug = await startCommunity(user, request.body);
      return reply.code(201).send(await communityResponse(slug));
    },
  );

  app.patch<{ Params: CommunityParams; Body: MemberCommunityChanges }>(
    '/communities/:communityId',
    {
      schema: {
        tags: ['Communities'],
        summary: 'Change a community that you own',
        security: [{ bearerAuth: [] }],
        params: communityParams,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['expectedVersion'],
          properties: {
            expectedVersion: { type: 'integer', minimum: 1 },
            ...detailProperties,
          },
        },
        response: { 200: oneCommunity },
      },
    },
    async (request) => {
      const user = await authenticateRequest(request, auth);
      await app.policyGate.require(user.id, 'changing a community');
      return communityResponse(
        await changeCommunity(
          user.id,
          request.params.communityId,
          request.body,
        ),
      );
    },
  );

  app.delete<{ Params: CommunityParams }>(
    '/communities/:communityId',
    {
      schema: {
        tags: ['Communities'],
        summary: 'Close a community that you own, while nobody else uses it',
        security: [{ bearerAuth: [] }],
        params: communityParams,
        response: { 204: { type: 'null' } },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, auth);
      await closeMemberCommunity(user.id, request.params.communityId);
      return reply.code(204).send();
    },
  );

  app.put<{ Params: CommunityParams }>(
    '/communities/:communityId/cover-image',
    {
      config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
      schema: {
        tags: ['Communities'],
        summary: 'Upload or replace the cover of a community that you own',
        description:
          'Send multipart/form-data with the text field "expectedVersion", then one file in the "image" field: JPEG, PNG, or WebP, up to 10 MB. The image is cropped to 1600x900, converted to WebP, and stripped of metadata.',
        consumes: ['multipart/form-data'],
        security: [{ bearerAuth: [] }],
        params: communityParams,
        response: { 200: oneCommunity },
      },
    },
    async (request) => {
      const user = await authenticateRequest(request, auth);
      await app.policyGate.require(user.id, 'changing a community');
      const store = requireStorage(storage);
      const { communityId } = request.params;
      await requireOwnedCommunity(user.id, communityId);
      const upload = await readFieldsAndFile(request, {
        fieldNames: ['expectedVersion'],
        fileField: 'image',
        maximumFileBytes: maximumImageBytes,
        maximumFieldBytes: 20,
        invalid: () =>
          new AppError(
            400,
            'INVALID_COVER_UPLOAD',
            'Send the field "expectedVersion" once, followed by one file in the "image" field.',
          ),
      });
      const expectedVersion = parseExpectedVersion(
        upload.fields.get('expectedVersion') ?? '',
      );
      const cover = await processCommunityCover(upload.file);
      const key = `community-covers/${communityId}/${randomUUID()}.${cover.extension}`;
      await store.putObject({
        bucket: 'public',
        key,
        body: cover.body,
        contentType: cover.contentType,
        cacheControl: cacheForever,
      });
      let change;
      try {
        change = await setCommunityCoverImage(
          user.id,
          communityId,
          expectedVersion,
          key,
          'The owner changed the cover image.',
        );
      } catch (error) {
        await deleteObjectQuietly(store, 'public', key, request.log);
        throw error;
      }
      if (change.previousKey) {
        await deleteObjectQuietly(
          store,
          'public',
          change.previousKey,
          request.log,
        );
      }
      return communityResponse(change.community.slug);
    },
  );

  app.post(
    '/community-images',
    {
      config: { rateLimit: { max: 60, timeWindow: '1 hour' } },
      schema: {
        tags: ['Communities'],
        summary: 'Upload a photo for a new community post',
        description:
          'Send multipart/form-data with one file in the "image" field: JPEG, PNG, or WebP, up to 10 MB. It is made smaller, converted to WebP, and stripped of metadata such as GPS location. Pass the id in "imageIds" when posting; a photo that is not used is deleted after a day.',
        consumes: ['multipart/form-data'],
        security: [{ bearerAuth: [] }],
        response: {
          201: {
            type: 'object',
            required: ['data'],
            properties: { data: postImageSchema },
          },
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, auth);
      await app.policyGate.require(user.id, 'posting in communities');
      requireCommunityProfile(user);
      const store = requireStorage(storage);
      const photo = await processPostImage(
        await readSingleUpload(request, 'image', maximumImageBytes),
      );
      const key = `community-posts/${randomUUID()}.${photo.extension}`;
      await store.putObject({
        bucket: 'public',
        key,
        body: photo.body,
        contentType: photo.contentType,
        cacheControl: cacheForever,
      });
      let image;
      try {
        image = await createPostImage(user.id, key, photo);
      } catch (error) {
        await deleteObjectQuietly(store, 'public', key, request.log);
        throw error;
      }
      return reply.code(201).send({ data: presentPostImage(image) });
    },
  );
}
