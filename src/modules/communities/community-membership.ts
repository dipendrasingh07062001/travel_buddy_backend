import { AppError } from '../../errors/app-error.js';
import type { Prisma } from '../../generated/prisma/client.js';

// Everyone may read a community; taking part needs joining it first. Checked
// in the transaction that writes, so leaving at the same moment cannot slip by.
export async function requireCommunityMember(
  transaction: Prisma.TransactionClient,
  userId: string,
  communityId: string,
): Promise<void> {
  const rows = await transaction.$queryRaw<Array<{ user_id: string }>>`
    SELECT user_id FROM community_follows
    WHERE community_id = ${communityId}::uuid AND user_id = ${userId}::uuid
    FOR SHARE
  `;
  if (rows.length !== 1) {
    throw new AppError(
      403,
      'COMMUNITY_MEMBERSHIP_REQUIRED',
      'Join this community before you post or comment in it.',
    );
  }
}
