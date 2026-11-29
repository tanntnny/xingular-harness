# Share links and the page server

**Ticket:** `1 of 3`

## Outcome

A person can share one artifact with `artifacts.share.create`, open the link on an iPad on the same network (the page runs sandboxed, its files load, `_files` lists them), see it follow the head revision, and stop it. Removing the artifact stops its shares. No suitable address and forged requests fail cleanly.

## Acceptance checks

- [x] **share-01** (Share an artifact): `artifacts.share.create { id }` returns `shareId`, `url`, `interface`, `address`; the URL host is a private or Tailscale address; `artifacts.get` shows `link:<shareId>` in `sharedWith` (no new revision, `updatedAt` unchanged, `artifacts.changed` fired); `artifacts.share.list { id }` returns it, with the token only inside `url`.
- [x] **share-02** (Open it on a device): every share response (main page, asset, a second `.html` or `.svg`, `_files`) carries a CSP with `sandbox allow-scripts`, `connect-src 'none'`, `frame-ancestors 'none'`, and `Referrer-Policy: no-referrer`; a request with `Origin: null` for a relative script module, stylesheet, image or font returns its bytes and MIME type; a non-HTML main type gets the generated page; `_files` lists the same paths as `artifacts.read`; a Playwright test sees an inline script, a relative module and an image run or load, and `fetch()` refused.
- [x] **share-03** (Follows the latest revision): `artifacts.update`, then GET the same URL, and the body is the new content.
- [x] **share-04** (Stop sharing): `artifacts.share.stop`, then GET → 404 and `sharedWith` no longer lists it; after the last share stops, the port refuses connections.
- [x] **share-05** (Removing stops shares): `artifacts.remove`, then no share for that id in `artifacts.share.list`, and its URL → 404.
- [x] **share-06** (No network): with an injected empty address list, `artifacts.share.create` fails with `remote_unavailable`, its message names Wi-Fi or Tailscale and not `/remote-control`, and the list is unchanged.
- [x] **share-07** (Refused requests): wrong Host → 421; unknown token → 404; `.`, `..`, an empty segment or a dot file → 400 (an artifact never holds a dot file); non-GET/HEAD → 405; more than 20 unknown tokens in a minute from one client IP → 429; a store spy shows none of them called `read`.
- [x] No model tool is added; request URLs are never logged or written to a run record.
- [x] `npm run typecheck`, `npm test`, `npm run prove` pass in `agent-harness/`.

## Blocked by

None

## Source

- **Approval:** none in Spec Review; the owner approved the draft in chat on 2026-11-28 and asked to bypass Spec Review
- **Baseline:** None
- **Spec:** `specs/artifact-sharing/spec.md`
- **Scenarios:** share-01, share-02, share-03, share-04, share-05, share-06, share-07
- **Frames:** `share-create`, `share-open`, `share-stop`, `data-share-serve`
