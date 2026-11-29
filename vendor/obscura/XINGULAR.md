# Obscura headless browser engine (vendored)

The Tier 2 headless browser engine is vendored from [`h4ckf0r0day/obscura`](https://github.com/h4ckf0r0day/obscura)
(Apache-2.0), pinned at commit `efe1c95962b33935fe9c53851566211074efe147`.

`src/web/headless.ts` uses the compiled `dist/bin/obscura` binary (`obscura serve` over CDP and
`obscura fetch` for fast JS-rendered pages) with automatic fallback to headless Chromium
(`playwright-core`) when complex CSS layout or full Blink parity is required.

## Rebuild

Requires Rust / Cargo on `PATH`:

```bash
bash vendor/obscura/build.sh          # skips when dist/bin/obscura is up to date
bash vendor/obscura/build.sh --force  # clean copy + smoke test
```
