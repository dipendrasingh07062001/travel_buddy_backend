## Spec review, round 1

Verdict: CHANGES REQUESTED

- S1-1 [blocking] Correct the claim that contact lookup needs a reason (spec.md, "Privacy, safety and abuse", line 112). `src/modules/admin-users/admin-users.routes.ts:443` defines the lookup body with only `type` and `value`, rejects additional properties, and the handler passes only actor ID, type and normalized value to the repository. No reason is requested. Remove that claim and document the actual privacy controls: exact stored-contact lookup, no returned contact value, audit of successful matches, and 20 requests per minute. Do not add a reason field or change behavior for this documentation item.
- S1-2 [suggestion] Refine "Common errors" (spec.md, proposed change 1): these are shared conventions and conditional errors, not errors every route emits. Include `401 UNAUTHENTICATED`, `403 ACCOUNT_NOT_PROVISIONED` / `ACCOUNT_DISABLED`, and `503 AUTHENTICATION_UNAVAILABLE`; describe 409 as state/concurrency conflicts rather than only version conflicts. `auth.service.ts:86-147` and `firebase-token-verifier.ts:48-59` establish these cases; `admin-metrics.repository.ts:30-37` uses `ACCOUNT_DISABLED` and `ADMIN_ONLY` directly rather than `STAFF_ONLY`. Target protections apply to guarded actions, not account reads; report resolution additionally requires the assigned reviewer unless the caller is an administrator (`moderation.repository.ts:604`). Preserve these qualifications in the index or its README links.
- S1-3 [suggestion] State the generated-client compatibility impact alongside D1 and the "only tags change" criterion. HTTP behavior can remain unchanged while tag-based generators rename API classes/modules and imports. The spec explicitly advertises `/docs/json` for generating clients, so describe the regrouping as an OpenAPI metadata change that may require regenerated-client import updates; do not promise universal client compatibility. No client generator configuration exists in the inspected package scripts, so the exact downstream effect depends on the frontend generator.
- S1-4 [suggestion] Make the sync-test contract explicit in the plan: use canonical full `/api/v1/admin/...` OpenAPI paths with `{parameter}` syntax in endpoint table rows; parse only those rows, enumerate HTTP operation keys rather than all Path Item keys, compare sorted method/path pairs, and reject duplicate rows before set comparison. Keep README links/prose examples outside the parsed rows. Assert the seven exact tags and their top-level order as well as the prefix, so a misspelled eighth admin tag cannot pass. For the "only tags change" comparison, remove only operation-level `tags` and the root `tags` field from before/after documents and deep-compare everything else; recursively stripping every property named `tags` could conceal schema changes.

### Evidence and verified behavior

- Read `AGENTS.md` first. Branch is `feature/admin-api-index`; HEAD is `4ca401d`. Initial status contained only modified `docs/roadmap.md` and untracked `docs/work/admin-api-index/`.
- Executed the real app with `npx tsx -e`, calling `buildApp({ logger: false, storage: null, policyCatalog: null })`, injecting `GET /docs/json`, enumerating HTTP operations, and closing the app. Response: **200**. No temporary script was created, so none needed deletion. Confirmed **28 admin operations**: `Account data` 2, `Community administration` 10, `Moderation` 15, `Admin metrics` 1. Every operation currently has exactly its stated single tag. The sole non-admin operation tagged `Moderation` is `GET /api/v1/me/restrictions`. Root `tags` is currently absent.
- Confirmed the proposed area split **3 + 8 + 3 + 1 + 2 + 10 + 1 = 28**, across seven route files in six modules. Paths below omit `/api/v1` for readability.

| Area / operations                                                                                                                                                                                                                                                     | Callers                                                     | Explicit route limit |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------- |
| Accounts: `GET /admin/users`, `GET /admin/users/{userId}`                                                                                                                                                                                                             | MODERATOR or ADMIN                                          | 60/minute each       |
| Accounts: `POST /admin/users/lookup`                                                                                                                                                                                                                                  | MODERATOR or ADMIN                                          | 20/minute            |
| Moderation: `GET /admin/reports`, `GET /admin/reports/{reportId}`, `POST /admin/reports/{reportId}/start-review`, `POST /admin/reports/{reportId}/resolve`, `POST /admin/users/{userId}/remove-profile-photo`, `POST /admin/users/{userId}/suspend`                   | MODERATOR or ADMIN, with action/target/reviewer constraints | None                 |
| Moderation: `POST /admin/users/{userId}/restore`, `GET /admin/moderation-actions`                                                                                                                                                                                     | ADMIN                                                       | None                 |
| Restrictions: `POST /admin/users/{userId}/restrictions`, `GET /admin/users/{userId}/restrictions`, `POST /admin/restrictions/{restrictionId}/lift`                                                                                                                    | MODERATOR or ADMIN; mutations have target protections       | None                 |
| Staff: `POST /admin/users/{userId}/staff-role`                                                                                                                                                                                                                        | ADMIN                                                       | 10/minute            |
| Data: `GET /admin/data-requests`                                                                                                                                                                                                                                      | ADMIN                                                       | None                 |
| Data: `POST /admin/data-requests/{requestId}/complete`                                                                                                                                                                                                                | ADMIN                                                       | 20/minute            |
| Communities: `GET` and `POST /admin/communities`; `GET` and `PATCH /admin/communities/{communityId}`; `POST /admin/communities/{communityId}/archive`, `/reactivate`, `/merge`; `DELETE /admin/communities/{communityId}/cover-image`; `GET /admin/community-actions` | ADMIN                                                       | None                 |
| Communities: `PUT /admin/communities/{communityId}/cover-image`                                                                                                                                                                                                       | ADMIN                                                       | 20/hour              |
| Metrics: `GET /admin/metrics/overview`                                                                                                                                                                                                                                | ADMIN                                                       | 30/minute            |

- Handler evidence: `admin-users.routes.ts` calls `staffIdentity` for all three handlers; `moderation.routes.ts:121-130` fresh-authenticates and loads the database staff role, and adds `requireAdmin` for restore/audit at lines 364/401. All three restriction handlers call `staffIdentity`. `staff-role.routes.ts:100-101` and both admin handlers in `data-request.routes.ts` require ADMIN. Every community handler uses `adminIdentity` (`community-admin.routes.ts:171-178`). Metrics fresh-authenticates in the handler and checks active status and ADMIN inside the repository transaction (`admin-metrics.repository.ts:24-37`).
- `moderation-shared.ts:39-56` protects self, ADMIN targets, and MODERATOR targets when the actor is not ADMIN; the relevant moderation/restriction repository calls enforce it. Staff-role changes independently protect self and ADMIN targets (`staff-role.repository.ts:25-31`). These protections do not prevent staff from searching or reading accounts.
- All routes also inherit the global **100/minute** limit unless overridden (`src/app.ts:162-167`); "None" above means no own override, not unlimited. `auth.service.ts:161` keys valid-token requests by Firebase subject and other requests by IP. Overrides were checked in all seven route files.
- Staff provisioning description is sound: `scripts/grant-staff.ts` requires direct database access, a UUID, `MODERATOR|ADMIN`, and `STAFF_GRANT_OPERATOR`; it changes only an existing ACTIVE USER and records an audit action. It cannot directly promote an existing MODERATOR to ADMIN. The HTTP staff-role route accepts only USER/MODERATOR, requires a reason, and cannot modify the caller or an ADMIN. Fresh authentication checks revocation/disabled Firebase accounts and maps rejected tokens to 401; infrastructure failures map to 503. "Fresh" does not require a recently issued token or a new sign-in.
- `src/app.ts:168-187` registers Swagger without root tags and Swagger UI without `tagsSorter`. The installed `node_modules/@fastify/swagger-ui/static/swagger-ui-bundle.js` seeds `operationsWithTags` from the declared tag list into an ordered map; `selectors_taggedOperations` preserves that order without a configured sorter. Therefore D1 is feasible by declaring **all existing user-facing tags first**, followed by the seven admin tags. Merely declaring admin tags would put them before undeclared user tags. Mixed-access `Admin: Moderation` needs a description that explicitly distinguishes restore/audit as ADMIN-only.
- D1's seven-tag default matches the owner's grouped-docs request; D2's dedicated page and README/AGENTS pointers solve discoverability without moving files; D3's real-OpenAPI sync test is feasible using the existing `test/api-docs.test.ts` app fixture without database access. The alternatives remain owner decisions before build. No migration, new endpoint, UI implementation, or permission change is needed. Acceptance criteria cover the requested scope; the refinements above make future verification clearer.

### Checks and limitations

- Real OpenAPI injection and operation/tag enumeration: **passed**, as described above.
- Source review: completed for all seven admin route files, authentication, staff provisioning, target protections, metrics authorization, existing docs test, and installed Swagger UI ordering implementation.
- This is a spec review: full CI checks and a rendered browser inspection were not run. UI ordering was verified from the installed implementation, not visually. No PRD section is claimed by this documentation-only item.
- Read-only inspection initially encountered a PowerShell brace-list syntax error and an incorrect guessed Swagger bundle location; both were corrected. Neither changed repository files.

Builder reply: all four findings applied in `spec.md`.

- S1-1: the contact-lookup claim is corrected: exact stored email or phone,
  no contact value returned, successful matches audited, 20 a minute. No
  reason field; no behaviour change.
- S1-2: "Common errors" is now "Shared errors and rules", stated as
  conventions with where each applies: the authentication codes
  (`UNAUTHENTICATED`, `ACCOUNT_NOT_PROVISIONED`, `ACCOUNT_DISABLED`,
  suspended, deletion pending, `503 AUTHENTICATION_UNAVAILABLE`), metrics'
  direct `ADMIN_ONLY`, `STAFF_TARGET_PROTECTED` on guarded actions only, the
  claimed-reviewer rule for resolving reports, and `409` as state or
  concurrency conflicts.
- S1-3: a "Generated clients" note says this is an OpenAPI metadata change
  that renames tag-based client classes, with no client in use today; an
  acceptance criterion requires the index to say so.
- S1-4: the sync-test contract is explicit (full `{parameter}` paths in rows,
  only such rows parsed, duplicates rejected, HTTP method keys only, sorted
  pair comparison), the seven exact tags and their order are asserted, and the
  "only tags changed" check removes only operation and root `tags`.

## Spec review, round 2

Verdict: APPROVED

- S2-1 [suggestion] Make the shared-rule qualifications explicit when writing the index (spec.md, "Shared errors and rules"). Say "add or lift a restriction" rather than just "restrict": both mutations call `lockRestrictableAccount` (`restriction.repository.ts:123,209`), while listing does not. Photo target protection applies to the direct remove-profile-photo action (`moderation.repository.ts:698`); report resolution's `REMOVE_CONTENT` photo path calls `clearProfilePhoto` without that guard. Metrics never returns `STAFF_ONLY`, but its handler first calls `authenticateRequest` (`admin-metrics.routes.ts:103`), so ordinary authentication/status errors can precede the repository's `ACCOUNT_DISABLED`/`ADMIN_ONLY` checks. These are implementation details to preserve in the index, not permission changes.
- S2-2 [suggestion] Qualify "every error body" as errors handled by the application error handler (spec.md, "Shared errors and rules"). `src/app.ts:309-318` includes `requestId`, but the explicit not-found response at `src/app.ts:263-270` omits it. Avoid a universal envelope promise for unmatched URLs.

### Round 1 resolution and evidence

- **S1-1 resolved.** The privacy paragraph now accurately describes exact stored-contact matching, no returned contact value, audit of successful matches, and 20 requests/minute. `admin-users.routes.ts:367-406` accepts only `type` and `value`, normalizes the contact, and invokes lookup without a caller reason; `admin-users.repository.ts:279-299` audits a matching identity using a fixed reason. No behavior change is proposed.
- **S1-2 resolved.** The revised section explicitly describes conditional shared conventions. `auth.service.ts:11-27,86-147` establishes `401 UNAUTHENTICATED` and the listed local-account 403 codes; `firebase-token-verifier.ts:7-16,48-59` maps rejected/revoked/disabled tokens to 401 and infrastructure failures to `503 AUTHENTICATION_UNAVAILABLE`. `moderation.repository.ts:63-76` establishes `STAFF_ONLY` and `ADMIN_ONLY`. Metrics uses the normal fresh-authentication handler, followed by its own transactional status/role checks (`admin-metrics.repository.ts:24-37`), with no `requireStaff` call.
- Target protection is accurate for the guarded actions: suspend (`moderation.repository.ts:350`), direct photo removal (`:698`), restriction creation and lifting (`restriction.repository.ts:104,123,209`), and staff-role changes (`staff-role.repository.ts:25-31`). The shared guard rejects self, ADMIN targets, and MODERATOR targets for a non-ADMIN actor (`moderation-shared.ts:39-56`). The staff-role endpoint is ADMIN-only (`staff-role.routes.ts:100-101`) and independently rejects self/ADMIN targets; the moderator-on-moderator case cannot reach it. Reads do not invoke these target guards. Report resolution checks UNDER_REVIEW first and then rejects a different reviewer unless the actor is ADMIN (`moderation.repository.ts:598-609`); the revised claimed-reviewer rule matches.
- **S1-3 resolved.** The generated-client paragraph acknowledges metadata changes and renamed tag-based classes/imports, and acceptance criteria require that warning in the index. `package.json` contains no client-generator script. The statements about an absent admin frontend and downstream Flutter usage are project context supplied by the Builder, not independently verified from this backend checkout; no universal compatibility guarantee is needed for approval.
- **S1-4 resolved.** The spec now defines canonical full paths, table-row-only parsing, duplicate rejection, HTTP operation keys, sorted method/path comparison, seven exact tags and ordered root declarations. The one-off comparison removes only operation tags and root tags. The existing `test/api-docs.test.ts:6-30` already provides a real-app `/docs/json` fixture for the proposed checks. This is a sufficient contract for the plan stage.
- Reviewed the revised spec for new scope or acceptance problems. It remains a documentation/tagging item with no migration, route behavior change, or permission change. No blocking findings remain; the owner still approves the spec before proceeding to the plan gate.

### Checks and limitations

- Read `AGENTS.md` first; confirmed branch `feature/admin-api-index`, HEAD `4ca401d`.
- Source inspection completed for the revised claims and existing API-docs fixture. Full CI and runtime tests were not run for this spec-only review; round 1's runtime observations were not rerun or represented as new checks.
- Two read-only `rg` invocations used Windows-incompatible wildcard paths and failed; corrected by searching explicit files. No repository files were changed by those commands.
- Ran `npx prettier --write docs/work/admin-api-index/review.md`: passed. Final `git status --short` showed only modified `docs/roadmap.md` and untracked `docs/work/admin-api-index/`; expanded untracked listing contained only the item's `review.md` and `spec.md`. This review edited only `review.md`. No commit, push, or PR.

Builder reply: both suggestions applied in `spec.md` "Shared errors and
rules". S2-1: target protection now names suspend, the direct
remove-profile-photo action, adding or lifting a restriction and changing a
staff role, and excludes a photo removed while resolving a report; metrics
runs the normal authentication checks before its own role check. S2-2: the
error envelope is stated for errors from the application's error handler,
noting that the unknown-URL not-found response has no `requestId`.

## Plan review, round 1

Verdict: APPROVED

- P1-1 [suggestion] Give the tag test an independent contract (plan.md, "Tests"). Comparing the root names only to imported `apiTags`, and route tags only to imported `adminApiTags`, would let a coordinated typo or reorder pass. Also assert the seven literal approved names and their order, and preferably the user-facing sequence listed in the plan. The shared production constants remain a sound way to avoid drift; the test should independently protect the owner's exact naming/order decision.
- P1-2 [suggestion] Qualify the planned "API returns JSON only" sentence (plan.md, "docs/admin-api.md", item 5). Admin endpoint responses are JSON, and the admin backend supplies no panel HTML, but the whole service also serves HTML at `/docs` and an SSE response at `GET /api/v1/realtime/stream` (`src/realtime/realtime.routes.ts:34-45`, `produces: ['text/event-stream']`). Scope the statement to the admin endpoints rather than promising that every API response is JSON. Preserve the spec's fresh-token meaning as well: revocation/disabled-token verification, not a requirement to sign in again before every request.
- P1-3 [suggestion] Make the `Admin: Moderation` root description explicit about its mixed access (plan.md, "Route tags"). Six operations permit MODERATOR or ADMIN, but restore and the moderation audit trail require ADMIN (`moderation.routes.ts:364,401`). A blanket "Moderators and administrators" description would overstate moderator access; name those exceptions. Other ADMIN-only groups should say administrators only. This complements the per-row roles already required by the plan.

### Evidence and coverage

- Read `AGENTS.md` first. Confirmed branch `feature/admin-api-index`, HEAD `4ca401d`; initial status was modified `docs/roadmap.md` plus untracked `docs/work/admin-api-index/`. Reviewed the approved spec, prior review rounds and Builder replies, and the complete plan.
- Re-ran the real app through `npx tsx --input-type=module`, using `buildApp({ logger: false, storage: null, policyCatalog: null })`, injecting `GET /docs/json`, enumerating only HTTP operation keys, and closing the app in `finally`. Result: **200**, **28 admin operations**, currently distributed as Account data 2, Community administration 10, Moderation 15, Admin metrics 1. Root `tags` is currently absent. This was read-only; no temporary script or baseline artifact was written.
- The real document's first-appearance tag order is: System, Authentication, Policies, Profiles, Account data, Trips, Trip alerts, Communities, Community administration, Connections, Safety, Moderation, Admin metrics, Messaging, Notifications, Email notifications, Trip Room, Expenses, Realtime. Removing the two obsolete admin-only names yields exactly the plan's 17 user-facing names in order. `Realtime` is present and correctly last; it must remain in the declared root list before the seven admin groups.
- Verified the route-file split against source and the runtime operations: admin-users 3; moderation 8; restriction 3; staff-role 1; data-request 2; community-admin 10; admin-metrics 1. In `restriction.routes.ts`, only lines 106/149/175 move; line 209 (`GET /me/restrictions`) stays Moderation. In `data-request.routes.ts`, only lines 328/368 move; lines 222/282/304 are three user operations that stay Account data. `community-admin.routes.ts` has nine tag declarations but ten endpoints because its archive/reactivate loop at lines 334-341 registers two operations. The plan correctly counts endpoints rather than declarations.
- The proposed `adminApiTags` object has the seven approved literal values and a sensible `as const` shape. `apiTags` should be an ordinary array of name/description entries compatible with Swagger's option type; the plan does not require making that array readonly. Adding `tags: apiTags` directly inside `openapi` in `src/app.ts:169-183` is the correct location. The existing Swagger UI registration has no tag sorter overriding declaration order. Routes need imports of the constant as well as tag-value substitutions; no handler, schema payload, summary or behavior change is authorized.
- The before-change baseline is sound for this checkout: HEAD is the specified main baseline `4ca401d`, and the existing changes are documentation only. Capture before editing source, keep both captures on the same dependencies/options, check successful JSON responses, and deep-compare after deleting only root `tags` and HTTP operation-level `tags`. Do not recursively delete schema properties named tags. The plan uses the right removal scope and records the comparison in `aai-openapi-compare.log`; no main checkout or source mutation is needed to capture this baseline.
- The sync-test contract is precise: canonical full OpenAPI paths with braces; only endpoint table rows whose second cell is a backticked admin path; method from cell one; duplicate rejection before comparison; explicit HTTP method allowlist; sorted pairs and missing/extra diagnostics. The missing-row and fabricated-row self-checks exercise both mismatch directions and require restoring the index. Confirm each negative run fails specifically on the sync assertion and rerun successfully after restoration, so an unrelated test failure cannot count as proof. The existing real-app fixture in `test/api-docs.test.ts` requires no database calls or authenticated requests, so the added tests need no users, rate-limit isolation or cleanup beyond closing the app.
- Documentation coverage includes the full seven-area endpoint index, README links for detailed rules, staff provisioning, conditional errors and action protections from the revised spec, per-route roles/limits/source, generated-client impact, and all requested pointers (README, AGENTS, roadmap, remaining-work). The remaining-work plan adds the implemented entry; that file has no separately titled current-milestone section to update. No migration or backfill is needed because only docs and OpenAPI metadata change. The plan addresses tag drift, README disagreement, future endpoints and generated clients; the baseline protects against unrelated OpenAPI changes.
- For index accuracy, use the code's explicit limits: account search/detail 60/minute, contact lookup 20/minute, staff-role change 10/minute, data-request completion 20/minute, community cover upload 20/hour, metrics 30/minute; the other admin routes inherit the global 100/minute (`src/app.ts:162-167`). In particular, the cover limit is hourly. Retain the approved qualifications about successful-match-only contact auditing, protected mutations versus reads, report-review ownership and the error-handler envelope. No new discrepancy in those spec claims was found during this plan review.

### Checks and limitations

- Real `/docs/json` injection and operation/tag enumeration: **passed**. Source inspection covered app registration, all seven affected route files, the Realtime route, existing API-docs tests and documentation destinations.
- Full CI, implementation tests, the future sync-test negative self-checks and the before/after baseline comparison were not run: this is the plan gate, before implementation. No browser inspection was performed.
- One read-only lookup for a Swagger declaration file used an incorrect local dependency path and failed; it changed no files. The runtime app inspection succeeded.
- Formatting and final status verification are recorded below after execution. This review edits only `docs/work/admin-api-index/review.md`; no commit, push or PR.

- Ran `npx prettier --write docs/work/admin-api-index/review.md`: **passed**. Final expanded `git status --short --untracked-files=all` showed only docs: modified `docs/roadmap.md` and untracked item `plan.md`, `review.md` and `spec.md`. Only `review.md` was edited by this review.

Builder reply: all three suggestions applied in `plan.md`. P1-1: the test
writes the seven admin tag names and the full root order as literals, in
addition to using `api-tags.ts`. P1-2: the index says the admin endpoints
return JSON only, and that the service also serves the `/docs` page and a
realtime event stream. P1-3: the `Admin: Moderation` description names its
two administrator-only routes (restore, moderation audit trail).

## Code review, round 1

Verdict: CHANGES REQUESTED

- C1-1 [blocking] Correct the blanket community mutation requirement at `docs/admin-api.md:149`. "Every change sends the latest expectedVersion and a reason" also covers the preceding create operation, but `POST /api/v1/admin/communities` accepts `slug`, `name`, `region`, `countryCode` and `description` only (`src/modules/communities/community-admin.routes.ts:274-301`); it has neither a caller reason nor a version to send. `createAdminCommunity` supplies its own fixed audit reason (`src/modules/communities/community-admin.repository.ts:72-95`). This is misleading request guidance for the frontend developer, who cannot retrieve an existing version for a new community. Say that changes to an existing community require these fields, explicitly exclude creation, and retain the README link. No runtime change is requested.
- C1-2 [suggestion] Qualify the cross-origin setup guidance at `docs/admin-api.md:166`, or record its existing dependency on a separate CORS fix. Adding the web app to `CORS_ORIGINS` permits its origin, but `src/app.ts:137-142` leaves the plugin's allowed methods at `GET,HEAD,POST` (`node_modules/@fastify/cors/index.js:11`). Independent OPTIONS requests for PATCH, PUT and DELETE from an allowed origin all returned 204 with `Access-Control-Allow-Methods: GET,HEAD,POST` (`aar-cors.log`), so a browser still blocks metadata edits and cover upload/removal across origins. This behavior predates this item; it is advisory and does not authorize a runtime fix here.

### Scope and implementation

- Read `AGENTS.md` first, the approved spec and plan, all prior review rounds and Builder replies, and "Changes from the plan". Reviewed `4ca401d..84aea66` on `feature/admin-api-index`, HEAD `84aea662c8d3d6b7fd038960756418e6ef5b012d`. Initial working tree was clean. Package manifests and lockfile are unchanged, so `npm ci` was not needed.
- Inspected every source hunk. All seven route files add exactly one `adminApiTags` import and replace only operation tag values. An independent source comparison removed that exact import and normalized only tag values, then asserted equality with the baseline for each file (`aar-source-review.log`). `src/app.ts` adds only the `apiTags` import and `openapi.tags`; `src/docs/api-tags.ts` declares all 17 existing user-facing groups followed by the seven approved admin groups. Mixed-access Moderation describes its ADMIN-only restore and audit operations. No handler, permission, schema payload, summary or rate limit changes were found.
- Independently captured real HTTP-200 `/docs/json` responses using the same temporary script and `buildApp({ logger: false, storage: null, policyCatalog: null })` at both revisions, with a detached temporary worktree for `4ca401d` and shared unchanged dependencies/generated client. Both documents have 105 paths. Exactly 28 operations changed tags, all under `/api/v1/admin/`; deep equality passed after deleting only root `tags` and tags on the eight HTTP operation keys. Schema properties and other path-item fields were retained. See `aar-openapi-compare.log`. The temporary worktree, junctions, scripts and captures were removed (`aar-worktree.log`); no development server was started.

### Index verification against handlers

Each row below was checked for method/path, caller, own rate limit, source file and one-line purpose. Paths below omit the common `/api/v1` prefix. "Default" is 100/minute, keyed by valid Firebase account identity, with IP fallback for unverified requests (`src/app.ts:143-147`, `auth.service.ts:162-177`). Handler line numbers point to the authorization/call site in each route file.

| Operation                                           | Route source and handler line | Caller | Limit   | Purpose verified                                |
| --------------------------------------------------- | ----------------------------- | ------ | ------- | ----------------------------------------------- |
| GET /admin/users                                    | admin-users.routes.ts:307     | Staff  | 60/min  | Search ID/display name                          |
| GET /admin/users/{userId}                           | admin-users.routes.ts:354     | Staff  | 60/min  | Moderation detail; data requests ADMIN-only     |
| POST /admin/users/lookup                            | admin-users.routes.ts:401     | Staff  | 20/min  | Exact stored-contact owner lookup               |
| GET /admin/reports                                  | moderation.routes.ts:180      | Staff  | Default | Queue with status/account filters               |
| GET /admin/reports/{reportId}                       | moderation.routes.ts:201      | Staff  | Default | Report and target                               |
| POST /admin/reports/{reportId}/start-review         | moderation.routes.ts:223      | Staff  | Default | Claim submitted report                          |
| POST /admin/reports/{reportId}/resolve              | moderation.routes.ts:259      | Staff  | Default | Audited resolution                              |
| POST /admin/users/{userId}/remove-profile-photo     | moderation.routes.ts:294      | Staff  | Default | Direct photo removal                            |
| POST /admin/users/{userId}/suspend                  | moderation.routes.ts:340      | Staff  | Default | Suspend account                                 |
| POST /admin/users/{userId}/restore                  | moderation.routes.ts:364      | Admin  | Default | Restore suspended account                       |
| GET /admin/moderation-actions                       | moderation.routes.ts:401      | Admin  | Default | Target-filtered moderation audit                |
| POST /admin/users/{userId}/restrictions             | restriction.routes.ts:131     | Staff  | Default | Restrict a feature                              |
| GET /admin/users/{userId}/restrictions              | restriction.routes.ts:166     | Staff  | Default | Current/past restrictions                       |
| POST /admin/restrictions/{restrictionId}/lift       | restriction.routes.ts:195     | Staff  | Default | Lift active restriction                         |
| POST /admin/users/{userId}/staff-role               | staff-role.routes.ts:101      | Admin  | 10/min  | Grant/remove MODERATOR                          |
| GET /admin/data-requests                            | data-request.routes.ts:345    | Admin  | Default | List data requests                              |
| POST /admin/data-requests/{requestId}/complete      | data-request.routes.ts:403    | Admin  | 20/min  | Complete ACCESS request                         |
| GET /admin/communities                              | community-admin.routes.ts:238 | Admin  | Default | Active/archived communities                     |
| POST /admin/communities                             | community-admin.routes.ts:294 | Admin  | Default | Create community; C1-1 concerns following prose |
| GET /admin/communities/{communityId}                | community-admin.routes.ts:265 | Admin  | Default | Community with counts                           |
| PATCH /admin/communities/{communityId}              | community-admin.routes.ts:322 | Admin  | Default | Mutable metadata                                |
| POST /admin/communities/{communityId}/archive       | community-admin.routes.ts:359 | Admin  | Default | Archive empty community                         |
| POST /admin/communities/{communityId}/reactivate    | community-admin.routes.ts:359 | Admin  | Default | Reactivate archived community                   |
| POST /admin/communities/{communityId}/merge         | community-admin.routes.ts:403 | Admin  | Default | Merge into active canonical community           |
| PUT /admin/communities/{communityId}/cover-image    | community-admin.routes.ts:435 | Admin  | 20/hour | Multipart cover upload/replacement              |
| DELETE /admin/communities/{communityId}/cover-image | community-admin.routes.ts:509 | Admin  | Default | Remove cover                                    |
| GET /admin/community-actions                        | community-admin.routes.ts:557 | Admin  | Default | Community audit trail                           |
| GET /admin/metrics/overview                         | admin-metrics.routes.ts:108   | Admin  | 30/min  | Aggregate operational counts                    |

- Caller checks are implemented by `staffIdentity` (fresh authentication plus `requireStaff`), the extra `requireAdmin` on restore/audit/staff-role routes, fresh authentication plus `requireAdmin(await requireStaff(...))` on data requests, and `adminIdentity` on every community handler. Metrics freshly authenticates, then checks active/non-deleted ADMIN in its read-only transaction (`admin-metrics.repository.ts:24-37`). All documented caller and limit cells agree with these checks.
- Verified staff provisioning against `scripts/grant-staff.ts` and `staff-role.repository.ts`: the operator CLI requires an active USER target and operator identity; HTTP grants/removes MODERATOR, never ADMIN. The README link supplies the detailed operator prerequisites. Fresh verification checks Firebase revocation/disabled state, not recent sign-in, and roles are read from the database.
- Shared authentication/status errors agree with `auth.service.ts` and `firebase-token-verifier.ts`. `STAFF_ONLY` versus `ADMIN_ONLY`, metrics' separate check, protected targets, and the assigned-reviewer exception agree with `moderation.repository.ts:63-76,350,598-609,698`, `moderation-shared.ts:39-56`, `restriction.repository.ts:92-128,209`, and `staff-role.repository.ts:25-31`. Suspend/restrict protections also apply when those actions occur during report resolution; photo content removal during resolution does not use the direct-photo guard. State/validation conflicts and the application error envelope versus unknown-URL exception match the implementation.
- Contact lookup uses normalized exact identity matching and writes a fixed-reason audit entry on a match, without returning contact values (`admin-users.repository.ts:279-310`). Detail exposes verified flags rather than values and includes open requests only for ADMIN. Community archive/reactivate/merge purposes agree with repository state/count checks. Every row's full source path exists.
- Every README anchor in the index resolves to a real heading (`aar-source-review.log`). README and AGENTS pointers resolve to this index and name the intended maintenance contract. Roadmap and remaining-work entries describe the implementation; the roadmap still reserves the PR number until merge. Base URL, bearer token, JSON admin responses, separate panel, `/docs`, `/docs/json`, and tag-based generated-client grouping match the app. C1-1 and C1-2 are the qualifications found in the prose. No PRD behavior claim or migration is introduced.

### Test review

- The seven names and full root order are independent literal contracts. Exact root equality catches spelling/order/duplicate root entries; every used tag must be declared. Admin operations must have exactly one approved admin tag, and non-admin operations cannot use those tags. The user restrictions route is explicitly protected. HTTP method filtering correctly excludes non-operation path-item keys.
- The index parser matches canonical uppercase-method/backticked-admin-path rows, tolerates cell spacing and CRLF, and ignores prose/examples. Duplicate detection precedes membership comparison; missing and extra diagnostics compare both directions. With unique indexed rows, this gives set equality. The explicit 28-row assertion also protects the current inventory, although a future legitimate inventory change must update that count as well as the route and index. Roles, purposes, limits and per-area tag assignment remain manual review responsibilities; this test does not pretend to verify them.
- Independently exercised the actual parser/helper code and exact sync assertion body extracted from `test/api-docs.test.ts`, transpiled in an isolated VM harness with assertion adapters and the independently captured OpenAPI document. The original index passed; one removed row, one fabricated row and one duplicated row each failed the intended assertion (`aar-negative-checks.log`). No repository index or test file was modified. This is a focused harness check, not three additional Vitest suite runs.

### Checks

Checks were run independently in AGENTS.md order, with complete command output in repository-root ignored logs. All required checks passed; the documentation finding above still blocks approval.

| Check                                                                                      | Result                                                                         | Log                     |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ----------------------- |
| Review revision, changed-file scope                                                        | Confirmed HEAD 84aea66 and baseline 4ca401d; only review.md edited by Reviewer | aar-review-scope.log    |
| docker start travel-buddy-postgres                                                         | PASS, exit 0                                                                   | aar-database.log        |
| npm ci                                                                                     | SKIPPED as authorized; package files unchanged                                 | aar-review-scope.log    |
| npm run format:check                                                                       | PASS, exit 0                                                                   | aar-format.log          |
| npm run lint                                                                               | PASS, exit 0                                                                   | aar-lint.log            |
| npm run db:validate                                                                        | PASS, exit 0                                                                   | aar-db-validate.log     |
| npm run db:migrate:deploy                                                                  | PASS, exit 0; 45 migrations, none pending                                      | aar-db-deploy.log       |
| npm run typecheck                                                                          | PASS, exit 0                                                                   | aar-typecheck.log       |
| npm test                                                                                   | PASS, exit 0; 37 files, 592 tests                                              | aar-unit.log            |
| npm run test:integration                                                                   | PASS, exit 0; 50 files, 541 tests; 456.39 s                                    | aar-integration.log     |
| npm run build                                                                              | PASS, exit 0                                                                   | aar-build.log           |
| npm audit --audit-level=high                                                               | PASS, exit 0; 2 moderate findings (glob/minimatch), no high/critical findings  | aar-audit.log           |
| npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script | PASS, exit 0; "This is an empty migration"                                     | aar-migration-diff.log  |
| Independent baseline/head OpenAPI comparison                                               | PASS; 105 paths each, 28 admin retags, equal otherwise                         | aar-openapi-compare.log |
| Route-only import/tag normalization, source paths, README anchors                          | PASS for all seven files and every index README link/source path               | aar-source-review.log   |
| Sync assertion negative harness                                                            | PASS; valid accepted; missing/extra/duplicate rejected                         | aar-negative-checks.log |
| Allowed-origin CORS preflight observation                                                  | Completed, exit 0; existing method omission reproduced, see C1-2               | aar-cors.log            |
| Temporary worktree/artifact cleanup                                                        | Completed; original dependencies/generated client preserved                    | aar-worktree.log        |
| git diff --check                                                                           | PASS, exit 0                                                                   | aar-diff-check.log      |
| npx prettier --write docs/work/admin-api-index/review.md                                   | PASS, exit 0                                                                   | aar-review-prettier.log |

- Neither suite had a worker crash or timeout; no isolated rerun was necessary. Integration emitted `pg` warnings about concurrent `client.query()` calls. These warnings are recorded, not treated as failures or claimed as fixed. Prisma's ordinary config message on stderr is displayed by PowerShell's log capture as a `NativeCommandError` wrapper; the relevant processes all exited 0.
- No browser rendering was performed. This backend review verified the declared root order and generated OpenAPI directly. No dependency or runtime fixes were made for the audit findings, driver warnings or inherited CORS limitation.
- Temporary cleanup initially encountered policy-rejected broad commands and PowerShell `Remove-Item` junction errors. Cleanup succeeded using `git worktree remove`, then nonrecursive deletion of verified junctions and empty directories; the temporary directory no longer exists. Two read-only wildcard lookups were invalid on Windows and were corrected/covered by explicit-file inspection. These did not change source or invalidate check results.
- This review changes only this review file, with ignored `aar-*.log` evidence in the repository root. No commit, push or PR was made.

Builder reply: both findings applied in `docs/admin-api.md`; documentation
only.

- C1-1: the communities note now says that changes to an existing community
  (update, archive, reactivate, merge and both cover-image routes) send
  `expectedVersion` and `reason`, merge also `expectedTargetVersion`, and that
  creation sends neither because the backend records its own audit reason.
- C1-2: "Building the admin web app" now states the known limitation and
  links it to roadmap item 35 ("CORS and proxy settings", open): only `GET`,
  `HEAD` and `POST` are allowed cross-origin, so `PATCH`, `PUT` and `DELETE`
  admin calls are blocked from another origin until item 35 is done; a
  same-origin deployment or proxy avoids it. No runtime change in this item.
  (An unmerged branch, `feature/item-35-cors-methods`, already holds a fix;
  it is reported to the owner as a separate item.)

## Code review, round 2

Verdict: APPROVED

No new C2 findings; both round-1 findings are resolved.

- C1-1 [blocking, resolved]: `docs/admin-api.md` now correctly excludes creation from the version/reason requirement. The create schema accepts metadata and slug only (`community-admin.routes.ts:274-301`), and the repository supplies a fixed audit reason (`community-admin.repository.ts:72-95`). The listed existing-community mutations are complete: update, archive, reactivate, merge, cover upload/replacement and cover removal all require `expectedVersion` and `reason`. Merge additionally requires `expectedTargetVersion` in its schema and compares it against the target version in the repository (`community-admin.routes.ts:370-430`, `community-admin.repository.ts:210-246`).
- C1-2 [suggestion, resolved]: the CORS warning matches `src/app.ts:137-142`, which configures origins without overriding methods, and the installed `@fastify/cors` default `GET,HEAD,POST` (`node_modules/@fastify/cors/index.js:11`). Cross-origin PATCH, PUT and DELETE therefore fail browser preflight method authorization; a same-origin deployment/proxy avoids that restriction. `docs/roadmap.md:63` records item 35, "CORS and proxy settings", as Open. No runtime fix is included or required for this item.

### Scope and checks

Read `AGENTS.md` first. Reviewed HEAD `635b88c64f67fa249d61fb03c7975fa4dd61be44` on `feature/admin-api-index`; its parent is `4ca401dd41e0094c0f63a89c8264344e47319afd`. The local `main` ref currently points elsewhere (`0ecb999`), so the parent was verified directly. The initial working tree was clean. `git diff 84aea66 635b88c` changes exactly `docs/admin-api.md` and `docs/work/admin-api-index/review.md`; the former contains only the two requested documentation fixes and the latter the round-1 review and Builder reply.

The full unit and integration suites, database checks, build and audit were **not rerun**: only Markdown changed after the full round-1 run recorded above. Package files are unchanged, so `npm ci` was unnecessary. The four requested focused checks all passed; no test or hook timeout occurred.

| Check                                                          | Result                                            | Repository-root log        |
| -------------------------------------------------------------- | ------------------------------------------------- | -------------------------- |
| Revision, changed-file scope, source/CORS/roadmap verification | PASS; only the two expected Markdown files differ | `aar2-source-review.log`   |
| `npm run format:check`                                         | PASS, exit 0                                      | `aar2-format.log`          |
| `npm run lint`                                                 | PASS, exit 0                                      | `aar2-lint.log`            |
| `npm run typecheck`                                            | PASS, exit 0                                      | `aar2-typecheck.log`       |
| `npx vitest run test/api-docs.test.ts`                         | PASS, exit 0; 1 file, 9 tests                     | `aar2-api-docs.log`        |
| `git diff --check`                                             | PASS, exit 0                                      | `aar2-diff-check.log`      |
| `npx prettier --write docs/work/admin-api-index/review.md`     | PASS, exit 0                                      | `aar2-review-prettier.log` |

The first formatting command's tool session was lost before its completion could be observed; it was rerun successfully, with the complete successful output saved in `aar2-format.log`. Only this review file was edited, apart from ignored root log files. No commit, push or PR was made.
