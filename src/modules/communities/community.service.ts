import { AppError } from '../../errors/app-error.js';
import type { TripRepository } from '../trips/trip.types.js';
import type {
  CommunityRepository,
  ListCommunitiesQuery,
  ListCommunityFeedQuery,
  ListCommunityPostsQuery,
  ListRecentCommunityPostsQuery,
} from './community.types.js';

export async function requireActiveCommunity(
  slug: string,
  repository: CommunityRepository,
  viewerId?: string,
) {
  const community = await repository.findActiveBySlug(
    slug.toLowerCase(),
    viewerId,
  );
  if (!community) {
    throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Community not found.');
  }
  return community;
}

export function listCommunities(
  query: ListCommunitiesQuery,
  repository: CommunityRepository,
) {
  const search = query.search?.trim();
  return repository.listActive({
    ...(query.viewerId && { viewerId: query.viewerId }),
    sort: query.sort,
    page: query.page,
    pageSize: query.pageSize,
    ...(search && { search }),
  });
}

export async function listCommunityPosts(
  slug: string,
  query: ListCommunityPostsQuery,
  repository: CommunityRepository,
) {
  const community = await requireActiveCommunity(slug, repository);
  return repository.listPublishedPosts(community.id, query);
}

export async function listRecentCommunityPosts(
  { community: slug, ...query }: ListRecentCommunityPostsQuery,
  repository: CommunityRepository,
) {
  const community = slug
    ? await requireActiveCommunity(slug, repository)
    : null;
  return repository.listPublishedPosts(community?.id ?? null, query);
}

export async function listCommunityTrips(
  slug: string,
  query: Parameters<TripRepository['listPublic']>[0],
  repository: CommunityRepository,
  tripRepository: TripRepository,
) {
  const community = await requireActiveCommunity(slug, repository);
  return tripRepository.listPublic({ ...query, community: community.slug });
}

export async function listCommunityFeed(
  slug: string,
  query: ListCommunityFeedQuery,
  repository: CommunityRepository,
) {
  const community = await requireActiveCommunity(slug, repository);
  return repository.listFeed(community.id, query);
}

export async function followCommunity(
  userId: string,
  communityId: string,
  repository: CommunityRepository,
) {
  const follow = await repository.follow(userId, communityId);
  if (!follow) {
    throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Community not found.');
  }
  return follow;
}

export async function unfollowCommunity(
  userId: string,
  communityId: string,
  repository: CommunityRepository,
) {
  const result = await repository.unfollow(userId, communityId);
  if (result === null) {
    throw new AppError(404, 'COMMUNITY_NOT_FOUND', 'Community not found.');
  }
  if (result === 'OWNER') {
    throw new AppError(
      409,
      'COMMUNITY_OWNER_CANNOT_LEAVE',
      'You own this community, so you cannot leave it. You can close it while nobody else has joined.',
    );
  }
}
