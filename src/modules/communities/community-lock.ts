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

// Trips from older clients name their destination only through the community,
// and are hidden once it is archived. Writing the name down keeps them public.
export async function keepDestinationNames(
  transaction: Prisma.TransactionClient,
  community: { id: string; name: string },
): Promise<void> {
  await transaction.trip.updateMany({
    where: { communityId: community.id, destinationName: null },
    data: { destinationName: community.name },
  });
}
