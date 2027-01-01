# Backend remaining work

Status recorded 2026-12-21. This is a working engineering checklist, not a
claim that the backend is launch-ready or a percentage-complete estimate.
Frontend/UI implementation belongs to the Flutter developer.

## Already implemented

- Member-made communities and stories: any member with a complete profile can
  create a community (`POST /communities`), which is public at once, and edit,
  illustrate or close it. Posting and commenting now need following it first
  (`403 COMMUNITY_MEMBERSHIP_REQUIRED`). Posts no longer need a title, can hold
  up to 4 photos (`POST /community-images`), and can be marked as helpful. The
  owner can remove posts and comments in their community. Administrators can
  archive a member-made community while it has content. One migration that only
  adds; unused photos are deleted by the account cleanup worker. See the
  [spec](work/member-communities/spec.md). Still open: moderators chosen by the
  owner, removing a member, pinned posts, reporting a whole community.

- Share a trip with a community: `destinationName` says where a trip goes and
  the new optional `sharedCommunityId` shares it with any one active community,
  because communities are groups of people, not places. Nothing is linked
  automatically any more. `GET /communities/:slug/feed` mixes shared trips and
  posts. The older `communityId` request still works. One migration relaxes the
  destination constraint; no backfill. The Flutter app needs the
  [integration guide](work/share-trip-with-community/flutter-integration.md).

- CORS methods (part of item 35): allowed web origins can now send `PUT`,
  `PATCH` and `DELETE`, not only `GET`, `HEAD` and `POST`. Before this,
  browsers blocked every edit, upload and removal from the web app and the
  admin panel. Production proxy settings are still open.
- Admin API index: [docs/admin-api.md](admin-api.md) lists all 28 admin
  endpoints with who may call them, their own rate limits and source files,
  plus how accounts become staff and the shared errors. `/docs` groups them
  under seven "Admin: ..." headings at the end. The code stays grouped by
  feature; a test keeps the index, the tags and the API in sync.
- Community cover images (fifth admin panel step): administrators upload or
  replace a hub's cover (`PUT /admin/communities/:communityId/cover-image`,
  multipart with `expectedVersion`, `reason` and `image`) and remove it
  (`DELETE`, any status). Covers are 1600x900 WebP without metadata, stored
  in the public bucket, and shown as `coverImageUrl` on public and admin
  community responses (not on trip or post destination objects). Changes are
  version-checked under a row lock and audited as `COVER_IMAGE_SET` and
  `COVER_IMAGE_REMOVED`.
- Dependency security update (December 2026 advisories, PR #69): CI's high-severity
  audit gate passes again. In-range patches for `cross-spawn`,
  `websocket-driver`, Vite, `fast-xml-parser`, `semver` and dev tooling; an
  in-range Firestore update; and an `effect` 3.22.6 override for the Prisma
  CLI. Two moderate `glob`/`minimatch` findings under Swagger UI are accepted
  and documented in [dependency security](dependency-security.md).
- Admin account detail (fourth admin panel step, PR #67): staff can open
  one account's moderation detail (`GET /admin/users/:userId`). It shows the
  account state and deletion dates, verified-contact flags (never the
  values), active restrictions without reasons, counts of reports about the
  account, filed by it and claimed by it, content counts, and blockers as a
  number. Administrators also see open data requests. Reports on the
  account's content are not linked to it, even as a count. Opening a report
  stays the audited way to see whose content it is. Two filters:
  `GET /admin/reports?userId=` (account reports only) and
  `GET /admin/moderation-actions?targetType=&targetId=`. No migration; views
  are not audited.

- Admin actions on data requests (third admin panel step, PR #66):
  administrators can mark an `ACCESS` request completed with an internal note
  (`POST /admin/data-requests/:requestId/complete`). The note is a
  `DATA_REQUEST_COMPLETED` audit action linked to the request
  (`dataRequestId`, one per request); users see only `COMPLETED` and
  `completedAt`. Deletion requests stay automatic (`409
DATA_REQUEST_AUTOMATIC`), cancelled ones give `409 DATA_REQUEST_NOT_OPEN`,
  and repeats change nothing. The admin list gains a `type` filter,
  `completedById` and `completionActionId`. Two migrations; no notification.

- Staff role management (second admin panel step, PR #65): administrators
  can make an active account a moderator or remove the role, with a reason.
  Own account and administrators are protected; repeats change nothing;
  races give `409 USER_STATE_CHANGED`. Each change is a `STAFF_ROLE_GRANTED`
  or `STAFF_ROLE_REVOKED` action with the administrator as actor. Claimed
  reports stay claimed and are counted (`claimedReportCount`); releasing
  them automatically is deferred. `ADMIN` is still granted only with the CLI.

- Admin user search (first admin panel step, PRD §6.4 and FR-15, PR #64):
  staff can find an account's ID by exact ID or part of the display name, with
  status and role filters (`GET /admin/users`), or by an exact stored email or
  phone (`POST /admin/users/lookup`). Results carry only status, role,
  restrictions and open report count, never contacts. Contacts stay out of
  URLs and logs; successful lookups are audited as `USER_LOOKED_UP` (one
  additive enum migration). Name searches are not audited.

- Server-startup test deadline (PR #63, found as C2-1 in the admin user search
  review): `test/server-startup.test.ts` starts six real servers at once, and
  under full-suite load their startup sometimes passed the 45 s child deadline.
  Each child now gets 120 s and the hook 150 s; every assertion is unchanged,
  and a child still running at the deadline is killed and fails. The cause
  (resource contention during startup) is likely, not proven. Test-only.

- Duplicate submissions (PR #61): following a community or blocking a user twice at the
  same moment, such as a double-tap, returned `500` because Prisma's upsert
  with an empty update reads before inserting. Both now insert-or-ignore and
  then read the row, so every duplicate gets `200` with the original time. The
  upserts for push devices, profiles, profile photos, mark-read and mute already
  send one atomic insert. Accepting a request still reads first, but its
  serializable transaction retries and maps a clash to `409`; a new test that
  accepts two requests at once on a trip without a room saw no `500` in 5
  rounds. Its code is unchanged.

- Hosted Firebase credentials (roadmap item 28, PR #60, from PR #44): the server can
  read the Firebase service-account key from one secret variable,
  `FIREBASE_SERVICE_ACCOUNT_JSON`, for hosts such as Railway that have no
  secret files. It checks the value offline at startup and refuses to start
  with a fixed reason if it is malformed; the value is never logged. A revoked
  key is only detected by a live sign-in. Setting up Railway and the real key
  is item 29. See [hosted credential setup](firebase-hosted-credentials.md).

- Flaky tests (roadmap item 39, PR #59): `test/rate-limit.test.ts` now starts each
  test's app in `beforeAll`, so app startup no longer counts against the 5 s
  test limit. Setup hooks get 30 s in unit tests and 60 s in integration tests;
  test bodies keep 5 s and 15 s, and nothing is retried. No production code
  changed. The integration hook timeouts were not reproduced; the cause (app
  startup plus data setup in `beforeAll` on a busy machine) is likely, not
  proven.

- Rounding disclosure (PRD §11.2): expense responses show `rounding`
  (`remainderPaise`, `baseSharePaise`) and a per-share `roundingPaise`, so an
  uneven equal split says which members absorbed the leftover paise. The own
  view (`/expenses/me`) adds only `ownRoundingPaise`. The assignment rule is
  unchanged. No migration: it is worked out from the stored shares.

- Publish confirmation (PRD §7.2): every publish, including republishing a
  paused trip, requires `confirmsPersonalPlan: true`, meaning the owner
  confirmed the plan is personal, accurate and not a commercial tour listing.
  The trip stores the latest confirmation time and wording version, shown to
  the owner, in the data export and to moderators, never publicly. Trips
  published earlier are not backfilled. The Flutter client must send
  `confirmsPersonalPlan` when it connects to the publish endpoint.

- Settlement method (PRD §11.5): an optional `method` of up to 50 characters
  on settlement records, such as "UPI" or "Cash". At most 3 digits, so PINs,
  OTPs and card or account numbers are refused. Set only when recording; shown
  with every settlement and in the data export, never in notifications.

- Expense note (PRD §11.1): an optional private `note` of up to 500 characters
  on expenses. Omitting it on edit keeps the current note; `null` or `""`
  clears it. It is recorded in the revision history and the data export.

- Former-member expense payer (PRD §11.1): a member who left or was removed,
  with an active account, can be the payer of a new expense. New participants
  stay current members.

- Optional profile fields (PRD §5.4): publishing trips, connection requests and
  community contributions need only a display name and home city; birth date,
  biography and languages are optional for now. `PROFILE_INCOMPLETE` messages
  name only the missing fields. Users are not asked to
  confirm their age (owner's decision, 2026-12-29); the privacy policy will
  cover it. An entered birth date under 18 is still refused.

- Required profile photo (PRD §5.4): with `PROFILE_PHOTO_REQUIRED=true`,
  publishing trips, connection requests and community contributions also need
  a profile photo. Off by default; the API refuses to start with it on unless
  photo storage (R2) is fully configured. Turning it on is a founder decision
  recorded in the [setup checklist](backend-setup-checklist.md).

- Feature restrictions (PRD §6.4): staff can block connection requests,
  community posting, trip publishing or messaging for 1–90 days or until
  lifted, directly or from a report. Checked inside each action's transaction;
  the account is notified and can list its active restrictions. See
  [feature restrictions](../README.md#feature-restrictions).
- Moderation notices (PRD §12): removing a trip, post, comment or message, and
  suspending or restoring an account, notify the affected user in-app. Suspended
  accounts get `403 ACCOUNT_SUSPENDED`. Notices carry no reason text or staff
  identity. See [moderation notices](../README.md#moderation-notices).
- Trip date windows (PRD §7.1): a trip can be exact dates or "any N days"
  within a window of up to 92 days, optionally weekends only. See
  [rules and search behaviour](trip-date-windows.md).
- Trip-status filter (PRD §7.3): closed as a documented decision, not new code.
  Public search only ever returns `PUBLISHED` and `FULL` trips, so the PRD's
  "trip status" and "group availability" filters choose between the same two
  states. `availableOnly=true` (open trips with a free place) covers both, and
  each result's `status` lets clients show a "Full" badge. A full-trips-only
  view was not added: no product need was identified, and a second overlapping
  filter would allow contradictory combinations. Revisit if the Flutter filter
  design needs it.
- Home discovery: recent public posts across all communities and a transparent
  `activity` sort for communities. See [contract and rules](home-discovery.md).
- Public-text privacy: reject supported disclosures in public-facing writes and
  mask matching legacy text in public responses without rewriting stored content.
  See [scope, behavior and limits](public-text-privacy.md).
- Atomic connection-request quota: serialize the rolling 20-per-requester limit
  with request/notification creation in PostgreSQL. See [rules and tests](connection-request-limits.md).
- Trip-change history: structured, private, transactional history of material
  trip-plan/status/group changes. See [contract](trip-change-history.md).
  Its migration is part of the existing 34-migration baseline.
- Administrator metrics: private operational counts/status breakdowns and rolling
  creation windows. See [definitions and access rules](admin-metrics.md). This is
  not an admin dashboard or the PRD's full product-success measurement.

## Feature/decision work still open

- The initial operational admin counts are already implemented.
  Daily/monthly engagement, conversion funnels or historical series are not
  included; confirm a product need and privacy/retention decisions before adding
  tracking. They are not silently treated as required MVP features.
- Moderation follow-up: founders must agree severity/escalation, appeals and
  response expectations, including whether moderation notices explain the
  reason. Existing report review/removal is not a complete operational
  moderation policy. Implement any agreed workflow gaps separately.
- Automatic limits for new accounts (PRD §9.2): request limits apply to every
  account equally; stricter limits for new accounts are not built. Moderator
  feature restrictions cover abusive accounts.
- Account/policy notice coverage: decide which notices are mandatory versus
  optional and approved content/version rules. Existing policy acceptance and
  opt-in email preferences do not settle these decisions.
- Recheck PRD-to-API coverage at the end, including edge cases across features.

## Deferred external integrations and launch checks

Maintain the detailed [external setup checklist](backend-setup-checklist.md).
It includes real email provider/domain and unsubscribe/bounce handling, live
Firebase/FCM and storage checks, approved policy URLs/versions, production
hosting/secrets/HTTPS/CORS, backups and restore, monitoring, security/load tests
and final API integration. These require separate verification, not just PRs.

No new external key is required for these public-text safeguards. Keep all service-account
files and provider secrets outside Git and chat. Complete feature work first,
then prepare the agreed provider/setup list together as requested by the founders.
