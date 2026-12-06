#!/usr/bin/env bash
# Fetch the native service binaries the self-contained local stack runs:
#   Postgres 17 (zonky embedded-postgres build, via npm â€” same artifact the
#   packaged app bundles), PostgREST, and GoTrue (supabase/auth) â€” all pinned
#   to the versions docker-compose.yml pins, all official upstream builds,
#   all darwin/arm64, linux/x64 or windows/x64.
#
# Output layout (gitignored; packaged as extraResources by electron-builder):
#   local-stack/bin/pg/{bin,lib,share}   postgres, initdb, pg_ctl, psql, ...
#   local-stack/bin/postgrest        (postgrest.exe on Windows)
#   local-stack/bin/gotrue
set -euo pipefail
cd "$(dirname "$0")/.."

# PANDIAN_LOCAL_FETCH_ONLY=postgres fetches just the Postgres build. That is all
# `npm test` needs (src/local/upgrade.test.js boots a throwaway cluster from
# it), and it spares CI's unit job the Go toolchain and the GoTrue source
# build that only the packaged app requires.
ONLY="${PANDIAN_LOCAL_FETCH_ONLY:-}"

# Pins. PG tracks supabase/postgres:17.x from docker-compose.yml (zonky has no
# 17.6 darwin build; any 17.x is wire- and dump-compatible). The other two
# match the compose image tags exactly.
PG_NPM_VERSION="17.10.0-beta.17"
POSTGREST_VERSION="v14.12"
GOTRUE_VERSION="v2.189.0"
# The commit GOTRUE_VERSION points to; the clone must land on exactly this.
GOTRUE_COMMIT="4fa66ba71d8c55b5c95cd5635766ed8bbae6d96a"

# Integrity pins (npm dist.integrity for the Postgres tarballs, sha256 of the
# PostgREST and GoTrue release assets). A mismatch aborts before anything is unpacked.
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)
    PG_PKG="darwin-arm64"; EXE=""
    PG_SHA512="E2dxhSllrcyAJBHuvgTrBTx2BaPlX2vvjXClPKHxfwBezk+nTZ01uAEraKiRJMpzHSCyN8J1dTjKh4q/uTsBLQ=="
    PGRST_ASSET="postgrest-$POSTGREST_VERSION-macos-aarch64.tar.xz"
    PGRST_SHA256="03138925838a8c8d76b3053ef6e901aeaf13d098c020e268e3109a8d90d451ee"
    GOTRUE_OS="darwin"; GOTRUE_ARCH="arm64"; GOTRUE_BINARY_KIND="Mach-O"
    GO_HINT="brew install go" ;;
  MINGW*-x86_64|MSYS*-x86_64)
    PG_PKG="windows-x64"; EXE=".exe"
    PG_SHA512="q6xIETTkv67i1QlTWz1LAKb3Z+vG2V3qrp+BjLEWhCQ9jE4hbbsQ/J/3wiOPFLJbuwak7CfHC9EUJG7txAbGKw=="
    PGRST_ASSET="postgrest-$POSTGREST_VERSION-windows-x86-64.zip"
    PGRST_SHA256="0265772defae0fc24615ccb1e5a40c3f81d59f8f2fbc57ab20ac8e1d1aa7d0a3"
    GOTRUE_OS="windows"; GOTRUE_ARCH="amd64"; GOTRUE_BINARY_KIND="PE32+"
    GO_HINT="winget install GoLang.Go, or https://go.dev/dl" ;;
  Linux-x86_64)
    PG_PKG="linux-x64"; EXE=""
    PG_SHA512="hU4Sgna19ixDP/l3P/zkHhQ9B0JDV39qA97RNz55QcngeRjFC5/1G36LZjODVJ84kVJHUTQMmly7nzWO8js8kg=="
    PGRST_ASSET="postgrest-$POSTGREST_VERSION-linux-static-x86-64.tar.xz"
    PGRST_SHA256="086e1ce85b597cd69d8e0ed0969abdecb4bc63572eaa63b162c6cfda993c0487"
    # Official static ELF release asset: no Go toolchain and no patch needed.
    GOTRUE_BINARY_KIND="ELF 64-bit.*x86-64"
    GOTRUE_ASSET="auth-$GOTRUE_VERSION-x86.tar.gz"
    GOTRUE_SHA256="5d077774a7e0614d39d17e67b31dc4e39895af9b20fd42a282c97b8f4d4b1db4" ;;
  *)
    echo "Unsupported platform $(uname -s)-$(uname -m): need macOS arm64, Linux x64 or Windows x64 (Git Bash)" >&2
    exit 1 ;;
esac

DEST="local-stack/bin"
mkdir -p "$DEST"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "==> Postgres $PG_NPM_VERSION (@embedded-postgres/$PG_PKG)"
if [ ! -x "$DEST/pg/bin/postgres$EXE" ]; then
  npm pack "@embedded-postgres/$PG_PKG@$PG_NPM_VERSION" --pack-destination "$WORK" >/dev/null
  TGZ="$(echo "$WORK"/embedded-postgres-$PG_PKG-*.tgz)"
  [ "$(node -e 'process.stdout.write(require("crypto").createHash("sha512").update(require("fs").readFileSync(process.argv[1])).digest("base64"))' "$TGZ")" = "$PG_SHA512" ]     || { echo "Postgres tarball sha512 mismatch" >&2; exit 1; }
  tar -xzf "$TGZ" -C "$WORK"
  rm -rf "$DEST/pg"
  mv "$WORK/package/native" "$DEST/pg"
  chmod +x "$DEST"/pg/bin/*
  # npm tarballs cannot carry symlinks, so the macOS package ships a manifest of
  # the dylib version-name links (libzstd.1.dylib -> libzstd.1.5.7.dylib, ...)
  # and hydrates them post-install. Replicate that here or postgres won't load.
  # Windows has no dylibs to link, so it skips this.
  [ -n "$EXE" ] || python3 - "$DEST/pg" <<'PY'
import json, os, sys
root = sys.argv[1]
with open(os.path.join(root, "pg-symlinks.json")) as f:
    for link in json.load(f):
        src = link["source"].removeprefix("native/")
        dst = os.path.join(root, link["target"].removeprefix("native/"))
        rel = os.path.relpath(os.path.join(root, src), os.path.dirname(dst))
        if not os.path.lexists(dst):
            os.symlink(rel, dst)
PY
  # The extensions the schema needs must be in the build â€” fail loudly here,
  # not at first-run initdb on a user's machine.
  # The Windows build lays share/ out without the postgresql/ level.
  EXT="$DEST/pg/share/postgresql/extension"
  [ -z "$EXE" ] || EXT="$DEST/pg/share/extension"
  test -f "$EXT/pgcrypto.control"
  test -f "$EXT/pg_trgm.control"
else
  echo "    already present, skipping"
fi

if [ "$ONLY" = "postgres" ]; then
  echo "==> Done (PANDIAN_LOCAL_FETCH_ONLY=postgres):"
  "$DEST/pg/bin/postgres$EXE" --version
  exit 0
fi

echo "==> PostgREST $POSTGREST_VERSION"
if [ ! -x "$DEST/postgrest$EXE" ]; then
  curl -fsSL -o "$WORK/$PGRST_ASSET" \
    "https://github.com/PostgREST/postgrest/releases/download/$POSTGREST_VERSION/$PGRST_ASSET"
  [ "$(node -e 'process.stdout.write(require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex"))' "$WORK/$PGRST_ASSET")" = "$PGRST_SHA256" ] \
    || { echo "PostgREST asset sha256 mismatch" >&2; exit 1; }
  if [ -n "$EXE" ]; then
    mkdir "$WORK/postgrest-x"
    if command -v unzip >/dev/null; then
      unzip -q "$WORK/$PGRST_ASSET" -d "$WORK/postgrest-x"
    else
      powershell -NoProfile -Command "Expand-Archive -LiteralPath '$(cygpath -w "$WORK/$PGRST_ASSET")' -DestinationPath '$(cygpath -w "$WORK/postgrest-x")'"
    fi
    mv "$WORK/postgrest-x/postgrest.exe" "$DEST/postgrest.exe"
  else
    tar -xJf "$WORK/$PGRST_ASSET" -C "$WORK"
    mv "$WORK/postgrest" "$DEST/postgrest"
  fi
  chmod +x "$DEST/postgrest$EXE"
else
  echo "    already present, skipping"
fi

# Repair cached binaries too; never rely on a host Homebrew installation.
if [ "$(uname -s)" = "Darwin" ]; then node scripts/relocate-postgrest.mjs "$DEST"; fi

echo "==> GoTrue (supabase/auth) $GOTRUE_VERSION"
# No usable official macOS binary: the release asset NAMED darwin-arm64
# actually contains Linux ELF binaries (verified against v2.189.0 — both
# files in the tarball are ELF aarch64). GoTrue is pure Go with CGO off, so
# building the pinned commit from source is deterministic and takes ~2 minutes.
# Windows has no official binary either, and v2.189.0 does not compile there
# (cmd/serve_cmd.go uses unix.SO_REUSEPORT), so a carried patch moves that
# into per-OS files; it is applied on Windows only.
# The migrations directory from the same tag ships next to the binary —
# GoTrue applies them itself at boot and refuses to start without them.
if [ ! -x "$DEST/gotrue$EXE" ] || ! file "$DEST/gotrue$EXE" | grep -q "$GOTRUE_BINARY_KIND"; then
  if [ -n "${GOTRUE_ASSET:-}" ]; then
    # Linux: the release tarball holds migrations/ and the static ELF `auth`,
    # with `gotrue` a symlink to it; cp -L installs the real file, never a link.
    curl -fsSL -o "$WORK/$GOTRUE_ASSET"       "https://github.com/supabase/auth/releases/download/$GOTRUE_VERSION/$GOTRUE_ASSET"
    [ "$(node -e 'process.stdout.write(require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex"))' "$WORK/$GOTRUE_ASSET")" = "$GOTRUE_SHA256" ]       || { echo "GoTrue asset sha256 mismatch" >&2; exit 1; }
    mkdir "$WORK/auth"
    tar -xzf "$WORK/$GOTRUE_ASSET" -C "$WORK/auth"
    rm -f "$DEST/gotrue"; rm -rf "$DEST/gotrue-migrations"
    cp -L "$WORK/auth/gotrue" "$DEST/gotrue"
    mv "$WORK/auth/migrations" "$DEST/gotrue-migrations"
  else
    command -v go >/dev/null || { echo "Go toolchain required ($GO_HINT)" >&2; exit 1; }
    git -c core.autocrlf=false clone --depth 1 --branch "$GOTRUE_VERSION" \
      https://github.com/supabase/auth "$WORK/auth" 2>/dev/null
    [ "$(git -C "$WORK/auth" rev-parse HEAD)" = "$GOTRUE_COMMIT" ] \
      || { echo "GoTrue $GOTRUE_VERSION is not commit $GOTRUE_COMMIT" >&2; exit 1; }
    if [ -n "$EXE" ]; then
      git -C "$WORK/auth" apply "$PWD/scripts/patches/gotrue-$GOTRUE_VERSION-windows-reuseport.patch"
    fi
    (cd "$WORK/auth" && GOOS="$GOTRUE_OS" GOARCH="$GOTRUE_ARCH" CGO_ENABLED=0 go build -o "$WORK/gotrue-bin" .)
    rm -f "$DEST/gotrue$EXE"; rm -rf "$DEST/gotrue-migrations"
    mv "$WORK/gotrue-bin" "$DEST/gotrue$EXE"
    mv "$WORK/auth/migrations" "$DEST/gotrue-migrations"
  fi
  chmod +x "$DEST/gotrue$EXE"
  file "$DEST/gotrue$EXE" | grep -q "$GOTRUE_BINARY_KIND"
else
  echo "    already present, skipping"
fi

# Windows: make the binaries self-sufficient (libpq beside PostgREST, app-local
# VC++ runtime, unused Postgres DLLs pruned) and audit every DLL import.
if [ -n "$EXE" ]; then node scripts/win-dll-closure.mjs "$DEST"; fi

# Notices are independent of the binary cache, so older cached installations
# acquire them too. All files come from the exact pinned upstream versions.
node scripts/fetch-service-notices.mjs "$DEST/notices" \
  "$PG_NPM_VERSION" "$POSTGREST_VERSION" "$GOTRUE_VERSION"

echo "==> Done:"
"$DEST/pg/bin/postgres$EXE" --version
"$DEST/postgrest$EXE" --version | head -1
echo "gotrue $GOTRUE_VERSION ($("$DEST/gotrue$EXE" version 2>/dev/null || echo binary present))"
