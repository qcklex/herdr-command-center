#!/bin/sh
# Builds native/cc-listen/bin/cc-listen with the swiftc that ships with the Command Line Tools. No installs.
# Usage: native/cc-listen/build.sh   (prints the path of the binary on success)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out="$here/bin"
mkdir -p "$out"
swiftc -O -swift-version 5 \
  -framework Speech -framework AVFoundation -framework Foundation \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$here/Info.plist" \
  "$here/main.swift" -o "$out/cc-listen"
echo "$out/cc-listen"
