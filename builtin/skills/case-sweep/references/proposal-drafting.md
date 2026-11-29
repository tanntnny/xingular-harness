# Proposal drafting

Turn one pattern from the report into one draft design record in the repository that owns the fix.
Write exactly one new file per pattern, tell the person its path, and stop. Committing, branching and
implementing are for the person to ask for later.

1. **Read the target's conventions.** Read the repository's `AGENTS.md` and the code and tests the
   fix would touch.
2. **Pick the path.** The documentation-governance records (PROP, RFC, ADR, FEAT) were removed on
   2026-11-17, so drafts are plain briefs and do not go in a repository's docs:

   | Target | Path | Name |
   |---|---|---|
   | Harness, App, Evaluation | `<workspace>/outputs/proposals/` | `<repo>-<slug>.md` |
   | Hub | `<workspace>/outputs/proposals/` | `hub-<slug>.md`: it is the body of a pull request |
   | Variant | `<workspace>/outputs/proposals/` | `variant-<slug>.md`: a brief for refinement, with no Harness release |

3. **Write the draft:**
   - **Problem:** start with the evidence: the case ids, the run ids, the `seq` citations from the
     report, and how often the pattern appears.
   - **Affected rules:** each contract or boundary this changes, quoted from the code or tests as it stands.
   - **Proposal:** the new rule and design, stated as WHEN/THEN scenarios a test could check.
     Say whether it is foundation or variant.
   - **Surfaces:** for a capability, the terminal surface and the App screen.
   - **Tests:** the test that goes red today.
   - **Alternatives:** at least one, and why it lost. Include "do nothing".
   - **Consequences and migration:** applications, stored data, the server protocol, and whether the
     change can be undone.
4. **Check the draft.** Confirm every file path you cite exists.
   Link back to the report file. Done when the draft cites only things that exist and the person has
   the path.
