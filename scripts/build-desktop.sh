#!/usr/bin/env bash
# Builds the desktop app in release mode: the native simulation, hosts/web and the Tauri shell.
# Usage: scripts/build-desktop.sh [--inputs-only]
#   --inputs-only   stop before the Tauri shell (scripts/run-desktop.sh compiles that itself)
# Output: hosts/desktop/src-tauri/target/release/bloodfront-desktop, with the simulation beside it.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root/scripts/setup.sh"
cd "$root"

case "${1:-}" in
  "" | --inputs-only) ;;
  *) sed -n '2,5p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2; exit 2 ;;
esac

sim="target/bloodfront/skirmish_demo"
mkdir -p "$(dirname "$sim")"
blood build skirmish_demo.main --release --opt 3 -o "$sim"

# The WebAssembly build is the app's fallback when the native simulation cannot start.
[ -s hosts/web/public/bloodfront_sim.wasm ] || ./scripts/build-wasm.sh
(cd hosts/web && { [ -d node_modules ] || bun install --frozen-lockfile; } && bun run build)

[ "${1:-}" != "--inputs-only" ] || exit 0

manifest="hosts/desktop/src-tauri/Cargo.toml"
cargo build --release --manifest-path "$manifest"
out="${CARGO_TARGET_DIR:-hosts/desktop/src-tauri/target}/release"
# Replace rather than overwrite: macOS kills programs whose signed file changed in place.
rm -f "$out/skirmish_demo"
cp "$sim" "$out/skirmish_demo"

if [ "$(uname -s)" = "Darwin" ]; then
  app="$out/Bloodfront.app"
  rm -rf "$app"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
  cp "$out/bloodfront-desktop" "$app/Contents/MacOS/bloodfront-desktop"
  cp "$sim" "$app/Contents/MacOS/skirmish_demo"
  cp "hosts/desktop/src-tauri/icons/icon.png" "$app/Contents/Resources/icon.png"
  cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>Bloodfront</string>
  <key>CFBundleExecutable</key>
  <string>bloodfront-desktop</string>
  <key>CFBundleIdentifier</key>
  <string>dev.bloodfront.desktop</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Bloodfront</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.0.1</string>
  <key>CFBundleVersion</key>
  <string>0.0.1</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
</dict>
</plist>
PLIST
  codesign --force --deep --sign - "$app" >/dev/null 2>&1 || true
  echo "$app"
else
  echo "$out/bloodfront-desktop"
fi
