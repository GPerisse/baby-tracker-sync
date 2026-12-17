#!/usr/bin/env bash
set -euo pipefail
builder=${1:?Expected the build container ID}
image=eclipse-temurin:21-jdk-jammy
key_dir="${BABY_TRACKER_KEY_DIR:-$HOME/.config/baby-tracker}"
umask 077
mkdir -p "$key_dir" artifacts
temp_dir=$(mktemp -d "$PWD/artifacts/.sign-XXXXXXXX")
trap 'rm -rf "$temp_dir"' EXIT

# Never expose signing credentials to npm packages, Gradle or the build container.
docker cp "$builder:/sdk/build-tools/37.0.0/lib/apksigner.jar" "$temp_dir/"
docker cp "$builder:/work/android/app/build/outputs/apk/release/app-release-unsigned.apk" "$temp_dir/unsigned.apk"
if [[ ! -e "$key_dir/release.p12" && ! -e "$key_dir/password" ]]; then
  echo "Creating the first release key in $key_dir"
  docker run --rm --network none --user "$(id -u):$(id -g)" -v "$key_dir:/keys" "$image" bash -ec '
    umask 077
    head -c 36 /dev/urandom | base64 > /keys/password
    keytool -genkeypair -storetype PKCS12 -keystore /keys/release.p12 \
      -storepass:file /keys/password -alias babytracker -keyalg RSA -keysize 3072 \
      -validity 10000 -dname "CN=Baby Tracker"
  '
fi
test -s "$key_dir/release.p12" && test -s "$key_dir/password" || {
  echo "Incomplete signing credentials in $key_dir. Restore the original pair." >&2
  exit 1
}
docker run --rm --network none --user "$(id -u):$(id -g)" \
  -v "$key_dir:/keys:ro" -v "$temp_dir:/sign" -w /sign "$image" bash -ec '
    java -jar apksigner.jar sign --ks /keys/release.p12 --ks-key-alias babytracker \
      --ks-pass file:/keys/password --out signed.apk unsigned.apk
    java -jar apksigner.jar verify --verbose --print-certs signed.apk
  '
mv "$temp_dir/signed.apk" artifacts/BabyTracker.apk
(cd artifacts && shasum -a 256 BabyTracker.apk > BabyTracker.apk.sha256)
echo "Verified APK saved to $PWD/artifacts/BabyTracker.apk"
