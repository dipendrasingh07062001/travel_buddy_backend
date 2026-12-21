# Admin API index: plan

Implements the approved `spec.md` (owner approved the spec and D1–D3 on
2026-12-21). Branch `feature/admin-api-index`, from `main` at `4ca401d`.

## Before any change: a baseline

A temporary script (outside `src/`, deleted afterwards) builds the app with
`buildApp({ logger: false, storage: null, policyCatalog: null })`, reads
`/docs/json` and saves it to a temporary file. After the build, the same
script saves the new document, and a comparison removes only each
operation's `tags` and the root `tags`, then deep-compares the rest. They must
be equal. The script output goes to `aai-openapi-compare.log`.

## Files to change

### Route tags (seven files, `tags` values only)

| File                                                | Endpoints                                       | New tag                |
| --------------------------------------------------- | ----------------------------------------------- | ---------------------- |
| `src/modules/admin-users/admin-users.routes.ts`     | 3                                               | `Admin: Accounts`      |
| `src/modules/moderation/moderation.routes.ts`       | 8                                               | `Admin: Moderation`    |
| `src/modules/moderation/restriction.routes.ts`      | 3 (not `GET /me/restrictions`)                  | `Admin: Restrictions`  |
| `src/modules/staff-roles/staff-role.routes.ts`      | 1                                               | `Admin: Staff roles`   |
| `src/modules/data-requests/data-request.routes.ts`  | 2 (admin only; user routes keep `Account data`) | `Admin: Data requests` |
| `src/modules/communities/community-admin.routes.ts` | 10                                              | `Admin: Communities`   |
| `src/modules/admin-metrics/admin-metrics.routes.ts` | 1                                               | `Admin: Metrics`       |

The tag names live in one exported constant, `adminApiTags` in a new
`src/docs/api-tags.ts`, so routes, the Swagger registration and the test use
the same strings:

```ts
export const adminApiTags = {
  accounts: 'Admin: Accounts',
  moderation: 'Admin: Moderation',
  restrictions: 'Admin: Restrictions',
  staffRoles: 'Admin: Staff roles',
  dataRequests: 'Admin: Data requests',
  communities: 'Admin: Communities',
  metrics: 'Admin: Metrics',
} as const;
```

The same file exports `apiTags`, the full ordered list for the OpenAPI root
`tags`: the user-facing tags in their current order of appearance (System,
Authentication, Policies, Profiles, Account data, Trips, Trip alerts,
Communities, Connections, Safety, Moderation, Messaging, Notifications,
Email notifications, Trip Room, Expenses, Realtime), then the seven admin
tags. Each entry has a short `description`; each admin one says who may call
it (for example "Moderators and administrators. Search accounts, open an
account's moderation detail, find the owner of a stored contact."). The
`Admin: Moderation` description names its two administrator-only routes
(restoring a suspended account and the moderation audit trail).
"Community administration" and "Admin metrics" disappear, because no route
uses them any more.

### `src/app.ts`

The `@fastify/swagger` registration gains `tags: apiTags` under `openapi`.
Nothing else changes.

### `docs/admin-api.md` (new)

Sections, as in the spec:

1. What this is, and the link to `/docs` (grouped "Admin: ..." headings) and
   `/docs/json`. Generated clients: tag-based generators name classes by
   these tags.
2. Who is staff: `MODERATOR` and `ADMIN`, `npm run staff:grant` (operator
   only, the only way to make an `ADMIN`), the staff-role endpoint for
   `MODERATOR`, and the fresh token check on every admin request.
3. Shared errors and rules, worded as in the approved spec.
4. Seven tables, one per tag, in the tag order. Every row:
   ``| `METHOD` | `/api/v1/admin/...{param}` | Who | What | Own limit | Source file |``.
   "Who" is "Staff" (moderators and administrators) or "Admin". "Own limit"
   is the route's limit, or "default" (100 a minute). Each table is followed
   by a link to its README section.
5. Building the admin web app: base URL, bearer token, and that the admin
   endpoints return JSON only (the service as a whole also serves the `/docs`
   HTML page and a realtime event stream, which the admin panel does not
   need).

Every role and limit is copied from the handler, not from memory: the build
reads each handler and records the line used.

### Docs pointers

- `README.md`: near "API documentation" at the top, one line linking to
  `docs/admin-api.md`.
- `AGENTS.md` "Project facts": one line, "Admin API index:
  `docs/admin-api.md` (keep it in sync; a test checks it)".
- `docs/roadmap.md`: the row to "Done (PR number added after merge)".
- `docs/backend-remaining-work.md`: an "Already implemented" entry.

## Tests

`test/api-docs.test.ts` keeps its PR #69 checks and adds:

- **Exact names, written out (P1-1):** the test lists the seven admin tag
  names and the full root tag order as literal strings, not only through
  `api-tags.ts`, so a typo or reordering in the shared constant also fails.
- **Tags:** each operation under `/api/v1/admin/` has exactly one tag, and it
  is one of the seven `adminApiTags` values; no operation outside
  `/api/v1/admin/` uses one; the root `tags` names equal `apiTags` names in
  order (so the seven admin tags come last, in order); and every operation's
  tags appear in the root list (no unlisted tag).
- **Index sync:** read `docs/admin-api.md`; take only table rows whose second
  cell is a backticked path starting with `/api/v1/admin/`; read the method
  from the first cell. Fail on a duplicate row. Collect OpenAPI operations
  from `paths`, using only the HTTP method keys (`get`, `put`, `post`,
  `delete`, `patch`, `options`, `head`, `trace`). Compare the sorted
  `METHOD path` lists for equality, with a message naming missing and extra
  endpoints.
- **The `/me/restrictions` route** still has the `Moderation` tag.

To prove the sync test works, the build runs it once with one row removed
from the index and once with an extra made-up row, and confirms both fail,
then restores the file (recorded in "Changes from the plan" if anything
differs).

## Checks

The full CI sequence in AGENTS.md order, logs in `aai-*.log`. The local
`travel_buddy` database already matches `main` (PR #68's migration is on
`main` now), so no separate database is needed. `npm ci` is not needed (no
package changes). Worker crashes or timeouts are reported with one rerun of
the failed file.

## Risks

- **Tag strings drift between routes and the root list.** Avoided by the
  shared constants and the "no unlisted tag" test.
- **Generated clients.** Metadata only; noted in the index; no client exists.
- **README and index disagree.** The index links to README sections instead
  of repeating detailed rules, and the Reviewer checks each row against its
  handler.
- **Future admin routes.** The sync test fails until the new route is tagged
  and listed.

## Changes from the plan

- **User-facing tag descriptions** were checked against each tag's route
  summaries and worded to match (for example "Authentication" sets up the
  local account; "Connections" also lists trip members; "Realtime" is live
  chat and notification events).
- **Negative self-check** covered three broken indexes, not two: a removed
  row, a made-up row and a duplicated row. All three failed the test; the
  index was restored byte for byte (`aai-negative-checks.log`).
- **Fresh token claim** in the index was verified for every admin handler:
  all use a fresh check (`staffIdentity`, `adminIdentity`, or
  `authenticateRequest(..., { fresh: true })`); the only non-fresh call in
  those files is the user route `GET /me/restrictions`.
- **OpenAPI comparison** (`aai-openapi-compare.log`): 105 paths before and
  after, exactly 28 operations changed tag, and the documents are equal once
  operation and root tags are removed.
