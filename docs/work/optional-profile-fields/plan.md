# Plan: optional profile fields

See [`spec.md`](spec.md).

## Files

- `src/modules/profiles/profile-completeness.ts`: require display name and home
  city (and the photo when its setting is on), and build the message from the
  missing fields. The three callers do not change.
- No migration, route or schema change.

## Tests

- `test/profile-photo-setting.test.ts` (unit): name and city alone pass; each
  missing field, both, and all with the photo give the exact message.
- `test/profile-photo-required.integration.ts`: its accounts lose their birth
  date, biography and languages, so publish, connection request and community
  post are each proven end to end with the minimum profile.
- `test/trip-management.test.ts`: test renamed; same assertion.
- The existing `AGE_RESTRICTION` test in `test/profiles.test.ts` stays as it is.

## Docs

README, `docs/backend-remaining-work.md` and `docs/roadmap.md`, including an
open entry to restore an age check before public launch.

## Risks

- Clients must react to the code, not the message text. The Flutter app does.
- No age check while the birth date is optional (spec D1, accepted by the owner
  for testing).

## Changes from the plan

None. The owner's change to the approval rules in `AGENTS.md` is a separate
commit on the same branch.
