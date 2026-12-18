# Vivara security and privacy review (pilot)

This review covers version 0.5.x before the pilot: what is protected, how, what was fixed
during the review, and what is still open. Repeat it before general launch, ideally with an
outside penetration test.

## What we protect

| Asset | Why it matters | Main protection |
| --- | --- | --- |
| Private memories (photos, videos, voice, messages) | The product's promise | Owner/viewer checks on every request; media only through 15-minute signed links; nothing cached on phones |
| Time-locked messages | They must stay secret until their date | Content never leaves the server before the unlock date, for viewers and in exports |
| Gift-code signing keys (`CODE_KEYS`) | Without them anyone could print "genuine" gifts | Server-only; HMAC; never in the database; included in encrypted backups |
| Activation codes | Whoever has one becomes the owner | Stored as hashes; plain codes exist only in the encrypted print file until "printed"; 5 tries, then a lock |
| CIDs | Personal identifiers | Friends see them masked; logs never contain them in full |
| Staff access | Staff can see a lot | Password plus authenticator, roles, lockout, an audit log of every action, a logged reason to open private content |

## Who might attack, and how it's handled

| Threat | Handling |
| --- | --- |
| Counterfeit gifts with made-up codes | Codes carry an HMAC signature, so made-up codes fail the "is it genuine" check. Copied real codes are flagged after unusual scan counts |
| Guessing activation codes | 8 characters from 31 symbols (about 850 billion combinations). 5 wrong tries lock the gift for 60 minutes; after 3 locks the gift is flagged; there are also limits per network address |
| A friend trying to see more than shared | Every API call checks the role. Locked, hidden and still-processing items are filtered on the server. Tests cover this (`api.test.ts`, `media.test.ts`) |
| Someone guessing memory or item numbers | Number alone gives nothing: access is checked against the signed-in account |
| A stolen phone | The owner signs out everywhere (`/auth/sign-out-everywhere`); support can revoke devices. Nothing is stored on the phone except the sign-in |
| Malicious upload files | Type and size checked before upload; first bytes checked; ffmpeg may read only the local file (no network or other protocols); oversized pictures refused before decoding; output length capped; runs as a non-root user in the worker container |
| Network eavesdropping | TLS through nginx with the company's internal certificate authority, which is built into the app |
| Misuse by staff | Least-privilege roles, a personal account per person, an audit log, a reason required to open content, deactivation ends sessions at once |
| Server compromise | Secrets only in `.env` and `secrets/` (root-only); services not exposed except through nginx; metrics need a token |
| Loss of the server | Encrypted daily backups with a weekly restore test; restore steps in `docs/operations.md` |

## Fixed during this review

1. **Push session token in the address:** the push server accepted the token as `?token=` in the
   address, which ends up in proxy access logs. Now only the `Authorization` header is accepted,
   which the app already uses.
2. **ffmpeg reading other sources:** a crafted media file could make ffmpeg follow references to
   other files or addresses. Now it is restricted to the uploaded file
   (`-protocol_whitelist file`).
3. **Decompression bombs:** a small file claiming huge dimensions could exhaust memory. Pictures
   over 100 megapixels are now refused before decoding.
4. **Lying length headers:** a file whose header claims a short length could keep the worker busy
   for hours. Output is now cut at the allowed length (3 or 5 minutes).

## Known limits, accepted for the pilot

- **Rate-limit memory:** limits are kept in memory per API process and never forget old
  addresses. Over weeks with many different addresses, memory use grows. Restarting the API clears
  it. **Fix before general launch** (a change was prepared but held back by a safety check in the
  development workspace; it needs a go-ahead).
- **Removing a friend** stops new access at once, but a media link they already opened stays valid
  for up to 15 minutes.
- **Sharing by CID** tells the owner whether that CID has a Vivara account. This is needed to
  share, and is limited to signed-in owners.
- **Session length:** app sessions last a long time so phones stay signed in, which is normal for
  mobile apps. "Sign out everywhere" and support device revocation cover lost phones. Revisit when
  the real identity source is chosen.
- **The mock identity module** accepts any well-formed CID. **The pilot must not be open to the
  public until the real identity source is connected.** With the mock, anyone could sign in as any
  CID.
- **The mock payment** approves every purchase. Keep store prices at 0, or the store off, until
  real payment is connected.

## Personal data held

| Data | Where | Kept until |
| --- | --- | --- |
| CID, display name, phone (when the identity source provides it) | `account` | Account deletion plus the 30-day notice; then the CID and name are removed |
| Devices (model name, sign-in times) | `device` | Account deletion |
| Memories and media | Database and MinIO | Owner deletes them, or account deletion plus 30 days |
| Notifications (events) | `event` | With the account |
| Reports | `report` | Kept for moderation history; no content copied |
| Staff actions | `audit_log` | Kept (no customer content in it) |
| Backups | Backup disk | 14 days of database dumps; the media mirror follows deletions |
| Logs | Docker logs on the server | Rotate with the host's log settings (keep at most 30 days); no tokens, codes, full CIDs or content |

Photo location data is removed when photos are processed, and all media metadata is removed.

## Before general launch

- Outside penetration test of the app API, push server, admin console and the Android app.
- Connect the real identity source and payment; review session lifetime with the identity owner.
- Fix the rate-limit memory growth; consider shared limits if there are several API instances.
- Legal review of the privacy notice and terms shown in the app (texts still to be written).
- Sign the release Android app with the company key, kept offline; never use the debug build.
