# Community cover images

- **Roadmap:** found later (not in the original 39); fifth and last backend
  admin panel step, after account detail (PR #67). Listed in
  `docs/backend-remaining-work.md` under "Feature/decision work still open".
- **PRD sections:** §6.2 (administrators maintain destination metadata), §14
  FR-15 (authorised staff manage communities with audit logging).
- **Branch:** `feature/community-cover-images`, from `main` at `b54b902`.

## Problem

The Flutter design shows a photo on every community card, but communities
have no image field. Administrators can create, edit, archive, reactivate
and merge communities (`/admin/communities…`), but cannot give one a picture.
The client has no URL to show, so every card falls back to a placeholder.

What exists and is reused:

- **Profile photos** (`PUT /me/profile-photo`):
  - `readSingleUpload` reads one multipart file with a size limit;
  - `sharp` decodes JPEG, PNG or WebP only, with a pixel limit;
  - the image is re-encoded to WebP, which drops all metadata, including GPS;
  - it is stored in the public R2 bucket under a new random key, with an
    immutable cache header;
  - the database points at the new key, then the old object is deleted
    quietly;
  - `publicObjectUrl` turns a key into a URL, or `null` when no public base
    URL is set;
  - without R2 the route gives `503 STORAGE_UNAVAILABLE`.
- **Community administration** (administrators only, fresh token check):
  - every change sends `expectedVersion` (else `409`) and a `reason` of
    10–1000 characters;
  - it bumps `version` and writes a `CommunityAdminAction` with `details`;
  - `GET /admin/community-actions` lists those actions.
- **Public community responses** (`presentCommunity`): the list, the detail
  (`/communities/:slug`) and `/me/followed-communities`.

## Proposed behaviour

### `PUT /api/v1/admin/communities/:communityId/cover-image`

Administrators only (D1), with the same fresh check as the other community
admin routes. 20 requests an hour per account.

- **Request:** `multipart/form-data` with exactly three parts: the two
  text fields, in either order, followed by the image:
  - `expectedVersion`, a text field of decimal digits (a positive whole
    number, at most 2147483647);
  - `reason`, a text field of 10–1000 characters once trimmed. The raw field
    may be at most 4000 bytes, so any reason of up to 1000 characters fits
    even in multibyte UTF-8; the character limit is then checked separately;
  - `image`, one file: JPEG, PNG or WebP, up to 10 MB (D3).

  See "Reading the upload" for how the parts are parsed and validated.

- **Processing:** the image is cropped to 1600×900 (16:9, `cover` fit,
  centred), re-encoded to WebP and stripped of all metadata. Anything else,
  or a file that cannot be decoded, gives `415 UNSUPPORTED_IMAGE`.
- **Storage:** the file is stored in the public bucket at
  `community-covers/<communityId>/<random UUID>.webp`, with
  `cache-control: public, max-age=31536000, immutable`.
- **Database:** in one transaction, with the community row locked:
  - the community must exist (`404 COMMUNITY_NOT_FOUND`), be `ACTIVE`, and
    have the expected `version` (`409 COMMUNITY_VERSION_CONFLICT`, the
    existing code; an archived community gives the same code, as for metadata
    edits);
  - `coverImageStorageKey` is set to the new key and `version` goes up by 1;
  - a `CommunityAdminAction` is written: `COVER_IMAGE_SET` (D2), the reason,
    and `details: { replaced: true | false }`. The details hold no storage
    key and no URL.
- **Afterwards:** the previous cover object, if any, is deleted quietly.
- **Failure:**
  - if the database step fails (conflict, archived, not found or an
    error), the uploaded object is deleted quietly and the original error is
    returned. If that delete also fails, a warning is logged, the object is
    left behind, and the response is still the original error;
  - a process crash between storing and committing can also leave an
    unreferenced object (see "Orphans");
  - without R2 the route gives `503 STORAGE_UNAVAILABLE`, before the upload
    is read.
- **Response:** `200` with the admin community, which gains
  `coverImageUrl`.

### Reading the upload (S1-1)

The API's multipart registration allows one file and no text fields
(`fields: 0`, `parts: 1`). This route alone reads the body with its own
limits, through a new helper next to `readSingleUpload`:

- limits of 2 fields, 1 file and 3 parts, a field value of at most 4000
  bytes, and a 10 MB file. Other upload routes (profile photos, receipts)
  keep the global limits and are not changed;
- parts are read in order. The parse is strict:
  - the first two parts must be the text fields `expectedVersion` and
    `reason`, in either order, each exactly once;
  - the third must be the `image` file;
  - nothing may follow it.
- The whole body is read and checked before anything is stored or the
  database is touched. The image is then processed, stored, and the database
  step runs.

Errors, before any storage or database work:

- not multipart: `415 UPLOAD_REQUIRED` (existing code);
- no `image` file: `400 UPLOAD_MISSING` (existing code);
- a file over 10 MB: `413 UPLOAD_TOO_LARGE` (existing code);
- a file that is not a decodable JPEG, PNG or WebP: `415 UNSUPPORTED_IMAGE`
  (existing code);
- any of the following gives `400 INVALID_COVER_UPLOAD`:
  - a missing, duplicated or unknown field;
  - a field after the file, or a second file;
  - a truncated field value;
  - more parts than allowed;
  - an `expectedVersion` that is not decimal digits for a whole number from
    1 to 2147483647;
- a reason too short once trimmed: `400 INVALID_ADMIN_REASON`, as for the
  other community admin routes (`cleanAdminReason`).

### `DELETE /api/v1/admin/communities/:communityId/cover-image`

Administrators only, with a JSON body `{ expectedVersion, reason }`.

- It works for `ACTIVE` and `ARCHIVED` communities. An archived community is
  hidden, but its object is still reachable at its public URL, so a
  takedown must still be possible.
- With the row locked and the version checked, it clears the key, bumps
  `version` and writes `COVER_IMAGE_REMOVED` with the reason. After the
  commit, the old object is deleted quietly.
- With no cover, it gives `409 COMMUNITY_COVER_MISSING`, and nothing
  changes.
- Without R2 it gives `503 STORAGE_UNAVAILABLE` before any change, so a
  cover is never cleared without an attempt to delete its object.
- **Deleting the object is best effort.** The database change is the
  removal: from the commit on, no response shows the cover. If the object
  delete then fails:
  - a warning is logged with the community ID and the key;
  - the response is still `200`.

  The audit action is written in the same transaction as the removal, with
  `details: { objectDeleted: null }` (outcome not yet known; never `true`
  at this point). After the object delete, the action is updated by its ID
  to `true` or `false`. If that update fails, a warning is logged with the
  action ID and the response is still `200`. An action left at `null` (a
  failed update or a crash in between) means the outcome is unknown, so
  operators treat it like `false` and check R2.

  A repeat `DELETE` gives `409 COMMUNITY_COVER_MISSING`, so the object must
  then be removed by an operator in R2 (see README).

- **Response:** `200` with the admin community.

### Where the cover appears (D4)

`coverImageUrl` (a string, or `null`) is added to:

- `presentCommunity`, and so to `GET /communities`, `GET /communities/:slug`
  and `GET /me/followed-communities`;
- the admin community schema: the admin list, the detail, create, update,
  archive, reactivate and merge responses.

It is not added to the small destination object on trips and posts
(`presentPublicDestination`). Those cards show the trip or post, not the
community. It is `null` when there is no cover, or when the server has no
`R2_PUBLIC_BASE_URL`, as for profile photos.

**Archive, reactivate and merge:**

- **Archiving** keeps the cover. An archived community is not listed
  publicly, so its cover is not shown. Reactivating shows it again.
- **Merging** keeps both covers. The duplicate becomes archived, and
  `GET /communities/:slug` with its old slug already returns the canonical
  community, so it shows the canonical cover. `DELETE` on the duplicate
  removes the duplicate's cover without touching the canonical one.
- Upload, archive, reactivate and merge all lock the community row and check
  its `version`. So an upload racing with any of them either goes first or
  gets `409 COMMUNITY_VERSION_CONFLICT`.

## Data

One migration, `<timestamp>_community_cover_images`:

- `ALTER TYPE "CommunityAdminActionType" ADD VALUE 'COVER_IMAGE_SET'` and
  `'COVER_IMAGE_REMOVED'`. Nothing in this migration uses them, so they can
  share it with the column. PR #66 needed a separate migration only because
  its CHECKs used the new value.
- `ALTER TABLE "communities" ADD COLUMN "cover_image_storage_key"
VARCHAR(500)`, nullable, with
  `CHECK ("cover_image_storage_key" IS NULL OR length(btrim("cover_image_storage_key")) > 0)`,
  the same rule as profile photos.

No backfill: existing communities have no cover, and the client keeps its
placeholder.

## Privacy, safety and abuse

- **Only administrators upload.** These are curated images, not user
  content, so there is no report flow for them.
- **Metadata is stripped** by re-encoding, so no camera location or device
  data is published.
- **Decoding is bounded**: the 10 MB limit and the existing 40-megapixel
  limit are checked before decoding.
- **Metadata is not everything:** stripping EXIF does not remove what the
  picture shows. Administrators must not upload images that show
  identifiable people without consent, private homes or addresses, number
  plates, documents, or anything the public-text rules would refuse.
- **Rights:** administrators upload only images they may publish without a
  credit line: their own photos, or images whose licence allows use without
  attribution. There is no credit field (D5); the README says this.
- **Takedown:** removal works in any status. The database change hides the
  cover at once; deleting the object is best effort. Covers are served with
  a one-year immutable cache, so copies already cached by a CDN or a browser
  can outlive the deletion. Withdrawing those needs a CDN cache purge of that
  URL, which the README describes as an operator step.
- **No raw storage-key field** appears in any API response or in the audit
  `details`. The public URL necessarily contains the object path, which is a
  random UUID and cannot be guessed.
- **Orphans:** a failed delete, or a crash between storing and committing,
  can leave an unreferenced object. A warning is logged where possible, as
  for profile photos. Nothing is retried. The README gives the recovery
  step: find the key from the warning (or the community ID prefix
  `community-covers/<id>/`) and delete the object in R2.

## Out of scope

- Several sizes or responsive variants (one 1600×900 image).
- Crop or focus-point controls.
- Images on trips or posts, and user-uploaded community images.
- A credit or licence field.
- Cleaning up existing orphaned objects.

## Acceptance criteria

- [ ] Upload, callers:
  - [ ] no token, an invalid token or a revoked token gives `401`;
  - [ ] a user gives `403 STAFF_ONLY`, and a moderator `403 ADMIN_ONLY`.
- [ ] Upload, success:
  - [ ] an administrator uploading a JPEG, a PNG and a WebP each gets `200`;
  - [ ] the stored object is a 1600×900 WebP with no EXIF data (checked
        with `sharp` metadata on the stored bytes, from a JPEG with GPS
        EXIF);
  - [ ] the key matches `community-covers/<id>/<uuid>.webp`, with the
        immutable cache header;
  - [ ] the response's `coverImageUrl` is the public URL, and `version` is
        one higher.
- [ ] Replacing a cover:
  - [ ] it deletes the previous object and writes `COVER_IMAGE_SET` with
        `replaced: true`;
  - [ ] the first upload writes `replaced: false`;
  - [ ] the action's `details` contain no key or URL.
- [ ] Upload, errors:
  - [ ] a stale `expectedVersion` gives `409`, with the new object deleted
        and the old cover unchanged;
  - [ ] an archived community gives `409`, with the new object deleted;
  - [ ] an unknown community gives `404`, with the new object deleted;
  - [ ] a short reason gives `400 INVALID_ADMIN_REASON`;
  - [ ] a missing file, not-multipart, too large and an undecodable file
        give `400`, `415`, `413` and `415`, with nothing stored and nothing
        changed;
  - [ ] without storage, `503 STORAGE_UNAVAILABLE`.
- [ ] Reading the upload:
  - [ ] the valid three-part payload works with the fields in either order;
  - [ ] each of these gives `400 INVALID_COVER_UPLOAD`, with nothing stored:
    - a missing field, a duplicated field and an unknown field;
    - a field after the file, and a second file;
    - a reason over 4000 bytes (truncated);
  - [ ] a reason of 1000 multibyte characters (1000 `ह`, 3000 bytes) is
        accepted, and one of 1001 gives `400 INVALID_ADMIN_REASON`.
        Characters are counted as `cleanAdminReason` counts them (UTF-16
        units), so an emoji counts as two; 1000 units are never more than
        4000 bytes;
    - an `expectedVersion` of `0`, `-1`, `1.5`, `abc` and `2147483648`;
  - [ ] the existing profile-photo and receipt upload tests pass unchanged.
- [ ] A database failure after the upload leaves no stored object when the
      cleanup succeeds (tested with a forced failure). When the cleanup also
      fails, the original error is returned and a warning is logged.
- [ ] Removal:
  - [ ] it clears the cover, bumps `version`, writes `COVER_IMAGE_REMOVED`
        and deletes the object;
  - [ ] it works on an archived community;
  - [ ] no cover gives `409 COMMUNITY_COVER_MISSING`;
  - [ ] without storage, `503`, and the cover is kept;
  - [ ] on success the action ends with `objectDeleted: true`;
  - [ ] when the object delete fails, the response is `200`, the cover is
        cleared, a warning is logged and the action has
        `objectDeleted: false`;
  - [ ] when updating the action afterwards fails (forced in a test), the
        response is still `200`, the cover is cleared, a warning is logged
        and the action keeps `objectDeleted: null`;
  - [ ] a stale version gives `409`;
  - [ ] a moderator gives `403`.
- [ ] Public responses:
  - [ ] `GET /communities`, `GET /communities/:slug` and
        `GET /me/followed-communities` show `coverImageUrl` (the URL, or
        `null`);
  - [ ] trip and post destination objects do not change;
  - [ ] `coverImageUrl` is `null` without `R2_PUBLIC_BASE_URL`.
- [ ] Admin responses: every admin community response has
      `coverImageUrl`, and no response contains `coverImageStorageKey`.
- [ ] `GET /admin/community-actions` shows both new action types.
- [ ] Lifecycle:
  - [ ] archiving keeps the stored key, and the archived community is not
        listed;
  - [ ] reactivating shows the same `coverImageUrl` again;
  - [ ] after a merge both keys are kept. The canonical community and the old
        slug's detail show the canonical cover, and `DELETE` on the duplicate
        leaves the canonical cover unchanged;
  - [ ] an upload with the version from before an archive or a merge gets
        `409`, with its object deleted.
- [ ] The 21st upload in an hour from one administrator gives `429`.
- [ ] Two uploads at the same time with the same `expectedVersion`: one
      gets `200` and the other `409`. The losing upload's object is
      deleted, and exactly one action is written.
- [ ] The migration diff is empty after deploy, and the `CHECK` rejects a
      blank key.
- [ ] README "Community administration" documents both routes, the image
      rules and the rights note. The roadmap and remaining-work docs are
      updated.

## Decisions for the owner

- **D1. Who can set covers?** Recommended: administrators only, like every
  other community edit. The alternative also lets moderators, who today
  cannot edit communities at all.
- **D2. How are cover changes audited?** Recommended: two new action types,
  `COVER_IMAGE_SET` and `COVER_IMAGE_REMOVED`, so anyone reading the trail
  can tell them apart from text edits. The action list keeps its current
  community filter; no action-type filter is added. This item needs a migration anyway.
  The alternative reuses `UPDATED` with a `details` marker, with no enum
  change.
- **D3. Image format and limits?** Recommended: one 1600×900 WebP (16:9,
  centred crop) from a JPEG, PNG or WebP of up to 10 MB. That is sharp on
  phones and small enough for lists. Alternatives: 5 MB like profile photos,
  a different ratio to match the Flutter card, or several sizes.
- **D4. Where is the cover shown?** Recommended: community list, detail and
  followed list, plus all admin community responses. Not on trip or post
  cards. The alternative also adds it to the destination object on trips and
  posts.
- **D5. A credit or licence field?** Recommended: no. Administrators upload
  only images they may publish without a credit line (their own, or licensed
  for use without attribution), and the README says so. The alternative adds
  an optional `coverImageCredit` text shown with the image.
