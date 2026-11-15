---
id: STUDY-0012
title: Paperclip's agent-company workflows and product design
status: source review complete; adoption candidates only
created: 2026-11-07
updated: 2026-11-07
related:
  - STUDY-0003
  - STUDY-0010
---
# STUDY-0012 — Paperclip's agent-company workflows and product design

## Finding

Paperclip is an agent-workforce control plane: it gives teams durable work records, agent roles and reporting lines, goals, review handoffs, budgets, approvals, and operational visibility. Its strongest product idea is not an org-chart illustration by itself; it is making ownership, blockers, review state, cost, and the next human action visible around persistent work.

This is a useful reference for evaluating work-management and operational UI patterns. It does **not** imply that Xingular should restore Team, agents as product objects, routed chats, or delegated work queues. Those were explicitly removed from the current App in [ADR-0032](../../../agent-app/docs/decisions/ADR-0032-app-is-a-harness-frontend.md). Any future capability would need a new product decision and would belong in the Harness first with terminal parity. This study recommends borrowing interaction principles only where they fit the current product.

## What Paperclip documents

| Area | Paperclip's documented pattern | Why it matters |
|---|---|---|
| Work model | Each task has one accountable owner, status, blockers, a thread, and a definition of done. Child tasks retain links to parent work and goals. | Persistent task context makes ownership and progress legible beyond a chat turn. |
| Coordination | Agents work through issue trees; dependencies block downstream work while independent tracks run in parallel. Managers assign specialists and reviewers. | Explicit relationships show why work is waiting and where progress rolls up. |
| Completion | Configured review and approval stages route work to a reviewer or person; requested changes return to the executor. Completion carries evidence rather than relying only on an agent's self-report. | A clear handoff can make uncertainty and responsibility visible at the decision point. |
| Governance | Configurable approval gates can hold sensitive actions; plan approval can bind to a revision; run and company activity are auditable. | Human authority is represented as a concrete state and action, not a vague trust label. |
| Cost | Spend is attributed to runs and work, with company, agent, and project budgets. Paperclip documents warnings and hard stops, while noting that in-flight runs and delayed cost recording can overshoot a cap. | Show the accounting boundary and enforcement limits beside the number; a displayed budget is not automatically an exact spend ceiling. |
| Scheduling | Event and scheduled heartbeats wake agents to act on assigned work, comments, cleared blockers, or routines. The docs describe watchdogs and durable progress records. | Background activity needs a visible trigger, outcome, and recoverable next step. |
| Operational overview | Dashboard summary cards surface enabled/running/paused/error agents, active work, spend, and pending approvals, followed by recent activity and tasks. | Lead with attention-needed state and let each summary link to the underlying work. |

These are Paperclip's own product and help-site descriptions, not an independent verification of every behavior. Heartbeats, budgets, review policy, and task model details are described in its [product pages](#sources) and [operator guide](#sources).

## Product and interaction design worth studying

Paperclip frames the user as an operator: scan what is happening, identify whether attention is needed, then take an action. Its dashboard guide describes a pulse-check overview with state cards, recent events, and recently changed tasks; detailed investigation lives elsewhere. The agent directory provides list and org-chart views of the same records, status filters that can be bookmarked through the URL, and direct links from live-run indicators to a transcript.

Reusable patterns to consider in Xingular's existing surfaces:

- **Attention-first summaries:** prioritize blocked work, pending decisions, and errors over aggregate activity that needs interpretation.
- **Traceable status:** make a status open the work or run that explains it; keep one consistent vocabulary for status across badges, lists, timelines, and notifications.
- **A compact overview with depth on demand:** show a small number of actionable summaries, then link to the source record for detail.
- **Record-centered conversations:** where a durable task is already part of the product, keep updates and evidence attached to that record rather than scattering status across unrelated chat messages.
- **Clear cost boundaries:** show spend period, scope, warning/stop policy, and whether figures are recorded or estimated together.
- **Navigation that preserves context:** use stable filters and deep links to return to the same list or selected work item.

Paperclip's current [`DESIGN.md`](https://github.com/paperclipai/paperclip/blob/master/DESIGN.md) is also worth studying as a design-system method: it calls for one component per job, semantic tokens as the visual source of truth, structural hierarchy over decorative chrome, systematic status semantics, and consistent formatting for machine values. These are general design principles, not a recommendation to reproduce Paperclip's brand or component styling. Its token values, colors, typography, and exact screen layouts should not be copied directly.

## Fit with Xingular

| Paperclip idea | Xingular status / boundary | Study recommendation |
|---|---|---|
| Agent organization and reporting chart | Not current App scope; organizational agent product objects were removed by ADR-0032. | Do not reintroduce as an App-only feature. Reopen only through an explicit product decision and Harness capability/parity design. |
| Persistent assigned task trees and long-running delegation | Not current App capability; prior App orchestration was retired. | Treat as a separate product proposal, not a UI port. Study requirements for ownership, cancellation, recovery, audit, terminal behavior, and security before implementation. |
| Review and human approval UI | Xingular already has Harness-owned approvals and related App presentation. | Compare specific approval interactions against existing capabilities; improve discoverability or clarity without creating a second approval system. |
| Run usage/cost visibility | Existing Harness usage and App presentation are in scope. | Consider Paperclip's per-run attribution and clear scope labels as UI references; retain Xingular's token/cost accounting contract and avoid claiming hard enforcement unless it exists. |
| Dashboard and attention signals | The App has existing modes and command/navigation surfaces, but no Paperclip-style company dashboard in current product scope. | Apply attention-first summaries locally to existing screens only when they solve a demonstrated navigation or status problem. Avoid inventing a new App-only capability. |
| Visual language | App UI uses shared `@xingular/ui` primitives and tokens. | Translate principles into shared UI components/tokens if a general primitive is needed; do not duplicate components or hard-code a Paperclip look in a mode. |

The current App invariants and user-facing feature status are recorded in its [core values](../../../agent-app/docs/core-values.md), [product boundary](../../../agent-app/docs/architecture/overview.md), and [implementation stage](../../../agent-app/docs/architecture/implementation-stage.md). This study does not change those records or claim that any Paperclip-inspired feature is implemented.

## Adoption candidates

1. **Audit state summaries in existing screens.** For each current overview/list, check whether a person can identify the item needing attention, the reason, and the next action without opening unrelated detail. Use existing Harness records as the source of truth.
2. **Make status navigation actionable.** Where a run, approval, or blocked condition is shown, link directly to the relevant record or transcript and preserve the selected filter in navigation where practical.
3. **Keep evidence with decisions.** Review existing approval and run-detail presentations for clear request context, evidence, actor, decision, and result. Reuse Harness approval contracts rather than inventing new policy.
4. **Check shared design consistency.** Evaluate information density, semantic status colors, machine-value formatting, and decorative separators against `@xingular/ui` before changing a screen.
5. **Do not port team orchestration by analogy.** Task trees, org charts, recurring heartbeats, watchdogs, and agent budgets introduce persistent capabilities and governance contracts. They need separate evidence and product-owner direction, and if pursued must be designed in the Harness first.

## Method and limits

This is a desk study of Paperclip's official product site, documentation, public GitHub README, and design-principles document as accessed on 2026-11-07. Product pages explain intended behavior and include illustrative examples; they do not establish implementation details or independently verify runtime behavior. I did not check out Paperclip, exercise its UI, inspect its runtime source, or test the described limits. Paperclip is an actively changing project; re-check current docs and source before making an implementation decision.

The recommendations are a comparison aid, not an accepted product change. No Paperclip code, copy, logo, or exact visual treatment is reproduced here.

## Sources

- [Paperclip GitHub repository and README](https://github.com/paperclipai/paperclip) — product positioning, open-source implementation, task and agent coordination overview.
- [Paperclip design principles](https://github.com/paperclipai/paperclip/blob/master/DESIGN.md) — design-system and information-hierarchy principles.
- [Paperclip org chart](https://paperclip.ing/product/org-chart/) — roles, reporting lines, delegation, reviews, human members, and permission distinctions.
- [Paperclip tasks, plans, and goals](https://paperclip.ing/product/tasks/) — ownership, blockers, plans, goals, and verification.
- [Paperclip governance](https://paperclip.ing/product/governance/) — approvals, plan revision review, audit, and controls.
- [Paperclip budgets and costs](https://paperclip.ing/product/budgets/) — accounting scope, hard-stop behavior, and documented overshoot limits.
- [Paperclip heartbeats](https://paperclip.ing/product/heartbeats/) — event and scheduled wakes, watchdogs, and progress records.
- [Paperclip dashboard guide](https://docs.paperclip.ing/guides/day-to-day/dashboard/) — overview cards, recent activity, and status interpretation.
- [Paperclip agent guide](https://docs.paperclip.ing/guides/org/agents/) — agent list, filters, org-chart view, agent details, and live-run links.
- Xingular [ADR-0032](../../../agent-app/docs/decisions/ADR-0032-app-is-a-harness-frontend.md) — current product decision removing App-owned orchestration.
