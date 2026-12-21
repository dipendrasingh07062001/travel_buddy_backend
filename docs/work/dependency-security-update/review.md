## Spec review, round 1

Verdict: CHANGES REQUESTED

- S1-1 [blocking] `spec.md`, "Docs" and "Acceptance criteria", omit the relevant README update required by AGENTS.md. `README.md:1602` already documents the Prisma CLI overrides but names only `mysql2` and `deepmerge-ts`. Adding another override without updating that guidance leaves the dependency maintenance instructions incomplete. Add `README.md` "Dependency notes" to the scope and acceptance checklist, documenting the `effect` pin and the condition for removing it. No application change is requested.
- S1-2 [suggestion] Correct the intermediate count and Firestore path in "Proposed change" and D1. Steps 1 and 2 leave **4 moderate** findings, not 6. Firestore 9.1.0 already uses `google-gax` 6.4.0 directly; its separate `@google-cloud/firestore-api` 0.2.0 dependency brings `google-gax` 5.0.8, then `rimraf` 5.0.10 and `glob` 10.5.0. Updating Firestore to 9.4.1 upgrades the API package to 0.7.1 and removes that nested v5 path. The final claimed result of two moderate findings is correct.
- S1-3 [suggestion] Refine the remaining-risk explanation in "Proposed change" / D3. `@fastify/static/index.js:136` selects the wildcard route when `wildcard` is absent or true; the fixed `glob('**/**', ...)` scan at line 169 is in the other branch. Swagger UI registers static serving without setting `wildcard`, and `src/app.ts:158` supplies only `routePrefix`. Therefore the application's current registration does not run that startup scan. Retain the acceptance of the installed moderate dependencies, but describe the actual default route and the fixed-pattern fallback accurately.
- S1-4 [suggestion] Strengthen "/docs still responds" in "Verification" and "Acceptance criteria" to require the HTML, a bundled CSS/JS asset, and the OpenAPI JSON to return successfully. A successful HTML response alone does not establish that static assets still work. The isolated updated-dependency smoke check below passed all of these.

### Scope and evidence

Reviewed on 2026-12-21 with Node 24.15.0 and npm 11.12.1, on `fix/dependency-security-update`. Read `AGENTS.md` first, then the spec, PR #46's repository record in `docs/dependency-security.md`, `package.json`, CI workflow, Prisma configuration/schema, application registrations and the relevant installed dependency source. No PR was opened, pushed, committed, or changed. GitHub CI and the history of PR #68 were not independently queried; the repository workflow confirms the stated audit gate.

Only this review file was authored in the repository. Dependency experiments used a new temporary directory, with copies of `package.json` and `package-lock.json`. No repository `node_modules` install or update was performed, and no `--force` command was run. Temporary logs are outside the repository because this is a spec review with no test-suite run; the build/code review must still save its full test logs at the repository root as AGENTS.md requires.

### Baseline audit and dependency tree

Commands run in the repository:

```sh
npm audit
npm audit --omit=dev
npm audit --json
npm ls effect prisma @prisma/config cross-spawn websocket-driver vite fast-xml-parser semver glob minimatch rimraf google-gax @google-cloud/firestore @fastify/static @fastify/swagger-ui
```

The full audit reported **20 affected package findings: 3 critical, 3 high, 14 moderate**; the production audit reported **11: 2 critical, 3 high, 6 moderate**. These audits fail as expected on the baseline; the findings include dependency-propagated entries, not 20 independent advisories. `npm ls` succeeded and confirmed the locked versions and paths in the table, subject to S1-2's Firestore clarification. In particular:

- Prisma 7.10.0 → `@prisma/config` 7.10.0 → `effect` 3.20.0.
- Prisma → `@prisma/dev` → `foreground-child` → `cross-spawn` 7.0.6; ESLint also uses that package.
- Firebase Admin 14.5.0 → Database compat/client → `faye-websocket` 0.11.4 → `websocket-driver` 0.7.5; Storage 8.4.0 → `fast-xml-parser` 5.11.1.
- Vitest 5.0.5 → Vite 8.3.5.
- Swagger UI 6.1.1 → Static 10.1.3 → Glob 13.0.6 → Minimatch 10.2.6.

### Disposable remediation trial

Trial directory and complete command logs:

`C:\Users\HP\AppData\Local\Temp\dependency-security-review-ab940718392546e48995ed504c44a54a`

Commands below used `--prefix <trial>` from the repository, or ran in that directory; they did not target the repository manifests or installed dependencies:

| Command / action                                                                                | Observed result                                                                                     | Trial log                        |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------- |
| `npm audit fix --package-lock-only --ignore-scripts`                                            | 7 findings remain: 3 high, 4 moderate; all critical findings cleared                                | `step1.log`                      |
| Add only `overrides.effect = "3.22.6"`, then `npm install --package-lock-only --ignore-scripts` | 4 moderate findings; no high or critical                                                            | `step2.log`                      |
| `npm update @google-cloud/firestore --package-lock-only --ignore-scripts`                       | Firestore 9.4.1; 2 moderate findings                                                                | `step3.log`                      |
| `npm audit --json`                                                                              | Only `glob` and `minimatch`, both moderate                                                          | `after-audit.json`               |
| `npm audit --omit=dev` and `npm audit --omit=dev --json`                                        | Same 2 moderate findings; nonzero exit is expected at the default threshold                         | `after-prod-audit.json` for JSON |
| `npm audit --audit-level=high`                                                                  | Exit 0                                                                                              | `high-gate.log`                  |
| `npm ci --ignore-scripts`                                                                       | Exit 0; installed 490 packages; 2 moderate findings                                                 | `ci.log`                         |
| `npm ls effect @google-cloud/firestore google-gax glob minimatch`                               | Exit 0; only Effect 3.22.6, marked overridden; remaining Glob/Minimatch path is Swagger UI → Static | Tool output                      |

The trial explicitly used the lockfile-only variants to avoid installing or running lifecycle scripts during resolution. It did not execute literal plain `npm audit fix`; the subsequent clean install and explicit CLI generation checked the resolved dependencies separately. A normal `npm ci` with postinstall remains required at build verification.

Lockfile inspection reproduced the proposed version changes: Cross-spawn 7.1.2, Websocket-driver 0.8.3, Websocket-extensions 0.3.0, Vite 8.4.4, Effect 3.22.6, Fast XML Parser 5.12.1, Semver 7.8.6, Glob 13.0.7, ESLint 10.17.0 and typescript-eslint 8.76.0. Root Minimatch remains 10.2.6; fixed 11.0.20 copies are nested under dev tooling. Every trial lockfile entry with a resolved tarball used `https://registry.npmjs.org/` and had an integrity hash. The Firestore update also changes supporting Google packages, so the plan should enumerate the actual lockfile diff under the spec's permitted required dependencies.

### Prisma override compatibility and upstream check

Registry commands run:

```sh
npm view prisma dist-tags --json
npm view prisma versions --json
npm view prisma@7.10.1 dependencies --json
npm view @prisma/config@7.10.0 dependencies.effect
npm view @prisma/config@7.10.1 dependencies --json
npm view effect@3.22.6 repository dist.integrity --json
npm view @fastify/swagger-ui version dependencies --json
npm view @fastify/static@11 dependencies.glob
npm view firebase-admin@14.5.0 optionalDependencies --json
```

The newest stable Prisma 7 version listed was **7.10.1**, and its config package still pins **3.20.0**, as does 7.10.0. The `latest` tag points at **8.0.0-rc.45**, so blindly following that tag would take the excluded prerelease major. Swagger UI's latest release, 6.1.5, still declares Static `^10.1.0`; Static 11 declares Glob `^14.0.0`. Firebase Admin's Firestore range is `^9.1.0`.

Read the version-specific [Effect changelog through 3.22.6](https://raw.githubusercontent.com/Effect-TS/effect/effect%403.22.6/packages/effect/CHANGELOG.md), including the intervening 3.20.1, 3.21.x and 3.22.x entries. It records the template-literal security fix in 3.22.1, plus schema, scheduling, finalization and serialization changes. The same major version is useful context, not a compatibility guarantee. Prisma's installed config implementation uses `Schema`, `Either` and `effect/Function`; no use of `Schema.TemplateLiteral` was found there. The runtime commands below provide more relevant evidence than the major number alone.

Copied `prisma.config.ts` and `prisma/` into the trial, without copying `.env` or credentials. Created a uniquely named disposable database inside the already-running healthy `travel-buddy-postgres` container using the local compose configuration. Ran these commands with the trial's Prisma 7.10.0 and Effect 3.22.6, then dropped that database in a `finally` block:

| Command                                                                                                                   | Result                                                           | Trial log            |
| ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------- |
| `node node_modules/prisma/build/index.js validate`                                                                        | Exit 0; configuration loaded; schema valid                       | `validate.log`       |
| `node node_modules/prisma/build/index.js migrate deploy`                                                                  | Exit 0; all migrations applied to the disposable database        | `migrate-deploy.log` |
| `node node_modules/prisma/build/index.js migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` | Exit 0; `-- This is an empty migration.`                         | `migrate-diff.log`   |
| `node node_modules/prisma/build/index.js generate`                                                                        | Exit 0; client generated into the trial's `src/generated/prisma` | `generate.log`       |

PowerShell wraps native stderr messages such as "Loaded Prisma config" as `NativeCommandError` records in redirected logs. The recorded native exit codes above are all zero; these were not CLI failures. This establishes a successful smoke check for the requested CLI paths, not upstream endorsement of the override.

### Exposure, verification and decisions

- Searches of `src`, `scripts`, package scripts and Vitest configuration confirm application imports only Firebase Admin app/auth/messaging. No application process spawning from request data was found. The startup unit test does spawn a fixed Node command; it does not take request input. Vite is reached through Vitest, with no application Vite server script. This supports the limited-exposure assessment without proving absence of a security incident.
- Static's fixed glob pattern and configured root/ignore options are not request-controlled; S1-3 further narrows the current execution path. Semver is transitive metadata tooling, with no direct application use found.
- Ran an isolated Fastify + Swagger + Swagger UI `app.inject` smoke script using the updated trial dependencies. `/docs`, `/docs/`, `/docs/static/swagger-ui.css`, `/docs/static/swagger-ui-bundle.js` and `/docs/json` all returned 200 with the expected HTML/CSS/JavaScript/JSON content types (`docs-smoke.log`, exit 0). This tests the plugin stack, not the complete application registration.
- The proposed normal `npm ci`, full ordered CI sequence, Prisma diff, tarball checks and green GitHub CI form an appropriate build verification requirement. Do not waive Windows worker failures or timeouts: the existing AGENTS.md reporting/retry requirements still apply. The full test suite, lint, typecheck, build and GitHub CI were **not run in this spec review**, and this verdict does not certify their success.
- **D1:** support the in-range cleanup default, with S1-2's corrected count/path.
- **D2:** support the exact Effect 3.22.6 override, conditional on the planned full verification. Remove it once the selected Prisma release resolves a patched Effect without it; avoid moving to an unreviewed prerelease/downgrade to clear the audit.
- **D3:** support documenting and accepting the two moderate findings, with S1-3's corrected reachability explanation. Do not force an undeclared transitive major update.
- **D4:** support merging this maintenance item first, then updating PR #68 from main and requiring its own green CI. This is sequencing advice, not merge or push authorization.

### Review command limitations and workspace preservation

Initial ripgrep calls using PowerShell literal wildcard paths (`vitest*` / `test/*.test.ts`) and the nonexistent `tests` directory reported path errors; corrected searches used actual files and `rg ... test -g '*.test.ts'`. One Node parse of PowerShell-redirected registry JSON failed because the file was UTF-16; reading it with PowerShell confirmed the versions. PowerShell `ConvertFrom-Json` also rejected lockfile empty property names; Node JSON parsing successfully checked the lockfile instead. These inspection failures were corrected and were not treated as passing checks.

Repository manifest SHA-256 values before the trial:

- `package.json`: `B1634DAB9FBABF004E802D10FEE3AF2D8557D4A2A7CD8806979540FBE6188175`
- `package-lock.json`: `9F52C0EB30A4E8215FF8EEEC3C651526C9A8AC14543196AB0CA9532325F8635D`

Restored the repository manifests with `git checkout -- package.json package-lock.json` as requested, and checked their hashes and `git diff`. Repository `npm ls effect` still resolves the original 3.20.0; repository `node_modules` was not targeted by any mutation. Final `git status --short --untracked-files=all` confirmed only the pre-existing `docs/roadmap.md`, the supplied spec and this review. Formatting command: `npx prettier --write docs/work/dependency-security-update/review.md`.

Builder reply: all four findings applied in `spec.md`.

- S1-1: "Docs" and the acceptance criteria now include README "Dependency
  notes": the `effect` override, that only the Prisma CLI loads it, and when
  to remove it.
- S1-2: step 3 now gives the real path (Firestore 9.1.0 →
  `@google-cloud/firestore-api` 0.2.0 → `google-gax` 5.0.8 → `rimraf` →
  `glob` 10.5.0) and the corrected count: 4 moderate after steps 1 and 2. D1
  says 4, not 6.
- S1-3: the remaining-risk text now says the current registration uses the
  default wildcard route, so the fixed `**/**` glob scan does not run; it only
  runs with `wildcard: false`.
- S1-4: verification and acceptance now require `/docs`, the CSS and
  JavaScript assets and `/docs/json` to return `200` through `buildApp`.

## Spec review, round 2

Verdict: APPROVED

No new S2 findings. All four round 1 findings are resolved in the revised spec:

- **S1-1 resolved:** "Docs" and "Acceptance criteria" explicitly require updating README "Dependency notes" with the Effect override and its removal condition. `README.md:1602-1606` is the existing section describing the other Prisma CLI overrides; the spec correctly scopes its future update rather than claiming it is already changed.
- **S1-2 resolved:** step 3 and D1 now say 4 moderate findings after steps 1 and 2. The repository's installed Firestore 9.1.0 declares `google-gax ^6.0.1` and `@google-cloud/firestore-api ^0.2.0`; that API package declares `google-gax ^5.0.0`, installed as 5.0.8, which declares `rimraf ^5.0.1`. Installed Rimraf 5.0.10 declares `glob ^10.3.7`. Re-read the retained round 1 trial's `step2.log` (4 moderate), `step3.log` (2 moderate), updated Firestore 9.4.1/API 0.7.1 manifests (both now use Gax 6), and full/production audit JSON (2 moderate, zero high/critical in each). These support the corrected count and path.
- **S1-3 resolved:** `node_modules/@fastify/static/index.js:130-170` selects the wildcard route when `wildcard` is undefined or true; the fixed `glob('**/**', ...)` scan is in the alternative branch. `node_modules/@fastify/swagger-ui/lib/routes.js:190-195` passes only `root`, `prefix` and `decorateReply` to Static. Swagger UI's `index.js:18-25` passes its options to its own routes plugin, but that does not forward a `wildcard` option to Static. `src/app.ts:158` supplies only `routePrefix: '/docs'`. Thus the spec's account of the current registration is accurate: no startup glob scan, with a bundled root and fixed fallback pattern. No application-controlled or request-controlled pattern was found in these registrations.
- **S1-4 resolved:** "Verification" now requires HTML, both named CSS/JavaScript assets, and OpenAPI JSON to return 200 with the expected content types through `buildApp`; the acceptance checklist includes all four endpoints. Swagger UI's `lib/routes.js:11,149,190-195` confirms the `/static` and `/json` routes under the application's `/docs` prefix. This appropriately strengthens the planned verification beyond the isolated plugin smoke check recorded in round 1.

### Scope, checks and limitations

Read `AGENTS.md` first, then the complete revised spec, round 1 review and Builder replies. Checked the current branch (`fix/dependency-security-update`), README section, application registration, installed Static/Swagger UI source and Firestore dependency manifests, existing roadmap diff, and retained disposable-trial evidence. No new dependency trial or network audit was needed; the audit numbers above are rechecked round 1 artifacts, not newly fetched advisory results. No full CI checks or application smoke tests were run in this spec-review round; they remain required during build verification. Approval is for the spec only and does not replace the owner's spec gate.

One broad source search included minified Swagger UI bundles and produced truncated output; the follow-up search was restricted to `lib` and `index.js`. A PowerShell literal-wildcard search failed, and an inline Node inspection failed due to shell quoting; corrected directory searches and a stdin Node script succeeded. These inspection failures were not counted as passing checks.

Only this review file was edited. `package.json` and `package-lock.json` SHA-256 hashes still match the round 1 baseline (`B1634DAB9FBABF004E802D10FEE3AF2D8557D4A2A7CD8806979540FBE6188175` and `9F52C0EB30A4E8215FF8EEEC3C651526C9A8AC14543196AB0CA9532325F8635D`). Repository `node_modules` was read only. No commit, push or PR action was performed.

Formatting: `npx prettier --write docs/work/dependency-security-update/review.md` completed successfully. Final `git status --short --untracked-files=all` contains only `docs/roadmap.md`, the supplied `spec.md`, and this `review.md`.

## Plan review, round 1

Verdict: CHANGES REQUESTED

- P1-1 [blocking] Validate the entire resulting lockfile before installation, including changed entries at existing paths (`plan.md:19-20,28-34`). The current wording checks registry/integrity only for "new entries"; most patched packages retain their existing `node_modules/...` keys, so that can omit precisely the tarballs being updated. Also, step 4 runs `npm ci` and lifecycle scripts before the checks are scheduled. Move the manifest/lockfile comparison and registry/integrity gate between steps 3 and 4. Compare complete entry objects (including resolved URL, integrity, dependencies and flags), enumerate added/removed/changed paths with old/new versions and dev status, and explain each against the approved scope. For every resulting tarball entry, parse the URL and require HTTPS and the exact `registry.npmjs.org` hostname plus a nonempty integrity value; explicitly account for the root metadata entry and reject unexpected file/git/link sources. Stop on an unexplained change or failed validation before running `npm ci`. The clean install then verifies downloaded bytes against the lockfile hashes.
- P1-2 [suggestion] Make the docs test lifecycle explicit (`plan.md:43-48`): use unauthenticated `app.inject` requests, `beforeAll(app.ready)` and `afterAll(app.close)`, following `test/communities.test.ts:181-191`. No database repository or health stand-ins are required for these four routes; the existing community test supplies them because it exercises API data routes. `logger: false`, `storage: null` and `policyCatalog: null` can keep the smoke test independent of optional local settings. Keep the real Swagger/static registrations, and allow content-type parameters rather than comparing a bare MIME string literally.
- P1-3 [suggestion] Explicitly retain both GitHub CI gates in the merge-order risk (`plan.md:80-83`): this dependency PR must be green, and after updating PR #68 from the merged main, PR #68 must independently be green before merge (spec acceptance criteria and D4). Resolving documentation conflicts alone does not establish that the new dependency tree works with cover images. These remain owner-controlled push/merge actions.

### Evidence and scope

Read `AGENTS.md` first, then the complete plan, approved spec, prior review rounds and replies. Confirmed branch `fix/dependency-security-update` at `b54b902`. Inspected `src/app.ts`, auth dependency resolution and token verification, `rateLimitKey`, database client construction, health routes, policy/storage configuration, `test/communities.test.ts`, Vitest configuration, package scripts, CI workflow and the relevant documentation sections.

The proposed three lockfile-only resolution commands match the approved remediation and avoid lifecycle execution while resolving. The exact Effect override, package manifest restriction, complete changed-package inventory, audits, Prisma checks, ordered CI suite, logs and timeout handling cover the intended verification once P1-1 is fixed. Dev-tool lint/test changes are explicitly reported rather than suppressed. No database schema or migration changes are needed. The plan covers README "Dependency notes", the dated dependency-security report, roadmap status and the remaining-work "Already implemented" entry. The remaining-work file has no distinct current-milestone section to update; keep its status text accurate when adding the entry. Add "Changes from the plan" after building as required by AGENTS.md.

`buildApp` constructs a Prisma client/adapter on import but does not call `$connect` or query the database at startup. Its readiness callback is registered for the health route, not executed by docs requests. Swagger UI is registered at `src/app.ts:158` outside the `/api/v1` plugin. The global rate-limit key uses Firebase only when an Authorization header is present (`auth.service.ts:161-173`); default auth repositories are not invoked by unauthenticated docs requests. Thus the proposed real-app smoke test is sound without a running database or full repository stubs. A search of existing unit tests found no docs/Swagger requests (ripgrep exit 1 means no matches).

This is a plan review, not build verification: no installation, dependency trial, audit refresh, application smoke test, full CI suite or GitHub query was run. PR #68's live state and diff were not independently checked; the merge-order assessment uses approved D4 and the plan's stated overlap. No repository `node_modules` mutation was performed. Manifest SHA-256 hashes match the earlier baseline: `package.json` `B1634DAB9FBABF004E802D10FEE3AF2D8557D4A2A7CD8806979540FBE6188175`; `package-lock.json` `9F52C0EB30A4E8215FF8EEEC3C651526C9A8AC14543196AB0CA9532325F8635D`. Only this review file was edited; no commit, push or PR action was performed.

Formatting: `npx prettier --write docs/work/dependency-security-update/review.md` succeeded. Final `git status --short --untracked-files=all` shows only documentation: the pre-existing modified `docs/roadmap.md` and untracked item `plan.md`, `spec.md` and `review.md`.

Builder reply: all three findings applied in `plan.md`.

- P1-1: a new step 4, before `npm ci`, gates the whole result: the
  `package.json` diff is only the override; every added, removed or changed
  lockfile path is compared as a whole entry and explained against the
  approved scope; every resulting tarball entry (not only new ones) must have
  an `https://registry.npmjs.org` URL and an integrity value, with only the
  root entry exempt and any file, git or link source rejected. A failure stops
  the build before anything is installed.
- P1-2: the docs test now states its setup (`buildApp` with `logger: false`,
  `storage: null`, `policyCatalog: null`; `app.ready()` and `app.close()`),
  unauthenticated injects, no database stand-ins, and content types matched
  by prefix.
- P1-3: the merge-order risk now requires two separate green GitHub CI runs:
  this PR, and PR #68 after it is updated from `main`, re-checked locally and
  pushed with the owner's OK.

## Plan review, round 2

Verdict: APPROVED

No new P2 findings. All three round 1 findings are resolved:

- **P1-1 resolved:** `plan.md`, step 4, now gates installation after the three lockfile-only resolution commands and before step 5 (`npm ci`). It restricts the manifest diff to the Effect override, compares whole lockfile entries at every added, removed or changed path, records old/new versions and dev status, and requires each change to be explained against the approved scope. It validates every resulting tarball entry using a parsed HTTPS URL with the exact registry host and nonempty integrity, exempts only root metadata, rejects file/git/link and other sources, and stops before installation on failure. The inventory is retained in `docs/dependency-security.md`. This addresses both the coverage and ordering defect.
- **P1-2 resolved:** "Checks of the result" specifies the real `buildApp({ logger: false, storage: null, policyCatalog: null })`, unauthenticated injects, awaited readiness and teardown, all four docs endpoints, and content-type prefix checks. `src/app.ts:115-116,131-132,158,171-174` confirms that explicit null storage bypasses configured storage, explicit null policy catalog bypasses configured policy loading, and Swagger UI retains its real registration. `PolicyCatalog` explicitly includes null (`src/modules/policies/policy.service.ts:16`), so the planned options are type-correct. `test/communities.test.ts:181-191` supplies the stated app/readiness/close lifecycle. Its repository and health overrides serve its API tests; the planned docs requests need neither. The health readiness database query is invoked only by its request handler, and `rateLimitKey` invokes token verification only when an Authorization header exists. Vitest includes `test/**/*.test.ts`, so the proposed test remains in the unit suite.
- **P1-3 resolved:** "Risks", PR #68, explicitly requires this dependency PR's green GitHub CI before merge, then updating PR #68 from the merged main, resolving conflicts, running its full local checks, pushing with owner authorization, and independently green GitHub CI before its merge. Documentation conflict resolution alone is explicitly insufficient. Neither gate authorizes a push or merge during this review.

### Evidence, checks and limitations

Read `AGENTS.md` first, then the revised plan, approved spec, prior review and Builder reply. Confirmed branch `fix/dependency-security-update` at `b54b902`. Read `src/app.ts`, `test/communities.test.ts`, policy catalog types, auth dependency resolution, rate-limit identity handling, database client construction, health routes and Vitest configuration. A search of unit tests found no existing docs/Swagger requests. Reviewed the revision against the approved scope and found no new blocking issue. The build must still add "Changes from the plan" as required by AGENTS.md.

This is plan approval only; the owner's plan approval gate still applies. No dependency install, audit refresh, runtime smoke test, full CI suite or GitHub query was run. PR #68's live state was not independently checked. The initial combined file read was truncated; the complete plan and relevant round 1 review/reply were visible, and the approved spec and relevant code were read separately. No truncated output was treated as evidence of a passing check.

Only this review file was edited. Manifest SHA-256 values remain the recorded baseline: `package.json` `B1634DAB9FBABF004E802D10FEE3AF2D8557D4A2A7CD8806979540FBE6188175`; `package-lock.json` `9F52C0EB30A4E8215FF8EEEC3C651526C9A8AC14543196AB0CA9532325F8635D`. Repository `node_modules` was not changed. No commit, push or PR action was performed.

Formatting: `npx prettier --write docs/work/dependency-security-update/review.md` succeeded. Final `git status --short --untracked-files=all` shows only documentation: modified `docs/roadmap.md` and untracked item `plan.md`, `spec.md` and `review.md`.

## Code review, round 1

Verdict: APPROVED

No blocking findings. Reviewed `f9c6d49966ef00c35490f378b405515a6e6e7dd9` against `b54b902` on `fix/dependency-security-update`, after reading AGENTS.md, the approved spec and plan, including "Changes from the plan".

- C1-1 [suggestion] Retain the complete lockfile inventory in committed documentation (`docs/dependency-security.md:49-55`; plan step 4). The report gives the correct totals and main dependency families, but does not contain the promised list of every added, removed and changed path with versions and dev status. Add a compact appendix or a linked committed inventory so later reviewers can reproduce the scope assessment without ignored build logs. This is not blocking: this review independently enumerated and explained all 98 entries, with complete entry objects and changed-field names retained in `dsr-lockfile.log` and `dsr-paths.log`.
- C1-2 [suggestion] Clarify that the severity labels in the advisory table are each package's maximum, or label individual advisories (`docs/dependency-security.md:31-35`). All linked IDs identify the correct packages and the selected versions fix them, but not every listed advisory has the row's severity: Cross-spawn's GHSA-m6qr-m48x-3xhh and GHSA-w3gc-668g-rf8f are high; Websocket-driver's GHSA-c4gv-fww2-jp3r and GHSA-pgmr-8h6h-x8vv are high; Fast-xml-parser's GHSA-474x-hrwr-fgx4 is low. The other advisory in each affected row supplies its displayed maximum. These distinctions do not change the package finding counts or remediation. GitHub advisory metadata is recorded in `dsr-advisories.log`.

### Independent manifest and lockfile review

`package.json` is exactly the baseline object plus `overrides.effect = "3.22.6"`. Root lockfile metadata and all top-level lockfile metadata are unchanged. The only changed direct dependency resolutions are ESLint 10.11.0 to 10.17.0 and typescript-eslint 8.71.0 to 8.76.0, both inside their existing ranges; no direct dependency major update occurred.

Compared whole entry objects, not only versions: **8 added, 32 removed, 58 changed = 98 entries**. The inventory includes dependency declarations, integrity/resolved changes, engines, optional/dev/peer flags and deprecation metadata. Each belongs to an approved step or its dependency subtree:

- **Security patches:** Cross-spawn 7.1.2 remains within ESLint/foreground-child's range; Websocket-driver 0.8.3 satisfies Faye's `>=0.5.1` and requires Websocket-extensions 0.3.0. Semver 7.8.6 satisfies its existing consumers. Glob 13.0.7 remains under Static 10, with its added deprecation metadata accounted for.
- **XML dependencies:** Fast-xml-parser 5.12.1 updates its declared Fast-xml-builder, `@nodable/entities`, `is-unsafe` and Strnum requirements. Their patches and XML-naming 0.3.1 explain the remaining XML-family changes.
- **Effect:** the single 3.20.0 entry becomes 3.22.6 through the approved override; its dependency declarations are unchanged. The installed tree contains only the overridden version.
- **ESLint/typescript-eslint:** Config-array and ESLint-scope update within declared ranges; Scope drops Esrecurse and its types. The coordinated typescript-eslint packages move to 8.76.0, including their dependency and optional peer metadata. Config-array, ESLint and Typescript-estree now require Minimatch 11, explaining three nested 11.0.20 copies and their shared `@isaacs/nonrecursive-glob-match` dependency. The nested Ignore patch satisfies the existing plugin range. No optional TypeScript 7 peer was installed in the lockfile.
- **Vite:** Vite 8.4.4 brings Rolldown 1.5.1, its platform bindings (including the new optional WASM binding), matching Oxc types, Pluginutils, PostCSS and Source-map-js patches, and the new optional Windows process-start-time helper. CPU/OS/optional/peer metadata belongs to those platform entries. All are required or permitted by the new tooling manifests.
- **Firestore and shared Google dependencies:** Firestore 9.4.1 is inside Firebase Admin's `^9.1.0`, and requires Firestore-api `^0.7.0` plus Gax `^6.12.1`. API 0.7.1 also uses Gax 6. The Gax 6.18.1 update explains the gRPC, Proto3 serializer and Retry-request patches. Its Auth `^11.3.1` requirement resolves to 11.4.1, allowed by Firebase Admin and Cloud Storage. Auth requires GCP-metadata `^9.2.1`, Gaxios `^8.3.1` and Logging-utils `^2.1.0`; Gax requires Logging-utils `^2.3.0`. Thus GCP-metadata 9.3.0, Logging-utils 2.4.0 and both nested Gaxios 8.4.0 entries are supported dependencies. Gaxios 7.3.1 stays for optional Storage and gains the optional flag. Metadata/logging packages become shared nonoptional dependencies rather than retaining obsolete nested copies.
- **Removed Google/Glob subtree:** removing Gax 5 removes its Auth 10, Gtoken, Proto3 serializer 3, Retry-request 8 and Teeny-request 10 copies. It also removes Rimraf 5, nested Glob 10 and its private Balanced-match, Brace-expansion, LRU-cache, Minimatch and Path-scurry; Jackspeak, Cliui, Parseargs, Package-json-from-dist, Eastasianwidth and the obsolete ANSI/string-width/wrap aliases and nested copies become unnecessary. Deduplication removes superseded nested Metadata/Logging-utils entries. These are consequences of approved step 3, not unrelated removals.

Validated **all 565 resulting tarball entries**, exempting only unchanged root metadata: parsed HTTPS URLs with exact `registry.npmjs.org` host, nonempty integrity, and no link/file/git/other sources. The clean install subsequently verified package bytes against those integrity values. A separate resolution check traversed **792 dependency edges** and found no missing or out-of-range dependencies, allowing only the three explicit overrides. Evidence: `dsr-manifest.log`, `dsr-lockfile.log`, `dsr-paths.log`, `dsr-dependency-ranges.log` and `dsr-lockfile-diff.log`.

### Test and documentation assessment

`test/api-docs.test.ts` uses the real app and Swagger/static registrations, explicit null optional services, unauthenticated injects, awaited readiness and teardown. It checks all four required endpoints, successful responses, populated bodies and content types, plus the Travel Buddy OpenAPI title and nonempty paths. Its five tests are included in the passing unit suite. It does not query the database or consume provider credentials.

README documents the override, CLI exposure and removal condition. The security report, roadmap and remaining-work entry accurately describe the implemented scope and accepted findings, subject to the two suggestions above. No application implementation, API schema or database migration changed. Firebase imports remain app/auth/messaging; the fixed startup-test child process is not request-driven (`dsr-exposure.log`). Static's installed source takes the default wildcard branch; Swagger UI forwards no `wildcard: false`, so its Glob scan does not execute in the current registration.

Fetched all **16 distinct advisory IDs** in the new dated section from GitHub's advisory API: all return 200 and match the documented packages. The selected patches clear the remediated advisories; the four explicitly accepted IDs still affect Glob/Minimatch. Independently checked the Effect, Vite and Glob advisory pages, including [Effect's 3.22.1 patch](https://github.com/advisories/GHSA-7589-6fvf-x4pw), [Vite's 8.3.7 patch](https://github.com/advisories/GHSA-p4f5-76q4-ffq7) and [Glob's remaining issue](https://github.com/advisories/GHSA-qxr8-q827-836c). Registry metadata confirms Config 7.10.0/7.10.1 both pin Effect 3.20.0, Prisma 8 is still an RC, Swagger UI's latest 6.1.5 depends on Static `^10.1.0`, and Static 11 uses Glob 14 (`dsr-registry.log`).

Fresh full and production audits each report **two package findings**, Glob and Minimatch, covering the four documented remaining advisory IDs; zero high or critical findings. The baseline 20/11 finding counts are the historical pre-fix results already independently established in spec review; this round did not restore or reinstall the vulnerable baseline. Live Firebase sign-in/push and future GitHub CI were not run; they remain the documented external setup and owner-controlled CI gates. This review authorizes no push or merge.

### Checks run

All CI commands ran in AGENTS.md order after starting PostgreSQL. Every command inherited `DATABASE_URL` selecting **travel_buddy_dsu**, including installation/generation, validation, migration deploy, both test suites, build and the migration diff. No command targeted the drifted `travel_buddy` database. Complete output is in repository-root logs; `dsr-results.log` records native exit codes for the ordered checks after installation and the additional checks.

| Check                                                                                        | Result                                                     | Log                                      |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------- |
| `docker start travel-buddy-postgres`                                                         | Exit 0; container available                                | `dsr-docker.log`                         |
| Manifest restriction and direct resolutions                                                  | Pass; only Effect override; no direct major update         | `dsr-manifest.log`                       |
| Complete lockfile comparison and source gate                                                 | Pass; 98 entries; 565 valid tarballs                       | `dsr-lockfile.log`                       |
| Whole-entry diff and dependency attribution                                                  | Pass; all changes explained                                | `dsr-lockfile-diff.log`, `dsr-paths.log` |
| Dependency range/resolution traversal                                                        | Pass; 792 edges; no mismatches except allowed overrides    | `dsr-dependency-ranges.log`              |
| `npm ci` (including Prisma generation)                                                       | Exit 0; 490 packages installed                             | `dsr-ci.log`                             |
| `npm run format:check`                                                                       | Exit 0                                                     | `dsr-format.log`                         |
| `npm run lint`                                                                               | Exit 0                                                     | `dsr-lint.log`                           |
| `npm run db:validate`                                                                        | Exit 0; valid schema                                       | `dsr-validate.log`                       |
| `npm run db:migrate:deploy`                                                                  | Exit 0; 44 migrations found; none pending                  | `dsr-migrate.log`                        |
| `npm run typecheck`                                                                          | Exit 0                                                     | `dsr-typecheck.log`                      |
| `npm test`                                                                                   | Exit 0; 36 files, 550 tests passed; 119.01 s               | `dsr-unit.log`                           |
| `npm run test:integration`                                                                   | Exit 0; 49 files, 522 tests passed; 492.46 s               | `dsr-integration.log`                    |
| `npm run build`                                                                              | Exit 0; generation and compilation passed                  | `dsr-build.log`                          |
| `npm audit --audit-level=high`                                                               | Exit 0; only 2 moderate findings                           | `dsr-audit-high.log`                     |
| `npm ls effect`                                                                              | Exit 0; only 3.22.6, overridden                            | `dsr-effect.log`                         |
| `npm audit`                                                                                  | Exit 1, expected; exactly the 2 accepted moderate findings | `dsr-audit-full.log`                     |
| `npm audit --omit=dev`                                                                       | Exit 1, expected; exactly the same 2 moderate findings     | `dsr-audit-production.log`               |
| `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` | Exit 0; `-- This is an empty migration.`                   | `dsr-migration-diff.log`                 |
| `git diff --check` after the review edit                                                     | Exit 0                                                     | `dsr-review-diff-check.log`              |
| GitHub advisory metadata check                                                               | Pass; all 16 IDs match their packages                      | `dsr-advisories.log`                     |
| npm registry dependency metadata check                                                       | Pass; override and remaining-risk rationale confirmed      | `dsr-registry.log`                       |
| Source exposure search                                                                       | Pass; supports documented limited exposure                 | `dsr-exposure.log`                       |
| `git diff --check b54b902..f9c6d49`                                                          | Exit 0                                                     | `dsr-diff-check.log`                     |
| `npx prettier --write docs/work/dependency-security-update/review.md`                        | Exit 0                                                     | `dsr-review-format.log`                  |

No test/hook timeout or worker crash occurred, so no failed-file rerun was needed. Integration emitted PostgreSQL concurrent-query deprecation warnings; these are retained in full and did not fail the suite. npm emitted the documented deprecated Glob and node-domexception warnings. PowerShell wraps native stderr (including successful Prisma configuration messages and warnings) as `NativeCommandError` records; the native exit codes above distinguish these from command failures.

Inspection limitations: the first combined instruction/spec/plan/review read was truncated; the plan, relevant review context and remaining spec sections were read separately. Broad dependency-parent output was truncated and followed by targeted reads plus the complete saved inventory and automated range traversal. An initial advisory-fetch script mixed CommonJS `require` with top-level await and failed before fetching; the corrected ES-module script succeeded. One source search named nonexistent `test/startup.test.ts`; rerunning over the actual `test` directory found `test/server-startup.test.ts`. These inspection failures were not counted as passing checks. A PowerShell text rewrite temporarily misdecoded Unicode in older review sections; their exact UTF-8 content was restored from the reviewed commit before final formatting and diff verification.

Only this review file was edited among tracked source/docs files. Required ignored root logs, installed dependencies and generated check artifacts were produced. Package manifests were not edited, and no dependency resolution/fix command, commit, push or PR action was performed.

Builder reply: both suggestions applied in `docs/dependency-security.md`.
C1-1: a "Lockfile inventory (2026-12-21)" table lists all 98 added, removed
or changed paths with scope and versions, generated from the gate output.
C1-2: a note under the table says each row's severity is the package's
highest, with the lower-severity examples you identified. Documentation only;
the package files and code are unchanged, and `npm run format:check` passes.
