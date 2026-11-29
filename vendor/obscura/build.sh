#!/usr/bin/env bash
# Build the vendored Obscura Rust headless browser binary into dist/bin/obscura.
set -euo pipefail

vendor_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
harness_root=$(cd -- "$vendor_dir/../.." && pwd -P)
out_dir="$harness_root/dist/bin"
out_bin="$out_dir/obscura"
force=0
if [ "${1:-}" = "--force" ]; then force=1; fi

if ! command -v cargo >/dev/null 2>&1; then
  printf 'cargo is not on PATH; skipping Obscura build (Tier 2 will fall back to headless Chromium).\n' >&2
  exit 0
fi

# Skip rebuild when dist/bin/obscura is already newer than Cargo manifests and Rust sources.
if [ "$force" -eq 0 ] && [ -x "$out_bin" ]; then
  newer=$(find "$vendor_dir/crates" "$vendor_dir/Cargo.toml" "$vendor_dir/Cargo.lock" -type f -newer "$out_bin" 2>/dev/null | head -n 1 || true)
  if [ -z "$newer" ]; then
    printf 'Obscura binary is up to date at %s\n' "$out_bin"
    exit 0
  fi
fi

cargo build --release --manifest-path "$vendor_dir/Cargo.toml" --package obscura-cli --bin obscura --features render
built="$vendor_dir/target/release/obscura"
[ -x "$built" ] || { printf 'Expected built binary at %s\n' "$built" >&2; exit 1; }

mkdir -p "$out_dir"
cp "$built" "$out_bin"
chmod +x "$out_bin"

# Quick local smoke check: verify `obscura --version` and JS rendering on an ephemeral loopback page.
"$out_bin" --version
node -e '
const http = require("node:http");
const { execFile } = require("node:child_process");
const srv = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end("<!doctype html><html><body><div id=app></div><script>document.getElementById(\"app\").textContent = \"obscura-ok-\" + (21*2);</script></body></html>");
});
srv.listen(0, "127.0.0.1", () => {
  const { port } = srv.address();
  execFile(process.argv[1], ["--allow-private-network", "fetch", `http://127.0.0.1:${port}/`, "--dump", "text", "--quiet"], { encoding: "utf8", timeout: 15000 }, (err, stdout, stderr) => {
    srv.close();
    if (err) { console.error(stderr || err.message); process.exit(1); }
    if (!stdout.includes("obscura-ok-42")) { console.error("Unexpected output:", stdout); process.exit(1); }
    console.log("Obscura smoke test passed.");
  });
});
' "$out_bin"
printf 'Built Obscura binary at %s\n' "$out_bin"
