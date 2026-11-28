# Experiments

## Goal

Run an agent's versions against saved cases in isolation, and record what each trial cost and how it
did, so a person can compare versions and watch the metrics change as an agent is refined. Today the
Harness can only run a model-free matrix from the command line, and no run carries a success measure.

See the [user flow](../user-flow.excalidraw), the [data flow](../data-flow.excalidraw) and the
[glossary](../GLOSSARY.md).

## Scope

- **In scope:**
  - cases and their checks;
  - starting, watching and cancelling an experiment;
  - isolation;
  - per-trial metrics and checks;
  - the cost cap;
  - results;
  - the trend along an agent's history;
  - the wall between check results and refinement;
  - the terminal surface.
- **Out of scope:**
  - frozen benchmarks and their graders, which stay in Evaluation (`xeval`);
  - refinement's own blind loop.

## Decisions

- **An experiment** is one agent and its versions × cases × repetitions × one model and effort.
- **Each trial runs in a throwaway workspace** made from the case's snapshot, with the probe trigger,
  the same way refinement probes run. Trials never touch the person's sessions, projects or Wiki.
- **Each trial records:**
  - the build;
  - tokens, requests, cost, time to first token and wall time;
  - the stop code;
  - tool errors;
  - whether it finished with a reply (`ok`) and whether it delivered;
  - each check's result.
- **There are three kinds of check:**
  - **command**: its exit code in the trial's workspace;
  - **file**: the file exists, or matches a pattern;
  - **rubric**: questions answered by the experiment's model, with the answer and its reason.

  Checks belong to the case and are versioned with it. A trend never mixes check versions.
- **Check results stay in experiment records.** They never enter refinement evidence, improvers or the
  blind selector. The existing leak tripwires enforce this.
- **Cost:** every experiment has a required cost cap. When the spend reaches it, running trials are
  interrupted and no new ones start. The start request shows an estimate first.
- **Why this lives in the Harness:** in-product case checks are Harness verification. The family
  `AGENTS.md` records this exception to "grading goes to Evaluation".

## Intended behavior

### exp-01 — Save a case

You can turn a finished run into a case. A case keeps the request, the attachments and the workspace
snapshot. You can name it, add notes and add checks. Editing its checks makes a new case version.

- **Check:**
  1. Save a case from a run: it lists its request and snapshot.
  2. Add a `file` check: the case is at version 2, and version 1 is kept.
- **Frames:** `experiment-run`, `data-experiment`.

### exp-02 — Start an experiment

You start an experiment with these choices:
- one agent and one or more of its versions or drafts;
- one or more cases;
- repetitions (1–5);
- a model and effort;
- a cost cap.

The start request returns an estimate (trials × the cases' recorded cost) before anything runs, and
refuses to start without a cap.

- **Check:**
  1. Start with 2 versions × 2 cases × 1 repetition: 4 trials are planned and the estimate is shown.
  2. Start without a cap: refused.
- **Frames:** `experiment-run`, `data-experiment`.

### exp-03 — Trials run in isolation

Each trial uses a fresh copy of its case's workspace and the exact build chosen. Nothing a trial does
reaches the person's data. A trial that fails to start is recorded as failed with its error, and the
experiment continues.

- **Check:**
  1. Run an experiment: the person's sessions and Wiki are unchanged.
  2. Every trial's run record has the probe trigger and the chosen build.
  3. A trial on a case with a missing snapshot is recorded as failed, and the rest run.
- **Frames:** `data-experiment`.

### exp-04 — Metrics and checks per trial

When a trial ends, its metrics are read from its run record and usage events, and the case's checks
run in its retained workspace. The experiment's results list every trial with its metrics and check
results. They also give a summary per version: the mean and range of each metric, and the check pass
rate.

- **Check:**
  1. A trial that writes the required file passes its `file` check.
  2. A trial that does not, fails it.
  3. The summary's pass rate for each version matches its trials.
- **Frames:** `experiment-run`, `data-experiment`.

### exp-05 — The cost cap stops the experiment

When the experiment's spend reaches its cap, running trials are interrupted and recorded as stopped by
the cap. No new trial starts. The experiment ends as partial, with the results it has.

- **Check:** set a cap below the cost of two trials. The experiment ends partial, its spend is at most
  the cap plus one in-flight request, and the remaining trials are marked not run.
- **Frames:** `experiment-run`.

### exp-06 — Trend along an agent's history

For one agent, one case set and one check version, you can ask for the trend of a metric along the
head lineage. It is a value per version that has trials, in lineage order, with each Foundation release
marked.

- **Check:** run the same case set on three successive versions, and the trend returns three points in
  lineage order. Change a case's checks, and the trend for the new check version starts empty.
- **Frames:** `experiment-run`, `data-experiment`.

### exp-07 — Refinement never sees check results

A refinement started on an agent never reads experiment records, check results or rubric answers. This
holds even when the same cases were used in an experiment.

- **Check:** put a check-result file in the evidence folder of a test refinement: the refinement stops
  at the tripwire.
- **Frames:** `data-experiment`.

### exp-08 — Watch, cancel and read from the terminal

`xagent experiment start|list|show|cancel` and an Experiments page show progress trial by trial. They
also show the results and the trend. Cancelling interrupts running trials and keeps finished results.

- **Check:** cancel an experiment mid-run. Finished trials keep their results, running ones are marked
  cancelled, and the page shows the experiment as cancelled.
- **Frames:** `experiment-run`.
