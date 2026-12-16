# Vivara Android app (milestone 2)

Native Kotlin app with Jetpack Compose for Android 8.0 (API 26) and newer.

> **Not yet compiled.** This code was written in a workspace without access to the Android SDK,
> so the first build happens in Android Studio. Send any build errors back to be fixed.

## What works in this version

- Test sign-in with a CID (mock identity module) and a configurable server address
- Home: my gifts and memories shared with me
- QR scanner (CameraX + ZXing, works offline, no Google Play services) with zoom and flashlight,
  plus typing the backup code
- Gift screen: genuine check, activation with the hidden activation code, "Ask for access"
- Memory: title, text messages, lock until a date, reveal now or on a date, sealed messages
- Viewer view: "being prepared", locked messages show only sender and date
- Share by CID or by scanning a friend's My QR; remove viewers
- Access requests: approve, decline, block
- My QR, settings (name, server address, sign out, delete account)

Later milestones add photos, videos and voice, the background notification service and the
update check.

## Build and run in Android Studio

1. Install Android Studio (developer.android.com/studio) on a computer with internet.
2. **File → New → Project from Version Control**, URL `https://github.com/ct5953218-tech/vivara`.
3. Open the `android` folder as the project. Android Studio downloads Gradle 8.9 and the
   libraries (10–20 minutes the first time). If it suggests upgrading the Android Gradle plugin,
   choose "Don't remind me again" for now.
4. Use **JDK 17** (Settings → Build Tools → Gradle → Gradle JDK).
5. Start the server (see `../README.md`) on the same computer.
6. Press **Run** with an emulator. The default server address `http://10.0.2.2:3000` is the
   computer as seen from the emulator. On a real phone, enter the computer's network address
   on the sign-in screen, for example `http://192.168.1.20:3000`.

## Trying the full flow

Create test gifts with the admin API (replace the token with your `ADMIN_BOOTSTRAP_TOKEN`,
`dev-admin-token` in development):

```bash
curl -X POST localhost:3000/admin/v1/products -H 'Authorization: Bearer dev-admin-token' \
  -H 'Content-Type: application/json' -d '{"name":"Acrylic keychain","theme":"Love"}'
curl -X POST localhost:3000/admin/v1/batches -H 'Authorization: Bearer dev-admin-token' \
  -H 'Content-Type: application/json' -d '{"productId":1,"quantity":5}'
curl localhost:3000/admin/v1/batches/1/export.csv -H 'Authorization: Bearer dev-admin-token'
curl -X POST localhost:3000/admin/v1/batches/1/printed -H 'Authorization: Bearer dev-admin-token'
```

The CSV lists each gift code and its activation code. Type a gift code on the scan screen (or
turn it into a QR with any QR generator to test the camera), then enter its activation code.
Sign in on a second emulator or phone with another CID to test sharing.

## Notes

- Plain HTTP is allowed for development (`res/xml/network_security_config.xml`). Before the pilot,
  switch to HTTPS with the network's internal certificate authority.
- The session token is kept in the app's private storage; no memory content is stored on the phone.
