import { invalid } from '../core/errors'

export const PRESET_IDS = ['chat', 'workbench', 'code'] as const
export const LEGACY_PRESET_IDS = ['office'] as const
export const ALL_PRESET_IDS = [...PRESET_IDS, ...LEGACY_PRESET_IDS] as const
export type PresetId = (typeof ALL_PRESET_IDS)[number]
export type SelectablePresetId = (typeof PRESET_IDS)[number]

export const EXECUTION_MODES = ['normal', 'plan', 'goal', 'super'] as const
export type ExecutionMode = (typeof EXECUTION_MODES)[number]

export type PresetStorageKind = 'vault' | 'local'

export interface PresetSpec {
  id: PresetId
  label: string
  description: string
  /** Default variant scope (`c1`–`c8`) for sessions launched under this preset. */
  defaultVariantScope: string
  /** Whether projects in this preset default to managed cloud-style vault storage (`vault`) or local filesystem folders (`local`). */
  storageKind: PresetStorageKind
  /** Whether the frontend exposes a dedicated full-page Artifacts surface for curated vault deliverables. */
  hasArtifactsSurface: boolean
  /** Default built-in plugins attached for this preset. */
  defaultPlugins: readonly string[]
  /** Default execution mode when starting a new turn in this preset. */
  defaultExecutionMode: ExecutionMode
  /** The name of the space's default agent (specs/spaces). */
  defaultAgent: string
}

export const DEFAULT_TUI_PRESET: PresetId = 'code'
export const DEFAULT_APP_PRESET: PresetId = 'code'

export const PRESETS: Readonly<Record<PresetId, PresetSpec>> = {
  chat: {
    id: 'chat',
    label: 'Chat',
    description: 'Everyday reasoning, research, synthesis, and generative UI: interactive cards, charts, tables, forms and custom visuals.',
    defaultVariantScope: 'chat',
    storageKind: 'vault',
    hasArtifactsSurface: true,
    defaultPlugins: ['web', 'history', 'wiki', 'skills', 'office-suite', 'openui'],
    defaultExecutionMode: 'normal',
    defaultAgent: 'Chat'
  },
  workbench: {
    id: 'workbench',
    label: 'Bench',
    description: 'Inspect, edit, version and experiment on every agent, with the Meta Agent.',
    defaultVariantScope: 'workbench',
    storageKind: 'local',
    hasArtifactsSurface: false,
    defaultPlugins: ['web', 'history', 'wiki', 'skills', 'subagents', 'doctor', 'variant-management'],
    defaultExecutionMode: 'normal',
    defaultAgent: 'Meta Agent'
  },
  office: {
    id: 'office',
    label: 'Office',
    description: 'Document, spreadsheet, and presentation studio (.docx, .xlsx, .pptx, PDF, and structured reports).',
    // Chat absorbed Office: its turns run on Chat's agent (spaces-03).
    defaultVariantScope: 'chat',
    storageKind: 'vault',
    hasArtifactsSurface: true,
    defaultPlugins: ['web', 'history', 'wiki', 'skills', 'office-suite'],
    defaultExecutionMode: 'normal',
    defaultAgent: 'Chat'
  },
  code: {
    id: 'code',
    label: 'Code',
    description: 'Software engineering, repository navigation, shell execution, testing, worktrees, and subagents.',
    defaultVariantScope: 'code',
    storageKind: 'local',
    hasArtifactsSurface: false,
    defaultPlugins: ['web', 'history', 'wiki', 'skills', 'subagents', 'worktrees', 'doctor'],
    defaultExecutionMode: 'normal',
    defaultAgent: 'Code'
  }
}

export function isPresetId(value: unknown): value is PresetId {
  return typeof value === 'string' && (ALL_PRESET_IDS as readonly string[]).includes(value)
}

export function isSelectablePresetId(value: unknown): value is SelectablePresetId {
  return typeof value === 'string' && (PRESET_IDS as readonly string[]).includes(value)
}

export function parseSelectablePresetId(value: unknown): SelectablePresetId {
  if (isSelectablePresetId(value)) return value
  throw invalid(`Preset must be one of: ${PRESET_IDS.join(', ')}.`)
}

export function parsePresetId(value: unknown): PresetId {
  if (isPresetId(value)) return value
  throw invalid(`Preset must be one of: ${ALL_PRESET_IDS.join(', ')}.`)
}

export function resolvePreset(value?: string | null, fallback: PresetId = DEFAULT_TUI_PRESET): PresetSpec {
  if (value && isPresetId(value)) return PRESETS[value]
  return PRESETS[fallback]
}

export function isExecutionMode(value: unknown): value is ExecutionMode {
  return typeof value === 'string' && (EXECUTION_MODES as readonly string[]).includes(value)
}

export function resolveExecutionMode(value?: string | null, fallback: ExecutionMode = 'normal'): ExecutionMode {
  if (value && isExecutionMode(value)) return value
  return fallback
}
