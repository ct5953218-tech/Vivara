# Vivara admin console (milestone 3)

Next.js web console for Vivara staff, used only inside the private network.

| Role | Pages |
| --- | --- |
| Admin | Everything, plus Staff, Audit log and Settings |
| Production | Products & batches (create batches, download print files, mark printed, cancel), Gifts |
| Support | Gifts (look up, reset returned gift, replace activation card, clear lock), Accounts (look up by CID, sign out devices, suspend, open content with a logged reason) |
| Moderator | Reports (hide item, suspend owner, dismiss), Accounts |
| Content | Premium content (themes, fonts, effects, music, storage) |

Staff sign in with a password and a 6-digit code from an authenticator app (works without
internet). The first sign-in shows a QR code to set the app up. The session token is kept in an
httpOnly cookie; the console forwards requests to the API server's `/admin/v1`.

## Run for development

```bash
# 1. Start the API server (see ../server) on port 3000.
# 2. Create the first admin (prints a temporary password):
cd ../server && npm run staff:create:dev -- --username anna --name "Anna Park" --roles admin
# 3. Start the console:
cd ../admin && npm install && VIVARA_API_URL=http://localhost:3000 npm run dev
```

Open http://localhost:3100, sign in with the temporary password, scan the QR code with an
authenticator app, enter the code, then change the password under **My account**.

## Production

Built as a standalone server in Docker (`Dockerfile`, port 3100). Set `VIVARA_API_URL` to the API
server's internal address and `COOKIE_SECURE=true` when served over HTTPS.
