# Project sharing contract

A Studio project belongs to one owner, who shares it with other accounts: a
band working on a song, or a teacher and their students. The rules live in
`web/app/models/project_permissions.rb`. Its tests are
`web/test/models/project_permissions_test.rb`, `track_mix_test.rb`,
`project_share_test.rb` and `project_invitation_test.rb`.

## Roles

Each person a project is shared with has a role (`project_shares.role`).

| | Viewer | Contributor | Editor | Owner |
| --- | --- | --- | --- | --- |
| Open and listen | yes | yes | yes | yes |
| Mute, solo, volume, pan of a track they cannot edit | own mix | own mix | — | — |
| Add, import and record tracks | — | yes | yes | yes |
| Edit, record into, remove and restore a track | — | the tracks they added | every track | every track |
| Reorder tracks | — | — | yes | yes |
| Project name, tempo, metre, separation, export settings, sharing, deletion | — | — | — | yes |

- Shares made before roles existed are viewers.
- Owners, members and track creators are shown by their account name
  ("First Last", required on every account), the email next to it in the
  sharing list.
- A person who can edit a track sets its shared mix: everyone hears the change.

## Invitations

The owner shares by email. An email with an account gets a share at once. An
email with no account gets an invitation (`project_invitations`) with the
same roles, and an email that tells them how to sign in.

- Signing in with that email creates the account, and every invitation sent
  to it becomes a share with its role. The invitation is then deleted.
- Pending invitations are listed with the shares (`pending: true`) and in the
  project payload (`invitations`). Only the owner sees them, changes their
  role or cancels them.
- An invitation does not expire. It goes away when the owner cancels it or
  deletes the project.
- Shares and invitations are limited to 30 per owner per hour, because each
  one sends an email.

## Own mix

When a member changes mute, solo, volume or pan on a track they cannot edit,
the change goes into `track_mixes` for that member and track. Each column
overrides the track's shared value when it is set and keeps the shared value
when it is nil. Nobody else hears the change.

- The project payload gives such a track with the member's values, and the
  shared values in `sharedMix`. Without an own mix there is no `sharedMix`.
- Sending a value as null goes back to the shared value; deleting the mix goes
  back to the whole shared mix.
- An own mix stops applying once the member can edit the track, and it goes
  away when the member leaves the project.
- In Studio, an own mix is saved with the other edits (Save project, or Save
  my mix for a viewer), the track shows a "Your mix" badge, and Back to shared
  mix deletes it at once. Input monitoring on such a track is never saved.

## Visibility of contributions

`projects.contributions_visibility` is set by the owner.

- `everyone` (default): every member sees every track.
- `owner`: the owner and editors see every track. A contributor or viewer
  sees tracks with no author, tracks by the owner or an editor, and their own
  tracks. They never see another contributor's tracks. This is the teacher's
  setting.

Visibility is enforced on the server for the project payload, track audio and
track presets, not only in the interface.

## Tracks of members who leave

- The tracks a member added stay in the project when the member leaves or the
  owner removes their access. They count toward the owner's storage, like
  every track of the project.
- When the member deletes their account, those tracks are handed to the
  project owner (`tracks.creator_id` becomes the owner).
- A contributor's track may play through one of the contributor's presets.

## Not covered

- No live collaboration. Members reopen a project to see what others added.
  When two people save the same track, the last save wins.
- No anonymous access: someone without an account must create one to open a
  shared project.
- No resend of an invitation email.
