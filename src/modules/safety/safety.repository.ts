import { database } from '../../database/client.js';
import { AppError } from '../../errors/app-error.js';
import type {
  Prisma,
  ReportTargetType,
} from '../../generated/prisma/client.js';
import {
  blockInclude,
  type CreateReportInput,
  type SafetyRepository,
} from './safety.types.js';

function reportTargetWhere(
  targetType: ReportTargetType,
  targetId: string,
): Prisma.ReportWhereInput {
  switch (targetType) {
    case 'USER':
    case 'PROFILE_PHOTO':
      return { reportedUserId: targetId };
    case 'TRIP':
      return { reportedTripId: targetId };
    case 'CONNECTION_REQUEST':
      return { reportedConnectionRequestId: targetId };
    case 'MESSAGE':
      return { reportedMessageId: targetId };
    case 'COMMUNITY_POST':
      return { reportedCommunityPostId: targetId };
    case 'COMMUNITY_COMMENT':
      return { reportedCommunityCommentId: targetId };
  }
}

function reportTargetData(
  input: CreateReportInput,
): Prisma.ReportUncheckedCreateInput {
  return {
    reporterId: input.reporterId,
    targetType: input.targetType,
    reason: input.reason,
    details: input.details,
    ...((input.targetType === 'USER' ||
      input.targetType === 'PROFILE_PHOTO') && {
      reportedUserId: input.targetId,
    }),
    ...(input.targetType === 'TRIP' && { reportedTripId: input.targetId }),
    ...(input.targetType === 'CONNECTION_REQUEST' && {
      reportedConnectionRequestId: input.targetId,
    }),
    ...(input.targetType === 'MESSAGE' && {
      reportedMessageId: input.targetId,
    }),
    ...(input.targetType === 'COMMUNITY_POST' && {
      reportedCommunityPostId: input.targetId,
    }),
    ...(input.targetType === 'COMMUNITY_COMMENT' && {
      reportedCommunityCommentId: input.targetId,
    }),
  };
}

function targetNotFound(): AppError {
  return new AppError(
    404,
    'REPORT_TARGET_NOT_FOUND',
    'Report target not found.',
  );
}

export const prismaSafetyRepository: SafetyRepository = {
  async findActiveUser(userId) {
    return (
      (await database.user.count({
        where: { id: userId, status: 'ACTIVE', deletedAt: null },
      })) === 1
    );
  },

  blockUser(blockerId, blockedId, now) {
    return database.$transaction(async (transaction) => {
      // As for follows: insert-or-ignore instead of a read-first upsert, so a
      // repeated block returns the first one instead of a unique-key error.
      await transaction.userBlock.createMany({
        data: { blockerId, blockedId, createdAt: now },
        skipDuplicates: true,
      });
      const block = await transaction.userBlock.findUniqueOrThrow({
        where: { blockerId_blockedId: { blockerId, blockedId } },
        include: blockInclude,
      });
      await transaction.connectionRequest.updateMany({
        where: {
          status: 'PENDING',
          OR: [
            { requesterId: blockerId, recipientId: blockedId },
            { requesterId: blockedId, recipientId: blockerId },
          ],
        },
        data: {
          status: 'BLOCKED',
          decidedById: blockerId,
          decidedAt: now,
        },
      });
      return block;
    });
  },

  async unblockUser(blockerId, blockedId) {
    await database.userBlock.deleteMany({ where: { blockerId, blockedId } });
  },

  async listBlocks(blockerId, query) {
    const where = { blockerId };
    const [blocks, totalItems] = await database.$transaction([
      database.userBlock.findMany({
        where,
        include: blockInclude,
        orderBy: [{ createdAt: 'desc' }, { blockedId: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      database.userBlock.count({ where }),
    ]);
    return { blocks, totalItems };
  },

  async canReportTarget(reporterId, targetType, targetId) {
    switch (targetType) {
      case 'PROFILE_PHOTO':
        return (
          (await database.user.count({
            where: {
              id: targetId,
              status: 'ACTIVE',
              deletedAt: null,
              profile: { profilePhotoStorageKey: { not: null } },
            },
          })) === 1
        );
      case 'USER':
        return (
          (await database.user.count({
            where: {
              id: targetId,
              status: 'ACTIVE',
              deletedAt: null,
            },
          })) === 1
        );
      case 'TRIP':
        return (
          (await database.trip.count({
            where: {
              id: targetId,
              ownerId: { not: reporterId },
              OR: [
                { status: { in: ['PUBLISHED', 'FULL'] } },
                {
                  memberships: {
                    some: { userId: reporterId, status: 'ACTIVE' },
                  },
                },
              ],
            },
          })) === 1
        );
      case 'CONNECTION_REQUEST':
        return (
          (await database.connectionRequest.count({
            where: {
              id: targetId,
              OR: [{ requesterId: reporterId }, { recipientId: reporterId }],
            },
          })) === 1
        );
      case 'MESSAGE':
        return (
          (await database.message.count({
            where: {
              id: targetId,
              senderId: { not: reporterId },
              conversation: {
                trip: { memberships: { some: { userId: reporterId } } },
              },
            },
          })) === 1
        );
      case 'COMMUNITY_POST':
        return (
          (await database.communityPost.count({
            where: {
              id: targetId,
              authorId: { not: reporterId },
              status: 'PUBLISHED',
              removedAt: null,
              community: { status: 'ACTIVE' },
            },
          })) === 1
        );
      case 'COMMUNITY_COMMENT':
        return (
          (await database.communityComment.count({
            where: {
              id: targetId,
              authorId: { not: reporterId },
              status: { in: ['ACTIVE', 'EDITED'] },
              removedAt: null,
              post: {
                status: 'PUBLISHED',
                removedAt: null,
                community: { status: 'ACTIVE' },
              },
            },
          })) === 1
        );
    }
  },

  findOpenReport(reporterId, targetType, targetId) {
    return database.report.findFirst({
      where: {
        reporterId,
        targetType,
        status: { in: ['SUBMITTED', 'UNDER_REVIEW'] },
        ...reportTargetWhere(targetType, targetId),
      },
    });
  },

  countRecentReports(reporterId, since) {
    return database.report.count({
      where: { reporterId, createdAt: { gte: since } },
    });
  },

  createReport(input) {
    if (input.targetType === 'COMMUNITY_POST') {
      // Locked, so it cannot be removed and lose its photos before the report
      // that keeps them is saved.
      return database.$transaction(async (transaction) => {
        const posts = await transaction.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM community_posts
          WHERE id = ${input.targetId}::uuid AND status = 'PUBLISHED'
          FOR SHARE
        `;
        if (posts.length !== 1) throw targetNotFound();
        return transaction.report.create({ data: reportTargetData(input) });
      });
    }
    if (input.targetType !== 'PROFILE_PHOTO') {
      return database.report.create({ data: reportTargetData(input) });
    }
    // Records which photo was reported, since the user may replace it.
    return database.$transaction(async (transaction) => {
      const profile = await transaction.userProfile.findUnique({
        where: { userId: input.targetId },
        select: { profilePhotoStorageKey: true },
      });
      if (!profile?.profilePhotoStorageKey) {
        throw targetNotFound();
      }
      return transaction.report.create({
        data: {
          ...reportTargetData(input),
          reportedPhotoKey: profile.profilePhotoStorageKey,
        },
      });
    });
  },

  async listReports(reporterId, query) {
    const where = {
      reporterId,
      ...(query.status && { status: query.status }),
    };
    const [reports, totalItems] = await database.$transaction([
      database.report.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      database.report.count({ where }),
    ]);
    return { reports, totalItems };
  },
};
