#!/usr/bin/env bash
set -euo pipefail
packages=(unzip xz-utils)
if [[ $(uname -m) == aarch64 ]]; then
  # The JDK and Node run natively. Android's Linux host binaries require x86-64.
  dpkg --add-architecture amd64
  sed -i 's/^deb http/deb [arch=arm64] http/' /etc/apt/sources.list
  printf 'deb [arch=amd64] https://archive.ubuntu.com/ubuntu jammy main\ndeb [arch=amd64] https://archive.ubuntu.com/ubuntu jammy-updates main\n' > /etc/apt/sources.list.d/android.list
  packages+=(libc6:amd64 libstdc++6:amd64 zlib1g:amd64 libgcc-s1:amd64 gcc-12-base:amd64)
fi
apt-get -o Acquire::Retries=3 update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${packages[@]}"
rm -rf /var/lib/apt/lists/*
