#!/bin/bash
# Puts the packaged app (release/mac-*/CodeReViewer.app) in the Applications folder. Run by `npm run desktop:install`.
set -euo pipefail
cd "$(dirname "$0")/.."

case "$(uname -m)" in arm64) src=release/mac-arm64/CodeReViewer.app ;; *) src=release/mac/CodeReViewer.app ;; esac
dir=/Applications
[ -w "$dir" ] || { dir="$HOME/Applications"; mkdir -p "$dir"; }
dest="$dir/CodeReViewer.app"

[ -d "$src" ] || { echo "Not built: $src" >&2; exit 1; }
if pgrep -f "^$dest/Contents/MacOS/" >/dev/null; then
  echo "CodeReViewer is open: quit it (its terminals will close), then run this again." >&2
  exit 1
fi

# Signed for this Mac only: no Apple developer account needed, but not meant to be sent to others
codesign --force --deep --sign - "$src"
codesign --verify --deep --strict "$src"

# Copied next to the old version first, so a failed copy does not leave the Mac without the app
rm -rf "$dest.new"
ditto "$src" "$dest.new"
rm -rf "$dest"
mv "$dest.new" "$dest"
echo "Installed: $dest"
