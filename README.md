# Baby Tracker

An offline Expo and React Native app for recording feeds, diapers, sleep, pumping and notes. Each child's history lives in SQLite on the phone. Caregivers can review a shift summary and share a CSV or an encrypted household backup.

## Build a signed Android APK with Docker

Start Docker and run this from the project directory.

```sh
npm run apk
```

With only Docker and Bash installed, run `bash scripts/android/build.sh` instead. The first build downloads a JDK image, Node.js, Android tools, npm dependencies and Gradle packages. Allow about 12 GB of free disk space. On Apple Silicon, enable x86-64 emulation in Docker Desktop for the Android tools.

The script builds in a disposable Linux container. It installs the lockfile, regenerates the empty SQLite seed, runs type checking and tests, generates the native project and builds a standalone release. An offline container signs and verifies the APK. The output is `artifacts/BabyTracker.apk` with checksum `artifacts/BabyTracker.apk.sha256`.

The default target is ARM64 Android phones, API 24 or later. Set `ANDROID_ABIS=arm64-v8a,armeabi-v7a` before the command to include 32-bit ARM phones. Native libraries are compressed and R8 minification is disabled for the limited-memory builder.

## Signing and updates

The first build creates `release.p12` and `password` in `~/.config/baby-tracker/`. Keep the directory private and back up the key and password separately. Never distribute these files with the APK. Set `BABY_TRACKER_KEY_DIR` to an absolute directory containing the same two files when moving to a new build machine. The signing alias is `babytracker`.

1. Keep the application ID `com.household.babytracker` and the original signing key. A different key cannot update an existing installation in place.
2. Increment `expo.android.versionCode` in `app.json` for each new build distributed to users. Keep the previous source, lockfile and signed APK.
3. Before updating, save an encrypted archive through **Settings → Backup & Export**. Keep it off the phone along with a separately stored passphrase. CSV exports are readable and cannot restore the household.
4. Install the APK over the previous version. Check the selected child, a recent entry, running timers and reminders. Uninstalling removes local records.

## Local development and checks

Use Node.js 22.18 or a compatible Node.js 22 release with built-in SQLite.

```sh
npm ci
npm run verify
```

Verification checks the seed, TypeScript, Vitest and an Android Metro export. Use `npm start` for development. The project includes plans for the [product](APP_PLAN.md), [architecture](ARCHITECTURE.md) and [screens](DESIGN.md). See the [project review](REVIEW.md) for remaining work.
