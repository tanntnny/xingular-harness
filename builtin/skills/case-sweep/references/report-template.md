# Case sweep report

Save to `<workspace>/outputs/diagnoses/<YYYY-MM-DD>-case-sweep-<focus>.md`.

```markdown
# Case sweep — <focus or "all saved cases">

- Swept: <YYYY-MM-DD>
- Cases read: <n> of <total> (<oldest> to <newest>)
- Groups: <n>; not classified: <n>
- Method: `cases_list` summaries, then a representative per group with `cases_read`; full run
  evidence only where the case is in this session's recall scope.

## Tally

| Group | Cases | Class / code | Intended? | Representative | Proposal |
|---|---|---|---|---|---|
| <symptom> | <n> | <class/code> | yes/no/partly | `<case id>` | `<path>` |

## <Group name>

- **Cases:** `<id>`, `<id>`, … (<n>)
- **Representative:** `<case id>` / run `<run id>`
- **What the person expected:** <one or two lines from the note>
- **What the run recorded:** <what the agent was told, what it did, how it ended; cite the section
  table, the tool list, the refusal/stop code and the transcript moment>
- **Mechanism:** <the source behaviour, with `path:line` and the spec section or `INV-*`>
- **Verdict:** <class / code>; confidence <high/medium/low>; the evidence that would change it: <…>
- **Fix:** <repository, files, spec page, test, risk>
- **Proposal:** <path, or "none: advice">

## Not classified

<case ids and why: a note that does not identify a run, a missing digest, a project outside the
recall scope, or a case that needs the person's memory.>

## Next

<which proposal to read first, and what the person should decide.>
```
