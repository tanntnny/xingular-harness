// What each preset says to the model, one file per preset. The role is in the stable prefix
// (prompt/standard.ts); instructions, guardrails and tool guidance seed the preset's variant c1, c2, c4.
import type { PresetId } from '../presets'
import { CHAT_PROMPT } from './chat'
import { CODE_PROMPT } from './code'
import { DEFAULT_ROLE_HEAD, ROLE_TAIL, type PresetPrompt } from './shared'
import { WORKBENCH_PROMPT } from './workbench'

export { DEFAULT_ROLE_HEAD, ROLE_TAIL, type PresetPrompt }

export const PRESET_PROMPTS: Readonly<Record<PresetId, PresetPrompt>> = {
  chat: CHAT_PROMPT,
  workbench: WORKBENCH_PROMPT,
  code: CODE_PROMPT,
  // Legacy scope: written for documents, which Chat now covers.
  office: CHAT_PROMPT
}

/** The Role section's text for a preset, or the unscoped default. */
export function roleFor(preset?: PresetId | null): string {
  return `${preset ? PRESET_PROMPTS[preset].roleHead : DEFAULT_ROLE_HEAD} ${ROLE_TAIL}`
}
