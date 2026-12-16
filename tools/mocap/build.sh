#!/bin/zsh
set -eu
cd "${0:A:h}"
app="build/Auburn Motion.app"
mkdir -p "$app/Contents/MacOS"
cp Info.plist "$app/Contents/Info.plist"
swiftc -swift-version 5 -module-cache-path build/cache -O Capture.swift -o "$app/Contents/MacOS/AuburnMotion"
codesign --force --sign - "$app"
codesign --verify "$app"
swiftc -swift-version 5 -module-cache-path build/cache -O -suppress-warnings Body.swift Track.swift -o build/track
