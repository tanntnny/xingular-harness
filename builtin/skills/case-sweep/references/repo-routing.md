# Repo routing

The workspace `AGENTS.md`, section "Classify a request", is authoritative; read it before routing.
Then read the target repository's own `AGENTS.md`. Find a checkout by its package identity, not by
the folder names `Harness/` or `App/`.

The ladder, first yes wins:

1. Does it only measure, compare or grade runs? → **Evaluation**.
2. Is it something a person or a model can do (a tool, a capability, a gate rule, a stop rule)? →
   **Harness**: the capability, its server methods and its terminal surface. Then the App screen.
   Update `docs/parity.md`.
3. Does it need an operating-system object only the App has (WebKit tab, keychain, computer
   control)? → the **Harness** contract, with a terminal fallback or an "unavailable" state, plus the
   **App** native backend.
4. Is it only how the App shows an existing capability? → **App**.
5. Is it about catalog entries, plugin listings or payloads? → **Hub**.
6. Is it a variant's behaviour (prompt wording, skills, c1–c8)? → a **variant** change through
   refinement, not a Harness release (`03-variants.md`, INV-FND-1/2).

Common routing mistakes:

- A missing tool is not an App screen. The tool and its methods and terminal surface are Harness
  work; the App presents them afterwards.
- A prompt section that is too short or missing is a variant or compiler question, not a tool bug.
- A process that stopped before the run settled is usually a terminal or host lifecycle bug, not a
  model failure.
- If the case note describes the person's project code going wrong, that is the person's project.

## What each repository needs in a fix

| Repo | Spec it must respect | Checks to name in the fix |
|---|---|---|
| Harness | `docs/architecture/` pages and `INV-*`; update them in the same change | `npm run typecheck`, `npm test`, `npm run prove` for server, CLI or startup changes |
| App | `docs/architecture/overview.md`, `app-only-surfaces.md` | `npm run typecheck`, `npm test`, `npm run check:layers`, `npm run check:ui`, `cargo test` in `src-tauri` |
| Evaluation | `docs/protocol.md`; bump the suite or grader version when a task changes | `uv sync --locked --offline`, then `unittest` |
| Hub | `CONTRIBUTING.md`; published versions are immutable | `npm run build`, `npm run check`, `npm test` |

If the fix belongs to a repository whose checkout is not in the workspace, write the draft under
`<workspace>/outputs/proposals/` and name the target path in the report. Do not write outside the
workspace without the person's approval.
