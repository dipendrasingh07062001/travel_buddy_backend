import { database } from '../../database/client.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { requireFeatureAllowed } from '../moderation/restriction.repository.js';
import { notifyAffectedUser } from '../moderation/moderation-shared.js';
import { AppError } from '../../errors/app-error.js';
import { lockActiveCommunity } from './community-lock.js';
import { requireCommunityMember } from './community-membership.js';
import {
  communityPostSelect,
  visibleAuthor,
  visibleComment,
} from './community-post.select.js';
import {
  emptyPostBody,
  type CommunityContentRepository,
} from './community-content.types.js';

const authorSelect = { id: true, displayName: true } as const;

const commentSelect = {
  id: true,
  postId: true,
  body: true,
  status: true,
  editedAt: true,
  createdAt: true,
  updatedAt: true,
  author: { select: authorSelect },
} satisfies Prisma.CommunityCommentSelect;

function publicPostWhere(
  postId: string,
  viewerId?: string,
): Prisma.CommunityPostWhereInput {
  return {
    id: postId,
    status: 'PUBLISHED',
    removedAt: null,
    community: { status: 'ACTIVE' },
    author: visibleAuthor(viewerId),
  };
}

// The author, or the owner of the community it is in.
function authorOrOwner(userId: string): Prisma.CommunityPostWhereInput[] {
  return [
    { authorId: userId },
    { community: { status: 'ACTIVE', ownerId: userId } },
  ];
}

function withPublishedAt<T extends { publishedAt: Date | null }>(
  post: T | null,
): (T & { publishedAt: Date }) | null {
  return post?.publishedAt ? { ...post, publishedAt: post.publishedAt } : null;
}

export const prismaCommunityContentRepository: CommunityContentRepository = {
  createPost(input) {
    return database.$transaction(async (transaction) => {
      await requireFeatureAllowed(
        transaction,
        input.authorId,
        'COMMUNITY_POSTING',
        input.now,
      );
      if (!(await lockActiveCommunity(transaction, input.communityId)))
        return null;
      await requireCommunityMember(
        transaction,
        input.authorId,
        input.communityId,
      );
      const { id } = await transaction.communityPost.create({
        data: {
          communityId: input.communityId,
          authorId: input.authorId,
          type: input.type,
          title: input.title,
          body: input.body,
          status: 'PUBLISHED',
          publishedAt: input.now,
        },
        select: { id: true },
      });
      for (const [position, imageId] of input.imageIds.entries()) {
        // Only the author's own photo that no other post uses.
        const attached = await transaction.communityPostImage.updateMany({
          where: { id: imageId, uploaderId: input.authorId, postId: null },
          data: { postId: id, position },
        });
        if (attached.count !== 1) {
          throw new AppError(
            400,
            'INVALID_POST_IMAGES',
            'A photo is no longer available. Remove it and add it again.',
          );
        }
      }
      return withPublishedAt(
        await transaction.communityPost.findUniqueOrThrow({
          where: { id },
          select: communityPostSelect(input.authorId),
        }),
      );
    });
  },

  async findPublicPost(postId, viewerId) {
    const post = await database.communityPost.findFirst({
      where: publicPostWhere(postId, viewerId),
      select: communityPostSelect(viewerId),
    });
    return withPublishedAt(post);
  },

  updateOwnPost(input) {
    return database.$transaction(async (transaction) => {
      await requireFeatureAllowed(
        transaction,
        input.authorId,
        'COMMUNITY_POSTING',
        input.now,
      );
      const current = await transaction.communityPost.findFirst({
        where: {
          id: input.postId,
          authorId: input.authorId,
          status: 'PUBLISHED',
          removedAt: null,
        },
        select: { _count: { select: { images: true } } },
      });
      if (!current) return null;
      if (input.body === '' && current._count.images === 0) {
        throw emptyPostBody();
      }
      const post = await transaction.communityPost.update({
        where: { id: input.postId },
        data: {
          ...(input.type && { type: input.type }),
          ...(input.title !== undefined && { title: input.title }),
          ...(input.body !== undefined && { body: input.body }),
          editedAt: input.now,
        },
        select: communityPostSelect(input.authorId),
      });
      return withPublishedAt(post);
    });
  },

  removePost(postId, userId, now) {
    return database.$transaction(async (transaction) => {
      const post = await transaction.communityPost.findFirst({
        where: { id: postId, OR: authorOrOwner(userId) },
        select: { authorId: true },
      });
      if (!post) return false;
      const result = await transaction.communityPost.updateMany({
        where: { id: postId, status: 'PUBLISHED', removedAt: null },
        data: { status: 'REMOVED', removedAt: now },
      });
      if (result.count !== 1) return false;
      if (post.authorId !== userId) {
        await notifyAffectedUser(
          transaction,
          {
            type: 'COMMUNITY_POST_REMOVED',
            recipientId: post.authorId,
            sourceId: postId,
            eventKey: `community-post:${postId}:owner-removed`,
          },
          now,
        );
      }
      return true;
    });
  },

  setHelpful(postId, userId, helpful) {
    return database.$transaction(async (transaction) => {
      const post = await transaction.communityPost.findFirst({
        where: publicPostWhere(postId, userId),
        select: { authorId: true },
      });
      if (!post) return null;
      if (post.authorId === userId) return 'OWN_POST';
      if (helpful) {
        // Insert-or-ignore, so a double tap counts once.
        await transaction.communityPostHelpful.createMany({
          data: { postId, userId },
          skipDuplicates: true,
        });
      } else {
        await transaction.communityPostHelpful.deleteMany({
          where: { postId, userId },
        });
      }
      return transaction.communityPostHelpful.count({
        where: { postId, user: { status: 'ACTIVE', deletedAt: null } },
      });
    });
  },

  async listComments(postId, query) {
    if (
      (await database.communityPost.count({
        where: publicPostWhere(postId, query.viewerId),
      })) !== 1
    ) {
      return null;
    }
    const where: Prisma.CommunityCommentWhereInput = {
      postId,
      ...visibleComment(query.viewerId),
    };
    const [comments, totalItems] = await database.$transaction([
      database.communityComment.findMany({
        where,
        select: commentSelect,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      database.communityComment.count({ where }),
    ]);
    return { comments, totalItems };
  },

  createComment(postId, authorId, body) {
    return database.$transaction(async (transaction) => {
      await requireFeatureAllowed(transaction, authorId, 'COMMUNITY_POSTING');
      const post = await transaction.communityPost.findFirst({
        where: publicPostWhere(postId, authorId),
        select: { communityId: true },
      });
      if (!post) return null;
      await requireCommunityMember(transaction, authorId, post.communityId);
      return transaction.communityComment.create({
        data: { postId, authorId, body },
        select: commentSelect,
      });
    });
  },

  updateOwnComment(commentId, authorId, body, now) {
    return database.$transaction(async (transaction) => {
      await requireFeatureAllowed(
        transaction,
        authorId,
        'COMMUNITY_POSTING',
        now,
      );
      const current = await transaction.communityComment.findFirst({
        where: {
          id: commentId,
          authorId,
          status: { in: ['ACTIVE', 'EDITED'] },
          removedAt: null,
          post: { status: 'PUBLISHED', removedAt: null },
        },
        select: { id: true },
      });
      if (!current) return null;
      return transaction.communityComment.update({
        where: { id: commentId },
        data: { body, status: 'EDITED', editedAt: now },
        select: commentSelect,
      });
    });
  },

  removeComment(commentId, userId, now) {
    return database.$transaction(async (transaction) => {
      const comment = await transaction.communityComment.findFirst({
        where: {
          id: commentId,
          OR: [
            { authorId: userId },
            { post: { community: { status: 'ACTIVE', ownerId: userId } } },
          ],
        },
        select: { authorId: true },
      });
      if (!comment) return false;
      const result = await transaction.communityComment.updateMany({
        where: {
          id: commentId,
          status: { in: ['ACTIVE', 'EDITED'] },
          removedAt: null,
        },
        data: { status: 'REMOVED', removedAt: now },
      });
      if (result.count !== 1) return false;
      if (comment.authorId !== userId) {
        await notifyAffectedUser(
          transaction,
          {
            type: 'COMMUNITY_COMMENT_REMOVED',
            recipientId: comment.authorId,
            sourceId: commentId,
            eventKey: `community-comment:${commentId}:owner-removed`,
          },
          now,
        );
      }
      return true;
    });
  },
};
