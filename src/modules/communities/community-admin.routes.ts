import { randomUUID } from 'node:crypto';

import type { FastifyInstance, FastifyRequest } from 'fastify';

import { AppError } from '../../errors/app-error.js';
import {
  deleteObjectQuietly,
  publicObjectUrl,
  requireStorage,
  type ObjectStorage,
} from '../../storage/object-storage.js';
import {
  processCommunityCover,
  readFieldsAndFile,
} from '../../storage/uploads.js';
import { authenticateRequest } from '../auth/auth.service.js';
import type { AuthRouteDependencies } from '../auth/auth.types.js';
import {
  requireAdmin,
  requireStaff,
} from '../moderation/moderation.repository.js';
import {
  changeCommunityStatus,
  createAdminCommunity,
  findAdminCommunity,
  listAdminCommunities,
  listCommunityAdminActions,
  mergeAdminCommunities,
  recordCoverObjectDeletion,
  removeCommunityCoverImage,
  setCommunityCoverImage,
  updateAdminCommunity,
  type CoverImageHooks,
} from './community-admin.repository.js';
import {
  cleanAdminReason,
  cleanCreateMetadata,
  cleanMetadataPatch,
  cleanSlug,
  parseExpectedVersion,
  type CommunityMetadataBody,
  type CreateCommunityBody,
} from './community-admin.service.js';
import { adminApiTags } from '../../docs/api-tags.js';

export interface CommunityAdminRouteOptions {
  // Test-only seams for forcing failures around the cover image writes.
  recordCoverObjectDeletion?: typeof recordCoverObjectDeletion;
  coverHooks?: CoverImageHooks;
}

const maximumCoverBytes = 10 * 1024 * 1024;
// 1000 UTF-16 units of reason never need more than 4000 bytes of UTF-8.
const maximumCoverFieldBytes = 4000;

interface PageQuery {
  page?: number;
  pageSize?: number;
}

interface CommunityListQuery extends PageQuery {
  search?: string;
  status?: 'ACTIVE' | 'ARCHIVED';
}

interface ActionListQuery extends PageQuery {
  communityId?: string;
}

interface CommunityParams {
  communityId: string;
}

interface ChangeBody {
  expectedVersion: number;
  reason: string;
}

interface UpdateBody extends CommunityMetadataBody, ChangeBody {}

interface MergeBody extends ChangeBody {
  targetCommunityId: string;
  expectedTargetVersion: number;
}

const pageProperties = {
  page: { type: 'integer', minimum: 1, default: 1 },
  pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
} as const;

const metadataProperties = {
  name: { type: 'string', minLength: 2, maxLength: 120 },
  region: {
    anyOf: [{ type: 'string', minLength: 2, maxLength: 120 }, { type: 'null' }],
  },
  countryCode: { type: 'string', pattern: '^[A-Za-z]{2}$' },
  description: {
    anyOf: [{ type: 'string', maxLength: 2000 }, { type: 'null' }],
  },
} as const;

const changeProperties = {
  expectedVersion: { type: 'integer', minimum: 1 },
  reason: { type: 'string', minLength: 10, maxLength: 1000 },
} as const;

const communityParams = {
  type: 'object',
  required: ['communityId'],
  properties: { communityId: { type: 'string', format: 'uuid' } },
} as const;

const adminCommunitySchema = {
  type: 'object',
  required: [
    'id',
    'slug',
    'name',
    'region',
    'countryCode',
    'description',
    'status',
    'version',
    'mergedIntoId',
    'coverImageUrl',
    'memberCreated',
    'ownerId',
    'createdAt',
    'updatedAt',
    '_count',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    slug: { type: 'string' },
    name: { type: 'string' },
    region: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    countryCode: { type: 'string' },
    description: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    status: { type: 'string', enum: ['ACTIVE', 'ARCHIVED'] },
    version: { type: 'integer' },
    mergedIntoId: {
      anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }],
    },
    coverImageUrl: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    memberCreated: {
      type: 'boolean',
      description: 'Made by a member; it can be archived while it has content.',
    },
    ownerId: {
      anyOf: [{ type: 'string', format: 'uuid' }, { type: 'null' }],
    },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
    _count: {
      type: 'object',
      required: ['trips', 'posts', 'followers', 'mergedFrom'],
      properties: {
        trips: { type: 'integer' },
        posts: { type: 'integer' },
        followers: { type: 'integer' },
        mergedFrom: { type: 'integer' },
      },
    },
  },
} as const;

const oneCommunityResponse = {
  type: 'object',
  required: ['data'],
  properties: { data: adminCommunitySchema },
} as const;

// The storage key is internal; clients get the public URL.
export function presentAdminCommunity<
  T extends { coverImageStorageKey: string | null },
>(community: T) {
  const { coverImageStorageKey, ...rest } = community;
  return { ...rest, coverImageUrl: publicObjectUrl(coverImageStorageKey) };
}

async function adminIdentity(
  request: FastifyRequest,
  auth: AuthRouteDependencies,
): Promise<string> {
  // Staff actions always check that Firebase still has the account enabled.
  const user = await authenticateRequest(request, auth, { fresh: true });
  requireAdmin(await requireStaff(user.id));
  return user.id;
}

function pagination(page: number, pageSize: number, totalItems: number) {
  return {
    page,
    pageSize,
    totalItems,
    totalPages: Math.ceil(totalItems / pageSize),
  };
}

export async function registerCommunityAdminRoutes(
  app: FastifyInstance,
  auth: AuthRouteDependencies,
  storage: ObjectStorage | null,
  options: CommunityAdminRouteOptions = {},
): Promise<void> {
  const recordDeletion =
    options.recordCoverObjectDeletion ?? recordCoverObjectDeletion;

  app.get<{ Querystring: CommunityListQuery }>(
    '/admin/communities',
    {
      schema: {
        tags: [adminApiTags.communities],
        summary: 'List active and archived destination communities',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ...pageProperties,
            search: { type: 'string', minLength: 1, maxLength: 120 },
            status: { type: 'string', enum: ['ACTIVE', 'ARCHIVED'] },
          },
        },
        response: {
          200: {
            type: 'object',
            required: ['data', 'pagination'],
            properties: {
              data: { type: 'array', items: adminCommunitySchema },
              pagination: {
                type: 'object',
                required: ['page', 'pageSize', 'totalItems', 'totalPages'],
                properties: {
                  page: { type: 'integer' },
                  pageSize: { type: 'integer' },
                  totalItems: { type: 'integer' },
                  totalPages: { type: 'integer' },
                },
              },
            },
          },
        },
      },
    },
    async (request) => {
      await adminIdentity(request, auth);
      const { page = 1, pageSize = 20, status, search } = request.query;
      const result = await listAdminCommunities(
        status,
        search?.trim() || undefined,
        page,
        pageSize,
      );
      return {
        data: result.communities.map(presentAdminCommunity),
        pagination: pagination(page, pageSize, result.totalItems),
      };
    },
  );

  app.get<{ Params: CommunityParams }>(
    '/admin/communities/:communityId',
    {
      schema: {
        tags: [adminApiTags.communities],
        summary: 'Inspect one destination community',
        security: [{ bearerAuth: [] }],
        params: communityParams,
        response: { 200: oneCommunityResponse },
      },
    },
    async (request) => {
      await adminIdentity(request, auth);
      return {
        data: presentAdminCommunity(
          await findAdminCommunity(request.params.communityId),
        ),
      };
    },
  );

  app.post<{ Body: CreateCommunityBody }>(
    '/admin/communities',
    {
      schema: {
        tags: [adminApiTags.communities],
        summary: 'Create an active destination community',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['slug', 'name'],
          properties: {
            slug: { type: 'string', minLength: 1, maxLength: 120 },
            ...metadataProperties,
          },
        },
        response: { 201: oneCommunityResponse },
      },
    },
    async (request, reply) => {
      const actorId = await adminIdentity(request, auth);
      const community = await createAdminCommunity(
        actorId,
        cleanSlug(request.body.slug),
        cleanCreateMetadata(request.body),
      );
      return reply.code(201).send({ data: presentAdminCommunity(community) });
    },
  );

  app.patch<{ Params: CommunityParams; Body: UpdateBody }>(
    '/admin/communities/:communityId',
    {
      schema: {
        tags: [adminApiTags.communities],
        summary: 'Update destination metadata (slug remains stable)',
        security: [{ bearerAuth: [] }],
        params: communityParams,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['expectedVersion', 'reason'],
          properties: { ...metadataProperties, ...changeProperties },
        },
        response: { 200: oneCommunityResponse },
      },
    },
    async (request) => {
      const actorId = await adminIdentity(request, auth);
      return {
        data: presentAdminCommunity(
          await updateAdminCommunity(
            actorId,
            request.params.communityId,
            request.body.expectedVersion,
            cleanMetadataPatch(request.body),
            cleanAdminReason(request.body.reason),
          ),
        ),
      };
    },
  );

  for (const [path, status] of [
    ['archive', 'ARCHIVED'],
    ['reactivate', 'ACTIVE'],
  ] as const) {
    app.post<{ Params: CommunityParams; Body: ChangeBody }>(
      `/admin/communities/:communityId/${path}`,
      {
        schema: {
          tags: [adminApiTags.communities],
          summary: `${path === 'archive' ? 'Archive an empty or member-made' : 'Reactivate an archived'} community`,
          security: [{ bearerAuth: [] }],
          params: communityParams,
          body: {
            type: 'object',
            additionalProperties: false,
            required: ['expectedVersion', 'reason'],
            properties: changeProperties,
          },
          response: { 200: oneCommunityResponse },
        },
      },
      async (request) => {
        const actorId = await adminIdentity(request, auth);
        return {
          data: presentAdminCommunity(
            await changeCommunityStatus(
              actorId,
              request.params.communityId,
              request.body.expectedVersion,
              status,
              cleanAdminReason(request.body.reason),
            ),
          ),
        };
      },
    );
  }

  app.post<{ Params: CommunityParams; Body: MergeBody }>(
    '/admin/communities/:communityId/merge',
    {
      schema: {
        tags: [adminApiTags.communities],
        summary:
          'Merge a duplicate destination into an active canonical community',
        security: [{ bearerAuth: [] }],
        params: communityParams,
        body: {
          type: 'object',
          additionalProperties: false,
          required: [
            'targetCommunityId',
            'expectedVersion',
            'expectedTargetVersion',
            'reason',
          ],
          properties: {
            ...changeProperties,
            targetCommunityId: { type: 'string', format: 'uuid' },
            expectedTargetVersion: { type: 'integer', minimum: 1 },
          },
        },
        response: { 200: oneCommunityResponse },
      },
    },
    async (request) => {
      const actorId = await adminIdentity(request, auth);
      return {
        data: presentAdminCommunity(
          await mergeAdminCommunities(
            actorId,
            request.params.communityId,
            request.body.targetCommunityId,
            request.body.expectedVersion,
            request.body.expectedTargetVersion,
            cleanAdminReason(request.body.reason),
          ),
        ),
      };
    },
  );

  app.put<{ Params: CommunityParams }>(
    '/admin/communities/:communityId/cover-image',
    {
      config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
      schema: {
        tags: [adminApiTags.communities],
        summary: 'Upload or replace a destination cover image',
        description:
          'Send multipart/form-data with the text fields "expectedVersion" and "reason" (in either order), then one file in the "image" field: JPEG, PNG, or WebP, up to 10 MB. The image is cropped to 1600x900, converted to WebP, and stripped of metadata. Upload only images you may publish without a credit line.',
        consumes: ['multipart/form-data'],
        security: [{ bearerAuth: [] }],
        params: communityParams,
        response: { 200: oneCommunityResponse },
      },
    },
    async (request) => {
      const actorId = await adminIdentity(request, auth);
      const store = requireStorage(storage);
      const upload = await readFieldsAndFile(request, {
        fieldNames: ['expectedVersion', 'reason'],
        fileField: 'image',
        maximumFileBytes: maximumCoverBytes,
        maximumFieldBytes: maximumCoverFieldBytes,
        invalid: () =>
          new AppError(
            400,
            'INVALID_COVER_UPLOAD',
            'Send the fields "expectedVersion" and "reason" once each, followed by one file in the "image" field.',
          ),
      });
      const expectedVersion = parseExpectedVersion(
        upload.fields.get('expectedVersion') ?? '',
      );
      const reason = cleanAdminReason(upload.fields.get('reason') ?? '');
      const cover = await processCommunityCover(upload.file);
      const { communityId } = request.params;
      const key = `community-covers/${communityId}/${randomUUID()}.${cover.extension}`;
      await store.putObject({
        bucket: 'public',
        key,
        body: cover.body,
        contentType: cover.contentType,
        // Every upload gets a new key, so the file never changes in place.
        cacheControl: 'public, max-age=31536000, immutable',
      });

      let change;
      try {
        change = await setCommunityCoverImage(
          actorId,
          communityId,
          expectedVersion,
          key,
          reason,
          options.coverHooks,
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
      return { data: presentAdminCommunity(change.community) };
    },
  );

  app.delete<{ Params: CommunityParams; Body: ChangeBody }>(
    '/admin/communities/:communityId/cover-image',
    {
      schema: {
        tags: [adminApiTags.communities],
        summary: 'Remove a destination cover image (any status)',
        security: [{ bearerAuth: [] }],
        params: communityParams,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['expectedVersion', 'reason'],
          properties: changeProperties,
        },
        response: { 200: oneCommunityResponse },
      },
    },
    async (request) => {
      const actorId = await adminIdentity(request, auth);
      // Checked first so a cover is never cleared without trying to delete it.
      const store = requireStorage(storage);
      const { communityId } = request.params;
      const change = await removeCommunityCoverImage(
        actorId,
        communityId,
        request.body.expectedVersion,
        cleanAdminReason(request.body.reason),
      );
      // The cover is already gone from every response; the object delete and
      // its audit outcome are best effort.
      const deleted = await deleteObjectQuietly(
        store,
        'public',
        change.previousKey,
        request.log,
      );
      try {
        await recordDeletion(change.actionId, deleted);
      } catch (error) {
        request.log.warn(
          { err: error, communityId, actionId: change.actionId },
          'Could not record cover object deletion',
        );
      }
      return { data: presentAdminCommunity(change.community) };
    },
  );

  app.get<{ Querystring: ActionListQuery }>(
    '/admin/community-actions',
    {
      schema: {
        tags: [adminApiTags.communities],
        summary: 'Read the destination administration audit trail',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ...pageProperties,
            communityId: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
    async (request) => {
      await adminIdentity(request, auth);
      const { page = 1, pageSize = 20, communityId } = request.query;
      const result = await listCommunityAdminActions(
        communityId,
        page,
        pageSize,
      );
      return {
        data: result.actions,
        pagination: pagination(page, pageSize, result.totalItems),
      };
    },
  );
}
