# ADR-0104: Session cases are a dedicated store of a note, a frozen digest and run ids

## Context

Run records are already the canonical, append-only evidence of a conversation
(`src/sessions/runStore.ts`), and every finished run is indexed for recall. A person still has no
place to say *what went wrong* about a conversation, and no curated evidence set for a later sweep.
The external `xingular-devkit` plugin diagnoses single runs and recent runs by time, but it keeps no
saved cases and its sweep is not curated. The person asked for a command that saves the current
conversation with a note and a second command that sweeps the saved cases and proposes source fixes.

## Decision

Add `cases/`, owned by `src/cases/` and exposed by the built-in, switchable `session-meta` plugin.

- A case is `<data root>/cases/<id>/case.json` plus `transcript.md`. `case.json` holds the person's
  note, tags, the project and session ids, and a summary of every kept run (status, stop code, model,
  variant, section table, tools, request, last reply, refusals). `transcript.md` holds the note, the
  run index, each run's bounded context sections and the rendered, redacted events.
- `cases.save` resolves the conversation from a run id, a session id or a native history id, keeps
  every settled, top-level run that is not an internal `probe`, `improver` or `reflection` run, and
  excludes a reply still in progress. The digest is written once; a later reply does not change it.
- `cases.list`, `cases.read` and `cases.remove` are the read/removal surface. Removal moves the case
  folder to `trash/cases/`; it never removes a run. `case_save`, `cases_list` and `cases_read` are
  the model tools; `case_save` is not read-only. `/session-meta:` and the App's Cases page are the person's
  surfaces; the `case-sweep` skill is the sweep procedure.
- The `cases` table in `index.sqlite` is derived from the case files and rebuilt on `open` and
  `rebuildIndex`. Files remain canonical (INV-STO-2, INV-CASE-4).
- A case is evidence, not an instruction. It reaches a prompt only as a tool result or a person's
  command (INV-CASE-1). The digest carries the redaction and credential-marker removal that
  `trajectory.read` and the Wiki use.

## Consequences

- A new top-level data folder, a new index migration, a new built-in plugin and a new App Cases
  destination. The terminal page and the App page are the two surfaces.
- Cases are readable across projects, but a run's full trajectory still follows recall scope. A
  sweep from another project reads the frozen digest; it says so rather than claiming to have read
  the run.
- The digest is bounded. The run record remains the complete evidence, and the case names the run
  ids it froze.
- The sweep writes a report and design proposals only. It never edits product code, case notes or
  run records.
- The `xingular-devkit` plugin is no longer required for this workflow; the `case-sweep` skill is
  self-contained, so the devkit can be retired in a later phase.

## Alternatives

- **Wiki notes under `library/cases/`.** Versioned and already browsable, but a case is evidence with
  a long transcript, not reference prose; it would clutter the Wiki pointer and search, and the
  Wiki's 400,000-character and credential checks are the wrong fit for a frozen digest.
- **A note file inside `runs/<id>/`.** A session spans several runs, and a new file in a run folder
  is an architecture change with no natural place for a person's note; the run record would also be
  the wrong owner for a curated judgement.
- **A plugin-only workspace folder (`outputs/cases/`).** Installable without Harness changes, but the
  case library would be per project, outside the Harness's storage and unavailable to the App page;
  saving would need filesystem writes outside the workspace or a model following a script.
