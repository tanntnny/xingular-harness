---
id: ADR-0093
title: Configure the per-reply compaction guard
status: accepted
created: 2026-11-07
related: [ADR-0053, ADR-0081, PROP-0041, PROP-0046, INV-RUN-13]
supersedes: ADR-0053 (fixed third-compaction threshold), ADR-0081 (threshold unchanged)
---

# ADR-0093 — Configure the per-reply compaction guard

## Context

The work-slice guard ended a reply on the next tool call after three context-compaction events. That
threshold was hard-coded, while the rest of the default work-slice policy has no call, time or token
budget. Pi's Auto compaction setting controls when Pi compacts; it is a separate behavior from the
Harness guard that ends a reply after repeated compaction.

The guard applies to structured runs and native terminal replies. Its default must therefore belong
to the Harness and be shared by the terminal and App, across accounts and projects that use the same
state directory.

## Decision

- Set the default compaction threshold to four events per reply. Successful and failed compaction
  events both count. Once the threshold is reached, the next tool call ends the reply with
  `compaction-thrash` and the Harness writes its evidence-derived checkpoint.
- Persist the device-level default in `work-slice-settings.json` in the Harness state directory.
  `workSlice.settings.get` and `workSlice.settings.update` are the shared server methods; the
  terminal's `terminal.workSlice.settings.*` controls use the same store. Both Settings surfaces put
  the control under Context. The App does not mirror the value in App settings.
- Accept `maxCompactions` in the per-run `workSlice` policy and in `XINGULAR_WORK_SLICE`. Zero
  removes only the compaction threshold. It does not disable tool, time or token work-slice limits,
  other guard behavior, or stall detection.
- Preserve `workSlice.enabled: false` and `XINGULAR_WORK_SLICE=off` as switches for the whole
  work-slice guard. When a run supplies an explicit `workSlice` object, that policy takes precedence
  over launch configuration and uses the saved setting for omitted fields. Without an explicit
  policy, `XINGULAR_WORK_SLICE` overrides the saved default; otherwise the saved default, then four,
  applies.
- Resolve the policy once for a reply. A live terminal refreshes the shared default before a new
  user reply; terminal in-place and headless budget continuations carry the policy and compaction
  count with which the reply started. A setting change applies to later replies.

## Consequences

The default guard remains active without introducing a work-slice budget. A person can allow more
compaction events or set zero without changing Pi's compaction timing or disabling any other
protection. The persisted value is device-local, shared across accounts and projects using the same
state directory, and independent of the App's own settings file.

The fixed third-compaction threshold recorded in ADR-0053 and ADR-0081 is replaced. No run-record or
event schema changes; existing `compaction-thrash` outcomes remain readable.
