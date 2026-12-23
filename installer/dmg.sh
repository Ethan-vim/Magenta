#!/bin/bash
# Makes out/Magenta-<version>-arm64.dmg from the app that `npm run package -- --arch=arm64` made on a Mac.
set -euo pipefail
cd "$(dirname "$0")/.."
folder=$(mktemp -d)
chmod 755 "$folder" # everyone who opens the dmg can read it
trap 'rm -rf "$folder"' EXIT
ditto out/Magenta-darwin-arm64/Magenta.app "$folder/Magenta.app"
ln -s /Applications "$folder/Applications"
hdiutil create -volname Magenta -srcfolder "$folder" -format ULFO -ov "out/Magenta-$(node -p 'require("./package.json").version')-arm64.dmg"
