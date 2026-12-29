# Share a trip with a community

- **Roadmap:** "Found later" table; requested by the owner on 2026-12-29.
- **PRD sections:** §6.1–§6.3 (communities), §7.1 (destination "may link to a
  community"). See "Difference from the PRD".
- **Branch:** `feature/share-trip-with-community`, from `main` at `09983c7`.

## Problem

- The owner published a Jaipur → Manali trip and could not find it in Manali's
  "Community feed". It was listed under the community's Trips tab, but the feed
  only ever held posts.
- A trip's community is its destination. The API links a typed "Manali" to that
  community without asking, and a trip to Leh cannot be shared with a group
  such as "Himalayan Bike Riders".

The owner's rule: a community is a group of people, not a place, and the user
decides whether and where to share, like choosing the audience of a post on X.

## Proposed behaviour

### Request (`POST /trips`, `PATCH /trips/:tripId`)

- `destinationName`: where the trip goes. It no longer links a community.
- `sharedCommunityId` (new, optional): any one active community. Omitted on
  create, or `null`: not shared. On edit, omitted keeps the current sharing,
  `null` stops it.
- Changing the sharing never changes the destination, and the reverse.
- `communityId` (older clients) still makes one community both the destination
  and the shared community. It cannot be combined with either field above:
  `400 INVALID_DESTINATION`.
- An unknown or archived community: `400 INVALID_COMMUNITY`.

### Response

Every full trip object gains `sharedCommunity` (`id`, `slug`, `name`, `region`,
`countryCode`) or `null`. `destination` keeps its shape.

### Community pages

- `GET /communities/:slug/trips` and the `upcomingTrips` count follow the
  sharing.
- `GET /communities/:slug/feed` (new, public): shared upcoming trips and posts
  together, newest published first. Each item has `type` (`TRIP` or `POST`),
  `publishedAt`, `trip` and `post`, with the unused one `null`. Page 1–100.

### Search

`GET /trips?destination=<slug>` follows the place: trips whose destination is
that community, or whose typed name equals its name. A trip only shared there
does not match.

## Data

One migration relaxes `trips_destination_check` from exactly one of
`community_id` and `destination_name` to at least one. A row with only a
community keeps it as the destination, so nothing is backfilled. When such a
trip's sharing changes, the community's name is kept as `destination_name`.

## Privacy, safety and abuse

- Sharing does not change who may see a trip: published trips stay public.
- An account restricted from `COMMUNITY_POSTING` cannot share a trip with
  `sharedCommunityId`; it can still create and publish trips.
- The feed hides trips and posts of blocked people from a signed-in viewer.
- Following the community is not required, as with posts today.

## Difference from the PRD

PRD §6.1 describes communities as destination hubs. The owner now wants them to
be groups of people. This item separates the two on trips; it does not rename
or re-describe communities, and only administrators can still create them.

## Out of scope

- Sharing one trip with several communities.
- Location search (the Flutter developer's proposal), and alerts by location.
  Saved alerts keep following communities, so an unshared trip alerts nobody.
- Trips in the cross-community list `GET /community-posts`.

## Acceptance criteria

- [ ] A trip to Leh can be shared with an unrelated community and appears in
      its trip list and feed.
- [ ] Without `sharedCommunityId`, a trip appears in no community, even when
      the destination name matches one, and is still found in search.
- [ ] Sharing can be added, moved and removed later; the destination stays.
- [ ] The older `communityId` request and existing trips behave as before.
- [ ] The feed mixes trips and posts in order across pages, without drafts.
- [ ] Restriction, block, unknown and archived cases behave as described.
- [ ] Docs and a Flutter guide are updated; all checks in `AGENTS.md` pass.

## Decisions

- **Any community, not only the matching one:** the owner's answer.
- **Not shared unless chosen:** with a free choice there is no community to
  preselect. X also defaults to "Everyone".
- **New field instead of reusing `communityId`:** the live app sends
  `communityId` to mean the destination, so reusing it would change trips.
