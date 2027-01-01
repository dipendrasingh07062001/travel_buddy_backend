## Code review, round 1

Verdict: CHANGES REQUESTED

Reviewed `main...7002c8b`. Paths below are relative to `src/modules/communities/` unless otherwise stated. The concurrency findings come from code inspection, not reproduced timing tests.

### Critical

- C1-1 [blocking] `community-content.repository.ts:154-162,275-293`. A source owner can pass the ownership read, then an admin merge can move the post to another owner's community before the delete. The write checks only ID and publication state. This also affects comments through the moved parent. Take a shared lock on the original community before rechecking the post's placement and owner, hold it through removal, and test both operations against a concurrent merge. Preserve independent author deletion rights.

### Medium

- C1-2 [blocking] `member-community.routes.ts:181,208` and `community-admin.repository.ts:375-380`. The owner check ends before multipart input, processing and storage. A posting restriction or suspension during upload leaves the community version unchanged. Erasure also clears ownership without changing the version. The admin setter still publishes the cover. Revalidate the active account, restriction and ownership in the member write transaction under lock, with a consistent account-before-community order. Test a permission change during storage.
- C1-3 [blocking] `community-admin.repository.ts:80,123,174-202` and `member-community.repository.ts:45,237`. Archive a hub, reuse its name or fill its owner's fifth slot, then reactivate it. Staff can now create duplicate active names or a sixth active hub. Owner closure also deletes the owner's follow, so a restored owner cannot post. Apply the same serialized quota and normalized name checks on activation, restore the owner follow, and share the name check with staff create and rename. Normalize existing stored spacing too, since staff names only trim the ends.
- C1-4 [blocking] `community-content.repository.ts:86-98`. Two requests attaching [A, B] and [B, A] can each hold one image row and wait on the other. PostgreSQL aborts one transaction instead of returning INVALID_POST_IMAGES. Lock or update in canonical UUID order while retaining original positions. Test reversed concurrent requests and verify one complete winner and one 400.
- C1-5 [blocking] `community-image.repository.ts:69-76` and `src/modules/safety/safety.repository.ts:181-192,231`. Report eligibility is read separately from insertion. A removal and cleanup can run after eligibility succeeds but before the report commits, leaving a newly accepted open report with no photos. Lock and revalidate the published post in the report creation transaction so removal waits for an accepted report or the stale report fails. Test with cleanup between the initial check and insertion.
- C1-6 [blocking] `member-community.routes.ts:216-225,269-272`. A failed database insert after uploading, a rejected cover change, or a replaced cover can leave an unreferenced public object if the best-effort delete fails. The worker cannot find these keys. Queue superseded keys in the update transaction and persist pending upload keys for retry or reconcile unreferenced storage keys after a grace period. Check references before deletion after ambiguous commit failures.
- C1-7 [blocking] `community.presenter.ts:35-41`, `community.repository.ts:55-85`, `community-post.select.ts:73` and `community-content.repository.ts:200`. A signed-in viewer still receives a blocked owner's ID and name, and blocked accounts contribute to helpful and activity totals even when their posts disappear from the feed. Pass viewer context through list, detail and followed summaries. Apply the existing two-way block predicate to owner presentation and counts, including the mutation response. Test both directions and guest results.
- C1-8 [blocking] `member-community.repository.ts:21-30,130-140`. A name with a slash between two five-digit groups can pass the public-text check and become a recognizable mobile number when slug generation replaces the slash with a hyphen. The slug is public and survives a rename. Check the final generated slug, including retries, and use a safe random fallback if it fails.
- C1-9 [blocking] `community-lock.ts:22-25` and `community-admin.repository.ts:197`. Archiving permanently converts legacy community destinations into typed names without advancing the trip version or recording history. After reactivation the destination ID and slug stay null, and stale edits still pass. Preserve the original linkage and present a name-only fallback while archived, or track and version conversions so reactivation can safely restore unchanged trips. Test the destination fields through archive and restore, including an intervening edit.
- C1-10 [blocking] `community-content.repository.ts:233-241`. A comment can read a published post, then staff can archive the community with its follows intact. The membership lock still succeeds and the API writes a new comment into the archived community. Lock the active community before the membership row, recheck the parent under lock, and test archive versus comment creation.

### Minor

- C1-11 [suggestion] `community.repository.ts:120-142`. Activity sorting loads every matching community, including rules, and counts all of them before slicing one page. A per-owner cap does not bound the global set. Rank IDs and counts in SQL with deterministic tie breakers and load details for the page only.
- C1-12 [suggestion] `README.md:564,581` still says only authors can remove content and only empty communities can be archived. Document the owner and member-created exceptions there. Remove the extra blank line at the end of `prisma/migrations/20270101100000_member_communities/migration.sql:60`.

### Checks

Node 24 through the supplied Git Bash wrapper and throwaway local database only. Reviewer output stayed in the terminal to respect the single-file write limit. Existing builder logs are separate.

- `npm run format:check` failed only on untracked `.local/public-tunnel.json`.
- `npm run lint`, `npm run db:validate`, `npm run db:migrate:deploy` and `npm run typecheck` passed. No migrations were pending, so this did not exercise an upgrade on populated data.
- `npm test` passed 611/611. `npm run test:integration -- test/member-communities.integration.ts` passed 17/17.
- `git diff --check main...HEAD` failed on the migration EOF noted above.
- Skipped `npm ci` because dependency manifests were unchanged. Skipped `npm run build` because it cleans output and regenerates Prisma files. Builder reported a passing build (`build.log`), 611 passing units (`unit.log`) and 559/560 integrations (`integration.log`, notification ordering). I did not rerun main.
- Full `npm run test:integration` failed 559/560 passed. The sole failure was "records events atomically and confines inbox/read actions to the recipient". `npm run test:integration -- test/notifications.integration.ts` also failed 0/1. The builder log points to line 228, which assumes the first item is MESSAGE_RECEIVED. The repository sorts equal timestamps by descending UUID. The builder reported intermittent failures on main. I did not independently establish the cause.
- `npm audit --audit-level=high` exited 0 with five moderate vulnerabilities.

Builder reply: C1-1 fixed: removing as the owner locks the source community
first. C1-2 fixed: account, restriction, ownership and version are checked in
the transaction that sets the cover. C1-3 fixed: reactivate, and staff create
and rename, use the shared name check; reactivate also checks the limit and
restores the owner's follow. C1-4 fixed: photos are attached in one order.
C1-5 fixed: reporting a post locks it. C1-6 fixed: a cover is queued for
clean-up before it is stored and taken off the queue in the transaction that
uses it; the replaced one is queued there; a photo's row is made before its
file. C1-7 fixed for the owner, all three counts and "helpful". C1-8 fixed;
endings are letters only. C1-9 fixed by not touching trips at all: such a trip
is hidden while its destination is archived, the rule from before this item
(`trip-search.integration.ts` tests it), and comes back with it. Current apps
only send typed destinations. C1-10 fixed with the community lock and a second
read. C1-11 declined for now: a suggestion, and there are few communities; the
comment in the code says when to move it to SQL. C1-12 fixed. Each fix that
can be tested has a test in `member-communities.integration.ts`.
