# Dependency security update: plan

Implements the approved `spec.md` (owner approved the spec and D1–D4 on
2026-12-21). Branch `fix/dependency-security-update`, from `main` at
`b54b902`.

## Steps

All commands run in the repository. Copies of `package.json` and
`package-lock.json` are kept in a temporary directory first, so every step can
be compared and undone.

1. `npm audit fix --package-lock-only --ignore-scripts` (no `--force`).
   `package.json` must be unchanged afterwards.
2. Add `"effect": "3.22.6"` to `overrides` in `package.json` (an exact
   version, as for the other overrides' intent: pin the CLI's transitive
   package), then `npm install --package-lock-only --ignore-scripts`.
3. `npm update @google-cloud/firestore --package-lock-only --ignore-scripts`.
4. **Lockfile gate (P1-1), before anything is installed.** A Node script
   compares the saved and new `package.json` and `package-lock.json`:
   - `package.json`: the only difference is the `effect` override;
   - every lockfile path that was added, removed or changed, comparing the
     whole entry (version, `resolved`, `integrity`, dependencies, `dev`,
     `optional` and other flags), listed with old and new versions and
     whether it is dev-only. Each one must be explained by the three steps
     above (the packages in the spec and their required dependencies);
   - every entry with a tarball in the **resulting** lockfile, not only new
     ones: `resolved` parses as an `https:` URL whose host is exactly
     `registry.npmjs.org`, and `integrity` is not empty. The root entry
     (`""`, no tarball) is the only allowed exception; any `file:`, `git`,
     `link` or other source fails the gate.

   An unexplained change or a failed check stops the build and is reported;
   nothing is installed. The list goes into `docs/dependency-security.md`.

5. `npm ci`, which installs exactly the checked lockfile (verifying each
   tarball against its integrity hash) and runs `postinstall`
   (`prisma generate`) with the overridden `effect`.

`--package-lock-only` resolves without touching `node_modules`; `npm ci` then
installs one consistent tree, as CI does.

## Checks of the result

- `npm ls effect`: only 3.22.6, marked overridden.
- `npm audit --audit-level=high` exits 0. `npm audit` and
  `npm audit --omit=dev` report only the 2 moderate `glob`/`minimatch`
  findings; their output is saved to logs.
- The full CI sequence in AGENTS.md order, with complete output in
  `dsu-*.log` files in the repository root, including the empty migration
  diff. The Prisma steps (`db:validate`, `db:migrate:deploy`, `postinstall`
  generate, migration diff) are the key evidence for the override.
- `/docs`: a new unit test, `test/api-docs.test.ts` (P1-2). It builds the real
  app with `buildApp({ logger: false, storage: null, policyCatalog: null })`
  so it does not depend on optional local settings, keeps the real Swagger
  and static registrations, and needs no database stand-ins because these
  routes read no data. `beforeAll` awaits `app.ready()` and `afterAll` awaits
  `app.close()`, as in `test/communities.test.ts`. Unauthenticated
  `app.inject` requests check that `/docs`, `/docs/static/swagger-ui.css`,
  `/docs/static/swagger-ui-bundle.js` and `/docs/json` return `200`, with
  content types matched by prefix (`text/html`, `text/css`, a JavaScript
  type, `application/json`) so parameters such as `charset` are allowed. It
  stays in the suite, so a later dependency update that breaks the docs page
  fails the tests. (Checked: no existing test requests `/docs`.)
- Worker crashes or timeouts are reported as they happen, with a single
  rerun of the failed file, as AGENTS.md says.

## Docs

- `README.md` "Dependency notes": add `effect` to the override note: only the
  Prisma CLI loads it (config loading); remove it when a stable Prisma release
  depends on `effect` 3.22.1 or later.
- `docs/dependency-security.md`: "Last reviewed 2026-12-21" and a new dated
  section, in the format of the 2026-10-26 one: why (new advisories, CI red on
  `main` with no lockfile change), the before/after table, the override and
  its removal condition, the 2 accepted moderate findings and why they are
  not reachable as registered, the before/after audit counts, and that no
  application code, API or migration changed.
- `docs/roadmap.md`: this row to "Done (PR number added after merge)".
- `docs/backend-remaining-work.md`: "Already implemented" entry.

## Commit

One commit, `fix(deps): patch December 2026 dependency advisories`, with
`package.json`, `package-lock.json`, the new test, the docs and the work files.

## Risks

- **The override and Prisma.** Prisma pins `effect` 3.20.0; 3.22.6 is the
  same major version. Codex's spec-round trial ran validate, migrate deploy,
  migrate diff and generate successfully; the build repeats them through the
  real scripts and the full suites.
- **Dev tooling updates** (ESLint 10.17, typescript-eslint 8.76, Vite 8.4)
  may add lint rules or change test behaviour. Lint and both suites will
  show it; any lint or test change needed is reported, not silenced.
- **PR #68** also changes `docs/roadmap.md` and `docs/backend-remaining-work.md`.
  The new roadmap row sits next to the PR #46 row, away from PR #68's lines.
  Two separate CI gates (P1-3): this PR's GitHub CI must be green before the
  owner merges it. Then PR #68's branch is updated from the new `main` (any
  conflict resolved there), its full checks are run locally, it is pushed with
  the owner's OK, and its own GitHub CI must be green before the owner merges
  it. Resolving a docs conflict alone does not show that cover images work
  with the new dependency tree. Pushes and merges stay with the owner.
- **Rollback:** reverting the single commit restores the old lockfile.

## Changes from the plan

- **Shared Google packages moved with Firestore.** The lockfile gate traced
  them: Firestore 9.4.1 uses `google-gax` 6.18.1, which requires
  `google-auth-library` ^11.3.1. npm resolved 11.4.1 (inside Firebase Admin's
  `^11.1.0`), with `gcp-metadata` 9.3.0, `google-logging-utils` 2.4.0, a nested
  `gaxios` 8.4.0, and `gtoken` dropped. All are required by the approved step
  3, recorded in `docs/dependency-security.md`; live Firebase checks stay in the
  external setup checklist because the tests use stand-in verifiers.
- **Fresh check database.** The local `travel_buddy` database still has PR
  #68's cover-image migration, which this branch does not have, so the
  migration diff there would not be empty for a reason unrelated to this item.
  All checks ran against a new `travel_buddy_dsu` database in the same
  container (`DATABASE_URL` set for the run), like CI's fresh database.
- **Docs test** also checks that `/docs/json` is the Travel Buddy OpenAPI
  document with at least one path.
- **`npm audit fix` message.** After the fix, npm still prints "fix available
  via `npm audit fix`" for the 2 moderate findings; a dry run changes nothing.
  This is documented with the accepted findings.
