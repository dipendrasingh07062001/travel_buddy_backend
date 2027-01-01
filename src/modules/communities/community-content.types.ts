import { AppError } from '../../errors/app-error.js';
import type {
  CommunityCommentStatus,
  CommunityPostType,
} from '../../generated/prisma/client.js';
import type { CommunityPostRecord } from './community.types.js';

export function emptyPostBody() {
  return new AppError(
    400,
    'INVALID_POST_BODY',
    'Write something, or add a photo.',
  );
}

export interface CommunityContentAuthor {
  id: string;
  displayName: string | null;
}

export interface CommunityCommentRecord {
  id: string;
  postId: string;
  body: string;
  status: CommunityCommentStatus;
  author: CommunityContentAuthor;
  editedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateCommunityPostInput {
  communityId: string;
  authorId: string;
  type: CommunityPostType;
  title: string;
  body: string;
  imageIds: string[];
  now: Date;
}

export interface UpdateCommunityPostInput {
  postId: string;
  authorId: string;
  type?: CommunityPostType;
  title?: string;
  body?: string;
  now: Date;
}

export interface ListCommunityCommentsQuery {
  viewerId?: string;
  page: number;
  pageSize: number;
}

export interface CommunityContentRepository {
  createPost(
    input: CreateCommunityPostInput,
  ): Promise<CommunityPostRecord | null>;
  findPublicPost(
    postId: string,
    viewerId?: string,
  ): Promise<CommunityPostRecord | null>;
  updateOwnPost(
    input: UpdateCommunityPostInput,
  ): Promise<CommunityPostRecord | null>;
  // By its author or the owner of its community.
  removePost(postId: string, userId: string, now: Date): Promise<boolean>;
  // Null when the viewer cannot see the post.
  setHelpful(
    postId: string,
    userId: string,
    helpful: boolean,
  ): Promise<number | 'OWN_POST' | null>;
  listComments(
    postId: string,
    query: ListCommunityCommentsQuery,
  ): Promise<{ comments: CommunityCommentRecord[]; totalItems: number } | null>;
  createComment(
    postId: string,
    authorId: string,
    body: string,
  ): Promise<CommunityCommentRecord | null>;
  updateOwnComment(
    commentId: string,
    authorId: string,
    body: string,
    now: Date,
  ): Promise<CommunityCommentRecord | null>;
  removeComment(commentId: string, userId: string, now: Date): Promise<boolean>;
}

export interface CommunityContentRouteDependencies {
  repository: CommunityContentRepository;
}
