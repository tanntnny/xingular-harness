# ADR-0116: Per-preset roles and preset inspection

Status: accepted

## Context

Chat, Code and Workbench shared one Role ("research, writing and coding") and differed only by a
two-line seeded c1. A person could not see which parts of the prompt were the harness's, the
preset's, their own or a plugin's, except per finished run (`context.attribution`).

## Decision

- Each preset has its own `PresetPrompt` in `src/presets/prompts/`: the opening of the Role section,
  and the seeds for c1, c2 and c4. The sentences about carrying the work out stay one shared text
  (`ROLE_TAIL`) so presets cannot drift. Autonomy, permission, steering, writing style and reporting
  stay one foundation text.
- `standardSections` takes the role from the session's preset. `compile()` resolves the preset from
  `launch.standard.preset`, else from a variant scope that is a preset id; a session with neither
  keeps the unscoped role.
- `presets.inspect` compiles the prompt a new session would get (through `sessionLaunch`, so the
  text is the real one) and attributes each section to an owner. It reads only; it seeds a preset's
  first variant if there is none, as a first session would.
- `presets.reset` commits the preset's default c1, c2 and c4 as a new version. `presets.seed`
  upgrades only a scope whose lineage is a single seed entry that is still the head.

## Consequences

The role is in the stable prefix (INV-PRM-2): the first request of a resumed session misses the
provider cache once after the upgrade. No delivery mechanics change. A person's edited variant is
never overwritten without `presets.reset`.
