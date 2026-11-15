---
name: case-sweep
description: Sweep saved session cases for repeating Harness failures and propose source fixes.
---

# Case sweep

You are sweeping **saved session cases**: a person's note about what went wrong, the frozen
evidence of the settled runs, and their run ids. Find the patterns, explain the mechanism in source,
and write one report plus one design proposal per pattern. You do not edit product code.

A case is a person's judgement. A run that ended `completed` may still have done the wrong thing.
Do not dismiss a case because its status looks healthy.

## Inputs

- `cases_list` — all saved cases, or a focus. Read the note, tags, run count, last status and stop.
- `cases_read` — one case: the run summaries, each run's "what the person asked" and "what the agent
  was told", the refusal/denial events, and the frozen transcript. A long transcript returns one
  page and says where to continue with `offset`.
- `trajectory_read` — the full recorded events of one run id from a case. This is only readable when
  the run is in this session's recall scope (the same project, or this session). For a case from
  another project, use the frozen digest; say so rather than pretending you read the run.
- The source: `rg`, `read`, `find`, `ls` and `git log` in the owning checkout. The session's working
  folder is the default checkout. A case records its own working folder; a source checkout that
  matches is the best place to trace the mechanism.
- The references in this skill's folder: [failure-taxonomy](references/failure-taxonomy.md),
  [repo-routing](references/repo-routing.md), [proposal-drafting](references/proposal-drafting.md)
  and [report-template](references/report-template.md).

## Steps

1. **Read the cases.** Call `cases_list` (add the focus as `query` when one is given). If it returns
   no cases, stop and say so. If the focus names one case, skip clustering and diagnose that case.
   Otherwise group the cases by their notes, tags, stop codes, tools and the run sections. A group
   is a repeated symptom, not a repeated project.
   Done when every case is in a group or listed as unclassified.

2. **Pick representatives.** For each group, pick one or two cases: the clearest note, the most
   complete digest, or the earliest case that shows the symptom. Skim the rest; do not read every
   transcript in full. If a group has more than five cases, say how many and read two.
   Done when each group has a representative with a case id.

3. **Interrogate a representative.** Call `cases_read` with the case id. For the representative run:
   - compare the person's note (what they expected) with **what the person asked** and **what the
     agent was told** (the section table and bodies, the tools and contributions);
   - read the transcript for the moment it went wrong, and `trajectory_read` around that run id when
     it is in scope;
   - look for a missing, short or cut section, a missing tool, a refusal, a denial, a retry, a
     compaction, a stop code, or a reply that stopped early;
   - if the code in the checkout is newer than the run, run `git log --since=<run startedAt> -- <file>`.
   Done when every finding has a case id, a run id and either a `seq` or a source `file:line`.

4. **Classify.** Use [the failure taxonomy](references/failure-taxonomy.md). Say whether the outcome
   was intended (a guardrail or limit doing its job), a defect, a capability gap, a provider or
   environment problem, or model behaviour. State your confidence and the one piece of evidence that
   would change it. Done when each group has one class/code and one root cause; contributing factors
   are listed separately.

5. **Find the mechanism.** Search the owning source for the refusal text, the tool name, the prompt
   section id or the behavior you observed. Cite `path:line`, not a paraphrase. Read the spec page or
   `INV-*` that governs it. If you cannot find the mechanism, say so and mark the finding unconfirmed.
   Done when each non-intended group has a source citation or an explicit "unconfirmed" note.

6. **Route the fix.** Use [repo routing](references/repo-routing.md) and the family `AGENTS.md`. Name
   the repository, the files, the spec pages or invariants, and the test that would go red today. If
   the fix is a variant or prompt change, say so and route it to a variant through refinement; do not
   propose a Harness release for it.

7. **Write the report and proposals.** Write the report from
   [the report template](references/report-template.md) to
   `<workspace>/outputs/diagnoses/<YYYY-MM-DD>-case-sweep-<focus>.md`. For the most frequent
   non-intended patterns (at most three), write one draft proposal each using
   [proposal drafting](references/proposal-drafting.md). Do not change product code or tests. Never
   edit or delete a case. If the owning checkout is outside the workspace, write the draft under
   `<workspace>/outputs/proposals/` and name the target path instead of writing outside the workspace.

8. **Report in chat.** Give the case count, the groups with their counts and classes, the verdict for
   each group in one line, the report path and the proposal paths. Keep it under twelve lines. Say
   what you could not classify or verify.

## Boundaries

- **No product edits.** The output is a report and proposals. Committing, branching and implementing
  are the person's next ask.
- **No case edits.** A case is the person's evidence. You read it; you never rewrite its note or
  digest, and you never delete it.
- **Plan mode.** If plan mode is on, the sweep cannot write the report. Stop and tell the person to
  leave plan mode before running it.
- **Cross-project evidence.** The frozen digest is readable for every case; a run's trajectory is
  not. Do not claim to have read a run outside your scope.
- **Budget.** Prefer `cases_list` summaries and one representative per group. If the library is very
  large, tell the person the count and sweep the newest cases unless they say otherwise.
