#!/usr/bin/env bash
# Packs the npm package, installs it in an empty folder and runs it there, with the Node that is on the PATH.
set -euo pipefail
repo="$PWD"
place="$(mktemp -d)"
mkdir "$place/pack" "$place/app" "$place/home"
echo "Node $(node --version)"
npm pack --pack-destination "$place/pack"
cd "$place/app"
npm init -y > /dev/null
npm install "$place"/pack/kaution-*.tgz
# In a home of its own, so nothing is left for what is tried next on the same Mac
export HOME="$place/home"
npx --no-install kaution --version
npx --no-install kaution scan
cd "$repo"
