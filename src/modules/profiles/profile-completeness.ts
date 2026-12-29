import { env } from '../../config/env.js';
import { AppError } from '../../errors/app-error.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';

type CompleteProfileUser = AuthenticatedUser & {
  displayName: string;
  profile: NonNullable<AuthenticatedUser['profile']>;
};

const fieldList = new Intl.ListFormat('en', { type: 'conjunction' });

// Actions that expose a user to other travellers require a display name and a
// home city. Birth date, biography and languages are optional for now, so
// nothing here enforces the adults-only rule: a birth date is checked as 18+
// only when it is set. A profile photo joins the list only when
// PROFILE_PHOTO_REQUIRED is on, which needs photo uploads to work.
export function requireCompleteProfile(
  user: AuthenticatedUser,
  activity: string,
): asserts user is CompleteProfileUser {
  const missing = [
    ...(!user.displayName ? ['display name'] : []),
    ...(!user.profile?.homeCity ? ['home city'] : []),
    ...(env.PROFILE_PHOTO_REQUIRED && !user.profile?.profilePhotoStorageKey
      ? ['profile photo']
      : []),
  ];
  if (missing.length > 0) {
    // Name only what is missing; listing filled fields looks like lost data.
    throw new AppError(
      409,
      'PROFILE_INCOMPLETE',
      `Complete your ${fieldList.format(missing)} before ${activity}.`,
    );
  }
}
