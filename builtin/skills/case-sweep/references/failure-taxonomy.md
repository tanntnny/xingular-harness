# Failure taxonomy

Use the same words in the report and proposals. **Intended** means the Harness did what its code and tests
say; the fix is advice to the person, or a proposal to change the rule, not a bug fix.

| Class | Code | Signals in a case | Intended? | Usual fix and owner |
|---|---|---|---|---|
| instruction | `instruction_absent` | The rule, tool guidance or required skill the case needed is missing from the run's section table; the agent had no way to know. | no | Harness prompt compiler, variant c1–c5, or the host's prompt section. A variant change goes through refinement. |
| instruction | `instruction_ambiguous` | The section exists but the behaviour is consistent with two readings, or the person's note quotes a rule the agent interpreted differently. | no | Harness `prompt/compile.ts`, the variant's wording, or the host section. |
| instruction | `instruction_contradicted` | Two sections, the tool guidance and the task, or the host and the variant say different things. | no | Harness compiler ordering and budgets, or the variant. |
| context | `context_missing` | A note, reference, history, skill or tool the task needed is absent from the sections or the capability set; the wiki pointer is empty; a needed file was unreadable. | no | Harness capability first (tool, note, method, terminal surface), then the host screen. |
| context | `context_stale` | A compaction, a cut section, a truncated tool result, a removed reference or a resumed conversation lost the state the agent needed. | partly | Harness `prompt/compile.ts`, `sessions/compactionCheckpoint.ts`, the host's context update, or the variant's budget. |
| context | `context_too_large` | Peak context near the window, repeated compactions, a provider "too long" error, or the case note says the agent lost the thread. | partly | Variant prompt size, tool output trimming, or the task split. Harness if compaction itself failed. |
| tool | `tool_missing` | The model needed a tool or access that is absent from `capabilities.json`; it said it could not do the work. | no | Harness capability (tool, server method, terminal surface), then the App screen. |
| tool | `tool_refused` | A `tool.refused` event or a refusal text the code does not justify for these arguments. | no | Harness gate, workspace boundary, plan mode or the owning tool. If the rule matches the call, it is intended. |
| tool | `tool_misuse` | The tool existed and was called with the wrong arguments, root, path, cwd, project or account. | no | Harness tool description/schema, the host's directory or project resolution, or model behaviour. |
| guardrail | `plan_mode` | "Plan mode is research-only…", "Plan mode Bash is read-only…" | yes | Leave plan mode or approve the plan. If a research tool was wrongly refused: Harness `sessions/planMode.ts`. |
| guardrail | `workspace` | "…outside the active project workspace…" | yes | Open the right project or approve the boundary escape. Wrong root detection: Harness `sessions/workspaceBoundary.ts`. |
| guardrail | `scope` | "Outside the approved work scope." | yes | Host tool policy; Harness only if the gate misreads the scope. |
| guardrail | `policy` | "Tool unavailable in the app settings." | yes | Turn the tool on in the host settings; App policy if the setting is wrong. |
| guardrail | `approval_denied` | A denied approval, a standing approval that did not cover the call. | yes | Re-run and approve; the person's policy if repeated. |
| guardrail | `unattended` | "Refused in a refinement/reflection run…" | yes | By design (refinement never acts in the world). |
| guardrail | `work_slice` | "…reached its work-slice limit…" | yes | Continue the session; the slice settings are the person's. |
| lifecycle | `slice_budget` | An interrupted `slice_complete` and a budget checkpoint. | yes | Continue; the next slice reads the checkpoint. |
| lifecycle | `compaction_thrash` | Three compactions in one reply, or aborted compactions. | partly | Split the work; Harness if compaction failed. |
| lifecycle | `stalled` / `owner_gone` | Reconciled after no heartbeat or no owner; the last tool call hung. | no | Harness stall watch, the tool, or the terminal host. |
| lifecycle | `harness_restart` | "…stopped before the run settled." | no | Why the Harness or App restarted (crash, update, quit). |
| lifecycle | `terminal_attention` / `terminal_closed` | A terminal startup error, a lost decision callback, or the terminal closed. | no | Harness terminal. |
| lifecycle | `never_settled` | The run is still running/waiting with its owner gone. | no | Harness run store reconciliation. |
| provider | `provider_error` | A failed provider stop code, account status, retries, an unsupported model. | external | The account, the provider, or the model catalogue. A misreported error: Harness `sessions/runner.ts` or `accounts/`. |
| model | `model_behaviour` | Completed with open todos, a blocked checkpoint, a last reply that asks or says what is left, loops, or a clear instruction ignored. | — | Often the variant (c1–c8) through refinement. Check that the instruction was present and unambiguous first. |
| model | `stopped_early` | The last reply ends before the work is done, with no guardrail or error. | — | Variant procedure or model behaviour; Harness only if a stop/continuation rule is wrong. |
| user | `user_abort` / `awaiting_person` | A bare interrupt, a steer, an unanswered approval or question. | yes | Nothing to fix; say so. |
| environment | `tool_errors` | Error streaks from Bash, tests, installs or the person's project. | external | The person's project, not product code. |
| none | `completed` / `live` | No unfinished signal, or still running. | — | Ask what was expected and compare it with the result; a case note usually supplies that. |

## Look-alikes

- **Capability gap vs model behaviour.** Was the needed tool in `capabilities.json` for that run? If
  it was and the model did not use it, that is model behaviour. If it was not, that is a capability
  gap or a switched-off plugin/connector.
- **Guardrail vs defect.** A refusal is intended when the rule in the code matches the situation. It
  is a defect when the rule, applied to these arguments, should have allowed it. Quote the arguments.
- **Instruction absent vs model behaviour.** The section table and bodies show what the agent was
  told. If the rule was there and clear, do not route it to the prompt. If it was cut, short, or
  missing, do.
- **Completion vs success.** `completed` means the model stopped replying. The person's note and the
  final todo or checkpoint say whether the work was done.
