import { AppError } from '../../errors/app-error.js';
import { requireSafePublicText } from '../../privacy/public-text.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { requireCommunityProfile } from './community-content.service.js';
import {
  createMemberCommunity,
  updateMemberCommunity,
  type MemberCommunityDetails,
} from './member-community.repository.js';

export interface MemberCommunityBody {
  name: string;
  description: string;
  region?: string | null;
  rules?: string | null;
}

export type MemberCommunityChanges = Partial<MemberCommunityBody> & {
  expectedVersion: number;
};

function invalid(code: string, message: string): AppError {
  return new AppError(400, code, message);
}

// Spaces are evened out so "Hill  Walkers" cannot pass as another name.
function cleanName(raw: string): string {
  const name = raw.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  if (name.length < 3 || name.length > 60 || !/[\p{L}\p{N}]/u.test(name)) {
    throw invalid(
      'INVALID_COMMUNITY_NAME',
      'A community name needs 3 to 60 characters.',
    );
  }
  requireSafePublicText(name);
  return name;
}

function cleanDescription(raw: string): string {
  const description = raw.trim();
  if (description.length < 10 || description.length > 1000) {
    throw invalid(
      'INVALID_COMMUNITY_DESCRIPTION',
      'Describe the community in 10 to 1000 characters.',
    );
  }
  requireSafePublicText(description);
  return description;
}

function cleanRegion(raw: string | null | undefined): string | null {
  const region = raw?.trim() ?? '';
  if (!region) return null;
  if (region.length < 2) {
    throw invalid(
      'INVALID_COMMUNITY_REGION',
      'A place needs 2 to 120 characters, or leave it out.',
    );
  }
  requireSafePublicText(region);
  return region;
}

function cleanRules(raw: string | null | undefined): string | null {
  const rules = raw?.trim() ?? '';
  requireSafePublicText(rules);
  return rules || null;
}

export async function startCommunity(
  user: AuthenticatedUser,
  body: MemberCommunityBody,
): Promise<string> {
  requireCommunityProfile(user);
  return createMemberCommunity(user.id, {
    name: cleanName(body.name),
    description: cleanDescription(body.description),
    region: cleanRegion(body.region),
    rules: cleanRules(body.rules),
  });
}

export async function changeCommunity(
  userId: string,
  communityId: string,
  { expectedVersion, ...body }: MemberCommunityChanges,
): Promise<string> {
  const changes: Partial<MemberCommunityDetails> = {
    ...(body.name !== undefined && { name: cleanName(body.name) }),
    ...(body.description !== undefined && {
      description: cleanDescription(body.description),
    }),
    ...(body.region !== undefined && { region: cleanRegion(body.region) }),
    ...(body.rules !== undefined && { rules: cleanRules(body.rules) }),
  };
  if (Object.keys(changes).length === 0) {
    throw invalid(
      'NO_COMMUNITY_CHANGES',
      'Provide at least one community field to update.',
    );
  }
  return updateMemberCommunity(userId, communityId, expectedVersion, changes);
}
