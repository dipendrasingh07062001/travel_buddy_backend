# Flutter guide: share a trip with a community

A community is a group of people, not a place. The user types where they are
going, and separately chooses whether to share the trip with one community.
The current app keeps working until these changes are made. This replaces the
auto-link rules in the
[custom destinations guide](../custom-trip-destinations/flutter-integration.md).

## 1. Trip form

Add "Who should see this trip?":

- **Everyone** (default): send no `sharedCommunityId`.
- **Everyone + a community**: let the user search `GET /communities?search=`
  and pick any one. Send its `id`.

```json
POST /api/v1/trips
{
  "destinationName": "Leh",
  "sharedCommunityId": "<Himalayan Bike Riders id>",
  "originCity": "Jaipur",
  "startDate": "2027-06-10",
  "endDate": "2027-06-20",
  "desiredGroupSize": 6
}
```

Always send `destinationName`, also when the user picked a suggestion. Stop
sending `communityId`: it makes that community both the destination and the
shared community, and cannot be combined with the other two fields.

`GET /communities` can now return groups that are not places, so do not use it
as the list of destination suggestions.

## 2. Edit a trip

| Send                          | Result                                 |
| ----------------------------- | -------------------------------------- |
| `"sharedCommunityId": "<id>"` | shared there; destination unchanged    |
| `"sharedCommunityId": null`   | no longer shared; destination the same |
| no `sharedCommunityId`        | sharing unchanged                      |

An older trip whose destination is a community (`destination.id` is not `null`)
is the one exception: changing only `destinationName` also stops the sharing.
When editing, send both fields to keep it.

## 3. Read a trip

Full trip objects have a new field: `sharedCommunity`, with `id`, `slug`,
`name`, `region` and `countryCode`, or `null`. Use it for the "Shared in ..."
label and link. Use `destination.name` for the place. `destination.slug` is
`null` for typed destinations, so choose photos with a fallback.

## 4. Community page

Load the "Community feed" tab from the new endpoint instead of `/posts`:

```json
GET /api/v1/communities/:slug/feed?page=1&pageSize=20
{
  "data": [
    { "type": "TRIP", "publishedAt": "…", "trip": { … }, "post": null },
    { "type": "POST", "publishedAt": "…", "trip": null, "post": { … } }
  ],
  "pagination": { "page": 1, "pageSize": 20, "totalItems": 2, "totalPages": 1 }
}
```

`trip` is the usual public trip and `post` the usual community post. Show a trip
card or a post card by `type`. Send the sign-in token when there is one, so
blocked people are hidden. The largest `page` is 100. The Trips tab is
unchanged.

## 5. Errors

| Code                      | When                                                                 |
| ------------------------- | -------------------------------------------------------------------- |
| `400 INVALID_COMMUNITY`   | the chosen community is unknown or archived                          |
| `400 INVALID_DESTINATION` | no destination, or `communityId` combined with one of the new fields |
| `403 FEATURE_RESTRICTED`  | the account may not post in communities; the trip can be unshared    |

## 6. Test

- [ ] A trip to Leh shared with an unrelated group shows in its Trips and feed.
- [ ] A trip to Manali with "Everyone" shows on Trips but in no community.
- [ ] Share later, move to another community, then stop sharing.
