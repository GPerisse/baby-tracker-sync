#!/usr/bin/env bash
set -euo pipefail
cd android
# Expo configures the debug key for both build types. Sign the release separately.
sed -i '/^        release {/,/^        }/s/signingConfig signingConfigs.debug/signingConfig null/' app/build.gradle
# The React Native plugin cannot infer the Hermes binary on Linux ARM64.
# Docker Desktop runs the bundled Linux x64 compiler via emulation.
sed -i '/hermesCommand =/s/%OS-BIN%/linux64-bin/g' app/build.gradle
export NODE_ENV=production
export CMAKE_BUILD_PARALLEL_LEVEL=2
./gradlew :app:createBundleReleaseJsAndAssets :app:assembleRelease --no-daemon --no-parallel --max-workers=1 \
  -Dorg.gradle.jvmargs="-Xmx1800m -XX:MaxMetaspaceSize=640m -XX:ActiveProcessorCount=2" \
  -Pkotlin.compiler.execution.strategy=in-process \
  -Pandroid.enableMinifyInReleaseBuilds=false \
  -PreactNativeArchitectures="${ANDROID_ABIS:-arm64-v8a}" \
  -Pexpo.useLegacyPackaging=true
