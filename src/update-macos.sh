#!/bin/sh
# Paths are supplied as environment variables, never interpolated into code.
set -eu
old="$NN_STAGE/previous.app"
new="$NN_STAGE/Nevernote.app"
printf 'ready\n'
read -r action || exit 1
[ "$action" = install ] || exit 1
for i in $(/usr/bin/seq 1 300); do
  if ! kill -0 "$NN_PID" 2>/dev/null; then
    if /bin/mv "$NN_APP" "$old"; then
      if /bin/mv "$new" "$NN_APP" && /usr/bin/open -n "$NN_APP"; then
        /bin/rm -rf "$NN_STAGE"
        exit 0
      fi
      if [ -e "$NN_APP" ]; then /bin/mv "$NN_APP" "$new"; fi
      /bin/mv "$old" "$NN_APP"
    fi
    /usr/bin/open -n "$NN_APP" || true
    break
  fi
  /bin/sleep 0.1
done
/usr/bin/osascript -e 'display alert "Nevernote update failed" message "The new version could not be installed. Check the application folder and try again."'
