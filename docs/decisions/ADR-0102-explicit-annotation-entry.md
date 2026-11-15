# ADR-0102: Explicit annotation entry selection

## Decision

Bridge injection requires an explicitly named entry file. Discovery searches nested workspace directories for likely HTML and framework layout entries and reports an incomplete scan. Discovery supplies candidates, not a default: the terminal asks the person to choose even when only one candidate is found, and permits a manual path. The server and model tool also require a file for injection.

## Reason

A working directory can contain multiple frontends, and file ordering cannot establish which one serves the page the person wants to annotate. Requiring a target prevents a silent write to the wrong frontend. Explicit file selection is a behavior change for callers that previously omitted the file; they must discover or supply it first.
