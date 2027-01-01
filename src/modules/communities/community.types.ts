import type {
  CommunityPostType,
  Prisma,
  UserStatus,
} from '../../generated/prisma/client.js';
import type { communityPostSelect } from './community-post.select.js';
import type { PublicTripRecord, TripRepository } from '../trips/trip.types.js';

export interface CommunitySummaryRecord {
  id: string;
  slug: string;
  name: string;
  region: string | null;
  countryCode: string;
  description: string | null;
  rules: string | null;
  coverImageStorageKey: string | null;
  version: number;
  owner: {
    id: string;
    displayName: string | null;
    status: UserStatus;
  } | null;
  followerCount: number;
  upcomingTripCount: number;
  postCount: number;
}

export type CommunityPostRecord = Omit<
  Prisma.CommunityPostGetPayload<{
    select: ReturnType<typeof communityPostSelect>;
  }>,
  'publishedAt'
> & { publishedAt: Date };

export interface CommunityFollowRecord {
  communityId: string;
  userId: string;
  followedAt: Date;
}

export interface FollowedCommunityRecord {
  followedAt: Date;
  community: CommunitySummaryRecord;
}

export const communitySortValues = ['name', 'activity'] as const;
export type CommunitySort = (typeof communitySortValues)[number];

export interface ListCommunitiesQuery {
  viewerId?: string;
  search?: string;
  sort: CommunitySort;
  page: number;
  pageSize: number;
}

export interface ListCommunityPostsQuery {
  viewerId?: string;
  type?: CommunityPostType;
  page: number;
  pageSize: number;
}

export type ListCommunityFeedQuery = Omit<ListCommunityPostsQuery, 'type'>;

export type CommunityFeedItem =
  | { type: 'TRIP'; publishedAt: Date; trip: PublicTripRecord }
  | { type: 'POST'; publishedAt: Date; post: CommunityPostRecord };

export interface ListRecentCommunityPostsQuery extends ListCommunityPostsQuery {
  // Optional destination filter: a community slug (merged slugs resolve).
  community?: string;
}

export interface ListFollowedCommunitiesQuery {
  page: number;
  pageSize: number;
}

export interface CommunityRepository {
  listActive(
    query: ListCommunitiesQuery,
  ): Promise<{ communities: CommunitySummaryRecord[]; totalItems: number }>;
  findActiveBySlug(
    slug: string,
    viewerId?: string,
  ): Promise<CommunitySummaryRecord | null>;
  // A null community lists posts from every active community.
  listPublishedPosts(
    communityId: string | null,
    query: ListCommunityPostsQuery,
  ): Promise<{ posts: CommunityPostRecord[]; totalItems: number }>;
  // Shared upcoming trips and posts together, newest first.
  listFeed(
    communityId: string,
    query: ListCommunityFeedQuery,
  ): Promise<{ items: CommunityFeedItem[]; totalItems: number }>;
  follow(
    userId: string,
    communityId: string,
  ): Promise<CommunityFollowRecord | null>;
  unfollow(
    userId: string,
    communityId: string,
  ): Promise<boolean | 'OWNER' | null>;
  isFollowing(userId: string, communityId: string): Promise<boolean>;
  listFollowed(
    userId: string,
    query: ListFollowedCommunitiesQuery,
  ): Promise<{ follows: FollowedCommunityRecord[]; totalItems: number }>;
}

export interface CommunityRouteDependencies {
  repository: CommunityRepository;
  tripRepository: TripRepository;
}
