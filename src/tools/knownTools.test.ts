import { describe, expect, test } from 'vitest'
import { ARTIFACT_TOOL_NAMES } from '../artifacts/tools'
import { ANNOTATE_LIVE_TOOLS, PAGE_NOTES_ATTACH } from '../annotations/part'
import { BROWSER_TOOL_NAMES } from '../browser/contracts'
import { DESKTOP_TOOL_NAMES } from '../desktop/contracts'
import { OFFICE_TOOL_NAMES } from '../office/tools'
import { HARNESS_PLUGINS } from '../plugins/builtin'
import { CONNECTION_TOOLS, NATIVE_GROUP } from '../prompt/compile'
import { LEGACY_CHECKPOINT_WRITE } from '../sessions/checkpoint'
import { GOAL_TOOLS } from '../sessions/goal'
import { QUESTION_TOOL_NAMES } from '../sessions/planMode'
import { SPAWN_SUBAGENT, WAIT_SUBAGENTS } from '../sessions/subagents'
import { ASK_USER } from '../tools/askUser'
import { DEFAULT_TOOL_NAMES, HARNESS_TOOLS } from '../tools/definitions'
import { GET_CAPABILITIES } from '../tools/getCapabilities'
import { MONITOR_TOOLS } from '../tools/monitor'
import { RENDER_UI } from '../tools/openui'
import { RENDER_WIDGET } from '../tools/widget'
import { REQUEST_CAPABILITY } from '../tools/requestCapability'
import { SESSION_NAME } from '../tools/sessionName'
import { CHECKLIST_WRITE, TODO_WRITE } from '../tools/todo'
import { HARNESS_KNOWN_TOOL_NAMES, KNOWN_TOOL_NAMES, KNOWN_TOOLS, isKnownTool, toolDisplayName } from './knownTools'

describe('knownTools', () => {
  test('contains every built-in Pi, Harness, and plugin tool without duplicates', () => {
    expect(new Set(HARNESS_KNOWN_TOOL_NAMES).size).toBe(HARNESS_KNOWN_TOOL_NAMES.length)
    expect(KNOWN_TOOLS.size).toBe(KNOWN_TOOL_NAMES.length)

    const pluginToolNames = HARNESS_PLUGINS.flatMap(plugin => (plugin.tools ?? []).map(tool => tool.name))
    const allDefinedTools = new Set<string>([
      ...NATIVE_GROUP,
      ...DEFAULT_TOOL_NAMES,
      ...HARNESS_TOOLS.map(tool => tool.name),
      ...ARTIFACT_TOOL_NAMES,
      ...OFFICE_TOOL_NAMES,
      ...BROWSER_TOOL_NAMES,
      ...DESKTOP_TOOL_NAMES,
      ...MONITOR_TOOLS,
      ...ANNOTATE_LIVE_TOOLS,
      PAGE_NOTES_ATTACH,
      ...GOAL_TOOLS,
      ...QUESTION_TOOL_NAMES,
      ASK_USER,
      REQUEST_CAPABILITY,
      TODO_WRITE,
      CHECKLIST_WRITE,
      SESSION_NAME,
      GET_CAPABILITIES,
      RENDER_UI,
      RENDER_WIDGET,
      SPAWN_SUBAGENT,
      WAIT_SUBAGENTS,
      ...CONNECTION_TOOLS,
      LEGACY_CHECKPOINT_WRITE,
      'web_search',
      'web_fetch',
      'computer_screenshot',
      ...pluginToolNames
    ])

    const missing = [...allDefinedTools].filter(name => !isKnownTool(name))
    expect(missing).toEqual([])
    for (const name of allDefinedTools) {
      expect(toolDisplayName(name).length).toBeGreaterThan(0)
    }
  })

  test('normalizes whitespace and casing in isKnownTool and formats PascalCase names', () => {
    expect(isKnownTool('bash')).toBe(true)
    expect(isKnownTool(' ARTIFACT_IMPORT_WEB ')).toBe(true)
    expect(isKnownTool('unknown_custom_tool')).toBe(false)

    expect(toolDisplayName('bash')).toBe('Bash')
    expect(toolDisplayName('artifact_import_web')).toBe('ArtifactImportWeb')
    expect(toolDisplayName('artifact_read')).toBe('ArtifactRead')
  })
})
