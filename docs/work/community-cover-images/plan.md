# Community cover images: plan

Implements the approved `spec.md` (owner approved the spec and D1–D5 on
2026-12-04). Branch `feature/community-cover-images`, from `main` at
`b54b902`.

One correction to the spec, made with this plan: the multibyte boundary case
said "1000 `é` or emoji". `cleanAdminReason` counts UTF-16 units, so an emoji
counts as two characters. The case now uses 1000 `ह` (3 bytes each, 3000
bytes). 1000 UTF-16 units are never more than 4000 bytes in UTF-8, so the
4000-byte field limit always fits a valid reason.

## Files to change

### Data

- **`prisma/schema.prisma`**
  - `CommunityAdminActionType` gains `COVER_IMAGE_SET` and
    `COVER_IMAGE_REMOVED`.
  - `Community` gains
    `coverImageStorageKey String? @map("cover_image_storage_key") @db.VarChar(500)`.
- **Migration `prisma/migrations/20261204120000_community_cover_images/migration.sql`**,
  generated with `prisma migrate diff`, then a comment and the CHECK added by
  hand:

  ```sql
  -- Administrators can give a destination community one cover image.
  ALTER TYPE "CommunityAdminActionType" ADD VALUE 'COVER_IMAGE_SET';
  ALTER TYPE "CommunityAdminActionType" ADD VALUE 'COVER_IMAGE_REMOVED';

  ALTER TABLE "communities" ADD COLUMN "cover_image_storage_key" VARCHAR(500);

  ALTER TABLE "communities"
    ADD CONSTRAINT "communities_cover_image_storage_key_check"
    CHECK ("cover_image_storage_key" IS NULL
      OR length(btrim("cover_image_storage_key")) > 0);
  ```

  Nothing in the migration uses the new enum values, so they can share it
  with the column. Afterwards `prisma migrate deploy`, `prisma generate`, and
  the diff must print an empty migration.

### Reading the upload: `src/storage/uploads.ts`

A new exported helper next to `readSingleUpload`:

```ts
export interface FieldsAndFile {
  fields: Map<string, string>;
  file: Buffer;
}

export async function readFieldsAndFile(
  request: FastifyRequest,
  options: {
    fieldNames: readonly string[]; // each exactly once, before the file
    fileField: string;
    maximumFileBytes: number;
    maximumFieldBytes: number;
    invalid: () => AppError; // the route's 400 error
  },
): Promise<FieldsAndFile>;
```

- Not multipart: `415 UPLOAD_REQUIRED` (same message style as
  `readSingleUpload`).
- Reads with
  `request.parts({ limits: { fields: n, files: 1, parts: n + 1, fieldSize: maximumFieldBytes, fileSize: maximumFileBytes } })`.
  These per-request limits deep-merge over the global registration
  (`fields: 0`, `parts: 1`), which stays unchanged for every other route.
- There are two kinds of problem (P1-1):
  - **Deferred problems** are found by the helper while parts keep coming.
    The first one is recorded and the loop goes on, so later file parts that
    the iterator yields are still read to the end with `toBuffer()` (bounded
    by the 10 MB limit). Deferred problems, all `options.invalid()` unless
    stated:
    - a field whose name is not in `fieldNames`, or one already seen;
    - a field after the file;
    - a field with `valueTruncated`, or a value that is not a string (a JSON
      field parsed to an object, number, `null` or similar);
    - the file arriving before every field was seen (a missing field);
    - a file under another name: `400 UPLOAD_MISSING`, as in
      `readSingleUpload`.
  - **Terminal errors** are thrown by the iterator's `next()` or by a file's
    `toBuffer()`. Both calls sit in one `try`. A terminal error ends the
    helper's consumption: the loop exits and the parts iterator is never
    called again. This does not by itself stop the plugin's parser (on a
    limit, the plugin cleans up but leaves the request pipe running);
    Fastify sends the error response either way. Terminal errors are
    mapped:
    - `FST_REQ_FILE_TOO_LARGE`: `413 UPLOAD_TOO_LARGE` (existing message);
    - `FST_FIELDS_LIMIT`, `FST_FILES_LIMIT`, `FST_PARTS_LIMIT`,
      `FST_INVALID_JSON_FIELD_ERROR` (a malformed or truncated
      `application/json` field, which would otherwise be `406`) and
      `FST_PROTO_VIOLATION` (a field named `__proto__` or similar):
      `options.invalid()`;
    - anything else is rethrown unchanged.
- **Which error wins:** the first recorded problem, deferred or terminal.
  If a deferred problem was recorded before a terminal error, the deferred
  one is thrown.
- After a loop with no problem: no file gives `400 UPLOAD_MISSING`; a missing
  field gives `options.invalid()`.
- The helper does not promise to read every byte of a rejected body; it
  promises that every rejected request gets its response. The unit tests
  check this for each rejection, including a large chunked file after a
  rejected field.

`processCommunityCover(body)` is added beside `processProfilePhoto`: the same
`reencode` with `resize(1600, 900, { fit: 'cover', position: 'centre' })`,
WebP, `415 UNSUPPORTED_IMAGE` when it cannot be decoded.

### Storage: `src/storage/object-storage.ts`

`deleteObjectQuietly` returns `Promise<boolean>` (`true` deleted, `false`
failed and logged). Existing callers ignore the value; nothing else changes.

### Communities

- **`community-admin.repository.ts`**
  - `adminCommunityInclude` is unchanged; `coverImageStorageKey` comes with
    the row.
  - A shared `lockCommunity(transaction, id)` runs the existing
    `SELECT ... FOR UPDATE` and returns the row or `404 COMMUNITY_NOT_FOUND`.
    `changeCommunityStatus` keeps its own query; it is not refactored.
  - `setCommunityCoverImage(actorId, id, expectedVersion, key, reason, hooks = {})`:
    one transaction; lock; require `ACTIVE` and the version, else
    `stateConflict()`; update the key and `version + 1`; create
    `COVER_IMAGE_SET` with `details: { replaced }`; then the test-only
    `hooks.beforeCoverCommit?.()`, which can throw to force an unexpected
    failure after both writes. Returns `{ community, previousKey }`.
  - `removeCommunityCoverImage(actorId, id, expectedVersion, reason)`: one
    transaction; lock; version check first
    (`409 COMMUNITY_VERSION_CONFLICT`), then no cover gives
    `409 COMMUNITY_COVER_MISSING`; any status is allowed; clear the key,
    `version + 1`; create `COVER_IMAGE_REMOVED` with
    `details: { objectDeleted: null }`. Returns
    `{ community, previousKey, actionId }`.
  - `recordCoverObjectDeletion(actionId, deleted)`: updates that action's
    `details` to `{ objectDeleted: deleted }`.
- **`community-admin.service.ts`**: `parseExpectedVersion(raw)`; accepts
  any string of decimal digits only (`/^\d+$/`) whose value is from 1 to
  2147483647, as the spec says. Leading zeros are allowed: `01` is `1`. The
  value is taken from `/^0*(\d{1,10})$/` before `Number()`, so a long run of
  zeros cannot lose precision, and anything longer is out of range. Else
  `400 INVALID_COVER_UPLOAD`. The reason goes through the existing
  `cleanAdminReason`.
- **`community-admin.routes.ts`**
  - `registerCommunityAdminRoutes(app, auth, storage, options = {})`.
    `CommunityAdminRouteOptions { recordCoverObjectDeletion?, coverHooks? }`
    lets a test force the audit finalization to fail, or force a failure
    inside the upload transaction (`coverHooks.beforeCoverCommit`). The
    defaults are the repository function and no hooks.
  - `presentAdminCommunity(record)` drops `coverImageStorageKey` and adds
    `coverImageUrl: publicObjectUrl(key)`. Every admin community response
    (list, detail, create, update, archive, reactivate, merge, and the two
    new routes) goes through it. `adminCommunitySchema` requires
    `coverImageUrl` (string or null).
  - **`PUT /admin/communities/:communityId/cover-image`**:
    `config.rateLimit { max: 20, timeWindow: '1 hour' }`,
    `consumes: ['multipart/form-data']`, params schema, response schema.
    Order: `adminIdentity` → `requireStorage` (503 before reading) →
    `readFieldsAndFile` (fields `expectedVersion`, `reason`; file `image`;
    10 MB; 4000 bytes; invalid `400 INVALID_COVER_UPLOAD`) →
    `parseExpectedVersion` and `cleanAdminReason` → `processCommunityCover` →
    `putObject` (public bucket, key
    `community-covers/<id>/<randomUUID()>.webp`,
    `public, max-age=31536000, immutable`) → `setCommunityCoverImage`. On
    any error from that call, `deleteObjectQuietly` the new key and rethrow
    the original error. After success, `deleteObjectQuietly` the previous
    key.
  - **`DELETE /admin/communities/:communityId/cover-image`**: JSON body
    `{ expectedVersion, reason }` with `changeProperties`,
    `additionalProperties: false`. Order: `adminIdentity` →
    `requireStorage` → `removeCommunityCoverImage` →
    `deleteObjectQuietly(previousKey)` → `recordCoverObjectDeletion` inside
    `try`; a failure logs
    `warn({ err, communityId, actionId }, 'Could not record cover object deletion')`
    and the response is still `200`. The spec sets no separate limit, so it
    keeps the global 100 per minute.
- **`src/app.ts`**: `BuildAppOptions` gains
  `communityAdmin?: CommunityAdminRouteOptions`; `storage` and
  `options.communityAdmin` are passed to `registerCommunityAdminRoutes`.
- **Public responses**
  - `community.types.ts`: `CommunitySummaryRecord` gains
    `coverImageStorageKey: string | null`.
  - `community.repository.ts`: `communitySelect` gains
    `coverImageStorageKey: true` (list, detail and followed all use it).
    `publicPostSelect.community` is unchanged.
  - `community.presenter.ts`: `presentCommunity` adds
    `coverImageUrl: publicObjectUrl(community.coverImageStorageKey)`.
    `presentPublicDestination` is unchanged.
  - `community.routes.ts`: `communitySchema` requires `coverImageUrl`
    (string or null).

## Tests

### Unit: `test/cover-upload.test.ts` (new, no database)

A small Fastify app with `@fastify/multipart` registered with the same
global limits as `src/app.ts`, and one route calling `readFieldsAndFile`
like the cover route. A local `multipartParts` builder makes bodies with
fields and files in any order. Cases:

- valid bodies with the fields in both orders;
- `400 INVALID_COVER_UPLOAD` for:
  - a missing field, a duplicated field, an unknown field;
  - a field after the file, a second file (files limit), a fourth part
    (parts limit);
  - three fields before the file (`FST_FIELDS_LIMIT` before the file is
    yielded);
  - a value over 4000 bytes (truncated);
  - an `application/json` field that is malformed, one over 4000 bytes, and
    one that parses to an object (not a string);
  - a field named `__proto__` (`FST_PROTO_VIOLATION`);
- a value of exactly 4000 bytes is accepted;
- not multipart gives `415 UPLOAD_REQUIRED`; no file gives
  `400 UPLOAD_MISSING`; a file over the limit gives `413 UPLOAD_TOO_LARGE`;
- the first problem wins: a duplicated field followed by a file over 10 MB
  gives `400 INVALID_COVER_UPLOAD`, not `413`;
- each rejected request gets its response within the 5 s test timeout,
  including an unknown field followed by a 2 MB file (far over the stream's
  high-water mark, so it arrives in many chunks);
- a second route using `readSingleUpload` still rejects a text field, so the
  global limits are unchanged for other routes.

Also in this file: `parseExpectedVersion` accepts `1`, `2147483647`, `01`
(as `1`) and `0000000000002147483647`; it rejects `0`, `000`, `-1`, `1.5`,
`abc`, ` 1`, `1e3`, the empty string and `2147483648`.
`processCommunityCover` gives a 1600×900 WebP without EXIF from a JPEG with
GPS EXIF made with `sharp`, and `415 UNSUPPORTED_IMAGE` for random bytes, a
truncated JPEG and a GIF;
`presentCommunity` and `presentAdminCommunity` give `coverImageUrl: null`
without `R2_PUBLIC_BASE_URL` (env switched with `vi.mock`).

`test/communities.test.ts`: the `CommunitySummaryRecord` fixtures gain
`coverImageStorageKey`, with one public-response assertion of
`coverImageUrl`.

### Integration: `test/community-cover-images.integration.ts` (new)

Own users and communities, all with `randomUUID()`.
`vi.mock('../src/config/env.js')` sets `R2_PUBLIC_BASE_URL` to
`https://media.example.test`. Warnings are captured with a `Writable` logger
stream, as in `admin-account-detail.integration.ts`. Images are made with
`sharp` in the test.

**Rate-limit isolation (P1-2).** The PUT limit is 20 per hour per account,
and the limiter keys by account. So each `describe` group gets its own fresh
admin account from a `newAdmin(label)` helper (user plus auth account, IDs
recorded for cleanup). The production limiter is kept. Request budget per
group, PUT requests only: callers 0 (the admin is not used), upload 3,
replace 2, unsupported image 3, database failures 6, forced transaction
failure 2, reason 3, removal 6, responses 2, lifecycle 6, concurrency 2,
rate limit 21. Every group stays at or under 20 except the rate-limit
group, which is meant to exceed it.

**Storage isolation (P1-4).** Each group builds its app with a fresh
`MemoryStorage` (or a subclass that fails deletes on demand), and closes it
in its own `afterAll`. Object assertions check the case's own keys under
`community-covers/<communityId>/`, so a deliberately left orphan cannot
affect another case.

**Community isolation (P1-4).** Each group creates its own communities.
Archive cases use fresh, empty communities, because a follow, trip or post
makes archive return `409 COMMUNITY_NOT_EMPTY`. The public-response group
has its own community with a follow, a trip and a post.

- Callers: no token, invalid token and revoked token give `401` (the
  revoked-token verifier from `admin-users.integration.ts`); a member gives
  `403 STAFF_ONLY`, a moderator `403 ADMIN_ONLY`, for both PUT and DELETE.
- Upload: JPEG, PNG and WebP each `200`. The stored object is a 1600×900
  WebP without EXIF; the key matches the pattern; the cache-control is right;
  `coverImageUrl` is the public URL; `version` went up by 1;
  `COVER_IMAGE_SET` has `details: { replaced: false }` and no key or URL.
- Replace: `replaced: true`, the old object is gone, the new one is stored.
- Unsupported image (P1-3): random bytes, a truncated JPEG and a GIF each
  give `415 UNSUPPORTED_IMAGE`; the version, the key, the action count and
  the stored objects are unchanged.
- Database step fails: a stale version, an archived community and an unknown
  community give `409`, `409` and `404`, with no new object stored. With
  deletes failing, a stale version still gives the original `409`, a warning
  is logged, and the object is left behind.
- Forced transaction failure (P1-3): an app whose `coverHooks.beforeCoverCommit`
  throws after both writes. The response is the standard `500` body
  (`INTERNAL_SERVER_ERROR`, "An unexpected error occurred."), which hides
  the message by design; the captured `Request failed` log holds the
  injected error, which proves the original error survived the cleanup. The
  uploaded object is deleted, and the key, the version and the action count
  are unchanged (rolled back). With deletes also failing, the response and
  the logged error are the same, a delete warning is logged too, and the
  object is left behind.
- No storage (`storage: null` app): PUT and DELETE give `503`, and the cover
  is kept.
- Reason: 1000 `ह` accepted; 1001 `ह` and a 9-character reason give
  `400 INVALID_ADMIN_REASON`.
- Removal: clears the cover, `version + 1`, the object is deleted, the
  action ends with `objectDeleted: true`. It works on an archived
  community. No cover gives `409 COMMUNITY_COVER_MISSING`. A stale version
  gives `409`. Deletes failing: `200`, cover cleared, warning logged,
  `objectDeleted: false`. Finalization failing (forced through
  `recordCoverObjectDeletion`): `200`, cover cleared, warning logged with the
  action ID, `objectDeleted: null`.
- Public responses: `GET /communities`, `GET /communities/:slug` and
  `GET /me/followed-communities` show `coverImageUrl`; a trip's and a post's
  destination object has no `coverImageUrl`.
- Admin responses: list, detail, create, update, archive, reactivate, merge
  and both cover routes have `coverImageUrl`; no response body contains
  `coverImageStorageKey` (checked on the raw payload).
- `GET /admin/community-actions` lists both new action types.
- Lifecycle: archiving keeps the key and hides the community from the public
  list; reactivating shows the same URL; after a merge both keys are kept,
  the old slug's detail shows the canonical cover, and `DELETE` on the
  duplicate leaves the canonical cover; an upload with the version from
  before an archive or a merge gets `409` with its object deleted.
- Concurrency: two uploads with the same `expectedVersion` through
  `Promise.all`: one `200`, one `409`, one stored object, one
  `COVER_IMAGE_SET` action. The row lock decides the order, so no test hook
  is needed.
- Rate limit: the second admin sends 20 requests that fail fast (not
  multipart, `415`), then the 21st gets `429`. The limiter counts every
  request, so no images are processed.
- Migration: inserting a blank key with raw SQL fails with the CHECK.

Cleanup (P1-4): every app is closed. Then, in foreign-key order:
community admin actions whose `communityId` or `targetCommunityId` is one of
the test's communities; follows, trips and posts; `mergedIntoId` set to
`null` on the test's communities (the self-reference is `Restrict`, as in
`test/community-admin.integration.ts`); the communities; the auth accounts
and users, including every admin from `newAdmin`.

`test/community-admin.integration.ts` keeps passing; its admin responses now
include `coverImageUrl: null`.

## Docs

- **README**:
  - "Destination communities": the public `coverImageUrl` field.
  - "Destination administration": both routes, the multipart fields, the
    image rules (JPEG/PNG/WebP, 10 MB, 1600×900 WebP, metadata stripped),
    the rights note (no credit field), the takedown steps (`DELETE`, then a
    CDN cache purge of the URL), and orphan recovery (the warning's key, or
    the `community-covers/<id>/` prefix, deleted in R2).
- **`docs/roadmap.md`**: this item's status; the older "Community cover
  images" row (line 75) points to it.
- **`docs/backend-remaining-work.md`**: "Already implemented" and the
  current milestone.
- After building, "Changes from the plan" is added here.

## Risks

- **A rejected request never gets its response.** Every file part that is
  yielded is read to the end; when the iterator itself fails, the loop ends
  and the error response is sent without resuming it. The unit tests check
  that every rejection, including one followed by a large chunked file,
  gets a response.
- **Other upload routes.** The limits are passed per request only; the
  global registration is unchanged, and a unit test plus the existing upload
  tests confirm it.
- **Response shape.** `coverImageUrl` is a new field on public and admin
  community responses, not a breaking change. The raw key is stripped in the
  presenters and is not in any schema.
- **Orphans.** A crash between storing and committing, or a failed delete,
  can leave an object; the spec accepts this with a logged warning and a
  README step.
- **Enum in a transaction.** The new values are not used in the migration,
  so `ALTER TYPE ... ADD VALUE` is safe there (PostgreSQL 12+).

## Changes from the plan

- **Migration name:** `20261221120000_community_cover_images` (the build date)
  instead of `20261204120000`.
- **Test helper:** the multipart builder with mixed fields and files is
  `multipartParts` in `test/helpers/multipart.ts`, shared by both new test
  files, instead of a local copy.
- **`presentAdminCommunity` is exported** so the unit tests can check the URL
  and the stripped key without a database.
- **No-token `DELETE` test** sends a valid JSON body. Fastify validates the
  body before the handler, so an empty body gives `400` before
  authentication, as on every other admin community route.
- **Per-group apps:** each `describe` group also builds its own app (a fresh
  `MemoryStorage` and logger stream), which additionally gives it its own
  rate-limit store; the per-group admin accounts from `newAdmin` are kept as
  planned.
