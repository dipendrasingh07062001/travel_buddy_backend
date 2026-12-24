# Dependency security review

Last reviewed 2026-12-21. Audit results are a dated snapshot, not a guarantee
that dependencies have no vulnerabilities or that the backend is launch-ready.

## 2026-12-24: mysql2 patch

CI's high-severity audit gate would fail again after a new advisory for
`mysql2` ([GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9)).
The package comes in through the Prisma CLI; this API uses PostgreSQL. The
existing `mysql2` override already allows the patched release, so only the
lockfile changes: `mysql2` 3.24.5 to 3.27.0, `sql-escaper` 1.5.2 to 1.10.5,
and `named-placeholders` is no longer needed. The accepted moderate
`glob`/`minimatch` findings are unchanged.

## 2026-12-21: December advisories, Prisma's `effect` pin

CI's high-severity audit gate failed on `main` and on every pull request
(first seen on PR #68) after new advisories were published; the lockfile had
not changed since PR #67. Before the fix, the full audit reported 20 findings
(3 critical, 3 high, 14 moderate) and the `--omit=dev` audit 11 (2 critical,
3 high, 6 moderate). Several are one advisory reported through each package on
its path.

Three steps, all within existing ranges except the one override:

1. `npm audit fix --package-lock-only`, without `--force`.
2. An `overrides` entry pinning `effect` to 3.22.6. Prisma 7.10.0 and 7.10.1
   (the newest stable 7.x) both pin `effect` 3.20.0 exactly, which has a
   high-severity ReDoS advisory. 3.22.6 is the same major version. Only the
   Prisma CLI loads it, to read `prisma.config.ts`; `prisma validate`,
   `migrate deploy`, `migrate diff` and `generate` all ran with it. Remove the
   override when a stable Prisma release depends on `effect` 3.22.1 or later.
3. `npm update @google-cloud/firestore` (Firebase Admin's optional Firestore,
   `^9.1.0`): 9.1.0 to 9.4.1. Its `@google-cloud/firestore-api` 0.2.0 brought
   `google-gax` 5.0.8, `rimraf` 5.0.10 and `glob` 10.5.0; 0.7.1 removes that
   path.

| Package                        | Before      | After       | Reached through                            | Advisories                                                                                                                                                                                                                                        |
| ------------------------------ | ----------- | ----------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cross-spawn`                  | 7.0.6       | 7.1.2       | ESLint; Prisma CLI (`@prisma/dev`)         | critical: [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh), [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f)            |
| `websocket-driver`             | 0.7.5       | 0.8.3       | Firebase Admin's Realtime Database client  | critical: [GHSA-c4gv-fww2-jp3r](https://github.com/advisories/GHSA-c4gv-fww2-jp3r), [GHSA-v36f-rjg3-3v46](https://github.com/advisories/GHSA-v36f-rjg3-3v46), [GHSA-pgmr-8h6h-x8vv](https://github.com/advisories/GHSA-pgmr-8h6h-x8vv) and others |
| `vite`                         | 8.3.5       | 8.4.4       | Vitest (dev only)                          | critical: [GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)                                                                                                                                                                |
| `effect`                       | 3.20.0      | 3.22.6      | Prisma CLI (`@prisma/config`), by override | high: [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw)                                                                                                                                                                    |
| `fast-xml-parser`              | 5.11.1      | 5.12.1      | Firebase Admin's optional Cloud Storage    | moderate: [GHSA-474x-hrwr-fgx4](https://github.com/advisories/GHSA-474x-hrwr-fgx4), [GHSA-7cfw-w2rf-f3jc](https://github.com/advisories/GHSA-7cfw-w2rf-f3jc)                                                                                      |
| `semver`                       | 7.8.5       | 7.8.6       | Fastify, `jsonwebtoken`, `sharp`           | moderate: [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)                                                                                                                                                                |
| `glob` (top level)             | 13.0.6      | 13.0.7      | `@fastify/swagger-ui` → `@fastify/static`  | moderate: [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) fixed; two remain (below)                                                                                                                                      |
| `rimraf`, nested `glob` 10.5.0 | 5.0.10      | removed     | old Firestore API package → `google-gax` 5 | moderate (`glob`, `minimatch`)                                                                                                                                                                                                                    |
| ESLint, typescript-eslint      | 10.11, 8.71 | 10.17, 8.76 | dev tooling, nested `minimatch` 11.0.20    | moderate (`minimatch`)                                                                                                                                                                                                                            |

Each row's severity is the highest of that package's advisories; some listed
advisories are lower. For example, two of the `cross-spawn` and two of the
`websocket-driver` advisories are high, and `fast-xml-parser`'s
GHSA-474x-hrwr-fgx4 is low.

The Firestore update also moved shared Google packages that Firebase Admin
uses for credentials, because `google-gax` 6.18.1 requires
`google-auth-library` ^11.3.1: `google-auth-library` 11.1.0 to 11.4.1 (inside
Firebase Admin's `^11.1.0`), `gcp-metadata` to 9.3.0, `google-logging-utils`
to 2.4.0 and a nested `gaxios` 8.4.0; `gtoken` was dropped. The test suites
use stand-in token verifiers, so live Firebase sign-in and push still need the
checks in the [external setup checklist](backend-setup-checklist.md).

Lockfile gate, run before installing: `package.json` changed only by the
override; all 98 added, removed or changed lockfile entries were traced to the
three steps; every one of the 565 tarball entries resolves over HTTPS from
`registry.npmjs.org` with an integrity hash. `npm ci` then installed from the
checked lockfile. Dev tooling also moved within range (Vite 8.4.4 with
Rolldown 1.5.1, ESLint 10.17.0, typescript-eslint 8.76.0).

**After the fix:** `npm audit --audit-level=high` (the CI gate) exits 0. The
full and `--omit=dev` audits report 2 moderate findings, accepted:

- `glob` ≤ 14.0.5 ([GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c),
  [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g)) and
  `minimatch` ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249),
  [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4)),
  through `@fastify/swagger-ui` 6.1 → `@fastify/static` 10 → `glob` 13. The
  fix needs `@fastify/static` 11 (`glob` 14), which no `@fastify/swagger-ui`
  release allows yet; `npm audit fix` reports a fix but changes nothing. As
  registered here, `@fastify/static` serves Swagger UI through its default
  wildcard route and never runs its `glob` scan; that scan (a fixed `**/**`
  pattern) only runs with `wildcard: false`. Re-check when
  `@fastify/swagger-ui` moves to `@fastify/static` 11.

Exposure before the fix was limited: the API imports only Firebase Admin's
app, auth and messaging modules, so the Realtime Database, Firestore and Cloud
Storage clients were never called; `cross-spawn` and `effect` run only in
developer tooling; no Vite server is started. `test/api-docs.test.ts` now
checks that `/docs`, its CSS and JavaScript, and `/docs/json` load, so a later
update that breaks the docs page fails the tests.

No application code, API contract or database migration changed. The full
lockfile inventory is below.

### Lockfile inventory (2026-12-21)

All 98 lockfile paths that were added, removed or changed. Scope is the
entry’s dev or optional flag in the resulting lockfile (old one for removed
entries); paths are under `node_modules/`.

| Change  | Scope    | Path                                                              | Before  | After   |
| ------- | -------- | ----------------------------------------------------------------- | ------- | ------- |
| changed | dev      | `@eslint/config-array`                                            | 0.23.5  | 0.23.7  |
| added   | dev      | `@eslint/config-array/node_modules/minimatch`                     | -       | 11.0.20 |
| changed | optional | `@google-cloud/firestore`                                         | 9.1.0   | 9.4.1   |
| changed | optional | `@google-cloud/firestore-api`                                     | 0.2.0   | 0.7.1   |
| removed | optional | `@google-cloud/firestore-api/node_modules/google-auth-library`    | 10.5.0  | -       |
| removed | optional | `@google-cloud/firestore-api/node_modules/google-gax`             | 5.0.8   | -       |
| removed | optional | `@google-cloud/firestore-api/node_modules/proto3-json-serializer` | 3.0.4   | -       |
| removed | optional | `@google-cloud/firestore-api/node_modules/retry-request`          | 8.0.4   | -       |
| removed | optional | `@google-cloud/firestore-api/node_modules/teeny-request`          | 10.1.4  | -       |
| changed | optional | `@grpc/grpc-js`                                                   | 1.14.5  | 1.14.7  |
| removed | optional | `@isaacs/cliui`                                                   | 8.0.2   | -       |
| removed | optional | `@isaacs/cliui/node_modules/ansi-regex`                           | 6.3.0   | -       |
| removed | optional | `@isaacs/cliui/node_modules/ansi-styles`                          | 6.2.3   | -       |
| removed | optional | `@isaacs/cliui/node_modules/emoji-regex`                          | 9.2.2   | -       |
| removed | optional | `@isaacs/cliui/node_modules/string-width`                         | 5.1.2   | -       |
| removed | optional | `@isaacs/cliui/node_modules/strip-ansi`                           | 7.2.0   | -       |
| removed | optional | `@isaacs/cliui/node_modules/wrap-ansi`                            | 8.1.0   | -       |
| added   | dev      | `@isaacs/nonrecursive-glob-match`                                 | -       | 1.1.9   |
| changed | optional | `@nodable/entities`                                               | 3.0.0   | 3.1.0   |
| changed | dev      | `@oxc-project/types`                                              | 0.155.0 | 0.163.0 |
| removed | optional | `@pkgjs/parseargs`                                                | 0.11.0  | -       |
| changed | dev      | `@rolldown/binding-android-arm-eabi`                              | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/binding-android-arm64`                                 | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/binding-darwin-arm64`                                  | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/binding-darwin-x64`                                    | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/binding-freebsd-x64`                                   | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/binding-linux-arm-gnueabihf`                           | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/binding-linux-arm64-gnu`                               | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/binding-linux-arm64-musl`                              | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/binding-linux-ppc64-gnu`                               | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/binding-linux-s390x-gnu`                               | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/binding-linux-x64-gnu`                                 | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/binding-linux-x64-musl`                                | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/binding-openharmony-arm64`                             | 1.2.15  | 1.5.1   |
| added   | dev      | `@rolldown/binding-wasm32-wasi`                                   | -       | 1.5.1   |
| changed | dev      | `@rolldown/binding-win32-arm64-msvc`                              | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/binding-win32-x64-msvc`                                | 1.2.15  | 1.5.1   |
| changed | dev      | `@rolldown/pluginutils`                                           | 1.0.1   | 1.1.2   |
| removed | dev      | `@types/esrecurse`                                                | 4.3.1   | -       |
| changed | dev      | `@typescript-eslint/eslint-plugin`                                | 8.71.0  | 8.76.0  |
| changed | dev      | `@typescript-eslint/eslint-plugin/node_modules/ignore`            | 7.0.10  | 7.0.18  |
| changed | dev      | `@typescript-eslint/parser`                                       | 8.71.0  | 8.76.0  |
| changed | dev      | `@typescript-eslint/project-service`                              | 8.71.0  | 8.76.0  |
| changed | dev      | `@typescript-eslint/scope-manager`                                | 8.71.0  | 8.76.0  |
| changed | dev      | `@typescript-eslint/tsconfig-utils`                               | 8.71.0  | 8.76.0  |
| changed | dev      | `@typescript-eslint/type-utils`                                   | 8.71.0  | 8.76.0  |
| changed | dev      | `@typescript-eslint/types`                                        | 8.71.0  | 8.76.0  |
| changed | dev      | `@typescript-eslint/typescript-estree`                            | 8.71.0  | 8.76.0  |
| added   | dev      | `@typescript-eslint/typescript-estree/node_modules/minimatch`     | -       | 11.0.20 |
| changed | dev      | `@typescript-eslint/utils`                                        | 8.71.0  | 8.76.0  |
| changed | dev      | `@typescript-eslint/visitor-keys`                                 | 8.71.0  | 8.76.0  |
| changed | prod     | `cross-spawn`                                                     | 7.0.6   | 7.1.2   |
| removed | optional | `eastasianwidth`                                                  | 0.2.0   | -       |
| changed | prod     | `effect`                                                          | 3.20.0  | 3.22.6  |
| changed | dev      | `eslint`                                                          | 10.11.0 | 10.17.0 |
| changed | dev      | `eslint-scope`                                                    | 9.1.2   | 9.1.3   |
| added   | dev      | `eslint/node_modules/minimatch`                                   | -       | 11.0.20 |
| removed | dev      | `esrecurse`                                                       | 4.3.0   | -       |
| changed | optional | `fast-xml-builder`                                                | 1.3.1   | 1.3.2   |
| changed | optional | `fast-xml-parser`                                                 | 5.11.1  | 5.12.1  |
| changed | optional | `gaxios`                                                          | 7.3.1   | 7.3.1   |
| changed | prod     | `gcp-metadata`                                                    | 8.1.2   | 9.3.0   |
| added   | prod     | `gcp-metadata/node_modules/gaxios`                                | -       | 8.4.0   |
| changed | prod     | `glob`                                                            | 13.0.6  | 13.0.7  |
| changed | prod     | `google-auth-library`                                             | 11.1.0  | 11.4.1  |
| added   | prod     | `google-auth-library/node_modules/gaxios`                         | -       | 8.4.0   |
| removed | prod     | `google-auth-library/node_modules/gcp-metadata`                   | 9.0.4   | -       |
| removed | prod     | `google-auth-library/node_modules/google-logging-utils`           | 2.0.1   | -       |
| changed | optional | `google-gax`                                                      | 6.4.0   | 6.18.1  |
| removed | optional | `google-gax/node_modules/google-logging-utils`                    | 2.0.1   | -       |
| changed | prod     | `google-logging-utils`                                            | 1.1.3   | 2.4.0   |
| removed | optional | `gtoken`                                                          | 8.0.0   | -       |
| changed | optional | `is-unsafe`                                                       | 2.0.2   | 2.0.3   |
| removed | optional | `jackspeak`                                                       | 3.4.3   | -       |
| added   | dev      | `napi-windows-process-start-time`                                 | -       | 0.1.0   |
| removed | optional | `package-json-from-dist`                                          | 1.0.1   | -       |
| changed | dev      | `postcss`                                                         | 8.5.31  | 8.5.35  |
| changed | optional | `proto3-json-serializer`                                          | 4.0.2   | 4.2.0   |
| changed | optional | `retry-request`                                                   | 9.0.1   | 9.2.0   |
| removed | optional | `rimraf`                                                          | 5.0.10  | -       |
| removed | optional | `rimraf/node_modules/balanced-match`                              | 1.0.2   | -       |
| removed | optional | `rimraf/node_modules/brace-expansion`                             | 2.1.7   | -       |
| removed | optional | `rimraf/node_modules/glob`                                        | 10.5.0  | -       |
| removed | optional | `rimraf/node_modules/lru-cache`                                   | 10.4.3  | -       |
| removed | optional | `rimraf/node_modules/minimatch`                                   | 9.0.9   | -       |
| removed | optional | `rimraf/node_modules/path-scurry`                                 | 1.11.1  | -       |
| changed | dev      | `rolldown`                                                        | 1.2.15  | 1.5.1   |
| changed | prod     | `semver`                                                          | 7.8.5   | 7.8.6   |
| changed | dev      | `source-map-js`                                                   | 1.2.2   | 1.3.0   |
| removed | optional | `string-width-cjs`                                                | 4.2.3   | -       |
| removed | optional | `strip-ansi-cjs`                                                  | 6.0.1   | -       |
| changed | optional | `strnum`                                                          | 2.4.2   | 2.5.1   |
| changed | dev      | `typescript-eslint`                                               | 8.71.0  | 8.76.0  |
| changed | dev      | `vite`                                                            | 8.3.5   | 8.4.4   |
| changed | prod     | `websocket-driver`                                                | 0.7.5   | 0.8.3   |
| changed | prod     | `websocket-extensions`                                            | 0.1.4   | 0.3.0   |
| removed | optional | `wrap-ansi-cjs`                                                   | 7.0.0   | -       |
| changed | optional | `xml-naming`                                                      | 0.3.0   | 0.3.1   |

## 2026-10-26: framework and validation patches

CI's high-severity audit gate began failing on `main` after new advisories were
published; the lockfile itself had not changed. `npm audit fix`, without
`--force`, moved nine lockfile entries to patched versions inside the existing
`package.json` ranges. `package.json` is unchanged, and no package was added or
removed. All new tarballs resolve from `registry.npmjs.org` with integrity hashes.

| Package      | Before        | After         | Reached through                                                                     | Advisories                                                                                                                                                                                                                                                                                                             |
| ------------ | ------------- | ------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `zod`        | 4.6.5         | 4.6.7         | direct dependency                                                                   | high: [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)                                                                                                                                                                                                                                         |
| `fastify`    | 5.12.5        | 5.12.7        | direct dependency                                                                   | low: [GHSA-389g-gv7q-r4x8](https://github.com/advisories/GHSA-389g-gv7q-r4x8)                                                                                                                                                                                                                                          |
| `ip-address` | 10.7.2        | 10.7.5        | `@fastify/rate-limit`                                                               | moderate: [GHSA-rxp7-6hxx-x8q5](https://github.com/advisories/GHSA-rxp7-6hxx-x8q5)                                                                                                                                                                                                                                     |
| `fast-uri`   | 3.1.8 / 4.1.5 | 3.1.9 / 4.2.3 | Ajv in Fastify's schema compiler and serializer, `@fastify/swagger`, Prisma tooling | up to moderate: [GHSA-w74x-v6f9-j3xg](https://github.com/advisories/GHSA-w74x-v6f9-j3xg), [GHSA-xhq7-xmqj-769h](https://github.com/advisories/GHSA-xhq7-xmqj-769h), [GHSA-wjr9-j795-jxcr](https://github.com/advisories/GHSA-wjr9-j795-jxcr), [GHSA-333x-w4r6-6crp](https://github.com/advisories/GHSA-333x-w4r6-6crp) |

`fast-uri` accounts for six of the nine entries: five nested 3.1.x copies and
one 4.x copy.

Before the fix, the full and `--omit=dev` audits each reported four packages
(one low, two moderate, one high); all four were production dependencies. After
the fix, `npm audit --package-lock-only`, the `--omit=dev` audit and the CI gate
all report zero findings. In this codebase Zod validates environment
configuration and Firebase recipient data rather than large user input, but
exposure was not analysed in depth: patching within the existing ranges was the
lower-risk path.

No application code, API contract or database migration changed. Verification
used `npm ci` from the updated lockfile, then the full CI sequence below.

## 2026-10-22: test-tool maintenance

- Vitest and its mocker/spy packages: 5.0.2 to 5.0.5.
- Vite, used by Vitest: 8.3.1 to 8.3.5.
- Firebase Admin's optional Google Cloud Storage dependency: 8.1.0 to 8.4.0,
  within its existing supported `^8.1.0` range. Firebase Admin remains at 14.5.0.
- Application code, authentication rules and database migrations are unchanged.
- The updated lockfile addresses the reported
  [Vite Windows editor vulnerability](https://github.com/advisories/GHSA-587h-7wmj-h5pm)
  and [Vitest mock registration vulnerability](https://github.com/advisories/GHSA-qxg6-89mg-rqv8).

The production Dockerfile removes development dependencies. Vite and Vitest are
test tooling, not the Fastify production server. Keep development/test servers
private regardless of audit status.

## 2026-10-22: Firebase dependency maintenance and audit result

Both `npm audit --package-lock-only --audit-level=high` and the corresponding
`--omit=dev` audit report zero findings at every severity after these updates.
Before the updates, the full lockfile reported five affected packages, including
one high-severity finding. The two production findings were `uuid` and `gaxios`,
both moderate. These were two package findings for the same
[UUID buffer-bounds advisory](https://github.com/advisories/GHSA-w5hq-g745-h8pq),
not two independent vulnerabilities.

The old path was Firebase Admin through Google Cloud Storage 8.1.0, then Gaxios
6.7.1 and UUID 9.0.1. Storage 8.4.0 declares newer Gaxios and Google Auth
dependencies; the updated lockfile resolves Gaxios 7.3.1 and removes UUID 9.0.1
and the superseded Google Auth 9 dependency subtree. This is an upstream-supported
storage update, not a forced Gaxios/UUID override or a Firebase Admin major upgrade.

The advisory concerns the UUID v3/v5/v6 APIs with a caller-supplied output buffer;
its presence alone did not establish that our API was exploitable. A clear audit
also does not replace live Firebase checks: authentication, revocation, push and
account cleanup still need verification with deployment credentials during
external setup. No real provider credentials are used in the isolated test suite.

Do not use `npm audit fix --force` or remove Firebase functionality just to make
an audit count zero. Re-run the audit regularly as advisories change.

## Repeatable verification

Use a disposable PostgreSQL database, not a development or production database,
for integration tests. CI installs from the lockfile with `npm ci`, then checks
formatting, lint, Prisma validation/migrations, types, unit tests, integration
tests, compilation and the high-severity audit gate. That gate remains unchanged.
Audit checks still need network access to the npm registry.

No provider key or new database migration is required for this maintenance step.
Live provider checks remain part of the [external setup checklist](backend-setup-checklist.md).
