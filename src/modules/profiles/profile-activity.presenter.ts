import { publicText } from '../../privacy/public-text.js';
import { presentPublicDestination } from '../communities/community.presenter.js';
import { presentTripDestination } from '../trips/trip-destination.js';
import type {
  ProfileTripActivity,
  ProfilePostActivity,
  ProfileCommentActivity,
} from './profile-activity.types.js';

// A story has no title: these lists show how it begins. The whole text is
// checked, so cutting it cannot let half of a hidden number through, and the
// heading again, because two lines made one can complete a number.
function postHeading({ title, body }: { title: string; body: string }) {
  if (title) return publicText(title);
  const start = publicText(body).replace(/\s+/g, ' ').slice(0, 80);
  return publicText(start) || 'Photo';
}

export function presentProfileTrip(trip: ProfileTripActivity) {
  return {
    id: trip.id,
    originCity: publicText(trip.originCity),
    destination: presentTripDestination(trip),
    startDate: trip.startDate.toISOString().slice(0, 10),
    endDate: trip.endDate.toISOString().slice(0, 10),
    dateMode: trip.dateMode,
    weekendsOnly: trip.weekendsOnly,
    durationDays: trip.durationDays,
    status: trip.status,
    publishedAt: trip.publishedAt?.toISOString() ?? null,
  };
}
export function presentProfilePost(post: ProfilePostActivity) {
  return {
    id: post.id,
    type: post.type,
    title: postHeading(post),
    community: presentPublicDestination(post.community),
    publishedAt: post.publishedAt?.toISOString() ?? null,
  };
}
export function presentProfileComment(comment: ProfileCommentActivity) {
  return {
    id: comment.id,
    post: { id: comment.post.id, title: postHeading(comment.post) },
    community: presentPublicDestination(comment.post.community),
    createdAt: comment.createdAt.toISOString(),
    editedAt: comment.editedAt?.toISOString() ?? null,
  };
}
