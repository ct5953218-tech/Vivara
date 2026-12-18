# Vivara

Ready-made gifts with a signed QR code that opens a private, living memory:
photos, videos, voice and messages that can stay sealed until a future date.
Everything runs on a private network with no internet.

## Repository

| Folder | What it holds | Status |
| --- | --- | --- |
| `server/` | API server: Node.js, TypeScript, Express, PostgreSQL | Milestones 1, 3 and 4 done |
| `admin/` | Admin console: Next.js | Milestones 3 and 4 done |
| `android/` | Android app: Kotlin, Jetpack Compose | Builds on GitHub (CI): debug APK, unit tests, lint pass; test on phones pending |
| `deploy/` | Docker Compose, nginx, offline bundle, backups, monitoring | Milestone 5 done |
| `loadtest/` | k6 load-test scenarios and seed data | Written, first run pending |
| `docs/` | Technical notes for developers | Ongoing |

The full design is in the **Vivara Software Development Document** (shared separately).

## Milestones

1. **Server core** — done: mock CID sign-in, signed gift codes, batches, activation, memories, reveal, time-locks, sharing, access requests, events, support tools.
2. **Android app** — written (sign-in, scan, activate, memories, sharing, requests, My QR); first build in Android Studio pending.
3. **Admin console** — done: staff accounts with authenticator sign-in and roles, batches, gifts, accounts, reports, premium content, staff, audit log, settings.
4. **Live features** — server done: chunked media uploads with ffmpeg processing (photo 2,500 px, video 720p, voice AAC), expiring media links, worker (scheduled reveals, unlock notices, final deletion, cleanup), export ZIP, WebSocket push server, premium store with mock payment, app version check. Android: media capture, compression and upload queue, playback, background push service, export, report, store and update prompt (written; first build in Android Studio pending).
5. **Operations** — done: offline install bundle (`build-bundle.sh`, `install.sh`, `upgrade.sh` with rollback steps), nginx with TLS from an internal certificate authority, encrypted daily backups with weekly restore test and restore script, Prometheus metrics on every service, readiness checks, JSON logs, alert rules and a Grafana dashboard, System health page in the admin console, load-test scenarios and seed script. Operations guide: `docs/operations.md`.
6. **Pilot readiness** — done on the technical side: automatic builds on GitHub (Android APK, server tests with PostgreSQL and ffmpeg, admin console, Docker images, scripts), end-to-end acceptance check (`node dist/cli/acceptance.js`), security and privacy review with fixes (`docs/security.md`), pilot plan with go/no-go checklist and support playbook (`docs/pilot.md`). Remaining items need company input (see `docs/pilot.md` §2).

## Running the server for development

Requirements: Node.js 22 and PostgreSQL 16.

```bash
cd server
npm install
createdb vivara                     # or point DATABASE_URL at another database
DATABASE_URL=postgres://localhost:5432/vivara npm run dev
```

Development defaults are used for secrets when `NODE_ENV` is not `production`.

Create the first admin for the admin console (prints a temporary password):

```bash
npm run staff:create:dev -- --username anna --name "Anna Park" --roles admin
```

Then run the console from `admin/` (see `admin/README.md`).
In production every secret must be set (see `deploy/.env.example`).

Run the tests (they need an empty database they may wipe):

```bash
createdb vivara_test
TEST_DATABASE_URL=postgres://localhost:5432/vivara_test npm test
```

See `docs/server.md` for the API and how codes work.
