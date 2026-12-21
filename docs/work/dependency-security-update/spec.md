# Dependency security update (December 2026 advisories)

- **Roadmap:** new row "Dependency security update (December 2026
  advisories)", found while building community cover images (PR #68).
- **PRD sections:** none. Maintenance; the API contract does not change.
- **Branch:** `fix/dependency-security-update`, from `main` at `b54b902`.
- **Precedent:** PR #46 (`docs/dependency-security.md`, 2026-10-26).

## Problem

CI's last step, `npm audit --audit-level=high`, fails on `main` and on every
pull request, including PR #68 (community cover images). `package.json` and
`package-lock.json` have not changed since PR #67; new advisories were
published against packages already in the lockfile.

Audit of `main` (`b54b902`) on 2026-12-21: **20 findings: 3 critical, 3 high,
14 moderate.** The production-only audit (`--omit=dev`): 11 findings (2
critical, 3 high, 6 moderate). Several findings are the same advisory
reported through each package on a dependency path.

| Package                                                    | Locked                      | Severity | How it reaches us                                                                        | Fixed in                |
| ---------------------------------------------------------- | --------------------------- | -------- | ---------------------------------------------------------------------------------------- | ----------------------- |
| `cross-spawn`                                              | 7.0.6                       | critical | ESLint (dev); Prisma CLI through `@prisma/dev` → `foreground-child`                      | 7.1.2                   |
| `websocket-driver`                                         | 0.7.5                       | critical | `firebase-admin` → Realtime Database client → `faye-websocket` (`>=0.5.1`)               | 0.8.3                   |
| `vite`                                                     | 8.3.5                       | critical | Vitest (dev only)                                                                        | 8.3.7+                  |
| `effect` (+ `@prisma/config`, `prisma`)                    | 3.20.0                      | high     | Prisma CLI config loader; Prisma 7.10.0 **and** 7.10.1 pin `effect` 3.20.0 exactly       | 3.22.1+ (latest 3.22.6) |
| `fast-xml-parser`                                          | 5.11.1                      | moderate | `firebase-admin` → Google Cloud Storage                                                  | 5.12.1                  |
| `semver`                                                   | 7.8.5                       | moderate | Fastify, `jsonwebtoken`, `sharp`, typescript-eslint                                      | 7.8.6                   |
| `glob`, `minimatch`, `rimraf`, `google-gax`                | 13.0.6, 10.x, 5.0.10, 5.0.8 | moderate | `@fastify/swagger-ui` → `@fastify/static`; `firebase-admin` → Firestore → `google-gax` 5 | see below               |
| ESLint, typescript-eslint packages, `@eslint/config-array` | 10.11.0, 8.71.0             | moderate | dev tooling, through `minimatch`                                                         | 10.17.0, 8.76.0         |

**Exposure in this codebase** (why this is urgent for CI, but not an active
incident):

- The code imports only `firebase-admin/app`, `/auth` and `/messaging`. The
  Realtime Database client (`websocket-driver`), Firestore (`google-gax`) and
  Cloud Storage (`fast-xml-parser`) are installed with Firebase Admin but
  never called.
- `cross-spawn` advisories are Windows command and argument injection when
  spawning with untrusted input. We spawn nothing from request data; it runs
  only inside ESLint and the Prisma CLI.
- `effect` is a ReDoS in `Schema.TemplateLiteral`, used by Prisma's CLI to
  load `prisma.config.ts`. No request data reaches it.
- `vite` is remote code execution through a network-exposed dev server. We
  only use it inside Vitest; no Vite dev server is started.
- `semver` is a ReDoS in range parsing; ranges come from package metadata,
  not users.

The real problem is that the CI gate is red, so no pull request can pass CI.

## Proposed change

No application code, API, database or migration changes. Three steps, then
the full CI sequence.

1. **`npm audit fix` without `--force`** (lockfile only; `package.json`
   unchanged). A trial on a copy of the lockfile moved these to patched
   versions inside the existing ranges:
   - production: `cross-spawn` 7.0.6 → 7.1.2, `websocket-driver` 0.7.5 →
     0.8.3 (and `websocket-extensions` 0.1.4 → 0.3.0), `fast-xml-parser`
     5.11.1 → 5.12.1 (and `fast-xml-builder`, `strnum`, `@nodable/entities`,
     `xml-naming`), `semver` 7.8.5 → 7.8.6, `glob` 13.0.6 → 13.0.7,
     `is-unsafe` 2.0.2 → 2.0.3;
   - dev: `vite` 8.3.5 → 8.4.4 (with `rolldown` 1.2.15 → 1.5.1 and its
     platform bindings), `eslint` 10.11.0 → 10.17.0, typescript-eslint
     8.71.0 → 8.76.0, `postcss`, `source-map-js`, and nested `minimatch`
     11.0.20 copies.

   This clears 13 of the 20 findings, including all three critical ones.

2. **Pin `effect` to 3.22.6** with an `overrides` entry in `package.json`,
   next to the existing `deepmerge-ts` and `mysql2` overrides (D2). This is a
   minor update within effect 3; Prisma pins 3.20.0 exactly, and no Prisma 7
   release has a fix. A trial showed the high-severity gate then passes
   (exit 0).
3. **Update Firestore within its range** (`npm update @google-cloud/firestore`):
   9.1.0 → 9.4.1, inside Firebase Admin's `^9.1.0`. Firestore 9.1.0 already
   uses `google-gax` 6 directly, but its `@google-cloud/firestore-api` 0.2.0
   brings `google-gax` 5.0.8 → `rimraf` 5.0.10 → `glob` 10.5.0. Firestore
   9.4.1 moves that package to 0.7.1, which removes the nested v5 path. After
   steps 1 and 2, 4 moderate findings remain; this step clears 2 of them
   (D1).

After all three steps, a trial audit showed: **high-severity gate passes;
2 moderate findings remain** (full and production-only), both `glob` and
`minimatch` through `@fastify/swagger-ui` 6.1.x → `@fastify/static` 10
(`glob` 13). Fixing them needs `@fastify/static` 11 (`glob` 14), which no
`@fastify/swagger-ui` release allows yet. As registered here (Swagger UI
sets no `wildcard` option, and `src/app.ts` passes only `routePrefix`),
`@fastify/static` serves the bundled files through its default wildcard
route and does not run its `glob` scan at all. That scan (a fixed `**/**`
pattern over the bundled directory) only runs when `wildcard: false` is set.
Neither path takes patterns from users (D3).

Not done: `npm audit fix --force`, which would downgrade Prisma to 6.12.0;
Prisma 8 (still a release candidate); removing Firebase features or the
`/docs` page.

## Verification

- `npm ci` from the new lockfile, then the full CI sequence in AGENTS.md
  order, with logs. Because Prisma's CLI is what uses `effect`, the Prisma
  steps are the key check: `prisma validate`, `prisma migrate deploy`,
  `prisma generate` (postinstall) and the empty `prisma migrate diff`.
- `npm ls effect` shows 3.22.6, overridden, with no 3.20.0 left.
- `npm audit --audit-level=high` exits 0. The full and `--omit=dev` audits
  report only the 2 known moderate findings.
- All new tarballs resolve from `registry.npmjs.org` with integrity hashes.
- The API docs still work with the updated packages: `/docs` (HTML), a
  bundled asset (`/docs/static/swagger-ui.css` and
  `/docs/static/swagger-ui-bundle.js`) and the OpenAPI JSON (`/docs/json`)
  each return `200` with the right content type, through the real app
  (`buildApp`).

## Docs

- `README.md` "Dependency notes": the `effect` override next to the existing
  `mysql2` and `deepmerge-ts` ones (only the Prisma CLI loads it; remove it
  when a stable Prisma release depends on `effect` 3.22.1 or later).
- `docs/dependency-security.md`: a dated 2026-12-21 section, with the table of
  versions, the override and why, the remaining moderate findings, and when
  to remove the override (when Prisma depends on `effect` ≥ 3.22.1).
- `docs/roadmap.md`: the new row.
- `docs/backend-remaining-work.md`: "Already implemented".

## Privacy, safety and abuse

No data, API or behaviour change. The override is a supply-chain decision:
`effect` 3.22.6 is from the same publisher and major version, installed from
the npm registry with an integrity hash.

## Out of scope

- Prisma 8, Firebase Admin or Fastify major updates.
- Removing or replacing Swagger UI.
- The Windows test worker crash (exit code `3221226505`); a separate item.

## Acceptance criteria

- [ ] `package.json` changes only by the `effect` override.
- [ ] The lockfile changes are limited to the packages listed above and their
      required dependencies; no `--force`.
- [ ] `npm ls effect` shows only 3.22.6.
- [ ] `npm audit --audit-level=high` exits 0; full and `--omit=dev` audits
      show only the 2 documented moderate findings.
- [ ] `npm ci` and every CI check pass, with logs, and the Prisma migration
      diff is empty.
- [ ] `/docs`, its CSS and JavaScript assets and `/docs/json` return `200`.
- [ ] README "Dependency notes" documents the `effect` override and when to
      remove it.
- [ ] `docs/dependency-security.md`, the roadmap and the remaining-work list
      are updated.
- [ ] GitHub CI is green on this PR.

## Decisions for the owner

- **D1. Scope.** Recommended: fix everything that can be fixed in range (steps
  1 and 3), not only what the high-severity gate needs. Alternative: only
  step 1 and the override, leaving 4 moderate findings.
- **D2. The `effect` fix.** Recommended: the override to 3.22.6, removed once
  Prisma ships a fixed dependency. Alternatives: wait for Prisma (CI stays
  red); Prisma 8 release candidate (not stable); Prisma 6.12 downgrade (major
  rollback).
- **D3. The 2 remaining moderate findings.** Recommended: accept and document
  them, and re-check when `@fastify/swagger-ui` allows `@fastify/static` 11.
  Alternative: override `glob` to 14 for `@fastify/static` 10 (an untested
  major change under a package that does not declare it).
- **D4. Order with PR #68.** Recommended: merge this first, then update the
  cover-images branch from `main` so its CI runs green before you merge it.
