import type { Prisma } from '../../generated/prisma/client.js';

/** An id no account has, for what a guest has done. */
export const nobody = '00000000-0000-0000-0000-000000000000';

export function notBlocked(viewerId?: string): Prisma.UserWhereInput {
  return viewerId
    ? {
        blocksCreated: { none: { blockedId: viewerId } },
        blocksReceived: { none: { blockerId: viewerId } },
      }
    : {};
}

/** Authors whose posts and comments may be shown to the viewer. */
export function visibleAuthor(viewerId?: string): Prisma.UserWhereInput {
  return {
    status: 'ACTIVE',
    deletedAt: null,
    OR: [
      { profile: null },
      { profile: { communityActivityVisibility: 'PUBLIC' } },
    ],
    ...notBlocked(viewerId),
  };
}

export function visibleComment(
  viewerId?: string,
): Prisma.CommunityCommentWhereInput {
  return {
    status: { in: ['ACTIVE', 'EDITED'] },
    removedAt: null,
    author: visibleAuthor(viewerId),
  };
}

export const postImageSelect = {
  id: true,
  storageKey: true,
  width: true,
  height: true,
} satisfies Prisma.CommunityPostImageSelect;

/** Everything shown about a post, counted as the viewer would see it. */
export function communityPostSelect(viewerId?: string) {
  return {
    id: true,
    communityId: true,
    type: true,
    title: true,
    body: true,
    publishedAt: true,
    editedAt: true,
    createdAt: true,
    updatedAt: true,
    author: { select: { id: true, displayName: true } },
    community: {
      select: {
        id: true,
        slug: true,
        name: true,
        region: true,
        countryCode: true,
      },
    },
    images: { select: postImageSelect, orderBy: { position: 'asc' } },
    // The viewer's own mark. Guests match nobody.
    helpful: {
      where: { userId: viewerId ?? nobody },
      select: { userId: true },
    },
    _count: {
      select: {
        comments: { where: visibleComment(viewerId) },
        helpful: {
          where: {
            user: {
              status: 'ACTIVE',
              deletedAt: null,
              ...notBlocked(viewerId),
            },
          },
        },
      },
    },
  } satisfies Prisma.CommunityPostSelect;
}
