# Artifact sharing

## Goal

Let a person open an artifact on another device, such as an iPad or a phone on the same Wi-Fi or
Tailscale network. A **share link** opens one artifact. Its page runs with its scripts, and its files
can be browsed. Today an artifact can be opened only inside the App (`xartifact://` →
`artifacts.read`) or read as text in the terminal's Artifacts page. Nothing serves it to another
device.

Later, the same links will reach friends through a cloud store. This spec keeps room for that
without building it.

See the [user flow](../user-flow.excalidraw), the [data flow](../data-flow.excalidraw) and the
[glossary](../GLOSSARY.md).

## Scope

- **In scope:**
  - making, listing and stopping a share link for one artifact (person actions only);
  - the network page server that serves it;
  - what a device sees: the page, its files and the file list;
  - the terminal surface: an Artifacts page action, a QR code and `artifacts:share`.
- **Out of scope:**
  - comments or edits from a viewer;
  - pairing devices;
  - cloud links;
  - HTTPS on the local network;
  - mDNS names;
  - the App's Share popover (App `specs/artifact-sharing`).

## Decisions

- **One link opens one artifact.** No page lists all shared artifacts.
- **Anyone with the link can open it.** A link holds an unguessable token (32 random bytes). There
  is no pairing step. Stopping the share makes the link dead at once.
- **A link follows the head revision.** When the agent or the person edits the artifact, reloading
  the page shows the change.
- **View and run only.** A viewer cannot write anything back. Every response for a share, not only
  the main page, carries a sandbox policy, so a page runs in an opaque origin. Inline and same-share
  scripts, styles, images and fonts load. A page cannot fetch, XHR or open sockets
  (`connect-src 'none'`), cannot load outside resources, and cannot read another share. A sandbox
  cannot stop a page from navigating away or opening a link; a viewer sees that as leaving the page.
- **Network only, never public.** Each share is on one kind of network, Wi-Fi/LAN or Tailscale,
  and its address is chosen the same way as remote control (`src/remote/addresses.ts`). The server
  runs at most one listener per kind, each on that one address and on one saved port shared by
  both. It never listens on every interface or on a public address. On Wi-Fi the traffic is not
  encrypted; Tailscale's is.
- **The token is the whole key.** It is part of the URL, so it can end up in the device's browser
  history, synced tabs, and, on Wi-Fi, in plain traffic. The Harness never writes request URLs to a
  log or a run record. The person's control is Stop sharing, which kills the link.
- **A person action, not a model tool.** Only a person can share, from the terminal, the App or
  the server methods `artifacts.share.create|list|stop|networks`. The agent gets no tool for it.
- **Shares outlive a restart.** Share records and the port are saved in the state folder
  (owner-only). After a restart a link works as long as the address and the port are unchanged.
  Otherwise the share stays, and its new URL is shown again.
- **Share records are the truth.** The share service alone writes the record's `sharedWith`
  mirror (`link:<shareId>`), through a store method for it. Writing it fires `artifacts.changed`.
  It makes no revision and does not change `updatedAt`.
- **What a link opens.** If the artifact's main file is HTML (a `web` page, or a legacy HTML deck),
  the link opens it. For any other type (`doc.md`, `deck.json`, `workbook.json` and so on), the link
  opens a generated read-only page with the title, the preview text if there is one, and the file
  list. A full viewer per type comes later.
- **Room for the cloud.** Each share records `scope: "network"`. A later `"cloud"` scope uses the
  same methods with another transport.

## Intended behavior

### share-01 — Share an artifact

The person chooses Share for one artifact, and may pick Wi-Fi or Tailscale ("auto" by default). The
Harness makes a share link and returns its address, such as
`http://192.168.1.20:47900/s/<token>/`. It also starts the page server if it is not running. The
artifact is then marked shared.

- **Check:** `artifacts.share.create { id }` returns `shareId`, `url`, `interface` and `address`.
  The URL's host is a private or Tailscale address. `artifacts.get` shows `link:<shareId>` in
  `sharedWith`. `artifacts.share.list { id }` returns the share, and the token appears only in its
  `url`. `artifacts.share.networks` names the kinds of network a link can be made on now.
- **Frames:** `share-create`, `data-share-serve`.

### share-02 — Open it on a device

A device on the same network opens the link. A `web` artifact shows its page, with scripts running
and its relative files (styles, images, scripts) loading. Any other type shows a read-only page with
the title, the preview text and the file list. `<link>/_files` lists every file of the head
revision, and each one can be opened or downloaded.

- **Check:** a GET of the URL returns the main HTML. Every share response (the main page, an
  asset, a second `.html` or `.svg`, and `_files`) has a `Content-Security-Policy` that includes
  `sandbox allow-scripts`, `connect-src 'none'` and `frame-ancestors 'none'`, plus
  `Referrer-Policy: no-referrer`. A request with `Origin: null` for a relative script module, a
  stylesheet, an image or a font returns its bytes and MIME type. `_files` lists the same paths as
  `artifacts.read`. A browser test (Playwright) opens a share page whose inline script, relative
  module and image all run or load, and whose `fetch()` is refused.
- **Frames:** `share-open`, `data-share-serve`.

### share-03 — The link follows the latest revision

After the artifact is updated, the same link serves the new head revision. The link does not change.

- **Check:** `artifacts.update`, then GET the URL again, and the body is the new content.
- **Frames:** `share-open`, `data-share-serve`.

### share-04 — Stop sharing

The person stops one share. The link returns "not found" at once. When no shares remain, the page
server stops listening.

- **Check:** `artifacts.share.stop { shareId }`, then GET the URL → 404, and `sharedWith` no longer
  lists it. After the last share stops, the port refuses connections.
- **Frames:** `share-stop`, `data-share-serve`.

### share-05 — Removing an artifact stops its shares

Removing (trashing) an artifact deletes every share for it. A trashed artifact is never served.

- **Check:** `artifacts.remove`, then `artifacts.share.list` has no share for that id, and its URL
  returns 404.
- **Frames:** `share-stop`.

### share-06 — No network to share on

When the computer has no private or Tailscale address, or not the kind the person picked, sharing
fails with a clear message, and no share is made. The message names Wi-Fi or Tailscale, like remote
control's, but does not point to `/remote-control`.

- **Check:** with an injected empty address list, `artifacts.share.create` fails with
  `remote_unavailable`, and `artifacts.share.list` is unchanged.
- **Frames:** `share-create`.

### share-07 — Wrong or forged requests are refused

The server answers only correctly addressed GET or HEAD requests for a live token:
- A wrong `Host` header returns 421, which blocks DNS rebinding.
- An unknown token returns 404.
- A path with `.` or `..`, an empty segment or a dot file returns 400. An artifact never holds a
  dot file (`reviewable/folder.ts`), so nothing it holds is refused.
- Other methods return 405.
- More than 20 unknown tokens in a minute from one client IP returns 429 for the rest of that
  minute.

- **Check:** one request per case returns the listed status. A spy on the artifact store shows that
  none of them called `read`.
- **Frames:** `data-share-serve`.

### share-08 — Links survive a restart

After the Harness restarts, the saved shares are served again on the same kind of address, on the
saved port if it is free. Then the old link still works. If the address or the port has changed,
for example on another Wi-Fi network, the old link stops working, and `artifacts.share.list` returns
the new URL for the person to share again.

- **Check:** with an injected address, create a share, restart the Harness, then GET the URL → 200.
  With the address changed (or the port taken) before the restart, `artifacts.share.list` returns a
  URL with the new address or port.
- **Frames:** `data-share-serve`.

### share-09 — Share from the terminal

On the terminal's Artifacts page, the actions for an artifact include **Share on network**. It shows
the link and a QR code to scan with the iPad. A shared artifact shows a "Shared" badge and offers
**Stop sharing**. `artifacts:share [search]` opens the same flow.

- **Check:** a terminal test chooses Share on network and sees the URL and QR lines. Stop sharing
  clears the badge.
- **Frames:** `share-create`, `share-stop`.
