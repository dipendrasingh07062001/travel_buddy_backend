# Optional profile fields and a clear "profile incomplete" message

- **Roadmap:** not a numbered item; reported by the owner in testing on
  2026-12-29.
- **PRD sections:** onboarding and minimum profile (§5.4), publishing (§7.2),
  adults-only eligibility for the initial release.
- **Branch:** `fix/optional-profile-fields`, from `main` at `88f31b4`.

## Problem

A tester filled in display name, city, biography and birth date, then tapped
"Post trip" and got: "Complete your display name, birth date, home city,
biography, and languages before publishing a trip." The profile screen showed
those fields already filled, so the app looked broken. Only **Languages** was
empty.

Checked against the code:

- `requireCompleteProfile` (`src/modules/profiles/profile-completeness.ts`)
  requires all five fields, and always lists all five in the message, whichever
  one is missing.
- The same check guards publishing a trip, requesting a connection and
  contributing to a community.
- `PATCH /api/v1/me/profile` already accepts a profile without birth date,
  biography or languages, so a user is told the save worked and is refused
  later.

## Proposed behaviour

1. **Required: display name and home city only.** Birth date, biography and
   languages become optional, for now (owner's decision, 2026-12-29).
2. **The message names only what is missing**, for example "Complete your home
   city before publishing a trip."
3. The status and code stay `409 PROFILE_INCOMPLETE`, so clients that react to
   the code keep working.
4. `PROFILE_PHOTO_REQUIRED=true` still adds the photo, and the photo is named
   only when it is missing.
5. The rule stays shared by trips, connection requests and community
   contributions (D2).

With this change the account in the report can publish as it is, without an
app update.

## Data

No migration. All three columns are already nullable or default to empty.

## Privacy, safety and abuse

- **The API no longer makes anyone state their age.** Requiring the birth date
  was the only check that a user is 18 or over; the PRD says the first release
  is adults only. A birth date that is entered is still refused under 18
  (`400 AGE_RESTRICTION`), but a user can now leave it empty (D1).
- Other travellers may see no age range, biography or languages. These are
  already nullable or empty in the public profile response.

## Out of scope

- An "I am 18 or older" confirmation (D1).
- Changes to the Flutter app, which is a separate repository. Its developer
  should update the text on Edit Profile that lists five required fields, and
  the `missingConnectionFields` helper, and stop filling an empty name with
  "Unknown User".

## Acceptance criteria

- [ ] A user with only a display name and home city can publish a trip, request
      a connection and post in a community.
- [ ] Missing name only, missing city only, and both missing each return
      `409 PROFILE_INCOMPLETE` with a message naming exactly those fields.
- [ ] With the photo setting on, a missing photo is named; present fields are
      not.
- [ ] A birth date under 18 is still refused.
- [ ] README, `docs/backend-remaining-work.md` and `docs/roadmap.md` describe
      the new rule and record that age is not enforced.
- [ ] All checks in `AGENTS.md` pass, with complete output in root `*.log`
      files.

## Decisions for the owner

All approved as recommended on 2026-12-29. The owner also agreed to skip the
separate spec and plan reviews for this item.

Later the same day the owner replaced the D1 follow-up: no age confirmation will
be added, and the privacy policy will cover it. The owner also asked to push
before the Codex code review.

- **D1. Age.** Recommended: make birth date optional now for testing, and add a
  roadmap entry to restore an age check (birth date or an "I am 18 or older"
  tick) before public launch.
- **D2. Where the relaxed rule applies.** Recommended: all three actions, so a
  user who can publish is not then refused when asking to join a trip.
  Alternative: trips only.
