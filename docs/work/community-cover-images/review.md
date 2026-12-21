# Review: community cover images

## Spec review, round 1

Verdict: CHANGES REQUESTED

- S1-1 [blocking] `spec.md`, PUT request/validation and acceptance criteria: the proposed request cannot pass the current multipart registration (`src/app.ts:162`: `fields: 0`, `parts: 1`). Also, `readSingleUpload` (`src/storage/uploads.ts:18`) returns only a Buffer and discards `file.fields`, so it cannot provide `expectedVersion` or `reason`. Define a cover-specific parsing contract with local limits for two text fields and one file, preserving the existing limits for other uploads. State how decimal text becomes a positive integer version, how duplicate/unknown/truncated fields and extra files are rejected, and whether out-of-order parts are rejected or supported. Fields-before-file is feasible with `@fastify/multipart`, but the parser must expose and validate those fields and finish validating the request before storing anything. Add acceptance cases for the valid three-part payload, invalid version/reason, wrong order, duplicate/extra parts and unchanged profile/receipt upload behaviour.
- S1-2 [suggestion] `spec.md`, DELETE and Privacy/Safety "Takedown" / "Orphans": specify DELETE behaviour when storage is unconfigured or deletion fails. Clearing the database key with a quiet failed delete loses the normal route's ability to retry: the next DELETE returns `COMMUNITY_COVER_MISSING`. A year-long immutable public cache also means origin deletion cannot guarantee immediate withdrawal of cached copies. Describe removal as database removal plus best-effort origin deletion, document an operational recovery/purge path, and add a failed-delete test proving the agreed response, audit and warning behaviour. Qualify the acceptance criterion "database failure ... leaves no stored object" to assume successful cleanup; also test cleanup failure without masking the original database error. Process crashes between upload and commit can leave orphans too.
- S1-3 [suggestion] `spec.md`, acceptance criteria and "Merges": add explicit archive/reactivate and merge cases. State that ordinary archive retains the cover and reactivation restores its visibility; test that merging retains both stored keys, the canonical response and old-slug detail show the canonical cover, and DELETE can remove a merged source's cover without touching the target. Add at least an upload-versus-archive/merge race and the promised 20/hour account limit. The row lock and shared version counter are coherent with existing status/merge operations; these cases make that interaction reviewable.
- S1-4 [suggestion] `spec.md`, Privacy/Safety and D5: "Storage keys never leave the server" is inaccurate because `publicObjectUrl` embeds the key in the public URL. Say that raw storage-key fields are omitted from API responses and audit details; URLs and their object paths are public. Extend the administrator guidance beyond copyright to consent/privacy and prohibited image content: stripping EXIF does not remove private information visible in the pixels. For D5, distinguish permission to publish from permission to publish without attribution, and limit the no-credit default to images whose licences allow it.
- S1-5 [suggestion] `spec.md`, Data and D2: settle the migration statement instead of simultaneously promising one migration and deferring a possible split. A nullable column and CHECK that do not reference either new enum value can share this migration; the earlier data-request split was needed because later CHECKs used the new value. D2 also mentions an audit action filter, but `listCommunityAdminActions` and its route currently filter only by community ID. Reword this as distinguishable action values unless adding a filter is explicitly intended.

Review evidence: read AGENTS.md, the complete spec, the requested community administration/public repository, route, service and presenter code, profile-photo routes/repository, upload and object-storage helpers, multipart registration, Community/CommunityAdminAction schema and relevant migration examples. Checked PRD extract §6.2 and FR-15, installed multipart documentation, response schemas/types and `test/helpers/memory-storage.ts`. MemoryStorage exposes bytes, content type and cache control, so the proposed format/metadata/key/cache assertions are testable without R2. The separate public destination presenter/schema makes the trip/post exclusion coherent. Audit creation is specified inside the database transaction, which correctly avoids a committed cover change without an audit entry.

Checks: spec review only; no application tests, migrations or CI checks run. Prettier --write passed (exit 0). No code or other work files edited.

Builder reply:

- S1-1 fixed. A new section, "Reading the upload", defines the contract:
  - this route alone reads the body with its own limits (2 fields, 1 file,
    3 parts, field values of at most 1000 bytes, a 10 MB file). Profile
    photos and receipts keep the global limits;
  - the parse is strict: two text fields, `expectedVersion` and `reason`,
    each exactly once and in either order, then the `image` file, then
    nothing;
  - `expectedVersion` must be decimal digits for a whole number from 1 to
    2147483647;
  - missing, duplicated or unknown fields, a field after the file, a second
    file, a truncated value and too many parts all give
    `400 INVALID_COVER_UPLOAD`. A short reason keeps
    `400 INVALID_ADMIN_REASON`;
  - the whole body is read and checked before anything is stored.

  Criteria cover the valid payload in both field orders, each rejection, the
  invalid versions (`0`, `-1`, `1.5`, `abc`, `2147483648`), and unchanged
  profile-photo and receipt tests.

- S1-2 applied. `DELETE` gives `503` without storage, before any change.
  Otherwise the database change is the removal, and the object delete is
  best effort: a failure logs a warning, records
  `details.objectDeleted: false`, and still returns `200`. The privacy
  section explains that one-year immutable CDN or browser copies may
  outlive deletion and need an operator cache purge. The README will give
  the recovery step for an unreferenced object. The upload-cleanup
  criterion now assumes the cleanup succeeds, and a failed cleanup is tested
  separately: the original error is kept and a warning is logged. Crashes
  between storing and committing are named as an orphan source.
- S1-3 applied. "Archive, reactivate and merge" states:
  - archiving keeps the cover, and reactivating shows it again;
  - a merge keeps both covers, and the old slug's detail shows the canonical
    one;
  - `DELETE` on the merge source leaves the canonical cover untouched;
  - the row lock and version check order every race.

  Criteria were added for each of these, for a stale-version upload after an
  archive or a merge, and for the 21st upload in an hour giving `429`.

- S1-4 applied. The privacy section now says that no raw storage-key field
  appears in responses or audit details, but the public URL contains the
  random object path. It adds what EXIF stripping cannot remove (people
  without consent, homes, number plates, documents). D5 and the rights
  bullet now limit uploads to images that may be published without a credit
  line.
- S1-5 applied. The single migration is now definite, with the reason (the
  new enum values are not used in it). D2 now says that no action-type
  filter is added; the action list keeps its community filter.

## Spec review, round 2

Verdict: APPROVED

Round 1's blocking finding S1-1 is resolved. The installed multipart implementation deep-merges per-request options over registration options (`node_modules/@fastify/multipart/index.js:263`), so the proposed local limits are feasible without changing other upload routes. A `request.parts()` loop can validate individual fields, consume the image and continue to iterator completion before storage. Unlike `request.file()`, which returns the first file, this exposes trailing-part limit errors. Duplicate fields are emitted individually (and accumulated as arrays in `fields`); ordinary oversized text fields expose `valueTruncated`. Map `FST_FIELDS_LIMIT`, `FST_FILES_LIMIT` and `FST_PARTS_LIMIT` to the specified cover-upload error, and retain the file-size mapping. No blocking findings remain.

- S2-1 [suggestion] `spec.md`, PUT "Request" versus "Reading the upload": the former says the three parts must appear "in this order" and lists expectedVersion before reason, while the parser section and acceptance criteria explicitly allow either text-field order. Change the request wording to "the two text fields in either order, followed by image" so clients receive one unambiguous contract.
- S2-2 [suggestion] `spec.md`, DELETE failed-object-deletion audit: the removal action is written with the database change, but `details.objectDeleted` becomes known only after the commit. Specify that the original action is subsequently updated by its ID, and define what happens if that audit update fails or the process crashes before it. For example, leave the initial outcome pending/unknown, log a failed finalization, and keep the already-committed removal response successful. Never initialize the outcome as success before the object deletion. Add a focused failure test when planning the implementation. The normal success/failure cases are implementable, but an unconditional boolean outcome is not guaranteed across this post-commit gap.
- S2-3 [suggestion] `spec.md`, PUT reason contract: "10-1000 characters once trimmed" is qualified later by a 1000-byte raw field limit, which rejects valid-looking non-ASCII reasons well below 1000 characters and long surrounding whitespace. State both limits together in the request description and add a multibyte boundary case; alternatively increase the bounded byte allowance and enforce the intended character length separately.

Review evidence: reread AGENTS.md, the revised spec and Builder replies; inspected `src/app.ts`, `src/storage/uploads.ts`, the installed `@fastify/multipart/index.js`, community-admin repository/routes/service and `community.repository.ts` `findActiveBySlug`. Status changes lock the row before checking versions; merge locks both source and target, increments both versions, retains unspecified cover fields, and redirects aliases. The public slug lookup resolves a merged source to its active canonical community. These support the revised lifecycle requirements. The single migration does not use its new enum values, and D2 now accurately preserves only the existing community filter. S1-2 through S1-5 are otherwise addressed.

Verification: an in-memory Fastify injection probe using the installed plugin and the actual global limits passed (exit 0). It confirmed a valid three-part payload with local overrides, a fourth trailing part surfacing `FST_PARTS_LIMIT` after image consumption, duplicate fields emitted separately, and a 1001-byte text field marked `valueTruncated`. Probe output was captured in the review tool transcript; no application test suite or CI checks were run for this spec-only stage. Prettier --write on this review file passed (exit 0). Only this review file was edited; no commit, push or PR.

Builder reply: all three suggestions applied in `spec.md`. S2-1: the PUT
"Request" now says the two text fields come in either order, followed by the
image. S2-2: the `COVER_IMAGE_REMOVED` action is written with
`objectDeleted: null` and updated by ID to `true` or `false` after the object
delete; a failed update is logged and the response stays `200`; `null` means
unknown and is treated like `false`. Acceptance criteria now cover the success
outcome and a forced update failure. S2-3: the reason is 10–1000 characters
once trimmed, with a raw field limit of 4000 bytes stated next to it (and in
"Reading the upload"); a 1000-character multibyte boundary case was added.

## Plan review, round 1

Verdict: CHANGES REQUESTED

- P1-1 [blocking] `plan.md:71-88`, multipart termination and error mapping: draining yielded files is correct, but `request.parts()` can reject before yielding a later file, so the loop cannot promise to consume every part. An in-memory probe with three fields followed by a file returned `FST_FIELDS_LIMIT` after only the first two fields; the file was never yielded. Specify terminal iterator-error handling separately from deferred semantic errors, catch `toBuffer()` errors as well as iterator errors, and preserve the first recorded error consistently. Also map `FST_INVALID_JSON_FIELD_ERROR` and `FST_PROTO_VIOLATION` to `INVALID_COVER_UPLOAD`: invalid/truncated `application/json` fields and prototype-named unknown fields bypass the planned value/name checks. The probe confirmed invalid and truncated JSON fields otherwise surface status 406, contrary to the spec's missing/truncated-field contract. Add tests for those cases and non-string JSON values, including a fields-limit-before-file body and a chunked file larger than the stream high-water mark. Document how rejection terminates safely when iteration itself has ended; do not try to resume a closed async generator. The buffered probes completed, so this is not a claim that they stalled; the proposed blanket no-stall guarantee is not established by them.
- P1-2 [blocking] `plan.md:205-253`, integration rate-limit isolation: the one ordinary admin is shared across upload, replacement, cleanup failures, reason boundaries, removal setup, response/lifecycle and concurrency cases. These exercise the same PUT route and together can exceed its 20/hour account bucket before the intended assertions. A separate admin for the dedicated limiter test does not isolate those other cases. Allocate fresh admin subjects/accounts or independent app limiter stores per test/group with a documented request budget; retain the production limiter. A different community alone does not help because `rateLimitKey` keys by verified account subject.
- P1-3 [blocking] `plan.md`, Tests: the approved acceptance criterion for an undecodable/unsupported cover yielding `415 UNSUPPORTED_IMAGE`, with no stored object or database change, has no explicit planned cover test. The new processing test covers only a valid JPEG, and existing profile-photo tests do not exercise the new processor/route. Add corrupt-image and unsupported-format cover cases, asserting no version/action/key/object changes. Also add an explicitly forced unexpected database/transaction failure after storage, with successful cleanup and the original error preserved: stale/archived/not-found cases cover expected rejections but do not prove rollback when the transactional update or audit write fails. Keep the already planned failed-cleanup and S2-2 finalization tests.
- P1-4 [suggestion] `plan.md:256`, cleanup: explicitly close every app, clear the test communities' `mergedIntoId` links before deleting communities (as `test/community-admin.integration.ts:138` does), and scope action cleanup to both source and target IDs. The self-reference and both audit references use `onDelete: Restrict`. Use fresh, empty communities for archive assertions: the planned public follow/trip/post fixtures otherwise make archive return `COMMUNITY_NOT_EMPTY`. Scope object-count/concurrency assertions to that case's keys or use a fresh MemoryStorage, since failed cleanup deliberately leaves an orphan.
- P1-5 [blocking] `plan.md:122-125`, version parser: `/^[1-9]\d{0,9}$/` rejects `01` (and longer zero-padded positive values), while the approved spec allows decimal digits representing a positive whole number up to 2147483647 and does not require canonical spelling. Accept digit-only strings whose numeric value is an integer in that range, or obtain an explicit spec decision requiring canonical decimal spelling. State the expected outcome of the planned `01` test; do not silently narrow the approved request contract.

Review evidence:

- Read AGENTS.md first, the approved spec, the complete plan, and both previous spec review rounds and Builder replies. Inspected the requested community admin/public routes, repositories, service, presenters and types; app multipart registration, rate limiter and route wiring; uploads/object-storage helpers; profile-photo routes; Prisma Community/action definitions and migration examples; installed multipart implementation; existing community-admin, communities, uploads unit/integration tests, multipart/MemoryStorage helpers, and the admin-users revoked-token pattern.
- The multibyte correction is correct. `cleanAdminReason` uses trimmed JavaScript `.length`; 1000 `ह` are 1000 UTF-16 units and 3000 UTF-8 bytes. The probe confirmed both values. The 4000-byte allowance fits an unpadded reason of up to 1000 UTF-16 units; raw surrounding whitespace remains separately bounded, as the spec says.
- An in-memory Fastify injection probe, using the installed multipart plugin and the application's global limits with the planned local overrides, passed (exit 0). Exactly 4000 text bytes were not truncated; malformed and over-limit JSON fields produced `FST_INVALID_JSON_FIELD_ERROR` (406); a JSON object was yielded as a non-string value; a third field before the file produced `FST_FIELDS_LIMIT` before yielding the file. Full probe output is in the tool transcript. No repository probe file was created.
- The proposed nullable column/CHECK matches the spec. Neither CHECK nor any statement uses the newly added enum values, so this migration avoids the new-enum-value-in-the-same-transaction hazard. Deploy, generate and empty-diff verification are correctly planned; none was run at this stage.
- Response coverage is otherwise coherent: `communitySelect` feeds list, detail and followed records, and the shared public schema/presenters can carry the URL. All existing admin community responses are enumerated for presentation/schema changes, including merge's canonical response. Public destination selections stay unchanged. Removing the raw key in the admin presenter plus schema omission prevents a raw-key field leak; audit details are explicitly key-free.
- The plan accounts for the CommunitySummaryRecord fixture and the only current registration call in app.ts. Add `communityAdmin?: CommunityAdminRouteOptions` to BuildAppOptions when wiring the planned option. No additional direct registerCommunityAdminRoutes callers were found. S2-2 finalization failure, concurrent uploads, the dedicated rate-limit case, CHECK rejection and empty migration diff all have planned verification.

Checks: plan review only. No application suite, full integration suite, database access, migrations, build or CI checks run. One exploratory rg command used an unsupported Windows glob and failed with error 123; a subsequent recursive migration search succeeded. Only this review file was edited; no commit, push or PR.

Formatting: npx prettier --write docs/work/community-cover-images/review.md passed (exit 0).

Builder reply: all five findings applied in `plan.md`.

- P1-1: "Reading the upload" now separates deferred problems (recorded; later
  yielded files still read) from terminal errors from `next()` or
  `toBuffer()` (both in one `try`; the loop ends and the generator is not
  resumed). The first recorded problem wins. `FST_INVALID_JSON_FIELD_ERROR`
  and `FST_PROTO_VIOLATION` map to `INVALID_COVER_UPLOAD`. The no-stall claim
  is narrowed to "every rejected request gets its response". New unit cases:
  fields limit before the file, malformed, oversized and non-string JSON
  fields, `__proto__`, first-problem-wins, and an unknown field followed by a
  2 MB chunked file.
- P1-2: each integration group gets its own admin from `newAdmin(label)`; the
  plan lists a PUT budget per group (all at most 20, except the rate-limit
  group). The production limiter is kept.
- P1-3: added unsupported-image cases (random bytes, truncated JPEG, GIF)
  with no state change, and a forced failure inside the upload transaction
  (`coverHooks.beforeCoverCommit`) that checks the rollback, the object
  cleanup and the original `500`, with and without a failing delete.
- P1-4: apps closed; `mergedIntoId` cleared before deleting communities;
  actions deleted by `communityId` or `targetCommunityId`; fresh empty
  communities for archive cases; a fresh `MemoryStorage` per group, and
  object assertions scoped to the case's keys.
- P1-5: `parseExpectedVersion` accepts any all-digit string from 1 to
  2147483647, including zero-padded ones (`01` is `1`). The tests list the
  expected outcomes. `BuildAppOptions.communityAdmin` is now explicit too.

## Plan review, round 2

Verdict: APPROVED

- P2-1 [suggestion] `plan.md:84-88`, terminal-error explanation: distinguish ending the helper's consumption from stopping the plugin's parser. The installed plugin's `onLimit` calls `cleanup(err, true)` and deliberately leaves the pipe parsing (`node_modules/@fastify/multipart/index.js:277-301,474-487`); a `toBuffer()` rejection also does not itself finish the outer parts generator. Keep the specified policy of not resuming consumption after a terminal error, but replace the blanket claims that the generator is already finished and the plugin has already stopped. The in-memory chunked rejection probes below completed, so this wording issue does not block the proposed implementation.
- P2-2 [suggestion] `plan.md:282-288`, forced transaction failure: explicitly assert the standard `500` body has `INTERNAL_SERVER_ERROR` and `An unexpected error occurred.`, and assert the injected error in the captured `Request failed` log (including when deletion also fails). `src/app.ts:263-310` deliberately hides an unknown Error's message from the client, so a generic 500 body alone cannot prove the original exception survived cleanup. The planned standard internal-error response is correct; do not expect the injected message in the response.

Round 1 resolution and evidence:

- P1-1 resolved. Deferred semantic errors are recorded before consuming later yielded files; iterator and file-buffer errors share terminal handling; the first recorded problem takes precedence; malformed/truncated JSON and prototype violations now have explicit mappings and tests. A read-only in-memory Fastify injection probe with the installed plugin and actual global/local limits returned `400 INVALID_COVER_UPLOAD` for two `expectedVersion` fields followed by a file of 10 MB + 1 byte. The observed sequence was both fields, the file, then `FST_REQ_FILE_TOO_LARGE`, confirming that the earlier duplicate can win. An unknown field followed by a 2 MB file streamed in 8192-byte chunks returned 400 after consuming the file. Three fields followed by that chunked file returned 400 with `FST_FIELDS_LIMIT` after only the first two fields. No generator resumption was needed after rejection. These were probes of the planned control flow, not tests of an implemented helper.
- P1-2 resolved. Fresh account subjects per group match `rateLimitKey` (`src/modules/auth/auth.service.ts:161-173`), which keys verified identities by subject. The listed ordinary PUT budgets are 0, 3, 2, 3, 6, 2, 3, 6, 2, 6 and 2; each is below 20. The database-failure allocation of 6 covers the three expected rejection cases, the failed-cleanup case and potential cover setup; removal's 6 covers its success, archived, failed-delete and failed-finalization setups with room remaining. Lifecycle's 6 covers archive/reactivate setup, two merge covers and the two stale uploads. The isolated limiter group intentionally uses 21. Production rate limiting remains enabled; changing only communities is no longer the isolation strategy.
- P1-3 resolved. Both processor and integration coverage now name random bytes, truncated JPEG and GIF, with unchanged version/key/action/object assertions. The hook is inside the transaction after the key/version update and action creation, so throwing there exercises rollback of both writes and route cleanup after storage. Both successful and failed cleanup are planned. The unknown-Error response matches the actual app handler, subject to P2-2's stronger evidence suggestion. Audit-finalization failure coverage remains present.
- P1-4 resolved. Every app closes; actions are removed for source or target IDs; follows, trips and posts precede community deletion; merge links are cleared before communities; auth accounts/users come last. This agrees with the restrictive self-reference, action references, trip community and content author relations in `prisma/schema.prisma`, and the existing integration cleanup pattern. Empty archive fixtures and per-group MemoryStorage with key-scoped assertions avoid the earlier fixture and orphan interference.
- P1-5 resolved. The initial digit-only check plus `/^0*(\d{1,10})$/`, numeric conversion and explicit 1..2147483647 bounds accept zero-padded valid values without precision loss. A read-only JavaScript probe accepted `01` as 1 and `0000000000002147483647` as 2147483647; rejected `000`, `2147483648`, and trailing LF/CRLF. Ten significant digits remain within exact Number integer precision; the explicit upper bound still rejects out-of-range values. The planned tests state the zero-padded outcomes.

Review scope: read AGENTS.md first; reread the approved spec, revised plan and round 1 replies; inspected upload/storage helpers, community admin repository/routes/service, app registration/error handling, installed multipart implementation, Prisma relations, existing community administration/communities/upload tests, multipart and MemoryStorage helpers, and logger capture pattern. No new blocking problems found.

Checks: read-only in-memory multipart/version probes passed (exit 0); their full output is in the tool transcript. No database access, migrations, application/full test suites or CI checks run, as requested. No probe files created. Only this review file edited; no commit, push or PR.

Formatting: npx prettier --write docs/work/community-cover-images/review.md passed (exit 0).

Builder reply: both suggestions applied in `plan.md`. P2-1: the terminal-error
text now says the helper stops consuming and never calls the iterator again,
without claiming the generator or the plugin's parser has stopped. P2-2: the
forced-failure test asserts the standard `500` body (`INTERNAL_SERVER_ERROR`,
"An unexpected error occurred.") and the injected error in the captured
`Request failed` log, both with and without a failing delete.

## Code review, round 1

Verdict: CHANGES REQUESTED

- C1-1 [blocking] `src/storage/uploads.ts:123-127`: record file-part validation errors before calling `toBuffer()`. The file's name and whether it arrived before the required fields are already known when it is yielded, but the helper checks them only after buffering. Consequently an oversized file arriving before the fields returns `413 UPLOAD_TOO_LARGE`, masking the earlier `400 INVALID_COVER_UPLOAD`; an oversized file named `photo` similarly masks `UPLOAD_MISSING`. This violates the approved plan's deferred-error/first-problem-wins policy. Check and record the first file-name/order problem before buffering, still consume each yielded file even when a problem is recorded, and retain terminal-error handling without resuming the iterator. Extend `test/cover-upload.test.ts:199` with these cases: the existing duplicate-field-before-oversized-file test proves only errors recorded in a previous loop iteration. A read-only probe against the actual helper reproduced all three outcomes with a 1024-byte configured limit: small file before fields -> 400 INVALID_COVER_UPLOAD; 1025-byte file before fields -> 413 UPLOAD_TOO_LARGE; correctly placed but misnamed 1025-byte file -> 413 UPLOAD_TOO_LARGE. The duplicate-field control still returned 400 INVALID_COVER_UPLOAD. Evidence: `ccr-error-precedence.log` (probe exit 0; the observed responses demonstrate the defect).
- C1-2 [suggestion] `README.md:583-584`: narrow the blanket statement that a missing part returns `INVALID_COVER_UPLOAD`. A missing image (and an image under the wrong field name) returns `400 UPLOAD_MISSING`, as specified and tested. State that distinction so clients can rely on the documented error codes.

Review scope and evidence:

- Read AGENTS.md first; reviewed commit `210d5a1da77c68713ef1476458b32608a1aa5298` against `b54b902`, the approved spec and plan, including "Changes from the plan", and the previous review findings/replies.
- Inspected upload iteration/error mapping/draining and processing; set/remove/finalize repository operations; both handlers and their cleanup/warnings; all admin presentation call sites and public selects/presenters/schemas; migration SQL/CHECK; version parsing; the new and changed tests/helpers; README, roadmap and remaining-work documentation. No additional blocking correctness, security or privacy issue found. The admin-list test's search by ID is valid because its fixture slug includes that ID.
- The cover repository locks before reading/checking state; PUT requires ACTIVE and the expected version; DELETE checks the version before the missing-cover condition and works while archived. Key/version/action writes share a transaction. Audit details omit keys/URLs, removal starts with an unknown outcome, and finalization targets the specific action ID. The handlers follow the approved storage/transaction/cleanup order and keep an already committed removal successful if audit finalization fails.
- The failure-injection test throws after both transaction writes and checks rollback plus the original exception in the request-error log, including failed cleanup. Test admins/storage/apps are isolated, and cleanup handles merged references. Public destination objects remain unchanged. The migration adds the nullable column and specified CHECK without using the new enum values in the migration transaction.
- Exploratory reads initially used a nonexistent source directory and requested logs before those checks had created them; those reads failed and were corrected. They were not failed application checks. No application code or dependencies were edited, and no commit, push or PR was made.

Checks run in AGENTS.md order (complete output is in the named repository-root logs):

| Check                                                                                        | Result                                                                       | Log                                 |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------- |
| Database container inspection                                                                | Exit 0; `travel-buddy-postgres` running                                      | `ccr-database.log`                  |
| `npm ci`                                                                                     | Skipped as instructed; package files unchanged                               | `ccr-package-diff.log` (empty diff) |
| `npm run format:check`                                                                       | Exit 0                                                                       | `ccr-format.log`                    |
| `npm run lint`                                                                               | Exit 0                                                                       | `ccr-lint.log`                      |
| `npm run db:validate`                                                                        | Exit 0                                                                       | `ccr-db-validate.log`               |
| `npm run db:migrate:deploy`                                                                  | Exit 0                                                                       | `ccr-db-migrate.log`                |
| `npm run typecheck`                                                                          | Exit 0                                                                       | `ccr-typecheck.log`                 |
| `npm test`                                                                                   | Exit 0; 36 files, 581 tests passed                                           | `ccr-unit.log`                      |
| `npm run test:integration`                                                                   | **Exit 1**; 49/50 files and 534/541 tests passed; one unhandled worker error | `ccr-integration.log`               |
| `npm run build`                                                                              | Exit 0                                                                       | `ccr-build.log`                     |
| `npm audit --audit-level=high`                                                               | **Exit 1**; 20 vulnerabilities: 14 moderate, 3 high, 3 critical              | `ccr-audit.log`                     |
| `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` | Exit 0; `-- This is an empty migration.`; no SQL changes                     | `ccr-migration-diff.log`            |

Additional verification and investigation:

- `npx vitest run --config vitest.integration.config.ts test/trip-memberships.integration.ts`: exit 0; 1 file, 16 tests passed (`ccr-integration-trip-memberships-retry.log`). The full run's worker exited unexpectedly with code `3221226505` while running that file, without a test assertion or timeout failure. Its passing isolated rerun does **not** make the original full run green or establish known flakiness. The cause remains unexplained. PostgreSQL client concurrent-query deprecation warnings occurred in both runs. The full run lasted 450.63 seconds; the isolated retry lasted 12.92 seconds.
- Investigation found no change to `test/trip-memberships.integration.ts` or `vitest.integration.config.ts` versus the base (`git diff b54b902..210d5a1 -- ...`, exit 0, empty `ccr-crashed-file-diff.log`). A Windows Application Error event lookup for node found no matching events (`ccr-worker-crash.log`); it supplied no root-cause evidence. No timeout was reported, and no timeout setting was changed.
- `git diff b54b902 -- package.json package-lock.json`: exit 0, empty `ccr-package-diff.log`. This confirms the audited dependency definitions/lockfile are identical to the specified main baseline, so the same locked vulnerable versions affect main and were not introduced by this item. The audit reproduces critical cross-spawn, vite and websocket-driver findings and high effect/@prisma/config/prisma findings. The assertion that the advisories were newly published was not independently established. No dependency fix was attempted; this remains a failing baseline audit/CI check requiring separate owner-directed dependency work.
- Read-only multipart precedence probe: exit 0, responses reproduced C1-1 (`ccr-error-precedence.log`). `git diff --check b54b902..210d5a1`: exit 0 (`ccr-diff-check.log`).
- Review formatting: `npx prettier --write docs/work/community-cover-images/review.md`, exit 0 (`ccr-review-format.log`). Only this review file was edited; root `ccr-*.log` artifacts are ignored by git.

Approval remains blocked by C1-1. The full integration run and dependency audit also remain recorded failures; the Builder's all-green integration result was not reproduced in this full run.

Builder reply:

- C1-1 fixed in `src/storage/uploads.ts`: a file part's name and position are
  checked and recorded before `toBuffer()`; the file is still read, and the
  terminal-error handling is unchanged. `test/cover-upload.test.ts` now covers
  an oversized file after a duplicated field, before the fields
  (`INVALID_COVER_UPLOAD`), and under another name (`UPLOAD_MISSING`). Against
  the old helper, the last two failed (413); with the fix, all pass.
- C1-2 fixed in `README.md`: the text-field and ordering errors give
  `INVALID_COVER_UPLOAD`; no file in the `image` field gives `UPLOAD_MISSING`.
- Worker crash: the same Windows exit code `3221226505` (a native crash)
  happened once before, in `profiles.integration.ts`, during the admin account
  detail item; that file passed alone too. It has now hit two unrelated files
  that this item does not change. It is unexplained and is reported to the
  owner as a separate item to investigate, not treated as known flakiness.
- Builder checks after the fix (logs `cci2-*.log`): format:check, lint,
  db:validate, db:migrate:deploy and typecheck exit 0; unit 36 files, 583
  tests passed; integration exit 0, 50 files, 541 tests passed (466.85 s);
  build exit 0; migration diff empty; `npm audit --audit-level=high` exit 1,
  20 vulnerabilities (14 moderate, 3 high, 3 critical), unchanged and
  identical to `main`'s lockfile.

## Code review, round 2

Verdict: APPROVED

- C2-1 [suggestion] Track the recurring Windows worker exit `3221226505` as separate owner-directed investigation. The Builder's account is supported by `aad-integration.log`, which names `test/profiles.integration.ts` with that code, and the earlier item's recorded passing isolated rerun. History also includes `test/notifications.integration.ts` (`reviewer-admin-integration.log`), in addition to round 1's `test/trip-memberships.integration.ts`. These files and the integration configuration are unchanged versus `b54b902` (`ccr2-historical-worker-files-diff.log`, empty). Recurrence across files supports investigating the runner/runtime/environment, but neither the numeric exit code nor passing retries identifies the root cause or proves this item's independence. Preserve original failures; do not label them known flakiness. This round's complete integration run passed without a crash, so this suggestion does not block the item. Historical excerpts: `ccr2-worker-history.log`.

Round 1 resolution and scope:

- C1-1 resolved. In `src/storage/uploads.ts:123-134`, the helper records the first file-name/order error before `toBuffer()`. A misnamed oversized file now preserves `400 UPLOAD_MISSING`; an oversized file arriving before both required fields preserves `400 INVALID_COVER_UPLOAD`. The duplicate-field control also preserves `INVALID_COVER_UPLOAD`. The new parameterized cases in `test/cover-upload.test.ts` ran successfully as part of the full unit suite (583 tests). The validly placed oversized-file case still expects `413 UPLOAD_TOO_LARGE`.
- Deferred-versus-terminal handling is otherwise unchanged: every yielded file still reaches `toBuffer()`, including when a semantic problem is already recorded; text validation retains the first problem; iterator and buffer errors still reach the same outer catch, which prefers that recorded problem, maps terminal errors, and never resumes iteration. The existing chunked-body rejection cases passed in the unit suite. Only assignment of an accepted file body moved behind the earlier validation.
- C1-2 resolved. `README.md:583-586` now distinguishes invalid text fields/order/extra files from a missing or misnamed image, documenting `400 UPLOAD_MISSING` for the latter.
- Inspected the complete `210d5a1..8d9c2cc` diff: exactly four files changed, limited to this helper fix, its precedence tests, the README correction and the round 1 review/Builder replies. No other implementation, dependency or configuration change is present (`ccr2-change-scope.log`). Reviewed HEAD `8d9c2cc451e5793875a699afe16940b86835c6d2`; the working tree was initially clean.

Checks run in AGENTS.md order (complete output in repository-root logs):

| Check                                                                                        | Result                                                                        | Log                                                              |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Database container inspection                                                                | Exit 0; `travel-buddy-postgres` running                                       | `ccr2-database.log`                                              |
| `npm ci`                                                                                     | Skipped as instructed; package files identical to `b54b902`                   | `ccr2-package-diff.log` (empty diff)                             |
| `npm run format:check`                                                                       | Exit 0                                                                        | `ccr2-format.log`                                                |
| `npm run lint`                                                                               | Exit 0                                                                        | `ccr2-lint.log`                                                  |
| `npm run db:validate`                                                                        | Exit 0                                                                        | `ccr2-db-validate.log`                                           |
| `npm run db:migrate:deploy`                                                                  | Exit 0                                                                        | `ccr2-db-migrate.log`                                            |
| `npm run typecheck`                                                                          | Exit 0                                                                        | `ccr2-typecheck.log`                                             |
| `npm test`                                                                                   | Exit 0; 36 files, 583 tests passed; 100.01 s                                  | `ccr2-unit.log`                                                  |
| `npm run test:integration`                                                                   | Exit 0; 50 files, 541 tests passed; 425.40 s                                  | `ccr2-integration.log`                                           |
| `npm run build`                                                                              | Exit 0                                                                        | `ccr2-build.log`                                                 |
| `npm audit --audit-level=high`                                                               | **Exit 1**; baseline 20 vulnerabilities: 14 moderate, 3 high, 3 critical      | `ccr2-audit.log`                                                 |
| `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` | Exit 0; `-- This is an empty migration.`                                      | `ccr2-migration-diff.log`                                        |
| `git diff --check 210d5a1 8d9c2cc`                                                           | Exit 0                                                                        | `ccr2-diff-check.log`                                            |
| Change-scope and historical-worker-file diffs                                                | Exit 0; four expected changed files; historical worker files/config unchanged | `ccr2-change-scope.log`, `ccr2-historical-worker-files-diff.log` |
| Historical worker-log search                                                                 | Exit 0; confirms the three recorded files/exit code                           | `ccr2-worker-history.log`                                        |
| `npx prettier --write docs/work/community-cover-images/review.md`                            | Exit 0                                                                        | `ccr2-review-format.log`                                         |

No test/hook timeout, assertion failure or worker crash occurred in this round, so no isolated failed-file retry was needed. PostgreSQL overlapping-query deprecation warnings remain in the integration output; they did not fail the suite. The successful full run does not erase round 1's failure or settle its cause.

Audit remains a failing baseline check, not an all-green result. The empty package diff confirms this item's dependency definitions and lockfile match main at `b54b902`; no dependency fix was attempted. Separate owner-directed dependency work remains necessary. One exploratory log read happened before audit/diff logs existed and returned exit 1; the subsequent completed logs were read successfully. This was not an application-check failure.

Only this review file was edited; `ccr2-*.log` artifacts are ignored by git. No dependency installation, commit, push or PR was performed. No blocking findings remain.
