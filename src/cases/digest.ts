// The frozen view of a case's runs: what the person asked, what the agent was told, what it did,
// and how the run ended. It is built once at save time from the canonical run files and never
// rewritten by a later reply in the same conversation.
import { loadRun as loadCapabilities } from '../capabilities/runSnapshot'
import { scrubSensitive } from '../mcp/connections'
import { load as loadContext } from '../prompt/compile'
import { finalText, renderEvents } from '../refine/trajectory'
import type { RunEvent, RunRecord } from '../sessions/contracts'
import { readEvents } from '../sessions/runStore'
import { CASE_RUN_MAX, CASE_TRANSCRIPT_MAX, type CaseRefusal, type CaseRun, type CaseSection } from './contracts'

const SECTION_CLIP = 3_000
const SECTION_TOTAL_CLIP = 12_000
const RUN_TRANSCRIPT_CLIP = 8_000
const REQUEST_CLIP = 2_000
const REPLY_CLIP = 4_000

function clip(text: string, limit: number): string {
  const clean = text.replace(/\0/g, '')
  return clean.length <= limit ? clean : `${clean.slice(0, Math.max(0, limit - 1))}…`
}

const SECRET_TOKEN = /-----BEGIN [^\n]+|sk-ant-[A-Za-z0-9_-]+|sk-proj-[A-Za-z0-9_-]+|ghp_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|AKIA[A-Z0-9]{16}|xoxb-[A-Za-z0-9-]+/g
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g

/** The redaction `trajectory.read` applies, plus credential markers and terminal escapes. */
function scrubText(text: string): string {
  const scrubbed = scrubSensitive(text)
  return (typeof scrubbed === 'string' ? scrubbed : text).replace(ANSI, '').replace(SECRET_TOKEN, '[redacted]')
}

function publicEvents(events: readonly RunEvent[]): RunEvent[] {
  return events.map((event) => ({ ...event, payload: scrubSensitive(event.payload) as RunEvent['payload'] }))
}

function firstUserText(events: readonly RunEvent[]): string {
  for (const event of events) {
    const payload = event.payload as { role?: unknown; text?: unknown }
    if (event.type === 'message.completed' && payload.role === 'user' && typeof payload.text === 'string' && payload.text.trim()) return payload.text.trim()
  }
  return ''
}

function refusalsOf(events: readonly RunEvent[]): CaseRefusal[] {
  const found: CaseRefusal[] = []
  for (const event of events) {
    const payload = (event.payload ?? {}) as Record<string, unknown>
    const push = (type: string, code: string | null, reason: string): void => {
      found.push({ type, code, reason: clip(reason, 1_000), at: event.timestamp, sequence: event.sequence })
    }
    switch (event.type) {
      case 'tool.refused':
        push('tool.refused', typeof payload.code === 'string' ? payload.code : null, `${typeof payload.name === 'string' ? payload.name : 'tool'}: ${typeof payload.reason === 'string' ? payload.reason : 'refused'}`)
        break
      case 'approval.resolved':
        if (payload.decision === 'denied') push('approval.denied', null, 'The person denied the action.')
        break
      case 'failed':
        push('failed', typeof payload.code === 'string' ? payload.code : null, typeof payload.message === 'string' ? payload.message : 'The run failed.')
        break
      case 'status.changed':
        if (payload.status === 'interrupted') push('interrupted', typeof payload.code === 'string' ? payload.code : null, typeof payload.reason === 'string' ? payload.reason : 'The run was interrupted.')
        break
      case 'retry.started':
        push('retry', null, `Model request failed and is retrying (${String(payload.attempt ?? '?')}/${String(payload.maxAttempts ?? '?')}): ${typeof payload.error === 'string' ? payload.error : ''}`)
        break
      default:
        break
    }
  }
  return found
}

function sectionsOf(root: string, runId: string): { summary: CaseSection[]; text: string } {
  let pack: ReturnType<typeof loadContext>
  try {
    pack = loadContext(root, runId)
  } catch {
    pack = null
  }
  if (!pack) return { summary: [], text: '' }
  const summary: CaseSection[] = pack.sections.map((section) => ({ id: section.id, title: section.title, size: section.size, cut: section.cut }))
  let remaining = SECTION_TOTAL_CLIP
  const text: string[] = []
  for (const section of pack.sections) {
    if (remaining <= 0) break
    const body = scrubText(clip(section.body, Math.min(SECTION_CLIP, remaining)))
    remaining -= body.length
    text.push(`##### ${section.title || section.id} (${section.id}; ${section.size} chars${section.cut ? ', cut by the compiler' : ''})\n\n${body}`)
  }
  return { summary, text: text.join('\n\n') }
}

function runHeading(run: RunRecord, stop: string | null): string {
  const variant = run.variantScope ? `${run.variantScope}${run.variantVersion ? `@${run.variantVersion}` : ''}` : 'none'
  const folder = run.workspaceRoot ?? run.workingDirectory ?? 'not recorded'
  const sections = [run.terminalReason ? `reason: ${clip(run.terminalReason, 300)}` : ''].filter(Boolean).join(' · ')
  return `### Run ${run.id}\n\n- Started ${run.startedAt}${run.endedAt ? ` · ended ${run.endedAt}` : ''}\n- Status ${run.status}${stop ? ` · stop ${stop}` : ''}${sections ? ` · ${sections}` : ''}\n- Model ${run.model ?? 'not recorded'}${run.effort ? ` · effort ${run.effort}` : ''} · Variant ${variant}\n- Folder ${folder}${run.trigger ? ` · trigger ${run.trigger}` : ''}`
}

export interface CaseDigest {
  runs: CaseRun[]
  transcript: string
  truncated: boolean
}

/**
 * The runs of one case, oldest first, and the transcript a person or a sweep reads. `runs` keeps a
 * summary of every kept run; the transcript keeps the latest runs that fit the case budget and
 * names the older ones it left out.
 */
export function buildCaseDigest(root: string, input: readonly RunRecord[], note: string, title: string, createdAt: string, tags: readonly string[], project: { id: string; name: string; slug: string } | null): CaseDigest {
  const selected = input.slice(-CASE_RUN_MAX)
  const skipped = input.length - selected.length
  const runs: CaseRun[] = []
  const blocks: string[] = []
  const index: string[] = []
  for (const run of selected) {
    let events: RunEvent[] = []
    try {
      events = readEvents(root, run.id)
    } catch {
      events = []
    }
    const publicRunEvents = publicEvents(events)
    const rendered = clip(scrubText(renderEvents(publicRunEvents, { obsTrunc: 4_000, argsTrunc: 1_000 })), RUN_TRANSCRIPT_CLIP)
    let capabilities: ReturnType<typeof loadCapabilities>
    try {
      capabilities = loadCapabilities(root, run.id)
    } catch {
      capabilities = null
    }
    const sections = sectionsOf(root, run.id)
    const stop = run.terminalCode ?? null
    const request = clip(scrubText(run.goal?.trim() || firstUserText(publicRunEvents)), REQUEST_CLIP)
    const lastReply = clip(scrubText(finalText(publicRunEvents)), REPLY_CLIP)
    const refusals = refusalsOf(publicRunEvents)
    const block = [
      runHeading(run, stop),
      `- Tools ${capabilities?.tools.length ? capabilities.tools.join(', ') : 'not recorded'}`,
      `- Sections ${sections.summary.length ? sections.summary.map((section) => `${section.id} (${section.size}${section.cut ? ', cut' : ''})`).join(', ') : 'none recorded'}`,
      '',
      '#### What the person asked',
      request || '(not recorded)',
      '',
      '#### What the agent was told',
      sections.text || '(no context pack was recorded)',
      '',
      '#### Transcript',
      rendered || '(no events were recorded)'
    ].join('\n')
    runs.push({
      id: run.id,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      status: run.status,
      stop,
      model: run.model ?? null,
      effort: run.effort ?? null,
      variantScope: run.variantScope ?? null,
      variantVersion: run.variantVersion ?? null,
      workingDirectory: run.workspaceRoot ?? run.workingDirectory ?? null,
      trigger: run.trigger ?? null,
      sections: sections.summary,
      tools: capabilities?.tools ?? null,
      contributions: capabilities?.contributions ?? null,
      request,
      lastReply,
      refusals,
      chars: block.length
    })
    blocks.push(block)
    index.push(`- ${run.id} · ${run.startedAt} · ${run.status}${stop ? ` (${stop})` : ''}${lastReply ? ` · ${clip(lastReply.replace(/\s+/g, ' '), 140)}` : ''}`)
  }

  const head = [
    `# Case: ${title}`,
    '',
    `- Saved ${createdAt}`,
    `- Project ${project ? `${project.name} (${project.slug})` : 'none'}`,
    `- Session ${selected[0]?.sessionId ?? 'not recorded'}${selected[0]?.nativeSessionId ? ` / native ${selected[0].nativeSessionId}` : ''}`,
    `- Runs ${selected.length}${skipped ? ` (${skipped} older runs outside the ${CASE_RUN_MAX}-run limit)` : ''}`,
    `- Tags ${tags.length ? tags.join(', ') : 'none'}`,
    '',
    '## Note',
    '',
    note,
    '',
    '## Runs',
    '',
    ...(index.length ? index : ['(none)']),
    ''
  ].join('\n')

  // The note and the run index stay; the newest run blocks fill the remaining budget.
  let remaining = CASE_TRANSCRIPT_MAX - head.length
  const kept: string[] = []
  let omitted = 0
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!
    if (block.length + 2 > remaining) {
      omitted += 1
      continue
    }
    remaining -= block.length + 2
    kept.unshift(block)
  }
  const transcript = `${head}${kept.length ? `\n${kept.join('\n\n')}\n` : ''}${omitted ? `\n(${omitted} newer run block${omitted === 1 ? '' : 's'} did not fit the ${CASE_TRANSCRIPT_MAX.toLocaleString('en-US')}-character case budget; the run ids above remain readable with trajectory_read.)\n` : ''}`
  return { runs, transcript, truncated: skipped > 0 || omitted > 0 }
}
