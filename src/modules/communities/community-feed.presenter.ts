import { presentTrip } from '../trips/trip.presenter.js';
import { presentCommunityPost } from './community.presenter.js';
import type { CommunityFeedItem } from './community.types.js';

// Both keys are always present so a client can switch on `type` alone.
export function presentCommunityFeedItem(item: CommunityFeedItem) {
  return {
    type: item.type,
    publishedAt: item.publishedAt.toISOString(),
    trip: item.type === 'TRIP' ? presentTrip(item.trip) : null,
    post: item.type === 'POST' ? presentCommunityPost(item.post) : null,
  };
}
