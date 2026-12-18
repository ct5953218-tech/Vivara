# Vivara Android app (milestones 2 and 4)

Native Kotlin app with Jetpack Compose for Android 8.0 (API 26) and newer.

> **Builds automatically on GitHub.** Every push builds the app, runs the unit tests and lint
> (Actions → "Android app"); the debug APK is attached to each run as `vivara-debug-apk`.
> It has not yet been tried on real phones.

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

Added in milestone 4:

- Photos, videos and voice notes: pick from the gallery, take a photo or video, or record a voice
  note (up to 5 minutes). Photos are shrunk to 2,500 px and videos compressed to 720p on the
  phone (Media3 Transformer) before upload; each can have a caption and a lock date
- Upload queue: 4 MB chunks, resumes after a lost connection, progress and retry per file;
  the temporary file is deleted after upload
- Viewing: photos (tap for full size), video and voice playback with ExoPlayer. Media is streamed
  through 15-minute links and never saved on the phone
- Background service: a quiet permanent notification keeps a WebSocket open to Vivara's own push
  server (port 3001); new shares, reveals, unlocked messages, access requests, deletion notices and
  finished exports appear as notifications and open the right memory. Restarts after reboot
- Save a copy (ZIP) to the Downloads folder: owners any time, viewers during a deletion notice
- Report a memory or an item to the moderators
- Store: premium items with the mock payment
- Update prompt from the server's version settings; a version below the minimum must update.
  Set your app store's link in `APP_STORE_URL` in `app/build.gradle.kts`

Permissions asked: camera (scanning, capture), microphone (voice notes), notifications (Android 13+).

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

Create test gifts in the admin console (`../admin`): sign in as an admin, open
**Products & batches**, add a product, create a batch of a few gifts, download its **Print file**
(a CSV with each gift code and activation code), then **Mark printed** to put the gifts on sale.

Type a gift code on the app's scan screen (or turn it into a QR with any QR generator to test the
camera), then enter its activation code. Sign in on a second emulator or phone with another CID
to test sharing.

## Notes

- Plain HTTP is allowed for development (`res/xml/network_security_config.xml`). Before the pilot,
  switch to HTTPS with the network's internal certificate authority.
- The session token is kept in the app's private storage; no memory content is stored on the phone.
