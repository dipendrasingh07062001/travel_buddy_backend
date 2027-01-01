# Plan: member-made communities and stories

## Files

- `prisma/schema.prisma` and migration `20270101100000_member_communities`:
  three columns on `communities`, tables `community_post_images` and
  `community_post_helpful`. Nothing is dropped or rewritten.
- `src/modules/communities/member-community.{repository,service,routes}.ts`:
  create, edit, cover and close. Kept apart from the administrator's routes,
  which have other rules.
- `community-membership.ts`: the shared "must have joined" check.
- `community-post.{select,schema}.ts`: one select and one response schema for
  every place that lists posts.
- `community-image.repository.ts`: photo upload and the clean-up of unused
  photos, run by the existing account cleanup worker.
- `community-lock.ts`: `keepDestinationNames` moved here; both administrator
  and owner edits need it.
- Changed: community and community-content modules, community administration,
  storage uploads, trip presenter, account erasure, data export, moderation
  report detail, profile activity, `app.ts`.

## Tests

- New `test/member-communities.integration.ts`: the acceptance criteria.
- Existing tests that post or comment now follow the community first. Fixtures
  gain the new fields.

## Docs

`README.md`, `docs/admin-api.md`, `docs/backend-remaining-work.md`,
`docs/roadmap.md`.

## Risks

- **Older clients** get a 403 when posting without following. Only the error
  is new; the message says to join first.
- **Spam communities:** limits, the policy and profile gates, the text check,
  account restrictions and the administrators' archive.
- **Races:** creating, joining, closing and archiving take the same lock.

## Changes from the plan

- The admin panel refuses to archive a community with content by itself, so it
  needs a small change before staff can use the new rule there. Not part of
  this branch.
