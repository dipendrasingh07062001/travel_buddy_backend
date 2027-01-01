import { AppError } from '../../errors/app-error.js';
import type { Prisma } from '../../generated/prisma/client.js';

// A shared row lock keeps a concurrent admin merge/archive from moving or
// disabling the community between validation and the new content write.
export async function lockActiveCommunity(
  transaction: Prisma.TransactionClient,
  communityId: string,
): Promise<boolean> {
  const rows = await transaction.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM communities
    WHERE id = ${communityId}::uuid AND status = 'ACTIVE'
    FOR SHARE
  `;
  return rows.length === 1;
}

/** As above, for what only its owner may do. */
export async function lockOwnActiveCommunity(
  transaction: Prisma.TransactionClient,
  communityId: string,
  ownerId: string,
): Promise<boolean> {
  const rows = await transaction.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM communities
    WHERE id = ${communityId}::uuid AND status = 'ACTIVE'
      AND owner_id = ${ownerId}::uuid
    FOR SHARE
  `;
  return rows.length === 1;
}

/**
 * Refuses a name that another active community uses, ignoring case and
 * spacing. Holds the name until the transaction ends, so it cannot be taken
 * twice at the same moment. Lock the community itself first.
 */
export async function requireFreeCommunityName(
  transaction: Prisma.TransactionClient,
  name: string,
  exceptId: string | null,
): Promise<void> {
  // PostgreSQL does the lower case on both sides, so they cannot differ.
  const key = name.trim().replace(/\s+/gu, ' ');
  await transaction.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtext('community-name'), hashtext(lower(${key})))
  `;
  const taken = await transaction.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM communities
    WHERE status = 'ACTIVE'
      AND lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = lower(${key})
      AND id IS DISTINCT FROM ${exceptId}::uuid
    LIMIT 1
  `;
  if (taken.length > 0) {
    throw new AppError(
      409,
      'COMMUNITY_NAME_TAKEN',
      'A community with this name already exists. Join it, or choose another name.',
    );
  }
}

/** What makes two names the same. */
export function communityNameKey(name: string): string {
  return name.trim().replace(/\s+/gu, ' ').toLowerCase();
}
