# Member-made communities and stories

- **Roadmap:** "Found later" table; requested by the owner on 2027-01-01.
- **PRD sections:** §6.1–§6.3 (communities), §14 FR-15 (staff manage
  communities).
- **Branch:** `feature/member-communities`, from `main` at `c302c88`.

## Problem

Only administrators can create a community. Posts need a title of 5 and a body
of 20 characters and cannot hold photos. The owner wants communities to work
like on X: any member starts one, people join it and post short stories there.

## Proposed behaviour

### Communities

- `POST /communities` (`name`, `description`, optional `region`, `rules`):
  live at once. The creator becomes the owner and joins automatically. Needs a
  complete profile and the accepted policies; an account restricted from
  `COMMUNITY_POSTING` cannot create one.
  - At most 5 active communities per owner: `409 COMMUNITY_LIMIT_REACHED`.
  - A name another active community uses, ignoring case and spacing:
    `409 COMMUNITY_NAME_TAKEN`.
  - The slug comes from the name, with a random ending when it is taken or
    reserved for a page of the website.
- `PATCH /communities/:communityId` and `PUT …/cover-image`: the owner only
  (`403 COMMUNITY_OWNER_REQUIRED`), with `expectedVersion`. Written to the
  existing audit trail.
- `DELETE /communities/:communityId`: the owner closes it while nobody else
  joined, posted or shared a trip there, else `409 COMMUNITY_NOT_EMPTY`.
- Every community gains `rules`, `owner` (`id`, `displayName`, or `null` for
  the ones administrators made) and `version`. `GET /communities/:slug` gains
  `viewer` (`joined`, `isOwner`), `null` for a guest.

### Joining

Following is joining; the endpoints and stored rows stay. Posting and
commenting now need it: `403 COMMUNITY_MEMBERSHIP_REQUIRED`. Reading does not,
nor does editing or removing what one already wrote, nor sharing a trip. The
owner cannot leave: `409 COMMUNITY_OWNER_CANNOT_LEAVE`.

### Stories

- `title` and `type` are optional when posting; without a title it is `""` in
  responses, so older clients keep a string. The body needs 2 characters, or
  none when there are photos.
- `POST /community-images` (one `image` file, 10 MB) stores a photo and
  answers its `id`, `url`, `width` and `height`. `imageIds` (at most 4) on a
  new post attaches one's own unused photos, else `400 INVALID_POST_IMAGES`.
- Posts gain `images`, `commentCount`, `helpfulCount` and `viewerHelpful`.
- `POST` and `DELETE /community-posts/:postId/helpful`: once per member; not
  on one's own post (`409 OWN_POST`).
- `DELETE /community-posts/:postId` and `/community-comments/:commentId` also
  work for the community's owner. The author gets the existing "was removed"
  notification.

### Administrators

A community a member made can be archived while it has content, because
merging spam into another community is no answer. Hubs made by administrators
keep the "must be empty" rule. `memberCreated` is added to the admin response.
Posts of an archived community are hidden already; trips shared with it stay
public without naming it. A trip from an older client that has the community as
its destination is hidden meanwhile, as before. Reactivating brings everything
back, unless the name was taken or the owner already runs 5. Administrators
now need a free name as well.

## Data

One migration that only adds: `communities.owner_id`, `member_created`,
`rules`; `community_posts` keeps its columns; new tables
`community_post_images` and `community_post_helpful`. No backfill.

## Privacy, safety and abuse

- All new text goes through the public-text privacy check.
- Photos are re-encoded, which drops GPS and other metadata.
- A worker deletes photos that were never posted after 24 hours, and photos of
  removed posts. While a report about the post is open they are kept for the
  moderator, whose report detail now includes them.
- Account erasure clears ownership and "helpful" marks; the community stays.
- The data export lists owned communities, photos and "helpful" marks.
- Rate limits: 10 attempts to create a community a day, 60 photos an hour, 60 helpful marks a
  minute; the post and comment limits stay.

## Out of scope

Moderators chosen by the owner, removing a member, pinned posts, passing on
ownership, private communities, editing a post's photos, reporting a whole
community.

## Breaking change

Older clients let people post without following; they now get the error above
with a clear message. The owner chose this on 2027-01-01.

## Acceptance criteria

- [ ] A member with a complete profile creates a community, is its owner and
      has joined; guests, incomplete profiles and restricted accounts cannot.
- [ ] The sixth community, a taken name and unsafe text are refused.
- [ ] Only the owner edits, illustrates or closes a community; a stale
      `expectedVersion` is refused; closing needs it to be otherwise unused.
- [ ] Posting and commenting without joining gives
      `403 COMMUNITY_MEMBERSHIP_REQUIRED`; reading still works.
- [ ] A post with only text, only photos, or both is accepted; someone else's,
      a used or a fifth photo is refused.
- [ ] "Helpful" counts once per member and never on one's own post.
- [ ] The owner can remove any post or comment in their own community only.
- [ ] Unused photos are deleted, but not while a report on the post is open.
- [ ] An administrator can archive a member-made community with content; other
      communities keep the old rule.
- [ ] Erasure and export cover the new data; older clients keep their fields.

## Decisions

- New communities are public right away, only people who joined can post and
  comment, and everything ships as one item: answered by the owner on
  2027-01-01.
- "Helpful" instead of a heart: the product is not a dating app.
- Following is reused for joining, so nobody loses a community they follow.
- Erasing an owner leaves the community without one, because it holds other
  people's posts; administrators can still manage it.
