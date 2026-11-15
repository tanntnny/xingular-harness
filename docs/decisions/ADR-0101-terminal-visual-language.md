---
id: ADR-0101
title: One visual language for terminal pages, lists and dialogs
status: accepted
related: [ADR-0004, ADR-0006, ADR-0028, ADR-0060, ADR-0080]
---
# ADR-0101 — One visual language for terminal pages, lists and dialogs

## Context

Terminal pages were drawn with a bold title over a rule, pill tabs on a filled bar, flat rules around
the search field, an amber rule above every block, a filled bar for each selected row, `●` and `○`
marks next to words, `✕` for failure, uppercase status words in the doctor table, and long hints. The
Claude Code plugins page set a different standard for the same job: one blue rule above the page, the
page name before its tabs, a rounded search box that changes colour when it is active, flush headings
in a lighter yellow for what needs attention, a `❯` gutter with no filled bar, and a glyph beside each
state. The person asked for that look across the full-screen pages and the other pages, and for the
information on them to be distilled.

## Decision

**One vocabulary for every surface.** A page, a centred dialog and a block draw the same parts in the
same order: an accent rule across the top, the header (the title in bold accent, then the tabs), a
blank row, the body, and a dim italic hint at the foot. A page has no closing rule and no rule above
the hint. The header wraps onto a second row before it collapses to `‹ Name 2/5 ›`. A centred dialog
keeps a two-cell inset on each side, has no vertical padding, and shows its hint. The shared code is
[`chrome.ts`](../../src/terminal/tui/chrome.ts).

**Only the search field draws a box.** It is rounded (`╭─╮`), grey while idle and the accent while the
list is focused or has a query. The count (`N of M`) appears only while a query narrows the list.

**No filled selection in lists or pages.** A selected row carries a chevron gutter marker and a light
accent label. Composer palettes, question choices and dialog editors use the same treatment; tab
strips retain their filled active tab.

**Glyphs come from one table.** [`glyphs.ts`](../../src/terminal/tui/glyphs.ts) defines `✓` done or on,
`✗` failed, `⚠` needs attention, `○` waiting or off, `●` live, `‖` paused and `!` stopped. Each glyph is
one cell wide, and a surface asks for a named state with `statusMark`, not for a glyph. `✗` replaces
`✕`.

**Colours.** The accent `#b3b9f4` is the rule, title, selected label and active search border. Attention
is `#f5c344`, error `#ed7482`, success `#6cb86e`, and muted text (headings, hints, the Type column and
"more below") `#999999`. The search border idle grey `#a8a8a8`, the pill and the tab text are page
colours with no theme token; they live in `PAGE_COLORS` and follow the appearance. The OpenTUI
syntax colours for code strings and numbers keep their earlier values, so code blocks do not change.

**Plugins, Installed.** Rows are grouped into *Needs attention* (untrusted code, a missing package, or a
part that failed; the heading is yellow), then *User* (the person's own plugins), then *Built-in*. Each
row has a glyph, a Name, a Type (Plugin, Skill, MCP, Command, Agent, Tool, Extension, Instruction or
Theme) and a Source. Settings and the package actions move into the plugin's Enter menu, with the same
confirmations as before. Install package, Review code trust and Review proposals stay in a trailing
*Actions* group. Rows that have no switch of their own, such as a package or a plugin with settings,
are still listed.

**Doctor.** Each finding shows one glyph in its status tone. The table header is removed, and the counts
line above names each status in words.

**Dead code is removed:** the component page with no route, and the legacy question picker and its
type module. The `TerminalQuestion` type moves into `runtime.ts`.

## Consequences

- This is a visible change to every terminal surface. The `No box` rule in
  [the terminal spec](../terminal-tui.md#blocks-and-pages) now has one exception, the search field, and
  the spec pages and [`parity.md`](../parity.md) describe the new vocabulary.
- The Plugins Installed grouping and the moved actions change behaviour for the person, not only the
  look. Every action that was reachable is still reachable, from the plugin's own menu.
- The light palette is a Pi-theme variant. The OpenTUI chrome stays on the dark palette; the
  disagreement with the spec is recorded under Known drift.
- `selection.ts` and the four `--data-1..4` series colours are unchanged, so the App's tokens still
  match.
- Pixel values are measured from the reference page and stored as constants. A terminal that draws
  `⚠` or `✗` two cells wide would misalign a column, so the glyph table is the single place to change.
