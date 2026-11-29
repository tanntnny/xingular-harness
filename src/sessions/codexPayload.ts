// OpenAI Codex Responses defaults: pi-ai falls back to `text.verbosity: "low"` when no verbosity
// is supplied, which suppresses Markdown headings and tables on substantive replies. Raising that
// implicit default to `"medium"` preserves terse replies on simple questions while letting structured
// comparisons and multi-part reports format cleanly.

export const OPENAI_CODEX_API = 'openai-codex-responses'
export const DEFAULT_CODEX_VERBOSITY = 'medium'

type RecordValue = Record<string, unknown>

function isRecord(value: unknown): value is RecordValue {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

/** Raises pi-ai's implicit `"low"` verbosity fallback on Codex Responses payloads to `"medium"`. */
export function requestBalancedCodexVerbosity(payload: unknown, api?: string | null): { payload: unknown; changed: boolean } {
  if (api !== OPENAI_CODEX_API || !isRecord(payload)) return { payload, changed: false }
  const text = isRecord(payload.text) ? payload.text : null
  if (text && typeof text.verbosity === 'string' && text.verbosity !== 'low') {
    return { payload, changed: false }
  }
  return {
    payload: { ...payload, text: { ...(text ?? {}), verbosity: DEFAULT_CODEX_VERBOSITY } },
    changed: true
  }
}
