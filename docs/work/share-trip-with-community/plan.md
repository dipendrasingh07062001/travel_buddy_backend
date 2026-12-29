# Plan: share a trip with a community

See [`spec.md`](spec.md).

## Files

- `prisma/schema.prisma` (comment) and migration
  `20261229150000_share_trip_with_community`: relax the check constraint.
- `src/modules/trips/trip-management.service.ts`: `createPlacement` and
  `updatePlacement` replace `resolveDestination`; auto-linking is removed.
- `src/modules/trips/trip-management.repository.ts`: `COMMUNITY_POSTING` check
  inside the create and update transactions.
- `src/modules/trips/trip-destination.ts`, `trip.presenter.ts`,
  `trip.routes.ts`: new field, `sharedCommunity`, and a typed name wins over
  the community as the destination.
- `src/modules/trips/trip.repository.ts`: separate destination and community
  filters.
- `src/modules/communities/`: feed endpoint, repository method and presenter.
- `connections`, `profiles`: destination rules for trips that have both.

## Tests

- Unit: `trip-management.test.ts`, `communities.test.ts`.
- Integration: new `share-trip-with-community.integration.ts`;
  `custom-trip-destinations.integration.ts` now expects no auto-linking.

## Docs

README, `docs/home-discovery.md`, `docs/backend-remaining-work.md`,
`docs/roadmap.md`, and [`flutter-integration.md`](flutter-integration.md).

## Risks

- **Live app:** typing "Manali" without choosing the suggestion no longer puts
  the trip in that community. Choosing the suggestion still does. This is the
  requested behaviour, but the app has no sharing control until it is updated.
- **Rollback:** once a trip has both a destination and a community, the old
  constraint cannot be restored without changing those rows.
- **Members:** changing only the sharing still sends "Trip plan updated".

## Changes from the plan

None.
