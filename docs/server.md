# Server (milestones 1 and 3)

## Structure

```
server/src
  index.ts            start-up: migrations, identity module, HTTP server
  app.ts              routes and error handling
  config.ts           environment variables (secrets never live in the database)
  db/                 connection pool, migration runner, SQL migrations
  lib/                gift codes, CID rules, tokens and encryption, time-locks, settings
  modules/identity    replaceable sign-in / CID source (mock for now)
  modules/payment     replaceable payment system (mock for now)
  services/           memory access rules, events, audit log
  routes/             app API (/api/v1) and admin API (/admin/v1)
```

## Gift codes

- 16 characters from a 31-character set without look-alikes (`23456789ABCDEFGHJKMNPQRSTUVWXYZ`).
- `version (1) + random serial (10) + signature (5)`; the signature is the first 5 base-31 digits of
  `HMAC-SHA256(key[version], version + serial)`.
- Keys come from `CODE_KEYS` (`A:secret,B:secret`). The first key signs new codes; all keys verify.
  To rotate, add a new key in front and keep the old ones forever.
- Printed backup form: `A7K3-M9Q2-XVT4-HP8R`. Input is normalised (case, spaces, dashes).
- Activation codes: 8 characters, stored only as HMAC hashes (`ACTIVATION_PEPPER`). Plain codes exist
  only in the encrypted batch export, which is deleted when the batch is marked printed.
- 5 wrong activation codes lock a gift for 60 minutes (settings); 3 lockouts flag the gift for support.

## App API (`/api/v1`)

All endpoints except sign-in and `check` need `Authorization: Bearer <token>`.

| Method and path | Purpose |
| --- | --- |
| `POST /auth/session` | Sign in through the identity module. Mock: `{"credentials": {"cid": "482109375562", "displayName": "Sara"}}` |
| `DELETE /auth/session` · `POST /auth/sign-out-everywhere` | Sign out this device / all devices |
| `GET /me` · `PATCH /me` · `GET /me/qr` · `DELETE /me` | Own account, display name, My QR payload, account deletion (30-day notice) |
| `GET /gifts/:code/check` | Public "check if genuine" |
| `GET /gifts/:code` | What a scan means for me: `not_activated`, `owner`, `viewer`, `no_access`, `cancelled` |
| `POST /gifts/:code/activate` | `{"activationCode": "H4PR-9WDK"}` → becomes owner, memory created |
| `GET /gifts` | Gifts I own |
| `GET /memories/:id` · `PATCH /memories/:id` | View (filtered by role) · title, reveal date |
| `POST /memories/:id/reveal` | Reveal now; time-locked items become sealed |
| `POST /memories/:id/items` · `PATCH /items/:id` · `DELETE /items/:id` | Text items (media in milestone 4) |
| `GET/POST /memories/:id/shares` · `DELETE /memories/:id/shares/:cid` | Viewers by CID |
| `POST /memories/:id/access-requests` · `GET /memories/:id/access-requests` · `PATCH /access-requests/:id` | Ask for access · owner's pending list · approve / decline / block |
| `GET /shared-with-me` | Memories shared with me |
| `GET /events?since=<id>` | Events I missed (shares, reveals, requests, deletion notices) |

Errors: `{"error": {"code": "activation_code_wrong", "message": "...", ...details}}`.

## Admin API (`/admin/v1`)

Used by the admin console. Staff sign in with a password plus an authenticator code (TOTP); the
first sign-in sets the authenticator up. Staff tokens are signed with a different key from app
tokens, so one can never stand in for the other. Every change is written to `audit_log`.

| Method and path | Role | Purpose |
| --- | --- | --- |
| `POST /auth/login` | — | `{username, password, code?}` → `setupRequired` + `setupToken`, `codeRequired`, or a session |
| `POST /auth/totp/setup` · `POST /auth/totp/confirm` | — | Authenticator secret (QR) · confirm with a code → session |
| `GET /auth/me` · `POST /auth/logout` · `POST /auth/password` | any | Own account, sign out, change password |
| `GET /dashboard` | any | Counts for the dashboard |
| `GET /products` · `POST /products` · `PATCH /products/:id` | any · production | Products and themes |
| `GET/POST /batches` · `GET /batches/:id/export.csv` · `POST /batches/:id/printed` · `POST /batches/:id/cancel` | production | Batches and one-time print file |
| `GET /gifts/flagged` · `GET /gifts/:code` | support, production | Possibly copied codes · gift lookup |
| `POST /gifts/:code/reset` · `/replace-activation` · `/clear-lock` | support | Returned gift, lost card, early unlock |
| `GET /accounts/:cid` · `POST /accounts/:cid/sign-out` | support (lookup also moderator) | Account, devices, memories |
| `POST /accounts/:cid/suspend` · `/unsuspend` | support, moderator | With a written reason |
| `POST /memories/:id/open` | support, moderator | Private content, needs a reason; logged |
| `GET /reports` · `POST /reports/:id/resolve` · `POST /items/:id/unhide` | moderator | Hide item, suspend owner, dismiss |
| `GET/POST /premium-items` · `PATCH /premium-items/:id` | content | Store items (files arrive in milestone 4) |
| `GET/POST /staff` · `PATCH /staff/:id` · `POST /staff/:id/reset` | admin | Staff, roles, temporary passwords |
| `GET /audit` | admin | Audit log with search |
| `GET/PATCH /settings` | admin | CID lengths, unlock time zone, limits |

Staff accounts lock for 15 minutes after 5 failed sign-ins; a used authenticator code cannot be
reused. The first admin is created with `npm run staff:create -- --username <name> --roles admin`.

## Rules implemented

- Viewers of an unrevealed memory see only "This memory is being prepared".
- Locked items: viewers get type, sender and date only; the content never leaves the server.
- Unlock dates are calendar dates in the `unlock_time_zone` setting, judged by the server clock.
- A reveal date that has passed is applied on the next access (the worker takes over in milestone 4).
- After reveal, time-locked items are sealed; new locked items added after reveal are sealed at once.
- Anyone who can see a memory can report it (`POST /api/v1/memories/:id/reports`); items hidden by a
  moderator disappear for viewers and show as hidden to the owner; suspended accounts cannot sign in.

## Not yet built

Media uploads and MinIO, push server and background delivery, workers (scheduled reveal, unlock
notifications, final deletion after the notice period), export ZIP, the premium store in the app.
The Docker image build is written but was not run in the development workspace (no access to Docker
Hub there); build it once outside the network.
