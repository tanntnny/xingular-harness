---
name: google-workspace
description: Read, create, and edit Google Docs, Sheets, Slides, and Forms—and search Google Drive—natively through the built-in Google Workspace MCP server instead of browser or desktop automation.
---

# Google Workspace (Native MCP)

Use the built-in `builtin-google-workspace` MCP server via `mcp_list_tools` and `mcp_call_tool` whenever a task involves Google Docs, Google Sheets, Google Slides, Google Forms, or finding files in Google Drive. Never fall back to browser automation or desktop clicks for Google Docs/Sheets/Slides/Forms unless the user specifically asks you to interact with a web-only feature not covered by the APIs.

## Finding tools

Call `mcp_list_tools` with `query: "google_"` to list the available Google Workspace tools, and call `mcp_list_tools` with `tool: "<alias>"` before your first call to a tool to inspect its exact input schema.

- **Read tools** (`google_drive_search`, `google_drive_list`, `google_drive_get_file`, `google_docs_read`, `google_sheets_get_metadata`, `google_sheets_read`, `google_slides_read`, `google_slides_get_slide`, `google_forms_read`, `google_forms_list_responses`) run without per-call approval prompts and work in Plan mode.
- **Write/edit tools** (`*_create`, `*_edit`, `*_write`, `*_append`, `*_manage_tabs`, `*_batch_update`) always ask the user for approval first. Batch related changes cleanly so the user gets one clear approval card instead of many tiny prompts.

## Working with URLs and file discovery

- Every tool accepts either a raw Google file ID **or** a pasted `docs.google.com` / `drive.google.com` URL directly.
- When the user names a document without giving a link, call `google_drive_search` with `query` and `type` (`doc`, `sheet`, `slide`, or `form`) to locate it first.

## Best practices by app

### Google Docs
1. Call `google_docs_read` before editing. Pass `includeIndices: true` when you need surgical `insert_at_index` or `delete_range` edits.
2. Prefer `google_docs_edit` (`append`, `replace_text`, `replace_body`, `insert_at_index`, `delete_range`) with Markdown input and `expectedRevisionId` from the read.
3. Use `google_docs_batch_update` only for advanced structures (tables, custom styles, headers/footers) that `google_docs_edit` does not express directly.

### Google Sheets
1. Call `google_sheets_get_metadata` first to see exact tab names, `sheetId` values, and grid dimensions.
2. Use `google_sheets_read` with explicit A1 ranges (e.g. `Sheet1!A1:Z100`; use `valueRenderOption: "FORMULA"` when inspecting formulas).
3. Use `google_sheets_write` (with `USER_ENTERED` so formulas like `=SUM(A2:A10)` evaluate) or `google_sheets_append` for adding rows. Use `google_sheets_manage_tabs` to add/rename/duplicate/delete tabs, and `google_sheets_batch_update` for formatting or charts.

### Google Slides
1. Call `google_slides_read` to inspect every slide's `objectId`, text, tables, and speaker notes. Call `google_slides_get_slide` when you need individual shape `objectId` values.
2. Prefer `google_slides_create` (with `slides: [...]`) and `google_slides_edit` (`add_slide`, `replace_text`, `update_shape_text`, `delete_slide`, `reorder_slides`).
3. Pass `expectedRevisionId` from `google_slides_read` when doing targeted edits; use `google_slides_batch_update` for custom shapes, images, or layout styling.

### Google Forms
1. Call `google_forms_read` to inspect the form's `responderUri`, quiz status, and item `index` values (0-based). Call `google_forms_list_responses` to analyze submitted answers (already mapped to question titles).
2. Prefer `google_forms_create` (with `items: [...]`) and `google_forms_edit` (`update_info`, `update_settings`, `add_item`, `update_item`, `move_item`, `delete_item`).
3. Use `google_forms_batch_update` for advanced features such as quiz grading/point values or grid questions.

## Sign-in errors

If a tool reports that Google Workspace sign-in is required or expired, tell the user clearly to sign in under **Capability → Plugins → Google Workspace** (or run `/google:` in the terminal) and do not retry in a loop.
