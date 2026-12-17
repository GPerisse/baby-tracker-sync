#!/usr/bin/env bash
set -euo pipefail
apk=${1:-android/app/build/outputs/apk/release/app-release-unsigned.apk}
tools="$ANDROID_HOME/build-tools/37.0.0"
"$tools/zipalign" -c -P 16 4 "$apk"
"$tools/aapt" dump badging "$apk" > /tmp/apk-info
grep -E "^(package:|sdkVersion:|targetSdkVersion:|native-code:|launchable-activity:)" /tmp/apk-info
grep -q "package: name='com.household.babytracker'" /tmp/apk-info
if grep -Eq 'application-debuggable|android.permission.(SYSTEM_ALERT_WINDOW|READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE)' /tmp/apk-info; then
  echo "Unexpected debug flag or permission in release" >&2
  exit 1
fi
"$tools/aapt" dump xmltree "$apk" AndroidManifest.xml > /tmp/apk-manifest
grep -E 'android:allowBackup.*0x0$' /tmp/apk-manifest
unzip -tq "$apk"
unzip -Z1 "$apk" > /tmp/apk-entries
grep -Fx 'assets/index.android.bundle' /tmp/apk-entries
grep -E '^lib/.*/libhermes(vm)?\.so$' /tmp/apk-entries
# Resource optimization shortens filenames, so verify the seed by content.
seed=$(grep -E '^res/.*\.db$' /tmp/apk-entries)
unzip -p "$apk" "$seed" | cmp - assets/db/starter.db
echo "Verified the bundled SQLite seed"
