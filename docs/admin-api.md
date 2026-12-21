# Admin API index

Every admin endpoint of the Travel Buddy backend, in one place, for whoever
builds the admin web app. The admin panel itself is a separate web app; this
backend only provides its API.

- All admin endpoints are under `/api/v1/admin/...`. The API runs at
  `http://localhost:3000` locally.
- `/docs` shows them together under the seven **"Admin: ..."** headings at the
  end of the page. `/docs/json` is the OpenAPI document. Client generators
  that group by tag (for example one API class per tag) name their classes
  after these headings.
- The code stays grouped by feature (the owner's choice), so the "Source"
  column says where each route lives. `test/api-docs.test.ts` fails if this
  page and the API stop listing the same admin endpoints.

## Who is staff

There are two staff roles, stored on the account:

- **`MODERATOR`**: works the report queue, suspends accounts, removes profile
  photos and restricts features.
- **`ADMIN`**: everything a moderator can do, plus restoring accounts, the
  moderation audit trail, staff roles, data requests, destination communities
  and metrics.

An account becomes staff in one of two ways:

- `npm run staff:grant -- <user-uuid> <MODERATOR|ADMIN>`, run by a database
  operator. This is the only way to make an `ADMIN`
  ([README: Staff roles](../README.md#staff-roles)).
- An administrator grants or removes `MODERATOR` with
  `POST /api/v1/admin/users/{userId}/staff-role`.

Every admin request sends `Authorization: Bearer <Firebase ID token>`. The
backend checks the token freshly with Firebase on each admin request, and
reads the role from the database, so a revoked token or a removed role takes
effect on the next request.

## Shared errors and rules

Not every endpoint returns every one of these; they are listed once here.

- **Sign-in:** `401 UNAUTHENTICATED` (missing, invalid, revoked or disabled
  token), `403 ACCOUNT_NOT_PROVISIONED`, `403 ACCOUNT_DISABLED`,
  `403 ACCOUNT_SUSPENDED`, `403 ACCOUNT_DELETION_PENDING`, and
  `503 AUTHENTICATION_UNAVAILABLE` when Firebase cannot be reached.
- **Roles:** `403 STAFF_ONLY` for an account that is not staff, and
  `403 ADMIN_ONLY` for a moderator on an administrator-only endpoint. Metrics
  runs the normal sign-in checks, then checks the role itself and returns
  `ACCOUNT_DISABLED` or `ADMIN_ONLY`, never `STAFF_ONLY`.
- **Protected staff:** `403 STAFF_TARGET_PROTECTED` on these actions only:
  suspend, the direct remove-profile-photo action, adding or lifting a
  restriction, and changing a staff role. Staff cannot take them on their own
  account or on an administrator, and a moderator cannot take them on another
  moderator. Reads are not affected, and neither is a photo removed while
  resolving a report.
- **Reports:** only the reviewer who claimed a report can resolve it, unless
  the caller is an administrator.
- **Other codes:** `400` for validation (including reasons that are too short
  once trimmed), `404` for unknown records, `409` for state and concurrency
  conflicts (a stale `expectedVersion`, a wrong status, a report already
  claimed), and `429` when a rate limit is reached.
- **Error body:** errors from the application's error handler are
  `{ "error": { "code", "message", "requestId" } }`. The not-found response
  for an unknown URL has no `requestId`.
- **Rate limits:** every route allows 100 requests a minute per account by
  default ("default" below); some set their own limit.

In the tables, **Staff** means moderators and administrators, and **Admin**
means administrators only.

## Admin: Accounts

| Method | Path                           | Who   | What                                                              | Own limit | Source                                          |
| ------ | ------------------------------ | ----- | ----------------------------------------------------------------- | --------- | ----------------------------------------------- |
| `GET`  | `/api/v1/admin/users`          | Staff | Search accounts by ID or display name                             | 60/min    | `src/modules/admin-users/admin-users.routes.ts` |
| `GET`  | `/api/v1/admin/users/{userId}` | Staff | One account's moderation detail (open data requests: admins only) | 60/min    | `src/modules/admin-users/admin-users.routes.ts` |
| `POST` | `/api/v1/admin/users/lookup`   | Staff | Find the account that owns a stored email or phone                | 20/min    | `src/modules/admin-users/admin-users.routes.ts` |

Contact lookup matches an exact stored email or phone, never returns the
contact value, and audits each successful match. Account detail never shows
contact values. Rules:
[README: Finding accounts](../README.md#finding-accounts) and
[Account detail](../README.md#account-detail).

## Admin: Moderation

| Method | Path                                                | Who   | What                                            | Own limit | Source                                        |
| ------ | --------------------------------------------------- | ----- | ----------------------------------------------- | --------- | --------------------------------------------- |
| `GET`  | `/api/v1/admin/reports`                             | Staff | The report queue, filtered by status or account | default   | `src/modules/moderation/moderation.routes.ts` |
| `GET`  | `/api/v1/admin/reports/{reportId}`                  | Staff | One report and its target                       | default   | `src/modules/moderation/moderation.routes.ts` |
| `POST` | `/api/v1/admin/reports/{reportId}/start-review`     | Staff | Claim a submitted report for review             | default   | `src/modules/moderation/moderation.routes.ts` |
| `POST` | `/api/v1/admin/reports/{reportId}/resolve`          | Staff | Resolve a report with an audited decision       | default   | `src/modules/moderation/moderation.routes.ts` |
| `POST` | `/api/v1/admin/users/{userId}/remove-profile-photo` | Staff | Remove an inappropriate profile photo           | default   | `src/modules/moderation/moderation.routes.ts` |
| `POST` | `/api/v1/admin/users/{userId}/suspend`              | Staff | Suspend an active account                       | default   | `src/modules/moderation/moderation.routes.ts` |
| `POST` | `/api/v1/admin/users/{userId}/restore`              | Admin | Restore a suspended account                     | default   | `src/modules/moderation/moderation.routes.ts` |
| `GET`  | `/api/v1/admin/moderation-actions`                  | Admin | The moderation audit trail, filtered by target  | default   | `src/modules/moderation/moderation.routes.ts` |

Rules: [README: Staff moderation](../README.md#staff-moderation),
[Moderation notices](../README.md#moderation-notices) and
[Profile photo moderation](../README.md#profile-photo-moderation).

## Admin: Restrictions

| Method | Path                                              | Who   | What                                       | Own limit | Source                                         |
| ------ | ------------------------------------------------- | ----- | ------------------------------------------ | --------- | ---------------------------------------------- |
| `POST` | `/api/v1/admin/users/{userId}/restrictions`       | Staff | Restrict one feature for an account        | default   | `src/modules/moderation/restriction.routes.ts` |
| `GET`  | `/api/v1/admin/users/{userId}/restrictions`       | Staff | An account's current and past restrictions | default   | `src/modules/moderation/restriction.routes.ts` |
| `POST` | `/api/v1/admin/restrictions/{restrictionId}/lift` | Staff | Lift an active restriction early           | default   | `src/modules/moderation/restriction.routes.ts` |

Users see their own active restrictions with `GET /api/v1/me/restrictions`
(not an admin route). Rules:
[README: Feature restrictions](../README.md#feature-restrictions).

## Admin: Staff roles

| Method | Path                                      | Who   | What                               | Own limit | Source                                         |
| ------ | ----------------------------------------- | ----- | ---------------------------------- | --------- | ---------------------------------------------- |
| `POST` | `/api/v1/admin/users/{userId}/staff-role` | Admin | Grant or remove the moderator role | 10/min    | `src/modules/staff-roles/staff-role.routes.ts` |

Rules: [README: Staff roles](../README.md#staff-roles).

## Admin: Data requests

| Method | Path                                               | Who   | What                               | Own limit | Source                                             |
| ------ | -------------------------------------------------- | ----- | ---------------------------------- | --------- | -------------------------------------------------- |
| `GET`  | `/api/v1/admin/data-requests`                      | Admin | List account data requests         | default   | `src/modules/data-requests/data-request.routes.ts` |
| `POST` | `/api/v1/admin/data-requests/{requestId}/complete` | Admin | Mark an `ACCESS` request completed | 20/min    | `src/modules/data-requests/data-request.routes.ts` |

Rules:
[README: Account data requests and deletion](../README.md#account-data-requests-and-deletion).

## Admin: Communities

| Method   | Path                                                  | Who   | What                                          | Own limit | Source                                              |
| -------- | ----------------------------------------------------- | ----- | --------------------------------------------- | --------- | --------------------------------------------------- |
| `GET`    | `/api/v1/admin/communities`                           | Admin | List active and archived communities          | default   | `src/modules/communities/community-admin.routes.ts` |
| `POST`   | `/api/v1/admin/communities`                           | Admin | Create a community                            | default   | `src/modules/communities/community-admin.routes.ts` |
| `GET`    | `/api/v1/admin/communities/{communityId}`             | Admin | One community with its counts                 | default   | `src/modules/communities/community-admin.routes.ts` |
| `PATCH`  | `/api/v1/admin/communities/{communityId}`             | Admin | Edit name, region, country or description     | default   | `src/modules/communities/community-admin.routes.ts` |
| `POST`   | `/api/v1/admin/communities/{communityId}/archive`     | Admin | Archive an empty community                    | default   | `src/modules/communities/community-admin.routes.ts` |
| `POST`   | `/api/v1/admin/communities/{communityId}/reactivate`  | Admin | Reactivate an archived community              | default   | `src/modules/communities/community-admin.routes.ts` |
| `POST`   | `/api/v1/admin/communities/{communityId}/merge`       | Admin | Merge a duplicate into an active community    | default   | `src/modules/communities/community-admin.routes.ts` |
| `PUT`    | `/api/v1/admin/communities/{communityId}/cover-image` | Admin | Upload or replace the cover image (multipart) | 20/hour   | `src/modules/communities/community-admin.routes.ts` |
| `DELETE` | `/api/v1/admin/communities/{communityId}/cover-image` | Admin | Remove the cover image                        | default   | `src/modules/communities/community-admin.routes.ts` |
| `GET`    | `/api/v1/admin/community-actions`                     | Admin | The community administration audit trail      | default   | `src/modules/communities/community-admin.routes.ts` |

Changes to an existing community (update, archive, reactivate, merge and both
cover-image routes) send its latest `expectedVersion` and a `reason`; merge
also sends the target's `expectedTargetVersion`. Creating a community sends
neither: the backend records its own audit reason. Rules:
[README: Destination administration](../README.md#destination-administration).

## Admin: Metrics

| Method | Path                             | Who   | What                         | Own limit | Source                                              |
| ------ | -------------------------------- | ----- | ---------------------------- | --------- | --------------------------------------------------- |
| `GET`  | `/api/v1/admin/metrics/overview` | Admin | Aggregate operational counts | 30/min    | `src/modules/admin-metrics/admin-metrics.routes.ts` |

Rules: [README: Administrator metrics](../README.md#administrator-metrics) and
[admin metrics](admin-metrics.md).

## Building the admin web app

- Base URL: the API's address plus `/api/v1` (locally
  `http://localhost:3000/api/v1`).
- Sign in with Firebase in the web app and send the ID token as a bearer
  token. Allow the web app's origin with `CORS_ORIGINS` on the backend.
- **Known limitation (roadmap item 35, open):** the backend's CORS setup
  currently allows only `GET`, `HEAD` and `POST` from other origins. A web app
  served from a different origin can call the `GET` and `POST` admin routes,
  but the browser blocks `PATCH` (edit a community), `PUT` (upload a cover)
  and `DELETE` (remove a cover) until item 35 allows those methods. Serving
  the admin app from the API's own origin, or through a same-origin proxy,
  avoids it.
- The admin endpoints return JSON only. The service also serves the `/docs`
  page and a realtime event stream, which the admin panel does not need.
- Use `/docs/json` to generate a typed client, or call the endpoints
  directly. Read the "Who" column to decide which screens a moderator sees.
