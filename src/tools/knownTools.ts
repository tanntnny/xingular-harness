// Pure, browser-safe catalog of Harness-known tool IDs and display formatting shared across TUI and App frontends.

/**
 * Canonical built-in tool names owned by Pi, the Harness, and built-in Harness plugins.
 * Kept free of Node imports so browser frontends can share the exact same known-tool set as the TUI.
 */
export const HARNESS_KNOWN_TOOL_NAMES = [
  // Native Pi tools
  'read',
  'grep',
  'find',
  'ls',
  'edit',
  'write',
  'bash',
  'powershell',

  // History, trajectory, Wiki, skills, cases, and plugin authoring
  'history_search',
  'history_read',
  'trajectory_search',
  'trajectory_read',
  'wiki_entrypoint',
  'wiki_search',
  'wiki_read',
  'wiki_list',
  'wiki_write',
  'skill_load',
  'case_save',
  'cases_list',
  'cases_read',
  'plugin_propose',
  'request_skill',

  // Legacy Harness recall / wiki / checkpoint names preserved so older run logs stay recognizable
  'recall_search',
  'recall_read',
  'memory_facts',
  'wiki_skill',
  'wiki_memory',
  'wiki_propose',
  'checkpoint_write',

  // Monitors, subagents, goals, and session helpers
  'monitor',
  'monitor_wait',
  'monitor_stop',
  'spawn_subagent',
  'wait_subagents',
  'get_goal',
  'update_goal',
  'todo_write',
  'next_steps',
  'checklist_write',
  'session_name',
  'ask_user',
  'ask_user_question',
  'get_capabilities',
  'request_capability',
  'request_connection',
  'render_ui',
  'render_widget',

  // Artifacts and Office suite
  'artifact_list',
  'artifact_read',
  'artifact_create',
  'artifact_update',
  'artifact_comment',
  'artifact_import_web',
  'design_run',
  'design_import_html',
  'design_render',
  'plan_draft_list',
  'plan_draft_read',
  'plan_draft_write',
  'office_read',
  'office_write_docx',
  'office_write_xlsx',
  'office_write_pptx',

  // Web & browser
  'web_search',
  'web_fetch',
  'web_browse',
  'browser_navigate',
  'browser_snapshot',
  'browser_read',
  'browser_screenshot',
  'browser_click',
  'browser_type',
  'browser_select',
  'browser_press',
  'browser_scroll',
  'browser_wait',
  'browser_tabs',

  // Live page annotations
  'page_notes_attach',
  'annotate_live_open',
  'annotate_live_begin',
  'annotate_live_ready',
  'annotate_live_ack',
  'annotate_live_status',

  // Desktop / generic screenshot
  'computer_screenshot',
  'desktop_apps',
  'desktop_windows',
  'desktop_snapshot',
  'desktop_find',
  'desktop_screenshot',
  'desktop_wait',
  'desktop_click',
  'desktop_type',
  'desktop_set_value',
  'desktop_select',
  'desktop_toggle',
  'desktop_scroll',
  'desktop_press',

  // Built-in connected-app tools
  'mcp_list_tools',
  'mcp_call_tool'
] as const

export type HarnessKnownToolName = typeof HARNESS_KNOWN_TOOL_NAMES[number]

export const KNOWN_TOOL_NAMES: readonly string[] = HARNESS_KNOWN_TOOL_NAMES
export const KNOWN_TOOLS: ReadonlySet<string> = new Set(KNOWN_TOOL_NAMES)

/** True when `name` is one of the Harness's known built-in tools (including historical renames). */
export function isKnownTool(name: string): boolean {
  return KNOWN_TOOLS.has(name.trim().toLowerCase())
}

/**
 * A tool or message id as a person reads it: `todo_write` becomes `TodoWrite`,
 * `computer-screenshot` becomes `ComputerScreenshot`. Only the first letter of each part is
 * raised, so a name that already carries capitals keeps them.
 */
export function toolDisplayName(name: string): string {
  return name
    .split(/[^A-Za-z0-9]+/u)
    .filter(part => part !== '')
    .map(part => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join('')
}
