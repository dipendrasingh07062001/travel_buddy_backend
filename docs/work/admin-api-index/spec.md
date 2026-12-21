# Admin API index

- **Roadmap:** new row "Admin API index (one place to find the admin
  backend)". Owner request on 2026-12-21: the frontend developer could not
  find the admin panel code. The owner chose to keep the code grouped by
  feature and add one index plus a grouped `/docs` section, instead of moving
  files into one folder.
- **PRD sections:** none. Documentation and API-docs grouping; no behaviour
  change.
- **Branch:** `feature/admin-api-index`, from `main` at `4ca401d` (after PR
  #68).

## Problem

The backend has **28 admin endpoints**, all under `/api/v1/admin/...`, but
nothing lists them in one place:

- the code is grouped by feature, in seven route files across six modules
  (`admin-users`, `staff-roles`, `admin-metrics`, `data-requests`,
  `moderation` (two files) and `communities`);
- the README describes them in six separate sections ("Destination
  administration", "Administrator metrics", "Staff moderation", "Feature
  restrictions", "Staff roles", "Account data requests and deletion");
- in `/docs` they are spread over four headings mixed with user routes:
  "Account data" (2), "Community administration" (10), "Moderation" (15, plus
  the user route `GET /me/restrictions`) and "Admin metrics" (1).

A frontend developer building the admin web app cannot see the whole admin
surface, or who may call each endpoint, without reading the code.

## Proposed change

### 1. `docs/admin-api.md`: the admin index

One page for the admin web app developer:

- **Who is staff:** the two roles (`MODERATOR`, `ADMIN`), how an account
  becomes staff (the operator-only `staff:grant` script, which is the only way to make an `ADMIN`; administrators can also grant or remove `MODERATOR` through the staff-role endpoint), and that every admin request checks a fresh
  Firebase token (revoked or disabled accounts get `401`).
- **Shared errors and rules.** Not every endpoint returns every one of these;
  the index lists them once as conventions, with where each applies:
  - authentication: `401 UNAUTHENTICATED` (missing, invalid, revoked or
    disabled token), `403 ACCOUNT_NOT_PROVISIONED`, `403 ACCOUNT_DISABLED`,
    `403 ACCOUNT_SUSPENDED`, `403 ACCOUNT_DELETION_PENDING`, and
    `503 AUTHENTICATION_UNAVAILABLE` when Firebase cannot be reached;
  - roles: `403 STAFF_ONLY` for non-staff, `403 ADMIN_ONLY` for
    administrator routes. Metrics first runs the normal authentication
    checks, then checks the role itself and returns `ACCOUNT_DISABLED` or
    `ADMIN_ONLY`, never `STAFF_ONLY`;
  - `403 STAFF_TARGET_PROTECTED` on guarded actions only (suspend, the direct
    remove-profile-photo action, adding or lifting a restriction, changing a
    staff role; not a photo removed while resolving a report), not on reads: staff cannot act on
    themselves or an administrator, and a moderator cannot act on another
    moderator;
  - report resolution also requires the reviewer who claimed the report,
    unless the caller is an administrator;
  - `409` for state and concurrency conflicts (stale versions, wrong status,
    already claimed), `429` for rate limits, `400` for validation;
  - errors from the application's error handler have the body
    `{ error: { code, message, requestId } }`; the not-found response for an
    unknown URL has no `requestId`.
- **One table per area**, with a row per endpoint: method and path, who can
  call it (moderators and administrators, or administrators only), what it
  does in one line, its own rate limit if it has one, and the source file.
  Areas, in admin-panel order:
  1. Accounts: search, detail, contact lookup (3)
  2. Reports and moderation: report queue, report detail, start review,
     resolve, remove profile photo, suspend, restore, audit trail (8)
  3. Feature restrictions: add, list, lift (3)
  4. Staff roles (1)
  5. Account data requests: list, complete (2)
  6. Destination communities: list, detail, create, update, archive,
     reactivate, merge, cover image upload and removal, audit trail (10)
  7. Metrics (1)
- Each area links to its README section for the full rules, so the details
  are not written twice.
- A short "Building the admin web app" note: base URL, bearer token, the
  `/docs` page and `/docs/json` for generating a client, and that the API
  sends no HTML.

The README gets a short "Admin API" pointer to this page near the top
(where the API docs link is), and `AGENTS.md` "Project facts" one line, so
future agents find it.

### 2. `/docs`: one admin group

All 28 admin endpoints move to tags that start with `Admin`, listed together
after the user-facing tags (D1):

| New tag                | Endpoints |
| ---------------------- | --------- |
| `Admin: Accounts`      | 3         |
| `Admin: Moderation`    | 8         |
| `Admin: Restrictions`  | 3         |
| `Admin: Staff roles`   | 1         |
| `Admin: Data requests` | 2         |
| `Admin: Communities`   | 10        |
| `Admin: Metrics`       | 1         |

- The Swagger registration gets an OpenAPI `tags` list, so `/docs` shows the
  user-facing groups first and the seven admin groups together at the end,
  each with a one-line description that names who may call it.
- `GET /me/restrictions` is a user route and stays under `Moderation`, the
  only route left there. (Renaming that tag is out of scope.)
- Only the `tags` values change in each route schema. Paths, methods, request
  and response schemas, summaries and behaviour are unchanged.
- **Generated clients.** HTTP behaviour does not change, but this is an
  OpenAPI metadata change: client generators that group by tag (for example
  into one API class per tag) will name those classes and imports
  differently. The repository has no client generator, and the admin web app
  does not exist yet, so nothing in use breaks; the Flutter app's admin-free
  routes keep their tags. The index notes this for anyone generating a
  client from `/docs/json`.

### 3. A test that keeps the index honest

`test/api-docs.test.ts` (from PR #69) gains checks against the real
`/docs/json`:

- **Tags:** every operation under `/api/v1/admin/` has exactly one tag, one
  of the seven exact `Admin: ...` names; no other operation uses them; and
  the top-level `tags` list contains the seven in the documented order, after
  the user-facing tags.
- **Index sync:** endpoint rows in `docs/admin-api.md` use the full OpenAPI
  path with `{parameter}` syntax, for example
  ``| `POST` | `/api/v1/admin/users/{userId}/suspend` | ...``. The test
  parses only table rows whose second cell is a backticked `/api/v1/admin/`
  path, rejects duplicate rows, and compares the sorted method-and-path pairs
  with the OpenAPI operations (HTTP method keys only, not other path-item
  keys). Links and examples in prose are not parsed. A missing or extra
  endpoint fails the test.
- **Only tags changed** (a one-off build check, not a permanent test): the
  `/docs/json` from `main` and from this branch are compared after removing
  only each operation's `tags` and the root `tags` field; everything else must
  be deeply equal.

## Data

None. No migration.

## Privacy, safety and abuse

The index describes only what `/docs` already publishes. It names no
accounts, keys or secrets, and adds no new access. It repeats the existing
privacy rules where they matter to a UI developer (for example, contact lookup matches an exact stored email or phone, never returns the contact value, audits each successful match and is limited to 20 requests a minute; account detail never shows contact values).

## Out of scope

- Moving files or changing module structure (owner decision).
- Any change to routes, permissions, rate limits or responses.
- Renaming the user-facing `Moderation` tag.
- The admin web app itself.

## Acceptance criteria

- [ ] `docs/admin-api.md` covers all 28 admin endpoints with method, path,
      role, purpose, own rate limit and source file, plus the staff roles,
      common errors and links to the README sections.
- [ ] Each role and rate limit in the index matches the code (checked by the
      Reviewer against each handler).
- [ ] `/docs` shows the seven `Admin: ...` groups together after the
      user-facing groups; `GET /me/restrictions` stays under `Moderation`.
- [ ] `test/api-docs.test.ts` checks the admin tags and that the index and
      the OpenAPI admin paths match exactly.
- [ ] No other OpenAPI change: `/docs/json` from `main` and this branch are
      deeply equal after removing only operation `tags` and the root `tags`.
- [ ] The index notes that tag-based generated clients will name their API
      classes differently.
- [ ] README and `AGENTS.md` point to the index; roadmap and remaining-work
      docs are updated.
- [ ] All CI checks pass.

## Decisions for the owner

- **D1. How to group in `/docs`.** Recommended: seven `Admin: ...` tags shown
  together at the end, so each area stays a readable size. Alternative: a
  single `Admin` tag with all 28 endpoints in one long list.
- **D2. Where the index lives.** Recommended: `docs/admin-api.md`, linked
  from the README and `AGENTS.md`. Alternative: a new README section (the
  README is already about 1,700 lines).
- **D3. Keep the index in sync with a test.** Recommended: yes, the test fails
  when an admin endpoint is added or removed without updating the index.
  Alternative: no test, and rely on review.
