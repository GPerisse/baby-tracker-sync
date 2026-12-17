#!/usr/bin/env bash
set -euo pipefail
mkdir -p "$ANDROID_HOME"
cd "$ANDROID_HOME"

# Checksums published in Google's Android SDK repository index.
install_sdk() {
  local archive=$1 checksum=$2 target=$3
  [[ -f "$target/source.properties" ]] && return
  mkdir -p "$target"
  curl -fSsL --retry 4 "https://dl.google.com/android/repository/$archive.zip" -o sdk.zip
  echo "$checksum  sdk.zip" | sha1sum -c -
  if [[ $archive == cmake-* ]]; then
    unzip -q sdk.zip -d "$target"
  else
    unzip -q sdk.zip -d extract
    rmdir "$target"
    mv extract/* "$target"
    rmdir extract
  fi
  rm sdk.zip
}
install_sdk platform-tools_r37.0.4-linux ea47cb02c83c6194957d618fe62c3d68bccd7f38 platform-tools
install_sdk platform-37.0_r02 ed8ebf7f8822a4de5686d427f237d2fa30ff7410 platforms/android-37.0
install_sdk build-tools_r36_linux b0b6376977657e8ad9b969bacf4093601da2c6fb build-tools/36.0.0
install_sdk build-tools_r37_linux 70954e99f4c3d9d46ee70fa32624672fe7cd6ebe build-tools/37.0.0
install_sdk cmake-3.22.1-linux fd0a48b4a758310df8c7aa51f59840ed48fe7ed8 cmake/3.22.1
install_sdk android-ndk-r27b-linux 6fc476b2e57d7c01ac0c95817746b927035b9749 ndk/27.1.12297006
build-tools/37.0.0/aapt2 version
cmake/3.22.1/bin/cmake --version
ndk/27.1.12297006/toolchains/llvm/prebuilt/linux-x86_64/bin/clang --version

# AGP's legacy source.properties scanner cannot parse decimal API levels.
# Supply the platform descriptor from the same repository index as the archive.
cat > platforms/android-37.0/package.xml <<'XML'
<common:repository xmlns:common="http://schemas.android.com/repository/android/common/02"
 xmlns:sdk="http://schemas.android.com/sdk/android/repo/repository2/04"
 xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
 <localPackage path="platforms;android-37.0" obsolete="false">
  <type-details xsi:type="sdk:platformDetailsType">
   <api-level>37.0</api-level>
   <extension-level>22</extension-level>
   <base-extension>true</base-extension>
   <layoutlib api="15"/>
  </type-details>
  <revision><major>2</major></revision>
  <display-name>Android SDK Platform 37.0</display-name>
 </localPackage>
</common:repository>
XML

# Gradle limits its own workers, but invokes Ninja directly for native dependencies.
ninja=cmake/3.22.1/bin/ninja
if [[ ! -e "$ninja.real" ]]; then
  mv "$ninja" "$ninja.real"
  cat > "$ninja" <<'SH'
#!/bin/sh
exec "$0.real" -j2 "$@"
SH
  chmod +x "$ninja"
fi
