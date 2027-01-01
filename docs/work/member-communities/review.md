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

## Code review, round 2

Verdict: CHANGES REQUESTED

Reviewed `HEAD~1..4201466` and `main...4201466`. Paths are relative to
`src/modules/`. The concurrency findings are from transaction ordering in
the code. I did not reproduce those interleavings against PostgreSQL.

### Critical

None.

### Medium

- C2-1 [blocking] `communities/community-admin.repository.ts:180,212-226` and
  `communities/member-community.repository.ts:40-50`. Reactivation ignores
  the return value of an active-only account lock. Suspend an owner with
  four active and two archived communities. Concurrently restore the two
  distinct names. Neither request locks the user, both count four, and
  both commit. Lifting the suspension leaves six active communities. Lock
  the owner by ID regardless of status for quota serialization. Keep the
  active-account requirement for member writes. Test concurrent restores
  for a suspended owner and require one limit conflict.
- C2-2 [blocking] `account-deletion/account-erasure.ts:229-257` and
  `communities/community-admin.repository.ts:183,223,268,299,329`. Erasure
  deletes follows before clearing ownership. If it deletes the pending
  owner's follow on an archived community while reactivation holds the
  community lock, restoring that follow waits for erasure's uncommitted
  delete. Erasure then waits for the same community. PostgreSQL aborts one
  transaction. A merge can likewise hold the owned community and wait
  for a post or follow held by erasure. Lock owned communities in ID order
  before touching trips, posts or follows during erasure, consistent with
  merge. Test erasure against restore and merge.
- C2-3 [blocking] `communities/member-community.routes.ts:246-253`,
  `data-export/data-export.repository.ts:220-237` and
  `communities/community-content.repository.ts:92-95`. A failed storage
  PUT leaves a normal, attachable photo row. The uploader can retrieve its
  ID from `POST /me/data-export` and submit it as the only content of a
  post. That post succeeds with a broken image and the row no longer
  qualifies for unused-upload cleanup. Reserve the cleanup key first as
  for covers, then create the attachable row and retire the reservation
  atomically after storage succeeds, or require a confirmed upload state
  for attachment and export. Test a failed PUT followed by export and
  photo-only posting.
- C2-4 [blocking] `profiles/profile-activity.presenter.ts:12-14`. For an
  untitled story, two five-digit groups separated by a newline pass the
  raw text check. Collapsing whitespace turns them into a mobile number
  that the same check would hide. Both profile post and comment lists
  publish this new heading. Keep the full-body check and apply publicText
  again to the final collapsed, truncated heading. Test both lists.

### Minor

- C2-5 [suggestion] `communities/member-community.repository.ts:139-156`.
  Letter-only suffixes solve the phone case but can complete an identity
  pattern. With the base slug already taken, "Passport 1234" produces
  `passport-1234-abcdef` for a sample ending. The privacy helper accepts
  the base and rejects the result. Check every final candidate, including
  retries, and use a neutral random slug if flagged.

### Round 1 verification

- C1-1, C1-2, C1-4, C1-5, C1-7 and C1-10 addressed. Verified the source
  community lock, cover authorization recheck, ordered attachment, report
  lock, two-way viewer filters and comment placement recheck. The cover
  setter must remove an unclaimed task before publishing the key.
- C1-3 partially addressed. Name checks and follow restoration are present.
  See C2-1 and C2-2. C1-6 now tracks uploads and replaced covers, with the
  failed-photo issue in C2-3. C1-8 fixes the original phone example, with
  a remaining suffix case in C2-5.
- C1-9 addressed by preserving trip linkage and the existing archived
  destination rule. C1-11 declined by the owner. C1-12 addressed in the
  README and migration.

### Checks

Node 24.24.0 through the supplied Git Bash wrapper, using only the designated
throwaway database. Terminal output only, no log files created under the
single-file write instruction.

- `npm run lint` and `npm run typecheck` passed.
- `npm test` passed 611/611 across 38 files.
- `npm run test:integration -- test/member-communities.integration.ts`
  passed 23/23. The file does not exercise account erasure.
- `git diff --check main...HEAD` passed.
- A read-only Node probe of `containsSensitivePublicText` confirmed both
  transformations in C2-4 and C2-5 returned false before and true after.
- I did not rerun the full integration suite or main. The Builder reported
  565/566 on the branch and 542/543 on main, both with the notifications
  ordering failure. Other CI steps were outside this round's requested checks.

Builder reply: C2-1 fixed: the account is locked whatever its status; only
member writes also need it active. C2-2 fixed: erasure locks the account, then
its communities in id order, before anything else, as reactivate and merge do.
C2-3 fixed: photos use the covers' reservation, and their row is made only after
the file is stored. C2-4 fixed: the finished heading is checked again. C2-5
fixed: every address with an ending is checked too. All have tests in
`member-communities.integration.ts`; the erasure test runs both at once but
cannot force one exact order, and erasure against a merge has no test.

## Code review, round 3

Verdict: CHANGES REQUESTED

Reviewed `4201466..6ea1703`. Paths below are relative to `src/modules/`.

### Critical

None.

### Medium

- C3-1 [blocking] `account-deletion/account-erasure.ts:49-51,238` and
  `communities/community-admin.repository.ts:268-271,329-343`. Merge A
  into B, where A's owner has a published post in A and owns neither B
  nor C. The post moves to B and A retains its owner. During that owner's
  erasure, the new lock covers A. A concurrent B-to-C merge can lock B
  and C and update the post before erasure reaches it. Erasure then waits
  for the post while merge waits for A to redirect its alias. PostgreSQL
  must abort one transaction. Lock source, target and affected aliases in
  a consistent ID order before moving content, rechecking the alias set
  after locking and retrying if it changed. Add a chained-merge regression
  test that coordinates the two transactions.

### Minor

None.

### Round 2 verification and owner decision

C2-1, C2-3, C2-4 and C2-5 are addressed. The owner lock includes suspended
accounts, failed storage writes never create attachable rows, and both
finished headings and suffixed slugs get privacy checks. C2-2 fixes the
restore and direct merge cases. The remaining disagreement is whether
locking owned communities suffices for merges. Merge still locks aliases
after posts, leaving C3-1 for the owner to decide at the round limit.
This finding follows from the lock order. I did not reproduce the deadlock.

### Checks

Used the supplied Git Bash wrapper and only the designated throwaway test
database. Terminal output only under the single-file write restriction.

- `npm run lint` and `npm run typecheck` passed.
- `npm run test` passed 611/611 across 38 files.
- `npm run test:integration -- test/member-communities.integration.ts`
  passed 26/26 with a pg concurrent-query deprecation warning. The erasure
  test races reactivation without forcing the order and does not run a merge.
- `git diff --check HEAD~1 HEAD` passed.
- I did not rerun the full integration suite or other CI steps. The Builder
  reported 568/569 with the notifications ordering failure also seen on main.

Owner decision (2027-01-01): fix C3-1 and have one extra, fourth review.

Builder reply: C3-1 fixed. A merge locks the communities merged into its source
together with the source and target, in id order, before anything in them. No
retry is needed: a merge into the source raises its version, which the merge
compares after locking. Erasure now also locks the communities the account
follows or posted in, so a merge of a community it does not own is covered too.
The new test checks that the chained merge does not hold the post while it waits;
it fails without the fix.

## Code review, round 4

Verdict: APPROVED

Reviewed `6ea1703..6b2d099`. C3-1 is resolved. The B-to-C merge locks
A, B and C in ID order before touching the post. Erasure also locks
communities the user follows or has posted in. A competing merge into B
increments B's version, which is checked after locking and before writes.

### Critical

None.

### Medium

None.

### Minor

- C4-1 [suggestion] `test/member-communities.integration.ts:176,891`.
  If the second merge takes over 500 ms to reach the database, the probe
  can lock the post and release A before the merge starts, so even the old
  implementation can pass. Wait with a bounded timeout until PostgreSQL
  reports the merge blocked by the transaction holding A, then probe the
  post with NOWAIT.

### Checks

Reviewer runs used the supplied Git Bash wrapper and only the designated
throwaway database. Output stayed in the terminal under the single-file
write restriction.

- `npm run typecheck` and `npm run lint` passed.
- `npm run test` passed 611/611 across 38 files.
- `npm run test:integration -- test/member-communities.integration.ts`
  passed 27/27 with a pg concurrent-query deprecation warning.
- `git diff --check HEAD~1 HEAD` passed.
- Inspected Builder logs without rerunning the full suite, build or audit.
  `unit.log` shows 611/611. `integration.log` shows 569/570 with the known
  notifications ordering failure. `build.log` shows Prisma generation and
  no build error. `audit.log` reports five moderate vulnerabilities.
