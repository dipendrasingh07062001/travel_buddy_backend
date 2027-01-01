import { database } from '../../database/client.js';
import { recordTripChange, tripHistorySelect } from '../trips/trip-history.js';
import { AppError } from '../../errors/app-error.js';
import type {
  ModerationAction,
  Prisma,
  Report,
  ReportStatus,
  ReportTargetType,
  StaffRole,
} from '../../generated/prisma/client.js';
import { publishRealtimeEvent } from '../../realtime/realtime-events.js';
import {
  publicObjectUrl,
  type ObjectStorage,
} from '../../storage/object-storage.js';
import { createNotifications } from '../notifications/notification.repository.js';
import {
  notifyAffectedUser,
  requireModeratableAccount,
  type ModerationNotice,
  type Transaction,
} from './moderation-shared.js';
import {
  applyRestriction,
  type RestrictionInput,
} from './restriction.repository.js';

type Resolution =
  'DISMISS' | 'SUSPEND_USER' | 'REMOVE_CONTENT' | 'RESTRICT_FEATURE';

// One notice per suspension or restore action, so a later suspension of the
// same account still gets its own notice.
function accountNotice(
  action: Pick<ModerationAction, 'id' | 'action' | 'targetId'>,
): ModerationNotice {
  const suspended = action.action === 'USER_SUSPENDED';
  return {
    type: suspended ? 'ACCOUNT_SUSPENDED' : 'ACCOUNT_RESTORED',
    recipientId: action.targetId,
    sourceId: action.id,
    eventKey: `moderation-action:${action.id}`,
  };
}

function targetId(report: Report): string {
  const id =
    report.reportedUserId ??
    report.reportedTripId ??
    report.reportedConnectionRequestId ??
    report.reportedMessageId ??
    report.reportedCommunityPostId ??
    report.reportedCommunityCommentId;
  if (!id)
    throw new AppError(
      409,
      'REPORT_TARGET_MISSING',
      'The report has no target.',
    );
  return id;
}

export async function requireStaff(userId: string): Promise<StaffRole> {
  const user = await database.user.findUnique({
    where: { id: userId },
    select: { status: true, staffRole: true },
  });
  if (user?.status !== 'ACTIVE' || user.staffRole === 'USER') {
    throw new AppError(403, 'STAFF_ONLY', 'Staff access is required.');
  }
  return user.staffRole;
}

export function requireAdmin(role: StaffRole): void {
  if (role !== 'ADMIN') {
    throw new AppError(403, 'ADMIN_ONLY', 'Administrator access is required.');
  }
}

export async function listStaffReports(
  status: ReportStatus | undefined,
  userId: string | undefined,
  page: number,
  pageSize: number,
) {
  // Only reports that already name the account on the row. Reports on its
  // content stay unlinked until a staff member inspects one (audited).
  const where: Prisma.ReportWhereInput = {
    ...(status && { status }),
    ...(userId && {
      reportedUserId: userId,
      targetType: { in: ['USER', 'PROFILE_PHOTO'] },
    }),
  };
  const [reports, totalItems] = await database.$transaction([
    database.report.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    database.report.count({ where }),
  ]);
  return { reports, totalItems };
}

export async function findStaffReport(id: string) {
  const report = await database.report.findUnique({ where: { id } });
  if (!report) throw new AppError(404, 'REPORT_NOT_FOUND', 'Report not found.');
  return report;
}

// Staff see the reported photo through a short-lived link to the private
// evidence copy, plus whether it is still the user's current photo.
const evidenceUrlSeconds = 15 * 60;

export async function findStaffReportDetail(
  id: string,
  actorId: string,
  storage: ObjectStorage | null,
) {
  const report = await findStaffReport(id);
  await database.moderationAction.create({
    data: {
      actorId,
      reportId: id,
      action: 'REPORT_INSPECTED',
      targetType: report.targetType,
      targetId: targetId(report),
      reason: 'Staff inspected reported content.',
    },
  });
  let target: object | null = null;
  switch (report.targetType) {
    case 'PROFILE_PHOTO': {
      const user = await database.user.findUnique({
        where: { id: report.reportedUserId! },
        select: {
          id: true,
          displayName: true,
          status: true,
          profile: { select: { profilePhotoStorageKey: true } },
        },
      });
      const currentKey = user?.profile?.profilePhotoStorageKey ?? null;
      target = user && {
        id: user.id,
        displayName: user.displayName,
        status: user.status,
        photo: {
          stillCurrent: currentKey === report.reportedPhotoKey,
          currentPhotoUrl: publicObjectUrl(currentKey),
          evidenceUrl:
            report.evidenceStorageKey && storage
              ? await storage.signedPrivateUrl(
                  report.evidenceStorageKey,
                  evidenceUrlSeconds,
                )
              : null,
        },
      };
      break;
    }
    case 'USER':
      target = await database.user.findUnique({
        where: { id: report.reportedUserId! },
        select: { id: true, displayName: true, status: true, createdAt: true },
      });
      break;
    case 'TRIP':
      target = await database.trip.findUnique({
        where: { id: report.reportedTripId! },
        select: {
          id: true,
          ownerId: true,
          status: true,
          // A trip may have no description; the destination can be the
          // reported text.
          communityId: true,
          destinationName: true,
          description: true,
          moderationRemovedAt: true,
          // Shows whether the owner confirmed it was not a commercial listing.
          publishConfirmedAt: true,
          publishConfirmationVersion: true,
        },
      });
      break;
    case 'CONNECTION_REQUEST':
      target = await database.connectionRequest.findUnique({
        where: { id: report.reportedConnectionRequestId! },
        select: {
          id: true,
          requesterId: true,
          recipientId: true,
          status: true,
          message: true,
        },
      });
      break;
    case 'MESSAGE':
      target = await database.message.findUnique({
        where: { id: report.reportedMessageId! },
        select: {
          id: true,
          senderId: true,
          status: true,
          body: true,
          deletedAt: true,
        },
      });
      break;
    case 'COMMUNITY_POST': {
      const post = await database.communityPost.findUnique({
        where: { id: report.reportedCommunityPostId! },
        select: {
          id: true,
          authorId: true,
          status: true,
          title: true,
          body: true,
          removedAt: true,
          images: {
            select: { storageKey: true },
            orderBy: { position: 'asc' },
          },
        },
      });
      target = post && {
        ...post,
        images: post.images.map((image) => publicObjectUrl(image.storageKey)),
      };
      break;
    }
    case 'COMMUNITY_COMMENT':
      target = await database.communityComment.findUnique({
        where: { id: report.reportedCommunityCommentId! },
        select: {
          id: true,
          authorId: true,
          status: true,
          body: true,
          removedAt: true,
        },
      });
      break;
  }
  return { report, target };
}

export async function startReportReview(reportId: string, actorId: string) {
  return database.$transaction(async (tx) => {
    const updated = await tx.report.updateMany({
      where: { id: reportId, status: 'SUBMITTED' },
      data: {
        status: 'UNDER_REVIEW',
        reviewerId: actorId,
        reviewedAt: new Date(),
      },
    });
    if (updated.count !== 1) {
      const exists = await tx.report.count({ where: { id: reportId } });
      throw new AppError(
        exists ? 409 : 404,
        exists ? 'REPORT_ALREADY_CLAIMED' : 'REPORT_NOT_FOUND',
        exists
          ? 'This report is already under review or resolved.'
          : 'Report not found.',
      );
    }
    const report = await tx.report.findUniqueOrThrow({
      where: { id: reportId },
    });
    await tx.moderationAction.create({
      data: {
        actorId,
        reportId,
        action: 'REPORT_CLAIMED',
        targetType: report.targetType,
        targetId: targetId(report),
        reason: 'Staff review started.',
      },
    });
    return report;
  });
}

async function reportedAccountId(
  tx: Transaction,
  report: Report,
): Promise<string> {
  switch (report.targetType) {
    case 'USER':
    case 'PROFILE_PHOTO':
      return report.reportedUserId!;
    case 'TRIP': {
      const trip = await tx.trip.findUnique({
        where: { id: report.reportedTripId! },
        select: { ownerId: true },
      });
      if (trip) return trip.ownerId;
      break;
    }
    case 'MESSAGE': {
      const message = await tx.message.findUnique({
        where: { id: report.reportedMessageId! },
        select: { senderId: true },
      });
      if (message) return message.senderId;
      break;
    }
    case 'COMMUNITY_POST': {
      const post = await tx.communityPost.findUnique({
        where: { id: report.reportedCommunityPostId! },
        select: { authorId: true },
      });
      if (post) return post.authorId;
      break;
    }
    case 'COMMUNITY_COMMENT': {
      const comment = await tx.communityComment.findUnique({
        where: { id: report.reportedCommunityCommentId! },
        select: { authorId: true },
      });
      if (comment) return comment.authorId;
      break;
    }
    case 'CONNECTION_REQUEST': {
      const request = await tx.connectionRequest.findUnique({
        where: { id: report.reportedConnectionRequestId! },
        select: { requesterId: true, recipientId: true },
      });
      if (request) {
        return request.requesterId === report.reporterId
          ? request.recipientId
          : request.requesterId;
      }
      break;
    }
  }
  throw new AppError(
    409,
    'REPORT_TARGET_MISSING',
    'The reported account no longer exists.',
  );
}

async function suspendUser(
  tx: Transaction,
  userId: string,
  actorId: string,
  actorRole: StaffRole,
): Promise<void> {
  const target = await tx.user.findUnique({
    where: { id: userId },
    select: { status: true, staffRole: true, statusBeforeDeletion: true },
  });
  if (!target) throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
  requireModeratableAccount(userId, target.staffRole, actorId, actorRole);
  // An account waiting for deletion stays locked; if the user cancels the
  // deletion, it comes back suspended.
  if (
    target.status === 'PENDING_DELETION' &&
    target.statusBeforeDeletion === 'ACTIVE'
  ) {
    const changed = await tx.user.updateMany({
      where: {
        id: userId,
        status: 'PENDING_DELETION',
        statusBeforeDeletion: 'ACTIVE',
      },
      data: { statusBeforeDeletion: 'SUSPENDED' },
    });
    if (changed.count !== 1)
      throw new AppError(
        409,
        'USER_STATE_CHANGED',
        'The account changed during review.',
      );
    return;
  }
  if (target.status !== 'ACTIVE') {
    throw new AppError(
      409,
      'USER_NOT_ACTIVE',
      'Only active accounts can be suspended.',
    );
  }
  const changed = await tx.user.updateMany({
    where: {
      id: userId,
      status: 'ACTIVE',
      staffRole: {
        in: actorRole === 'ADMIN' ? ['USER', 'MODERATOR'] : ['USER'],
      },
    },
    data: { status: 'SUSPENDED' },
  });
  if (changed.count !== 1)
    throw new AppError(
      409,
      'USER_STATE_CHANGED',
      'The account changed during review.',
    );
}

async function removeContent(
  tx: Transaction,
  report: Report,
  actorId: string,
  now: Date,
): Promise<{ removedPhotoKey: string | null }> {
  let count = 0;
  let removedPhotoKey: string | null = null;
  // Profile photos send their own notice, which predates these.
  let notice: ModerationNotice | null = null;
  switch (report.targetType) {
    case 'PROFILE_PHOTO':
      // Only the reported photo is removed; a replacement the user has
      // uploaded since is not.
      count = await clearProfilePhoto(
        tx,
        report.reportedUserId!,
        report.reportedPhotoKey!,
        report.id,
        now,
      );
      if (count === 1) removedPhotoKey = report.reportedPhotoKey;
      break;
    case 'TRIP': {
      await tx.$queryRaw`SELECT id FROM trips WHERE id = ${report.reportedTripId!}::uuid FOR UPDATE`;
      const before = await tx.trip.findUnique({
        where: { id: report.reportedTripId! },
        select: { ...tripHistorySelect, ownerId: true },
      });
      count = (
        await tx.trip.updateMany({
          where: { id: report.reportedTripId!, moderationRemovedAt: null },
          data: { moderationRemovedAt: now, version: { increment: 1 } },
        })
      ).count;
      if (count === 1 && before) {
        await recordTripChange(
          tx,
          before,
          {
            ...before,
            moderationRemovedAt: now,
            version: before.version + 1,
          },
          'MODERATION_REMOVED',
          actorId,
          now,
        );
        notice = {
          type: 'TRIP_REMOVED',
          recipientId: before.ownerId,
          sourceId: before.id,
          eventKey: `trip:${before.id}:moderation-removed`,
          tripId: before.id,
        };
      }
      break;
    }
    case 'COMMUNITY_POST': {
      const post = await tx.communityPost.findUnique({
        where: { id: report.reportedCommunityPostId! },
        select: { id: true, authorId: true },
      });
      count = (
        await tx.communityPost.updateMany({
          where: { id: report.reportedCommunityPostId!, removedAt: null },
          data: { status: 'REMOVED', removedAt: now },
        })
      ).count;
      if (post) {
        notice = {
          type: 'COMMUNITY_POST_REMOVED',
          recipientId: post.authorId,
          sourceId: post.id,
          eventKey: `community-post:${post.id}:moderation-removed`,
        };
      }
      break;
    }
    case 'COMMUNITY_COMMENT': {
      const comment = await tx.communityComment.findUnique({
        where: { id: report.reportedCommunityCommentId! },
        select: { id: true, authorId: true },
      });
      count = (
        await tx.communityComment.updateMany({
          where: { id: report.reportedCommunityCommentId!, removedAt: null },
          data: { status: 'REMOVED', removedAt: now },
        })
      ).count;
      if (comment) {
        notice = {
          type: 'COMMUNITY_COMMENT_REMOVED',
          recipientId: comment.authorId,
          sourceId: comment.id,
          eventKey: `community-comment:${comment.id}:moderation-removed`,
        };
      }
      break;
    }
    case 'MESSAGE': {
      const message = await tx.message.findUnique({
        where: { id: report.reportedMessageId! },
        include: { conversation: { select: { tripId: true } } },
      });
      if (message && message.status !== 'DELETED') {
        count = (
          await tx.message.updateMany({
            where: { id: message.id, status: { not: 'DELETED' } },
            data: { status: 'DELETED', deletedAt: now },
          })
        ).count;
        if (count === 1) {
          await tx.messageRevision.create({
            data: {
              messageId: message.id,
              editorId: actorId,
              action: 'DELETE',
              previousBody: message.body,
              createdAt: now,
            },
          });
          await publishRealtimeEvent(tx, {
            type: 'message.deleted',
            messageId: message.id,
            tripId: message.conversation.tripId,
          });
          notice = {
            type: 'MESSAGE_REMOVED',
            recipientId: message.senderId,
            sourceId: message.id,
            eventKey: `message:${message.id}:moderation-removed`,
            tripId: message.conversation.tripId,
          };
        }
      }
      break;
    }
    default:
      throw new AppError(
        409,
        'CONTENT_ACTION_UNAVAILABLE',
        'This report does not target removable content.',
      );
  }
  if (count !== 1) {
    throw new AppError(
      409,
      'CONTENT_ALREADY_REMOVED',
      'The reported content is already removed or unavailable.',
    );
  }
  if (notice) await notifyAffectedUser(tx, notice, now);
  return { removedPhotoKey };
}

// Clears the photo only if it is still the given one, and tells the user.
async function clearProfilePhoto(
  tx: Transaction,
  userId: string,
  photoKey: string,
  sourceId: string,
  now: Date,
): Promise<number> {
  const cleared = await tx.userProfile.updateMany({
    where: { userId, profilePhotoStorageKey: photoKey },
    data: { profilePhotoStorageKey: null },
  });
  if (cleared.count === 1) {
    await createNotifications(tx, {
      recipientIds: [userId],
      type: 'PROFILE_PHOTO_REMOVED',
      eventKey: `profile-photo:${photoKey}:removed`,
      sourceId,
      createdAt: now,
    });
  }
  return cleared.count;
}

export async function resolveReport(
  reportId: string,
  actorId: string,
  actorRole: StaffRole,
  resolution: Resolution,
  reason: string,
  restriction?: RestrictionInput,
) {
  if ((resolution === 'RESTRICT_FEATURE') !== (restriction !== undefined)) {
    throw new AppError(
      400,
      'INVALID_RESOLUTION',
      'Send restriction details only with the RESTRICT_FEATURE resolution, which requires them.',
    );
  }
  return database.$transaction(async (tx) => {
    const report = await tx.report.findUnique({ where: { id: reportId } });
    if (!report)
      throw new AppError(404, 'REPORT_NOT_FOUND', 'Report not found.');
    if (report.status !== 'UNDER_REVIEW') {
      throw new AppError(
        409,
        'REPORT_NOT_IN_REVIEW',
        'Claim the report before resolving it.',
      );
    }
    if (report.reviewerId !== actorId && actorRole !== 'ADMIN') {
      throw new AppError(
        403,
        'REPORT_ASSIGNED_TO_ANOTHER',
        'Only the assigned reviewer or an administrator can resolve this report.',
      );
    }

    const updated = await tx.report.updateMany({
      where: { id: reportId, status: 'UNDER_REVIEW' },
      data: {
        status: resolution === 'DISMISS' ? 'DISMISSED' : 'ACTIONED',
        resolvedAt: new Date(),
      },
    });
    if (updated.count !== 1)
      throw new AppError(
        409,
        'REPORT_STATE_CHANGED',
        'The report was resolved by another reviewer.',
      );

    let removedPhotoKey: string | null = null;
    let action:
      | 'REPORT_DISMISSED'
      | 'USER_SUSPENDED'
      | 'CONTENT_REMOVED'
      | 'FEATURE_RESTRICTED';
    let actionTargetType = report.targetType;
    let actionTargetId = targetId(report);
    if (resolution === 'DISMISS') {
      action = 'REPORT_DISMISSED';
    } else if (resolution === 'SUSPEND_USER') {
      action = 'USER_SUSPENDED';
      actionTargetType = 'USER';
      actionTargetId = await reportedAccountId(tx, report);
      await suspendUser(tx, actionTargetId, actorId, actorRole);
    } else if (resolution === 'RESTRICT_FEATURE') {
      action = 'FEATURE_RESTRICTED';
      actionTargetType = 'USER';
      actionTargetId = await reportedAccountId(tx, report);
      await applyRestriction(tx, {
        ...restriction!,
        userId: actionTargetId,
        actorId,
        actorRole,
        reason,
        reportId,
      });
    } else {
      action = 'CONTENT_REMOVED';
      ({ removedPhotoKey } = await removeContent(
        tx,
        report,
        actorId,
        new Date(),
      ));
    }
    const recorded = await tx.moderationAction.create({
      data: {
        actorId,
        reportId,
        action,
        targetType: actionTargetType,
        targetId: actionTargetId,
        reason,
      },
    });
    if (action === 'USER_SUSPENDED') {
      await notifyAffectedUser(tx, accountNotice(recorded));
    }
    return {
      report: await tx.report.findUniqueOrThrow({ where: { id: reportId } }),
      // The caller deletes this public file once the transaction commits.
      removedPhotoKey,
    };
  });
}

// Checks a direct photo removal before evidence is copied: returns the photo
// that would be removed.
export async function profilePhotoRemovalTarget(
  userId: string,
  actorId: string,
  actorRole: StaffRole,
): Promise<string> {
  const target = await database.user.findUnique({
    where: { id: userId },
    select: {
      staffRole: true,
      profile: { select: { profilePhotoStorageKey: true } },
    },
  });
  if (!target) throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
  requireModeratableAccount(userId, target.staffRole, actorId, actorRole);
  const photoKey = target.profile?.profilePhotoStorageKey;
  if (!photoKey) {
    throw new AppError(
      409,
      'NO_PROFILE_PHOTO',
      'This account has no profile photo.',
    );
  }
  return photoKey;
}

export async function removeProfilePhotoDirect(input: {
  userId: string;
  actorId: string;
  photoKey: string;
  evidenceKey: string | null;
  reason: string;
}) {
  return database.$transaction(async (tx) => {
    const action = await tx.moderationAction.create({
      data: {
        actorId: input.actorId,
        action: 'CONTENT_REMOVED',
        targetType: 'PROFILE_PHOTO',
        targetId: input.userId,
        reason: input.reason,
        evidenceStorageKey: input.evidenceKey,
      },
    });
    const cleared = await clearProfilePhoto(
      tx,
      input.userId,
      input.photoKey,
      action.id,
      new Date(),
    );
    if (cleared !== 1) {
      throw new AppError(
        409,
        'USER_STATE_CHANGED',
        'The profile photo changed during review. Check it again.',
      );
    }
    return { userId: input.userId, profilePhotoRemoved: true };
  });
}

export async function suspendAccountDirect(
  userId: string,
  actorId: string,
  actorRole: StaffRole,
  reason: string,
) {
  return database.$transaction(async (tx) => {
    await suspendUser(tx, userId, actorId, actorRole);
    const recorded = await tx.moderationAction.create({
      data: {
        actorId,
        action: 'USER_SUSPENDED',
        targetType: 'USER',
        targetId: userId,
        reason,
      },
    });
    await notifyAffectedUser(tx, accountNotice(recorded));
    return tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, status: true },
    });
  });
}

export async function restoreAccount(
  userId: string,
  actorId: string,
  reason: string,
) {
  return database.$transaction(async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { status: true, statusBeforeDeletion: true },
    });
    if (!user) throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    const suspendedBeforeDeletion =
      user.status === 'PENDING_DELETION' &&
      user.statusBeforeDeletion === 'SUSPENDED';
    if (user.status !== 'SUSPENDED' && !suspendedBeforeDeletion)
      throw new AppError(
        409,
        'USER_NOT_SUSPENDED',
        'Only suspended accounts can be restored.',
      );
    await tx.user.update({
      where: { id: userId },
      data: suspendedBeforeDeletion
        ? { statusBeforeDeletion: 'ACTIVE' }
        : { status: 'ACTIVE' },
    });
    const recorded = await tx.moderationAction.create({
      data: {
        actorId,
        action: 'USER_RESTORED',
        targetType: 'USER',
        targetId: userId,
        reason,
      },
    });
    await notifyAffectedUser(tx, accountNotice(recorded));
    return tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, status: true },
    });
  });
}

export async function listModerationActions(
  page: number,
  pageSize: number,
  target?: { targetType: ReportTargetType; targetId: string },
) {
  const where: Prisma.ModerationActionWhereInput = target ?? {};
  const [actions, totalItems] = await database.$transaction([
    database.moderationAction.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    database.moderationAction.count({ where }),
  ]);
  return { actions, totalItems };
}
