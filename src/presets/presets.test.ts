import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TUI_PRESET,
  EXECUTION_MODES,
  isExecutionMode,
  isPresetId,
  isSelectablePresetId,
  parsePresetId,
  parseSelectablePresetId,
  PRESET_IDS,
  PRESETS,
  resolveExecutionMode,
  resolvePreset
} from './presets'

describe('presets and execution modes', () => {
  it('defines orthogonal preset and execution mode axes', () => {
    expect(PRESET_IDS).toEqual(['chat', 'workbench', 'code'])
    expect(EXECUTION_MODES).toEqual(['normal', 'plan', 'goal', 'super'])
    for (const preset of PRESET_IDS) {
      expect(isExecutionMode(preset)).toBe(false)
      expect(isPresetId(preset)).toBe(true)
    }
    for (const mode of EXECUTION_MODES) {
      expect(isPresetId(mode)).toBe(false)
      expect(isExecutionMode(mode)).toBe(true)
    }
  })

  it('defaults standalone TUI preset to code and configures vault vs local surfaces', () => {
    expect(DEFAULT_TUI_PRESET).toBe('code')
    expect(resolvePreset().id).toBe('code')
    expect(PRESETS.chat.storageKind).toBe('vault')
    expect(PRESETS.chat.hasArtifactsSurface).toBe(true)
    expect(PRESETS.chat.defaultPlugins).toContain('office-suite')
    expect(PRESETS.workbench.storageKind).toBe('local')
    expect(PRESETS.office.storageKind).toBe('vault')
    expect(PRESETS.office.hasArtifactsSurface).toBe(true)
    expect(PRESETS.code.storageKind).toBe('local')
    expect(PRESETS.code.hasArtifactsSurface).toBe(false)
  })

  it('resolves and validates preset and execution mode values', () => {
    expect(parsePresetId('office')).toBe('office')
    expect(isSelectablePresetId('office')).toBe(false)
    expect(() => parseSelectablePresetId('office')).toThrow()
    expect(parseSelectablePresetId('workbench')).toBe('workbench')
    expect(() => parsePresetId('unknown')).toThrow(/Preset must be one of/)
    expect(resolvePreset('chat').id).toBe('chat')
    expect(resolvePreset('invalid', 'office').id).toBe('office')
    expect(resolveExecutionMode('super')).toBe('super')
    expect(resolveExecutionMode('invalid')).toBe('normal')
  })
})
