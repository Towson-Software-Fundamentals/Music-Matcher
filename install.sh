#!/usr/bin/env bash
# Party Music Matcher: install every package the project needs.
# Usage (from the repository root):  bash install.sh
# Options:
#   --local           point .env at a local Supabase stack (.env.example) instead of the hosted backend
#   --skip-browsers   do not download the Playwright Chromium browser
#
# By default .env points at the hosted Supabase project, so the app works right
# after install: create an account in the app and compare against a demo persona.
# The values below are public by design (they ship in the browser bundle of
# https://matchmymusic.app); data is protected by Supabase Auth, grants and RLS.
set -euo pipefail

cd "$(dirname "$0")"

HOSTED_SUPABASE_URL="https://cilswqtuswmuktzhifsn.supabase.co"
HOSTED_PUBLISHABLE_KEY="sb_publishable_oMdIAiFw6TNpyr9MVkKo8w_dNiYPCoh"
HOSTED_SPOTIFY_CLIENT_ID="f79599a12abf45429be2187a37fb0cdc"

SKIP_BROWSERS=false
USE_LOCAL=false
for arg in "$@"; do
  case "$arg" in
    --skip-browsers) SKIP_BROWSERS=true ;;
    --local) USE_LOCAL=true ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

echo "==> Checking Node.js (22.12 or newer is required)"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install Node.js 22 LTS or newer from https://nodejs.org and run this script again." >&2
  exit 1
fi
NODE_VERSION="$(node -p 'process.versions.node')"
if ! node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  process.exit(major > 22 || (major === 22 && minor >= 12) ? 0 : 1);
'; then
  echo "Node.js $NODE_VERSION found, but 22.12 or newer is required." >&2
  exit 1
fi
echo "    Node.js $NODE_VERSION and npm $(npm -v)"

echo "==> Installing locked npm dependencies (npm ci)"
npm ci

if [ "$SKIP_BROWSERS" = false ]; then
  echo "==> Installing the Chromium browser used by the Playwright tests"
  npx playwright install chromium
fi

if [ -f .env ]; then
  echo "==> .env already exists; leaving it unchanged"
elif [ "$USE_LOCAL" = true ]; then
  echo "==> Creating .env for a local Supabase stack (from .env.example)"
  cp .env.example .env
  echo "    After 'supabase start', set VITE_SUPABASE_PUBLISHABLE_KEY in .env to the key 'supabase status' prints."
else
  echo "==> Creating .env for the hosted backend"
  cat > .env <<ENV
VITE_SUPABASE_URL=$HOSTED_SUPABASE_URL
VITE_SUPABASE_PUBLISHABLE_KEY=$HOSTED_PUBLISHABLE_KEY
VITE_SPOTIFY_CLIENT_ID=$HOSTED_SPOTIFY_CLIENT_ID
ENV
  echo "    The app will use the hosted Supabase project. Use --local for a local stack instead."
fi

echo "==> Checking optional tools for a local backend"
if command -v supabase >/dev/null 2>&1 || npx --no-install supabase --version >/dev/null 2>&1; then
  echo "    Supabase CLI available"
else
  echo "    Supabase CLI not found (only needed to run the backend locally)"
fi
if command -v docker >/dev/null 2>&1; then
  echo "    Docker available"
else
  echo "    Docker not found (only needed to run the backend locally)"
fi

cat <<'DONE'

Installation complete. Next steps:
  npm test               run the unit and database tests
  npm run dev            start the app at http://127.0.0.1:5180
                         (create an account, then compare against a demo persona such as demo_rock)
  npm run test:e2e       run the browser tests
See README.md for the full instructions.
DONE
