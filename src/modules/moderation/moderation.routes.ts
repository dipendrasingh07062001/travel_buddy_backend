import type { FastifyInstance, FastifyRequest } from 'fastify';

import { AppError } from '../../errors/app-error.js';
import type {
  ReportStatus,
  ReportTargetType,
} from '../../generated/prisma/client.js';
import {
  deleteObjectQuietly,
  requireStorage,
  type ObjectStorage,
} from '../../storage/object-storage.js';
import { authenticateRequest } from '../auth/auth.service.js';
import type { AuthRouteDependencies } from '../auth/auth.types.js';
import {
  findStaffReportDetail,
  listModerationActions,
  listStaffReports,
  profilePhotoRemovalTarget,
  removeProfilePhotoDirect,
  requireAdmin,
  requireStaff,
  resolveReport,
  restoreAccount,
  startReportReview,
  suspendAccountDirect,
} from './moderation.repository.js';
import { preservePhotoEvidence } from './photo-evidence.js';
import {
  maximumRestrictionDays,
  restrictedFeatures,
  type RestrictionInput,
} from './restriction.repository.js';
import { adminApiTags } from '../../docs/api-tags.js';

interface PageQuery {
  page?: number;
  pageSize?: number;
}

interface ReportQuery extends PageQuery {
  status?: ReportStatus;
  userId?: string;
}

interface ActionQuery extends PageQuery {
  targetType?: ReportTargetType;
  targetId?: string;
}

const reportTargetTypes = [
  'USER',
  'TRIP',
  'CONNECTION_REQUEST',
  'MESSAGE',
  'COMMUNITY_POST',
  'COMMUNITY_COMMENT',
  'PROFILE_PHOTO',
] as const satisfies readonly ReportTargetType[];

interface ReportParams {
  reportId: string;
}

interface UserParams {
  userId: string;
}

interface ReasonBody {
  reason: string;
}

interface ResolveBody extends ReasonBody {
  resolution:
    'DISMISS' | 'SUSPEND_USER' | 'REMOVE_CONTENT' | 'RESTRICT_FEATURE';
  restriction?: RestrictionInput;
}

const pageSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    page: { type: 'integer', minimum: 1, default: 1 },
    pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
  },
} as const;

export const reasonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['reason'],
  properties: { reason: { type: 'string', minLength: 10, maxLength: 1000 } },
} as const;

export const restrictionInputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['feature'],
  properties: {
    feature: { type: 'string', enum: restrictedFeatures },
    durationDays: {
      type: 'integer',
      minimum: 1,
      maximum: maximumRestrictionDays,
      description: 'Omit to restrict until a moderator lifts it.',
    },
  },
} as const;

const reportParams = {
  type: 'object',
  required: ['reportId'],
  properties: { reportId: { type: 'string', format: 'uuid' } },
} as const;

export const userParams = {
  type: 'object',
  required: ['userId'],
  properties: { userId: { type: 'string', format: 'uuid' } },
} as const;

export async function staffIdentity(
  request: FastifyRequest,
  auth: AuthRouteDependencies,
) {
  // Staff actions always check that Firebase still has the account enabled.
  const user = await authenticateRequest(request, auth, { fresh: true });
  const role = await requireStaff(user.id);
  return { userId: user.id, role };
}

export function pagination(page: number, pageSize: number, totalItems: number) {
  return {
    page,
    pageSize,
    totalItems,
    totalPages: Math.ceil(totalItems / pageSize),
  };
}

export function cleanReason(reason: string): string {
  const value = reason.trim();
  if (value.length < 10) {
    throw new AppError(
      400,
      'INVALID_MODERATION_REASON',
      'A moderation reason must contain at least 10 non-space characters.',
    );
  }
  return value;
}

export async function registerModerationRoutes(
  app: FastifyInstance,
  auth: AuthRouteDependencies,
  storage: ObjectStorage | null = null,
) {
  app.get<{ Querystring: ReportQuery }>(
    '/admin/reports',
    {
      schema: {
        tags: [adminApiTags.moderation],
        summary: 'List reports for authorized staff',
        security: [{ bearerAuth: [] }],
        querystring: {
          ...pageSchema,
          properties: {
            ...pageSchema.properties,
            status: {
              type: 'string',
              enum: ['SUBMITTED', 'UNDER_REVIEW', 'ACTIONED', 'DISMISSED'],
            },
            // Only USER and PROFILE_PHOTO reports, which name the account.
            userId: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
    async (request) => {
      await staffIdentity(request, auth);
      const { page = 1, pageSize = 20, status, userId } = request.query;
      const result = await listStaffReports(status, userId, page, pageSize);
      return {
        data: result.reports,
        pagination: pagination(page, pageSize, result.totalItems),
      };
    },
  );

  app.get<{ Params: ReportParams }>(
    '/admin/reports/:reportId',
    {
      schema: {
        tags: [adminApiTags.moderation],
        summary: 'Inspect a report and its target',
        security: [{ bearerAuth: [] }],
        params: reportParams,
      },
    },
    async (request) => {
      const { userId } = await staffIdentity(request, auth);
      return {
        data: await findStaffReportDetail(
          request.params.reportId,
          userId,
          storage,
        ),
      };
    },
  );

  app.post<{ Params: ReportParams }>(
    '/admin/reports/:reportId/start-review',
    {
      schema: {
        tags: [adminApiTags.moderation],
        summary: 'Claim a submitted report for review',
        security: [{ bearerAuth: [] }],
        params: reportParams,
      },
    },
    async (request) => {
      const { userId } = await staffIdentity(request, auth);
      return { data: await startReportReview(request.params.reportId, userId) };
    },
  );

  app.post<{ Params: ReportParams; Body: ResolveBody }>(
    '/admin/reports/:reportId/resolve',
    {
      schema: {
        tags: [adminApiTags.moderation],
        summary: 'Resolve a report with an audited decision',
        security: [{ bearerAuth: [] }],
        params: reportParams,
        body: {
          ...reasonSchema,
          required: ['resolution', 'reason'],
          properties: {
            ...reasonSchema.properties,
            resolution: {
              type: 'string',
              enum: [
                'DISMISS',
                'SUSPEND_USER',
                'REMOVE_CONTENT',
                'RESTRICT_FEATURE',
              ],
            },
            restriction: {
              ...restrictionInputSchema,
              description: 'Required with RESTRICT_FEATURE, and only then.',
            },
          },
        },
      },
    },
    async (request) => {
      const { userId, role } = await staffIdentity(request, auth);
      const { report, removedPhotoKey } = await resolveReport(
        request.params.reportId,
        userId,
        role,
        request.body.resolution,
        cleanReason(request.body.reason),
        request.body.restriction,
      );
      if (removedPhotoKey && storage) {
        await deleteObjectQuietly(
          storage,
          'public',
          removedPhotoKey,
          request.log,
        );
      }
      return { data: report };
    },
  );

  app.post<{ Params: UserParams; Body: ReasonBody }>(
    '/admin/users/:userId/remove-profile-photo',
    {
      schema: {
        tags: [adminApiTags.moderation],
        summary: 'Remove an inappropriate profile photo with an audit reason',
        description:
          'Removes the photo without a report. A private copy is kept as evidence in the moderation audit trail, and the user is notified.',
        security: [{ bearerAuth: [] }],
        params: userParams,
        body: reasonSchema,
      },
    },
    async (request) => {
      const { userId, role } = await staffIdentity(request, auth);
      const store = requireStorage(storage);
      const reason = cleanReason(request.body.reason);
      const targetUserId = request.params.userId;
      const photoKey = await profilePhotoRemovalTarget(
        targetUserId,
        userId,
        role,
      );
      const evidenceKey = await preservePhotoEvidence(
        store,
        photoKey,
        request.log,
      );
      let result;
      try {
        result = await removeProfilePhotoDirect({
          userId: targetUserId,
          actorId: userId,
          photoKey,
          evidenceKey,
          reason,
        });
      } catch (error) {
        if (evidenceKey) {
          await deleteObjectQuietly(store, 'private', evidenceKey, request.log);
        }
        throw error;
      }
      await deleteObjectQuietly(store, 'public', photoKey, request.log);
      return { data: result };
    },
  );

  app.post<{ Params: UserParams; Body: ReasonBody }>(
    '/admin/users/:userId/suspend',
    {
      schema: {
        tags: [adminApiTags.moderation],
        summary: 'Suspend an active account with an audit reason',
        security: [{ bearerAuth: [] }],
        params: userParams,
        body: reasonSchema,
      },
    },
    async (request) => {
      const { userId, role } = await staffIdentity(request, auth);
      return {
        data: await suspendAccountDirect(
          request.params.userId,
          userId,
          role,
          cleanReason(request.body.reason),
        ),
      };
    },
  );

  app.post<{ Params: UserParams; Body: ReasonBody }>(
    '/admin/users/:userId/restore',
    {
      schema: {
        tags: [adminApiTags.moderation],
        summary: 'Restore a suspended account (administrators only)',
        security: [{ bearerAuth: [] }],
        params: userParams,
        body: reasonSchema,
      },
    },
    async (request) => {
      const { userId, role } = await staffIdentity(request, auth);
      requireAdmin(role);
      return {
        data: await restoreAccount(
          request.params.userId,
          userId,
          cleanReason(request.body.reason),
        ),
      };
    },
  );

  app.get<{ Querystring: ActionQuery }>(
    '/admin/moderation-actions',
    {
      schema: {
        tags: [adminApiTags.moderation],
        summary: 'Read the moderation audit trail (administrators only)',
        description:
          'targetType and targetId filter to one target and must be sent together.',
        security: [{ bearerAuth: [] }],
        querystring: {
          ...pageSchema,
          properties: {
            ...pageSchema.properties,
            targetType: { type: 'string', enum: reportTargetTypes },
            targetId: { type: 'string', format: 'uuid' },
          },
          // Together they match the (target_type, target_id) index.
          dependencies: {
            targetType: ['targetId'],
            targetId: ['targetType'],
          },
        },
      },
    },
    async (request) => {
      const { role } = await staffIdentity(request, auth);
      requireAdmin(role);
      const { page = 1, pageSize = 20, targetType, targetId } = request.query;
      const result = await listModerationActions(
        page,
        pageSize,
        targetType && targetId ? { targetType, targetId } : undefined,
      );
      return {
        data: result.actions,
        pagination: pagination(page, pageSize, result.totalItems),
      };
    },
  );
}
