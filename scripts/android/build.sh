#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
builder=$(docker run -d -v "$PWD:/source:ro" -w /work -e ANDROID_HOME=/sdk \
  -e CI=1 -e EXPO_NO_TELEMETRY=1 -e ANDROID_ABIS="${ANDROID_ABIS:-arm64-v8a}" \
  eclipse-temurin:21-jdk-jammy sleep infinity)
trap 'docker rm -f "$builder" >/dev/null' EXIT

docker exec "$builder" bash -euc '
  bash /source/scripts/android/packages.sh
  case $(uname -m) in
    aarch64) arch=arm64; hash=d415eeea90a2fdb60c66dd386b258acbfc4d1fa4720a8df5dea7369fbdbcddee ;;
    x86_64) arch=x64; hash=a2e703725d8683be86bb5da967bf8272f4518bdaf10f21389e2b2c9eaeae8c8a ;;
    *) exit 1 ;;
  esac
  curl -fsSL --retry 3 "https://nodejs.org/dist/v22.18.0/node-v22.18.0-linux-$arch.tar.gz" -o node.tar.gz
  echo "$hash  node.tar.gz" | sha256sum -c -
  tar xzf node.tar.gz --strip-components=1 -C /usr/local
  rm node.tar.gz
  cp -r /source/{assets,plugins,scripts,src,tests,*.json,*.js,*.ts} .
  npm ci --no-audit --no-fund --cache /tmp/npm
  rm -rf /tmp/npm
  npm run db:seed
  npm run typecheck
  npm test
  npx expo prebuild -p android --no-install
  bash scripts/android/sdk.sh
  bash scripts/android/assemble.sh
  bash scripts/android/inspect.sh
'
bash scripts/android/sign.sh "$builder"
