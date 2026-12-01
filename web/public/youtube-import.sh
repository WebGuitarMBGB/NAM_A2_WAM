#!/bin/sh
# Fretwork YouTube import (macOS). YouTube refuses the Fretwork server, so the
# audio is fetched on your Mac with yt-dlp and uploaded to the import you
# started in Fretwork. Fretwork's Import audio dialog gives the exact command:
#
#   curl -fsSL https://fretwork.eu/youtube-import.sh | sh -s -- VIDEO_URL UPLOAD_URL TOKEN
#
# yt-dlp (https://github.com/yt-dlp/yt-dlp) is kept in ~/Library/Caches/Fretwork,
# checked against its release checksums and updated weekly. So is Deno
# (https://deno.com), which YouTube needs, unless it is already installed.
# Nothing else is installed. The upload link works once, for 20 minutes.
set -eu

VIDEO_URL=${1:-}
UPLOAD_URL=${2:-}
TOKEN=${3:-}
CACHE="$HOME/Library/Caches/Fretwork"
YTDLP="$CACHE/yt-dlp_macos"
DENO="$CACHE/deno"
RELEASES="https://github.com/yt-dlp/yt-dlp/releases/latest/download"
DENO_RELEASES="https://github.com/denoland/deno/releases/latest/download"
MAX_SECONDS=1800
MAX_SIZE=100M

say() { printf '%s\n' "$*" >&2; }
die() { say "Fretwork: $*"; exit 1; }

# Marks the import as failed in Fretwork, so the page shows why.
report() {
  curl -fsS -o /dev/null -H "Authorization: Bearer $TOKEN" --form-string "error=$1" "$UPLOAD_URL" 2>/dev/null || true
}

[ "$(uname -s)" = Darwin ] || die "this script is for macOS. On another system, download the audio yourself and use Import from a file."
case "$VIDEO_URL" in https://*) ;; *) die "usage: sh youtube-import.sh VIDEO_URL UPLOAD_URL TOKEN (copy the command from Fretwork)" ;; esac
case "$UPLOAD_URL" in https://*/api/audio_imports/*/upload|http://localhost:*/api/audio_imports/*/upload) ;; *) die "invalid upload link; copy the command from Fretwork again" ;; esac
[ -n "$TOKEN" ] || die "missing upload token; copy the command from Fretwork again"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/fretwork-youtube.XXXXXX")
trap 'rm -rf "$WORK"' EXIT INT TERM

# Tells Fretwork the command started: the page shows the download and offers to
# cancel it. Refused when this command is already running, expired or cancelled.
# Fretwork unreachable: carry on, the upload will say.
code=$(curl -sS -o "$WORK/start.json" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" \
  --form-string "started=1" "$UPLOAD_URL" 2>/dev/null) || code=000
case "$code" in
  2??) ;;
  000) say "Fretwork: could not reach Fretwork; trying anyway" ;;
  *) error=$(sed -n 's/.*"error":"\([^"]*\)".*/\1/p' "$WORK/start.json" 2>/dev/null)
     die "${error:-the import could not start}" ;;
esac

install_ytdlp() {
  say "Fretwork: downloading yt-dlp…"
  mkdir -p "$CACHE"
  curl -fsSL -o "$WORK/yt-dlp_macos" "$RELEASES/yt-dlp_macos" || die "could not download yt-dlp"
  curl -fsSL -o "$WORK/SHA2-256SUMS" "$RELEASES/SHA2-256SUMS" || die "could not download the yt-dlp checksums"
  expected=$(awk '$2 == "yt-dlp_macos" { print $1 }' "$WORK/SHA2-256SUMS")
  actual=$(shasum -a 256 "$WORK/yt-dlp_macos" | awk '{ print $1 }')
  [ -n "$expected" ] && [ "$expected" = "$actual" ] || die "yt-dlp checksum mismatch; nothing installed"
  chmod +x "$WORK/yt-dlp_macos"
  mv "$WORK/yt-dlp_macos" "$YTDLP"
}

if [ ! -x "$YTDLP" ]; then
  install_ytdlp
elif [ -n "$(find "$YTDLP" -mtime +7 2>/dev/null)" ]; then
  # yt-dlp must follow YouTube's changes; its own updater checks the release.
  say "Fretwork: updating yt-dlp…"
  "$YTDLP" -U >&2 || say "Fretwork: yt-dlp update failed; trying the current version"
  touch "$YTDLP"
fi

# YouTube needs a JavaScript runtime: an installed Deno, or one kept in the cache.
install_deno() {
  case "$(uname -m)" in arm64) arch=aarch64 ;; x86_64) arch=x86_64 ;; *) die "unsupported Mac processor: $(uname -m)" ;; esac
  zip="deno-$arch-apple-darwin.zip"
  say "Fretwork: downloading Deno (once)…"
  mkdir -p "$CACHE"
  curl -fsSL -o "$WORK/$zip" "$DENO_RELEASES/$zip" || die "could not download Deno"
  curl -fsSL -o "$WORK/$zip.sha256sum" "$DENO_RELEASES/$zip.sha256sum" || die "could not download the Deno checksum"
  expected=$(awk '{ print $1; exit }' "$WORK/$zip.sha256sum")
  actual=$(shasum -a 256 "$WORK/$zip" | awk '{ print $1 }')
  [ -n "$expected" ] && [ "$expected" = "$actual" ] || die "Deno checksum mismatch; nothing installed"
  unzip -q -o "$WORK/$zip" deno -d "$WORK" || die "could not unpack Deno"
  chmod +x "$WORK/deno"
  mv "$WORK/deno" "$DENO"
}
if command -v deno >/dev/null 2>&1; then
  RUNTIME="deno"
else
  [ -x "$DENO" ] || install_deno
  RUNTIME="deno:$DENO"
fi

say "Fretwork: fetching the audio…"
# The audio stream as YouTube serves it (m4a or webm): no conversion, no FFmpeg.
if ! "$YTDLP" --ignore-config --no-playlist --no-warnings --js-runtimes "$RUNTIME" \
    -f "bestaudio[ext=m4a]/bestaudio[ext=webm]" \
    --match-filter "duration <= $MAX_SECONDS & !is_live" --max-filesize "$MAX_SIZE" \
    --print-to-file "%(title)s" "$WORK/title.txt" \
    -o "$WORK/audio.%(ext)s" "$VIDEO_URL" 2>"$WORK/errors.txt"; then
  cat "$WORK/errors.txt" >&2
  message=$(grep '^ERROR:' "$WORK/errors.txt" | tail -n 1 | sed 's/^ERROR: *//' | cut -c 1-200)
  report "${message:-yt-dlp failed}"
  die "could not fetch the audio${message:+: $message}"
fi

FILE=$(find "$WORK" -maxdepth 1 -name 'audio.*' ! -name '*.part' | head -n 1)
if [ -z "$FILE" ]; then
  # --match-filter skips long videos and live streams without an error.
  report "Only videos up to 30 minutes, excluding live streams"
  die "only videos up to 30 minutes, excluding live streams"
fi
TITLE=$(head -n 1 "$WORK/title.txt" 2>/dev/null || true)

say "Fretwork: sending the audio…"
if ! curl -sS --fail-with-body -o "$WORK/response.json" -H "Authorization: Bearer $TOKEN" \
    -F "audio=@$FILE" --form-string "title=$TITLE" "$UPLOAD_URL"; then
  error=$(sed -n 's/.*"error":"\([^"]*\)".*/\1/p' "$WORK/response.json" 2>/dev/null)
  die "the upload failed${error:+: $error}"
fi
say "Fretwork: done. \"$TITLE\" is ready in Fretwork."
