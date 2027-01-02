#!/usr/bin/env bash
# Checks (and where possible installs) the pinned Blood toolchain plus clang and wasm-ld.
# Run it directly, or source it to get PATH, BLOOD_CC and BLOOD_WASM_LD.

export PATH="$HOME/.blood/bin:$PATH"

# Homebrew keeps llvm and lld off PATH on macOS; Linux/WSL2 distro packages are found by Blood.
if [ "$(uname -s)" = "Darwin" ] && command -v brew >/dev/null 2>&1; then
  if [ -z "${BLOOD_CC:-}" ] && [ -x "$(brew --prefix)/opt/llvm/bin/clang" ]; then
    export BLOOD_CC="$(brew --prefix)/opt/llvm/bin/clang"
  fi
  if [ -z "${BLOOD_WASM_LD:-}" ] && [ -x "$(brew --prefix)/opt/lld/bin/wasm-ld" ]; then
    export BLOOD_WASM_LD="$(brew --prefix)/opt/lld/bin/wasm-ld"
  fi
fi

bloodfront_setup() {
  local root version clang wasm_ld
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  version="$(tr -d '[:space:]' < "$root/scripts/BLOOD_VERSION")"

  if ! command -v blood >/dev/null 2>&1; then
    echo "blood not found. Download, inspect and run the installer, then rerun:" >&2
    echo "  https://raw.githubusercontent.com/anomalyco/blood/HEAD/tools/install/install.sh" >&2
    return 1
  fi
  if [ "$(cd "$root" && BLOOD_TOOLCHAIN=local blood --version | awk '{print $2}')" != "$version" ]; then
    BLOOD_TOOLCHAIN=local blood toolchain install "$version" || return 1
  fi
  # workspace.blood pins the same version, so blood switches to it inside the repo.
  (cd "$root" && BLOOD_TOOLCHAIN_AUTO=1 blood --version) || return 1

  clang="${BLOOD_CC:-clang}"
  wasm_ld="${BLOOD_WASM_LD:-wasm-ld}"
  if ! command -v "$clang" >/dev/null 2>&1 || ! command -v "$wasm_ld" >/dev/null 2>&1; then
    echo "Need clang 18+ ($clang) and wasm-ld ($wasm_ld)." >&2
    echo "  macOS: brew install llvm lld" >&2
    echo "  Debian/Ubuntu/WSL2: sudo apt install clang lld" >&2
    return 1
  fi
  "$clang" --version | head -n 1
  "$wasm_ld" --version | head -n 1
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -euo pipefail
  bloodfront_setup
fi
