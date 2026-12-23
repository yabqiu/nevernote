#!/bin/sh
set -eu
cargo build --release
dest=dist/Nevernote.app/Contents
mkdir -p "$dest/MacOS" "$dest/Resources"
cp assets/Nevernote.icns "$dest/Resources/Nevernote.icns"
cp target/release/nevernote "$dest/MacOS/nevernote.new"
chmod +x "$dest/MacOS/nevernote.new"
mv -f "$dest/MacOS/nevernote.new" "$dest/MacOS/nevernote"
date '+%Y-%m-%d %H:%M:%S %Z' > "$dest/Resources/BuildTime.txt"
version=$(sed -n 's/^version = "\([^"]*\)"$/\1/p' Cargo.toml | head -1)
test -n "$version"
cat > "$dest/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>nevernote</string>
<key>CFBundleIconFile</key><string>Nevernote.icns</string>
<key>CFBundleName</key><string>Nevernote</string>
<key>CFBundleIdentifier</key><string>local.nevernote.desktop</string>
<key>CFBundleVersion</key><string>10</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --sign - dist/Nevernote.app
touch dist/Nevernote.app
