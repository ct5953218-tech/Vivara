# Server (milestones 1, 3 and 4)

Three processes from one image: the API (`dist/index.js`), the worker (`dist/worker/index.js`)
and the push server (`dist/push.js`). Run as many of each as needed; they share only PostgreSQL
and media storage.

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
  worker/             job queue, ffmpeg processing, export ZIP, scheduled tasks
  push.ts             WebSocket push server fed by PostgreSQL LISTEN/NOTIFY
  lib/storage.ts      media storage: local folder (development) or MinIO/S3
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
| `POST /memories/:id/items` · `PATCH /items/:id` · `DELETE /items/:id` | Text items; edit or delete any item |
| `POST /memories/:id/uploads` | Start a photo/video/voice upload `{type, mimeType, sizeBytes, unlockOn?, text?}` → `{id, chunkBytes, chunkCount}`; limits checked first |
| `PUT /uploads/:id/chunks/:n` · `GET /uploads/:id` | Send a 4 MB chunk (raw bytes) · which chunks arrived, to resume |
| `POST /uploads/:id/complete` · `DELETE /uploads/:id` | Create the item (state `processing`) · cancel |
| `GET /items/:id/media` | 15-minute links for the file and thumbnail, checked against viewing rules |
| `GET /media/:token` | The file itself (no session; Range supported for video seeking) |
| `POST /memories/:id/export` · `GET /exports/:id` | Build a ZIP of unlocked items (owner; viewers during a deletion notice) · status and download link, kept 7 days |
| `GET /store/items` · `POST /store/purchases` · `GET /me/purchases` · `GET /store/items/:id/asset` | Premium store (mock payment), purchase history, file of an owned item |
| `GET /app/version?current=0.3.1` | Latest and minimum app version (no sign-in), set in the admin console |
| `GET/POST /memories/:id/shares` · `DELETE /memories/:id/shares/:cid` | Viewers by CID |
| `POST /memories/:id/access-requests` · `GET /memories/:id/access-requests` · `PATCH /access-requests/:id` | Ask for access · owner's pending list · approve / decline / block |
| `GET /shared-with-me` | Memories shared with me |
| `GET /events?since=<id>` | Events I missed (shares, reveals, unlocks, requests, media ready/failed, exports, deletion notices) |

Push: the app's background service opens `ws://<server>:3001/push` with `Authorization: Bearer <token>`
(or `?token=`). It receives `{"type":"events","events":[...]}` the moment an event is stored, and the
backlog on connecting. Server pings every 60 s; the app may send `{"type":"ping"}`.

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

## Monitoring endpoints

| Process | Endpoints |
| --- | --- |
| API (3000) | `/health` (alive), `/health/ready` (database and storage), `/metrics` |
| Worker (3002) | `/health` (loop ran in the last 10 minutes), `/metrics` |
| Push (3001) | `/health`, `/metrics` |

With `METRICS_TOKEN` set, `/metrics` needs `Authorization: Bearer <token>`. nginx doesn't expose
these endpoints, except `/health`, which shows the API's readiness.

## Rules implemented

- Viewers of an unrevealed memory see only "This memory is being prepared".
- Locked items: viewers get type, sender and date only; the content never leaves the server.
- Unlock dates are calendar dates in the `unlock_time_zone` setting, judged by the server clock.
- Reveal dates are applied by the worker every minute (and on the next access, whichever is first).
- When a time-locked item opens, owner and viewers get one `item_unlocked` event.
- Media: the server checks type and size before upload and the first bytes of the file; the worker
  checks the real content with ffprobe. Photos are cut to 2,500 px JPEG with all metadata (location)
  removed; videos become 720p H.264/AAC MP4 (copied as-is when already within that), at most 3 minutes;
  voice notes become 64 kbps AAC, at most 5 minutes. Limits are settings in the admin console.
  A rejected file is marked `failed` with a reason the app shows to the owner; viewers never see it.
- The storage limit per gift (`storageLimitBytes`) is off until set (still an open business decision).
- After the notice period the worker deletes memories with all files and exports, and frees the CID
  of a deleted account (the person can sign up again).
- Unfinished uploads are removed after 24 hours, exports after 7 days.
- After reveal, time-locked items are sealed; new locked items added after reveal are sealed at once.
- Anyone who can see a memory can report it (`POST /api/v1/memories/:id/reports`); items hidden by a
  moderator disappear for viewers and show as hidden to the owner; suspended accounts cannot sign in.

## Not yet built

The Docker image build is written but was not run in the development workspace (no access to Docker
Hub there); build it once outside the network. The MinIO driver is written against the S3 API but was
only tested with the local-folder driver here; run one upload against MinIO after the first deployment.
