import { AppError } from '../../errors/app-error.js';
import { requireSafePublicText } from '../../privacy/public-text.js';
import type { CommunityPostType } from '../../generated/prisma/client.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { requireCompleteProfile } from '../profiles/profile-completeness.js';
import {
  emptyPostBody,
  type CommunityContentRepository,
  type ListCommunityCommentsQuery,
} from './community-content.types.js';

export interface CreateCommunityPostBody {
  type?: CommunityPostType;
  title?: string;
  body?: string;
  imageIds?: string[];
}

export interface UpdateCommunityPostBody {
  type?: CommunityPostType;
  title?: string;
  body?: string;
}

export function requireCommunityProfile(user: AuthenticatedUser): void {
  requireCompleteProfile(user, 'contributing to a community');
  if (user.profile.communityActivityVisibility !== 'PUBLIC') {
    throw new AppError(
      409,
      'COMMUNITY_ACTIVITY_PRIVATE',
      'Set community activity visibility to PUBLIC before contributing public content.',
    );
  }
}

// A title is optional; a given one still has to say something.
function cleanTitle(value: string): string {
  const title = value.trim();
  if (title && title.length < 5) {
    throw new AppError(
      400,
      'INVALID_POST_TITLE',
      'A title needs at least 5 non-space characters, or leave it out.',
    );
  }
  requireSafePublicText(title);
  return title;
}

// Empty is only fine next to photos, which the caller checks.
function cleanPostBody(value: string): string {
  const body = value.trim();
  if (body && body.length < 2) throw emptyPostBody();
  requireSafePublicText(body);
  return body;
}

function cleanCommentBody(value: string): string {
  const body = value.trim();
  if (body.length < 2) {
    throw new AppError(
      400,
      'INVALID_COMMENT_BODY',
      'The comment must contain at least 2 non-space characters.',
    );
  }
  requireSafePublicText(body);
  return body;
}

export async function createCommunityPost(
  user: AuthenticatedUser,
  communityId: string,
  body: CreateCommunityPostBody,
  repository: CommunityContentRepository,
  now = new Date(),
) {
  requireCommunityProfile(user);
  const text = cleanPostBody(body.body ?? '');
  const imageIds = body.imageIds ?? [];
  if (!text && imageIds.length === 0) throw emptyPostBody();
  const post = await repository.createPost({
    communityId,
    authorId: user.id,
    type: body.type ?? 'DISCUSSION',
    title: cleanTitle(body.title ?? ''),
    body: text,
    imageIds,
    now,
  });
  if (!post) {
    throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Community not found.');
  }
  return post;
}

export async function getCommunityPost(
  postId: string,
  viewerId: string | undefined,
  repository: CommunityContentRepository,
) {
  const post = await repository.findPublicPost(postId, viewerId);
  if (!post) {
    throw new AppError(
      404,
      'COMMUNITY_POST_NOT_FOUND',
      'Community post not found.',
    );
  }
  return post;
}

export async function updateCommunityPost(
  userId: string,
  postId: string,
  body: UpdateCommunityPostBody,
  repository: CommunityContentRepository,
  now = new Date(),
) {
  const post = await repository.updateOwnPost({
    postId,
    authorId: userId,
    ...(body.type && { type: body.type }),
    ...(body.title !== undefined && { title: cleanTitle(body.title) }),
    ...(body.body !== undefined && { body: cleanPostBody(body.body) }),
    now,
  });
  if (!post) {
    throw new AppError(
      404,
      'COMMUNITY_POST_NOT_FOUND',
      'Community post not found.',
    );
  }
  return post;
}

export async function removeCommunityPost(
  userId: string,
  postId: string,
  repository: CommunityContentRepository,
  now = new Date(),
) {
  if (!(await repository.removePost(postId, userId, now))) {
    throw new AppError(
      404,
      'COMMUNITY_POST_NOT_FOUND',
      'Community post not found.',
    );
  }
}

export async function setPostHelpful(
  userId: string,
  postId: string,
  helpful: boolean,
  repository: CommunityContentRepository,
) {
  const helpfulCount = await repository.setHelpful(postId, userId, helpful);
  if (helpfulCount === null) {
    throw new AppError(
      404,
      'COMMUNITY_POST_NOT_FOUND',
      'Community post not found.',
    );
  }
  if (helpfulCount === 'OWN_POST') {
    throw new AppError(
      409,
      'OWN_POST',
      'You cannot mark your own post as helpful.',
    );
  }
  return { postId, viewerHelpful: helpful, helpfulCount };
}

export async function listCommunityComments(
  postId: string,
  query: ListCommunityCommentsQuery,
  repository: CommunityContentRepository,
) {
  const result = await repository.listComments(postId, query);
  if (!result) {
    throw new AppError(
      404,
      'COMMUNITY_POST_NOT_FOUND',
      'Community post not found.',
    );
  }
  return result;
}

export async function createCommunityComment(
  user: AuthenticatedUser,
  postId: string,
  body: string,
  repository: CommunityContentRepository,
) {
  requireCommunityProfile(user);
  const comment = await repository.createComment(
    postId,
    user.id,
    cleanCommentBody(body),
  );
  if (!comment) {
    throw new AppError(
      404,
      'COMMUNITY_POST_NOT_FOUND',
      'Community post not found.',
    );
  }
  return comment;
}

export async function updateCommunityComment(
  userId: string,
  commentId: string,
  body: string,
  repository: CommunityContentRepository,
  now = new Date(),
) {
  const comment = await repository.updateOwnComment(
    commentId,
    userId,
    cleanCommentBody(body),
    now,
  );
  if (!comment) {
    throw new AppError(
      404,
      'COMMUNITY_COMMENT_NOT_FOUND',
      'Community comment not found.',
    );
  }
  return comment;
}

export async function removeCommunityComment(
  userId: string,
  commentId: string,
  repository: CommunityContentRepository,
  now = new Date(),
) {
  if (!(await repository.removeComment(commentId, userId, now))) {
    throw new AppError(
      404,
      'COMMUNITY_COMMENT_NOT_FOUND',
      'Community comment not found.',
    );
  }
}
