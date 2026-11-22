#!/usr/bin/env bash
# Rebuild the design engine package from the pinned fork commit. Never publishes.
set -euo pipefail

vendor_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
pin=58c20c5720f5063324f994af167705944ef0e4af
version=0.17.0-xingular.2
source_dir=${OPEN_PENCIL_SOURCE:-$(cd -- "$vendor_dir/../../.." && pwd -P)/open-pencil}

command -v bun >/dev/null || { printf '%s\n' 'Put Bun 1.4 on PATH.' >&2; exit 1; }
[ "$(git -C "$source_dir" rev-parse HEAD)" = "$pin" ] || {
  printf 'Check out %s in %s (the xingular branch of tanntnny/open-pencil).\n' "$pin" "$source_dir" >&2
  exit 1
}
git -C "$source_dir" diff --quiet HEAD -- headless packages || {
  printf '%s\n' 'The checkout has uncommitted changes under headless/ or packages/.' >&2
  exit 1
}

cd -- "$source_dir"
bun run build:headless
node headless/smoke.mjs
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
packed=$(cd dist-headless && npm pack --ignore-scripts --loglevel=warn --pack-destination "$scratch")
node "$vendor_dir/verify.mjs" "$scratch/$packed"
mv -- "$scratch/$packed" "$vendor_dir/xingular-open-pencil-headless-$version.tgz"
printf 'Wrote %s\n' "$vendor_dir/xingular-open-pencil-headless-$version.tgz"
