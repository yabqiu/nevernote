#!/bin/sh
set -eu
cd "$(dirname "$0")"
npm run build
sh package-macos.sh
app="$PWD/dist/Nevernote.app"
codesign --verify "$app"
pids=$(osascript -l JavaScript - "$app" <<'JXA'
ObjC.import('AppKit')
function run(argv) {
  const pids = []
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('local.nevernote.desktop')
  for (let i = 0; i < apps.count; i++) {
    const app = apps.objectAtIndex(i)
    if (ObjC.unwrap(app.bundleURL.path) !== argv[0]) continue
    if (!app.terminate) throw Error('Nevernote refused to quit')
    pids.push(app.processIdentifier)
  }
  return pids.join(' ')
}
JXA
)
for pid in $pids; do
  count=0
  while kill -0 "$pid" 2>/dev/null; do
    count=$((count+1))
    if [ "$count" -gt 100 ]; then echo "Nevernote is still running" >&2; exit 1; fi
    sleep 0.1
  done
done
open "$app"
sleep 1
pgrep -fx "$app/Contents/MacOS/nevernote"
