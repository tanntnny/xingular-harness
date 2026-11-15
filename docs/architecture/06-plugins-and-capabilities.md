# 06 Plugins and capabilities

## Purpose

A *plugin* is a bundle with a title, a description and contributions: instructions, skills,
commands, subagent profiles (`agent`), tools, connections, code (a Pi extension) and themes. A Pi package is a plugin as it is;
so are the harness's own parts, the application's parts, a person's registry, the folder every
account shares, and what a working folder brings. This part decides what a session loads, who has
what switched on, which code may run, and what reaches one caller. A *capability set* is the
callable result for one run.

## Components

| Type / function | Module | Role |
|---|---|---|
| `Plugin`, `Contribution`, `PluginDescriptor`, `CONTRIBUTION_KINDS`, `PLUGIN_SOURCES` | `plugins/types.ts` | The model of a plugin and what it brings. |
| `Plugins` (`loading`, `loaded`) | `plugins/plugins.ts` | Chooses the paths a session or terminal loads; records what each extension registered. |
| discovery | `plugins/discover.ts` | Finds items with Pi's own resolver, which runs no extension code. |
| attachments (`load`, `save`, `attached`, `decided`, `set`) | `plugins/attachments.ts` | The one store of what is switched on, per scope. |
| `BuiltinPluginRegistry`, `BuiltinPluginModule` | `plugins/builtinRegistry.ts`, `plugins/builtin.ts` | Registers built-in modules and their descriptors, world parts, server handlers and plugin-owned terminal commands. Harness core commands live in `commands/registry.ts`, shared by both surfaces. |
| `HARNESS_PLUGINS` | `plugins/builtin.ts` | Descriptor view of the registered Harness parts and feature plugins. |
| `FIRST_PARTY_PLUGINS` | `plugins/firstParty.ts` | `output-trim`, `budget-guard`: inline extensions shipped switched off. `lessons`: switched off; its contribution turns on reflection after a run (page 08, PROP-0008) and loads no Pi code. |
| `Hooks` | `plugins/hooks.ts` | Runs a package's hooks file after a write. |
| install / trust | `plugins/install.ts`, `plugins/trust.ts` | Install through Pi's package manager with scripts off; trust code by hash. |
| proposals | `plugins/proposals.ts` | Validate and store inert proposals; preview, reject or accept a hash-bound review. |
| inventory / api | `plugins/inventory.ts`, `plugins/api.ts` | `plugins.list`, `plugins.inventory`, attach, trust. |
| capability api | `capabilities/api.ts`, `capabilities/types.ts` | `list`, `resolve`, `toolIntersection`, `inventory`, `attach`. |
| run snapshot | `capabilities/runSnapshot.ts` | `freezeRun`, `loadRun`, `capabilitySet`. |

## Contracts

- **Loading.** `Plugins.loading({ cwd, agentDir, caller, contributions, install? })` returns
  `extensionPaths`, `skillPaths`, `promptPaths`, `themePaths`, `profilePaths`, `builtins` (legacy shape; no Pi CLI built-ins selected), `hooks`,
  `found`, `detached`, `projectCode`, `packageCode`. `profilePaths` are read by the harness for
  subagent profiles (page 02); Pi is never given them. A session opens Pi with its own discovery off
  and only these paths; a terminal receives them as `--extension`, `--skill`,
  `--prompt-template` and `--theme` after `--no-extensions --no-skills --no-prompt-templates
  --no-themes`. Pi still reads `AGENTS.md` and `SYSTEM.md` itself.
- **Surface metadata (PROP-0040).** `PluginDescriptor.surfaces` and `Plugin.surfaces` optionally
  carry `{ preferred: 'host', terminal: 'fallback' | 'unavailable', note: string }`.
  `plugins/surfaces.ts` formats the note and badge. Inspection explains what the host adds and
  what the terminal does instead; this is not a category, attachment switch or permission.
- **Shared resources (PROP-0040).** Both surfaces load Harness-selected resources and enabled
  first-party hooks, including output trim and budget guard. Terminal preparation exposes these
  through its protected bridge. Pi CLI-only llama.cpp, codemode, tool-search and MCP built-ins are
  not selected or advertised as extra terminal capabilities. This does not remove Harness MCP.
- **Attachments.** `config/plugin-attachments.json` holds `global`, `agents`, `projects` (each
  `{ on, off }`) and `settings` per plugin. The narrowest scope that says something wins: agent,
  then project, then everywhere. With no entry an item keeps its default.
- **Package metadata.** A Pi package may declare `"harness": { "extends": [...], "hooks": "./hooks.mjs", "commandPrefix": "my-tools", "defaultPrompt": "review", "agents": "./agents" }`.
  `defaultPrompt` names one of that package's prompt templates as the target of `/<owner-prefix>:`;
  it is not a path or an arbitrary command. Without a valid, unambiguous owned target, it must not
  route to another owner's template or guess a default (ADR-0061).
  A package without a `package.json` name is named, described and versioned by the first of
  `plugin.json`, `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, so an agent plugin
  written for other harnesses installs as it is. The first of those manifests that declares
  `skills` (a path or a list of paths) also brings those skill folders as package skill
  contributions, so a plugin laid out for another harness contributes the skills it declares. A
  declared path must stay inside the package, and a symlinked skill folder is skipped. Pi's own
  `skills/` folder and `package.json` manifest take precedence, and a package whose settings entry
  names skill patterns is left to that filter.
- **Skill installation routes.** A skill reaches a run as text from the working folder's `.pi/skills`
  or `.agents/skills` (walking up to the repository root), the OS user's `~/.agents/skills`, the
  state's `accounts/_shared/pi/skills`, a package's `skills` or a foreign manifest's declared paths,
  or the pinned variant's `skills`. A model may write the first two; `~/.agents` is outside the
  workspace, so a write there needs the person's approval. Variant, library, Marketplace and package
  installs change committed state and are person acts. `/skills` manages reusable skill and rule
  resources, `/variant:` inspects versions, `/plugins` manages plugin state, and `/marketplace`
  (`/hub` alias) manages catalog and marketplace receipts. A variant holds `SKILL.md` and flat
  `scripts/` files only. `plugins.install` takes a
  package address: a GitHub or GitLab `tree`/`blob` page address is refused with the repository
  address and these routes. The install guidance lives in the release-owned `plugin-authoring`
  skill, not the always-on prompt ([STUDY-0005](../study/STUDY-0005-skill-installation-guidance.md)).
- **Package subagent profiles.** An installed package's agents folder (`agents/` unless
  `harness.agents` names another) brings each Markdown file whose frontmatter has a `name` and a
  `description` as an `agent` contribution (at most 50). It is text: it needs no trust and follows
  its switch like a skill. The profile is named by its frontmatter, not its file. Fields only other
  harnesses understand are dropped (`agents/profiles.ts`, `parsePackageProfile`): their tool names
  are translated (`Read`→`read`, `Glob`→`find`, …), a model without a provider is left to the
  parent, `plugins` and `variant` are never taken, and a tool list of which nothing translates
  keeps the child read-only. A package profile never replaces a built-in, person's, project's or
  variant's profile of the same name; the listing reports it as a problem instead.
  `commandPrefix` is optional; in the terminal, commands otherwise use a normalized package name as
  their owner prefix. Prefixes use lowercase letters, digits and hyphens, starting with a letter;
  `plugin` and `skill` are reserved. Package-owned prompt templates share the package's command
  namespace with its extension commands; prompts discovered by a loose extension use that
  extension's namespace. Neither is exposed as a bare plugin alias. Standalone prompt templates
  retain their existing form. See page 11 for routing and collision rules.
- **Release-owned REA plugin.** `rea` ships switched off and owns a version-matched upstream skill and local MCP server. The plugin attachment controls both for each caller; the server is a virtual connector, never a saved `connections.json` entry. Its calls use the connected-apps broker and approvals. Its `callTimeoutSeconds` plugin setting defaults to 450 seconds. Enabling the plugin grants no tool permissions.
- **Release-owned tldraw plugin.** `tldraw` is disabled by default and owns a skill and virtual local MCP connector, scoped and frozen like REA. The pinned optional MCP package and export CLI are installed with the Harness's optional dependencies; enabling the plugin does not install, download, or grant permissions. Every MCP call requires approval. The broker exposes only the MCP server's four read operations because its shape-writing operations can produce invalid tldraw records. The MCP process runs with the user's OS permissions and accepts absolute paths outside its default folder; its file validation is structural only. The export CLI needs its Puppeteer browser and a supported Node version; installs that omit optional packages or lifecycle scripts may leave it unavailable. An existing Hub-owned `tldraw-skill` is not removed automatically; the selected built-in skill takes precedence over discovered skills, while a pinned variant skill still wins.
- **Release-owned inspection skill.** The `tui-inspection` built-in plugin owns the on-demand `tui-inspection` skill. Its switch uses the existing attachment store and its selected contribution enters the frozen capability set. Structured runs and terminal preparation load it only when selected; a same-named pinned variant skill wins independently. Its optional external inspection tool is never downloaded automatically.
- **Release-owned session meta.** The `session-meta` built-in plugin ships switched off and optional. It owns `case_save`, `cases_list`, `cases_read`, the `/session-meta:` commands and the `case-sweep` skill. Its switch uses the attachment store; the selected tools and skill enter the frozen capability set. Enabling it grants no tool permission: saving writes only the local case store (page 08), and the sweep reads cases and source and writes a report and proposals. No external devkit plugin is needed.
- **Installed package recovery.** Plugin listing keeps configured or Marketplace-receipted package sources visible when no contribution can be discovered. The recovery row cannot be enabled and names its source; receipt-owned removal and update checks use that source, not a potentially colliding manifest name.
- **Web artifact builder.** The release-owned `web-artifacts-builder` skill is available on demand in structured and terminal sessions as the default workflow for Web artifacts. A pinned variant skill with the same name wins. The skill grants no filesystem, network, artifact-tool or other permission. Its upstream scripts and Apache-2.0 license ship with it.
- **Plugin authoring.** `plugin_propose` creates a pending proposal, not an installation. The
  release-owned `plugin-authoring` skill is available on demand in structured and terminal sessions;
  a pinned variant's skill of the same name wins. It adds no trust or permission
  ([ADR-0045](../decisions/ADR-0045-default-plugin-authoring-skill.md)).
- **Proposal review.** `plugins/proposals.ts` validates a lowercase package name, nonempty description,
  and 1–100 UTF-8 text files (256 KiB each, 1 MiB total). It accepts `README.md`, extensions
  (`.ts`, `.js`, `.mjs`), Markdown skills, prompts and agents, and JSON themes in their respective
  directories; paths must be safe and cannot contain `.git` or `node_modules`. A
  `skills/<name>/SKILL.md` needs matching name and nonempty description frontmatter. The Harness
  generates `package.json`; it is not supplied by the proposal. Preview revalidates the stored data
  and computes SHA-256 over name, description, generated manifest and sorted file entries. Accept
  and reject require the current preview hash and pending status; stale reviews fail.
  Acceptance rechecks after adoption and listing, refuses an existing package name or already-trusted
  identical package code, stages and publishes under `<data root>/plugins/<name>`, clears old
  attachment decisions for that package and explicitly switches it off globally. It grants no code
  trust or permission; reject retains the proposal as rejected. These are trusted caller review
  operations, not model tools. See [ADR-0046](../decisions/ADR-0046-hash-bound-plugin-proposals.md).
- **Hooks.** A package declares `"harness": { "extends": [...], "hooks": "./hooks.mjs" }`. Events:
  `wiki.page.saved`, `history.run.ended`. A hook has 30 seconds; its errors are kept in
  `plugin-hooks.json`. `ctx.call(connection, tool, args)` reaches only a connected app that is on
  for everyone, and only a tool marked to run without asking.
- **Optional plugins.** A built-in plugin that ships dormant may carry
  `PluginDescriptor.optional`: `useWhen` (one line, release-owned), `risk`, `requires` (other plugin
  ids, no cycles) and `enable` (`attach`, the plugin switch, or `setup`, a person-only step). It is
  data only; whether it could work now is `BuiltinPluginModule.availability`, which spawns nothing
  and asks nothing. `BuiltinPluginRegistry` validates the block when it is built
  (`plugins/optional.ts`). `optionalManifest` depends only on what the release ships, never on what a
  person switched on, so text built from it may sit in the stable prefix (`INV-PRM-2`). The block
  grants nothing: enabling still adds no tool approval or code trust (`INV-CAP-3`). `rea`,
  `tldraw`, `lessons` and `desktop` (page 13) carry the block today. `Plugin.optional` in `plugins.list` adds the live `availability`;
  the terminal shows it as a row badge and a sentence in the description. The agent reaches these
  plugins through `request_capability` (page 07), owned by the required `capability-requests` plugin.
- **Contribution switches are strict.** `CapabilitySet.contributions` lists what is switched on, so an
  empty list means nothing is on and nothing gated by a contribution is callable, world tools
  included (`World.provider`, `World.browserToolsForSession`). A host that resolves no contributions
  at all (an embedder without a capability resolver) says so with `unfiltered: true`; two sets stay
  unfiltered under `toolIntersection` only when both are, and an explicit request narrows an
  unfiltered set. The marker is recorded in `capabilities.json`; a record from before it is read as
  unfiltered when it has no contributions, as it behaved then.
- **Capability set** (`CapabilitySet`): `{ version: 1, tools, connectors, contributions, unfiltered? }`.
  `capabilities.resolve` returns the set available to a caller; `capabilities.intersect` /
  `toolIntersection` narrows it for a child. The required `ask-user` plugin remains attached, but its
  `ask_user` tool is included only for an attended plan run or a continuation pinned with that
  capability. Automatic or refinement-triggered continuations with it are rejected rather than
  weakening the frozen set. The `side-questions` descriptor owns the fixed instruction for the
  restricted side-question run; it has no tools, providers, connectors, subagents or variant code
  (PROP-0019). In plan mode, delegation is limited to research children: the resolved profile must
  have explicit tool and plugin allowlists confined to the research set, and the child's frozen
  capabilities are intersected with the parent and profile. A profile name or its instructions alone
  never grants eligibility (INV-RUN-8).

## Invariants

- **INV-PLG-1** The harness is the only loader. A session or terminal loads exactly what
  `Plugins.loading` chose, with Pi's discovery switched off. Never pass a session a loader that
  discovers on its own.
- **INV-PLG-2** Code waits for trust. A working folder's `.pi/extensions` and the packages its
  settings name are trusted together; each installed package is trusted on its own. Trust is a
  hash of the files; a changed file asks again. A loose file a person put in the shared
  `extensions/` folder needs no trust. Text contributions always load.
- **INV-PLG-3** Installing runs no code (`npm_config_ignore_scripts`). A package arrives switched
  off and, if it has code, untrusted. Installing grants no attachment, trust, credential or
  permission.
- **INV-PLG-4** The approval gate is the last extension to see a tool call (page 07, `INV-GATE-2`).
  A plugin that changes a call's input does so before the gate sees it.
- **INV-PLG-5** Everything model-visible belongs to a plugin. A new prompt section, tool group or
  tool is declared by a `PluginDescriptor` (`plugins/builtin.ts` for the harness's own), or
  `plugins.inventory` reports it as `unattributed`.
- **INV-PLG-6** One store says what is switched on: `plugins/attachments.ts`. A new kind of
  switchable thing gets a default and is read with `attached`; no second enablement file.
- **INV-PLG-7** A hook is told, never asked. Hooks run after the write, in the background; a write
  never waits for a hook and a hook's failure never reaches it. A new write point that should be
  heard calls `noteChange` (`core/changes.ts`). No hook may stop or change a write.
- **INV-PLG-8** A hook runs only while its plugin is on for everyone and trusted, checked before
  each delivery. A working folder's package cannot bring a hook.
- **INV-PLG-9** Unattended runs load no extension found on disk (`INV-RUN-5`). The harness's own
  parts are required and refuse to be switched off; switching something on grants no permission.
  A side-question run also has no variant plugin code or tool guidance (PROP-0019).
- **INV-PLG-10** Every Harness-managed built-in feature is registered by `BuiltinPluginRegistry`.
  Its descriptor, world tools, server handlers and any plugin-owned terminal commands share one
  owner. First-class Harness terminal commands are registered by the terminal command registry and
  do not depend on a feature plugin's command metadata or attachment state. A module's world part
  releases resources through the existing session and Harness lifecycle. This registry does not
  load third-party Pi code or bypass its trust checks.
- **INV-PLG-11** Built-in plugin categories are a documentation ownership taxonomy. They are not a
  `PluginDescriptor` field, a public response field or a second attachment scope.
- **INV-PLG-12** Plugin command ownership includes plugin-owned prompt templates. An owner prefix
  identifies exactly one owner; prefix collisions between owners and duplicate routes within an
  owner fail closed with owner diagnostics, including collisions between a template and an extension
  command. Package `harness.defaultPrompt` can select only its own unambiguous template for the
  namespace root. Ownership does not change attachment, code trust or permission rules.
- **INV-PLG-13** A marketplace snapshot is fetched by full commit from an allowed host, extracted by
  the bounded link-free extractor into a private folder, checked against the reviewed commit, and
  digested before it is put in place; it runs no code and arrives switched off and untrusted. It is
  trusted only while its folder matches the receipt's digest.
- **INV-CAP-1** A capability set only narrows. `intersect` never adds access; a run's set is
  frozen when it starts (`INV-RUN-2`). An agent profile's `plugins` list keeps only the parent's
  contributions of those plugins (required plugins always stay) and drops the tools they own; it
  never adds one (PROP-0029).
- **INV-CAP-2** The capability contract is generic. It names no application task, role or UI
  concept.
- **INV-CAP-3** A capability set says what may be called, not whether a call may run. The gate
  still decides each call.

## Data

```text
<data root>/config/plugin-attachments.json     (registry-enabled.json read until the first change)
<data root>/plugins/<name>/                     packages kept with the data; removal moves to trash/plugins/
<data root>/plugin-proposals/<id>.json          proposed text, hash and review status
<state dir>/plugin-trust.json                   trusted code, by hash
<state dir>/plugin-registered.json              what each extension registered last time
<state dir>/plugin-hooks.json                   hooks and their last run
<state dir>/accounts/_shared/pi/                settings and packages shared by every account
```

## Source map

`src/plugins/*.ts`, `src/capabilities/*.ts`, `src/core/changes.ts`.

## Built-in ownership taxonomy (PROP-0020)

These categories make ownership visible in docs and source layout. They do not change plugin
metadata or availability:

| Category | Features | Foundation boundary |
|---|---|---|
| Foundation | Accounts, sessions and run recording, prompt and variant validation, gate, plugin loading/trust/attachments, resource browser, server and terminal frameworks | Release-owned infrastructure and security contracts |
| World | Web search/read tools, browser tools, page annotations | The isolated browser engine and network policy remain Foundation services |
| Memory | Wiki, history and trajectory | Storage and run records remain Foundation-owned services |
| Automation | Subagents, ask-user, todo, lessons and refinement | Run lifecycle, capability narrowing and approval gate remain Foundation-owned |
| Integrations | Connected apps/MCP and Hub | Connector credentials and plugin installation remain behind Foundation services |
| Operations | Doctor, worktrees and usage | Diagnostics, repository operations and usage analytics remain Harness-managed services |

## Terminal plugin and resource inspection

The broad `/harness` browser joins saved plugin/contribution metadata with actual session skills and
tool registration. A saved on/off state does not prove a resource loaded; origins and owners
distinguish same-name resources. `/plugins` presents Discover, Installed, Marketplaces, Errors and Stats in one
page; trust and proposal review are reached from Installed. Discover lists one flat two-line row per
catalog entry, filtered by marketplace with `ctrl+s`, and Errors lists parts that failed to load. `/marketplace` (alias `/hub`) opens the
same manager. The existing plugin services handle switching, trust, settings, package installation,
update and removal. Marketplace-owned package removal through `plugins.remove` delegates to Hub so
the exact receipt and its resources stay consistent.

Claude Code marketplaces come from three places. The Harness ships with two built in,
`anthropics/claude-plugins-official` and `anthropics/skills`; removing one only hides it, and adding
its source again (or "restore") shows it. A person may add others from a GitHub repository, a public
`raw.githubusercontent.com` manifest, or a local directory or manifest. A manifest is untrusted
data and reading it runs no code. Marketplace entries are cached per device, are read only when the
person refreshes, and survive failed refreshes; removing a marketplace does not uninstall its
receipts. A GitHub marketplace is read at one commit, learned from the repository archive's global
header, and every relative plugin path is pinned to it, so a version names exact bytes.

What installs, by source: an exact-version npm package on the default registry; a GitHub repository
pinned to a full commit; and, as an immutable snapshot (`snapshot` delivery), a sub-folder of such a
repository, a relative path in a commit-pinned GitHub marketplace, or any of these whose marketplace
entry declares skills, commands or agents (ADR-0100). A snapshot is the plugin's folder from the
commit's archive, extracted by a bounded extractor that writes only plain files, refuses links and
unsafe or colliding paths, and checks the archive names the reviewed commit. It lives in
`<data>/hub/snapshots/<receipt name>/`, its tree digest is in the receipt, and it is `installed`
only while the folder still matches that digest. A folder with no plugin manifest gets one written
from the entry, and `strict: false` makes the listed skills the whole set. Relative paths in a local
marketplace, `command` and `archive` sources, custom registries, floating npm and unpinned GitHub
sources are listed with a warning and refused, writing no package or receipt. The only download hosts
are `raw.githubusercontent.com` and `codeload.github.com`. Receipts retain the original marketplace
and plugin source alongside the managed package source. Marketplace source changes share the Hub
installation locks. A Claude listing's internal catalog version includes a digest of its entry, so
changed metadata or source cannot be installed through an earlier selection with the same advertised
version. Skills, commands and agents declared in a marketplace entry reach the loader only through
the written manifest of a snapshot.
Claude plugin compatibility is partial. The loader discovers default and declared skill folders,
file-backed command paths as prompt templates, and default or declared agent Markdown files as
package profiles, including nested agent directories up to eight levels and 50 files. Claude command
and agent declarations replace their default directories; skills are additive. Agent names use Harness
profile names rather than Claude-qualified names; collisions are reported. Inline or named command maps are not supported. Paths are constrained to the package and observed symlinks are skipped, but path-based checks and later reads do not prevent concurrent replacement (D-39). Existing attachment, trust and gate rules
apply; text uses Harness and Pi semantics, not all Claude frontmatter, substitutions or permissions.
Simple Claude HTTP or SSE MCP definitions with a credential-free HTTPS URL are offered as inert setup
recipes in terminal `/mcp` and App MCP management; they are never connected or configured by discovery.
Definitions with headers, environment, commands, URL parameters or other fields remain inactive. The plugin listing
reports unsupported hooks, other MCP forms, LSP, settings and other detected components as an inactive
compatibility diagnostic; none is executed or configured by discovery. Installation
still arrives switched off and code is untrusted. (PROP-0013, PROP-0047, ADR-0092, ADR-0100.)

### Claude Code input compatibility

Claude package and marketplace formats are compatibility inputs, not an alternate runtime. A
marketplace preview can classify only fields present in the marketplace entry; package-manifest
warnings appear after package discovery. This table describes the Harness loader, not support by
Claude Code itself.

| Area | Supported | Inactive or ignored | Refused or omitted |
|---|---|---|---|
| Plugin metadata | `name`, `description` and `version` may fall back to `plugin.json`, `.claude-plugin/plugin.json` or `.codex-plugin/plugin.json` when `package.json` has no name; Claude `commands`, `agents` and `skills` path declarations are read. | Unknown Claude metadata is ignored; `defaultEnabled` does not override Harness attachments. Skills, commands and agents declared only in a marketplace entry reach the loader through the manifest written for a snapshot; for other sources they are reported but are not loader paths. | Invalid or unsafe relative declarations are omitted and diagnosed. |
| Commands | File-backed Markdown in default or declared command folders becomes a Pi prompt template; discovery reads top-level Markdown files only, up to 50. | Inline/named command maps and Claude-specific command substitutions are not interpreted. | Invalid or unsafe paths are omitted. |
| Agents | Markdown profiles with `name` and `description`; a bounded subset of tool fields is translated into Harness profile fields. | Claude-qualified naming, `plugins`, `variant` and unsupported profile metadata do not carry over; collisions are reported. | Profiles with `disallowedTools`, whose restrictions the Harness cannot enforce faithfully, are rejected. |
| Skills | Default and declared folders contribute text skills; a manifest with `strict: false` and a `skills` list (a marketplace skill bundle) contributes only the listed skills; foreign declared folders are bounded to two directory levels and 100 skills. | Claude-specific frontmatter, substitutions and permission behavior are not guaranteed; Harness and Pi rules apply. | Invalid paths and symlinked resources observed during discovery are skipped. |
| Hooks | None from Claude hook declarations. A separate `harness.hooks` declaration is governed by Harness trust and attachment rules. | Claude `hooks` metadata and `hooks/hooks.json` remain inactive. | Claude hook commands are never executed. |
| LSP | None. | `lspServers` and `.lsp.json` are diagnosed and remain inactive. | LSP servers are not launched. |
| Settings and other components | No Claude plugin settings, output styles, workflows, channels, themes, monitors, evaluations or dependencies are loaded. | Detected declarations are reported as compatibility warnings; `defaultEnabled` is ignored. | No component code or setup command is run from these fields. |
| MCP servers | A `type: http` or `type: sse` server with an HTTPS URL can become an inert setup recipe when it has no credentials, query, fragment, non-default port or interpolation. | Discovery never saves, connects or grants approval; recipes require explicit review and save in terminal `/mcp` or App MCP management as disabled configurations. | Definitions with headers, environment, commands or other fields are omitted. |
| Marketplace sources | Exact-version npm on the default registry; GitHub sources pinned to a full commit; sub-folders and relative paths of a commit-pinned GitHub marketplace, as immutable snapshots (ADR-0100). Two Claude marketplaces are built in and can be hidden and restored. | Unsupported entries remain inspectable with a warning. | Relative paths in local marketplaces, command/archive sources, custom registries, floating npm, unpinned GitHub sources and non-GitHub hosts are refused. |

Manifest files are size-bounded and opened without following a final-component symlink; parent
directory symlinks are rejected when checked. The path-based check/open and resource check/use
sequences are not descriptor-relative, so they do not close a same-user concurrent replacement race
(D-39). The local marketplace manifest reader has the same limitation; Hub receipt operations and
crash recovery have the separate limits in D-38. These reads treat manifest and marketplace contents
as data and do not execute them.
