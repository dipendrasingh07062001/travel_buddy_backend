import { publicText } from '../../privacy/public-text.js';
import type { CommunityCommentRecord } from './community-content.types.js';

export function presentCommunityComment(comment: CommunityCommentRecord) {
  return {
    id: comment.id,
    postId: comment.postId,
    body: publicText(comment.body),
    status: comment.status,
    author: {
      id: comment.author.id,
      displayName: publicText(comment.author.displayName),
    },
    editedAt: comment.editedAt?.toISOString() ?? null,
    createdAt: comment.createdAt.toISOString(),
    updatedAt: comment.updatedAt.toISOString(),
  };
}
