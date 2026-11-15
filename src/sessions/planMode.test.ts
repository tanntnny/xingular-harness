import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { CONTEXT_MESSAGE_TYPE, CONTEXT_SNAPSHOT_KEY, fit } from '../prompt/compile'
import { GET_CAPABILITIES } from '../tools/getCapabilities'
import { deniedPlanBashCommand, finalizePlanOutcome, normalModeTools, normalToolsForBranch, PLAN_INSTRUCTIONS, PLAN_TOOLS_ENTRY, PLAN_REPAIR_INSTRUCTIONS, PLAN_SECTION_ID, parsePlanOutcome, parseProposedPlan, planModeTools, planRefusal, planSection, QUESTION_TOOL_NAMES } from './planMode'

function history(sectionIds: string[]): string {
  const file = join(mkdtempSync(join(tmpdir(), 'plan-history-')), 'session.jsonl')
  const snapshot = sectionIds.map((id) => ({ id, title: id, body: 'x', sources: [], budget: 100, size: 1, cut: false }))
  writeFileSync(file, [
    JSON.stringify({ type: 'session', id: 'session' }),
    JSON.stringify({ type: 'custom_message', id: 'c1', parentId: null, customType: CONTEXT_MESSAGE_TYPE, details: { [CONTEXT_SNAPSHOT_KEY]: snapshot } })
  ].join('\n'))
  return file
}

describe('plan mode', () => {
  it('keeps question tools out of normal mode and available to an eligible plan', () => {
    const registered = ['read', 'bash', 'ask_user', 'ask_user_question', 'spawn_subagent', 'wait_subagents']
    const normal = normalModeTools(registered)
    expect(normal).toEqual(['read', 'bash', 'spawn_subagent', 'wait_subagents'])
    expect(QUESTION_TOOL_NAMES).toEqual(new Set(['ask_user', 'ask_user_question']))
    expect(planModeTools(normal, [], registered)).toEqual(['read', 'bash', 'spawn_subagent', 'wait_subagents', 'ask_user', 'ask_user_question'])
  })

  it('keeps read-only inspection and recall plus provider tools marked read-only', () => {
    const normal = ['read', 'bash', 'edit', 'write', 'grep', 'ask_user', 'wiki_search', 'memory_append', 'spawn_subagent', 'files_read', 'files_write', 'skill_load', GET_CAPABILITIES]
    expect(planModeTools(normal, ['files_read'])).toEqual(['read', 'bash', 'grep', 'ask_user', 'wiki_search', 'spawn_subagent', 'files_read', 'skill_load', GET_CAPABILITIES])
  })

  it('refuses changes, memory writes and unclassified delegation with a reason the model can act on', () => {
    const readOnly = new Set(['files_read'])
    for (const tool of ['read', 'grep', 'wiki_read', 'files_read', 'ask_user', 'wait_subagents']) expect(planRefusal(tool, readOnly), tool).toBeNull()
    for (const tool of ['write', 'edit', 'memory_append', 'wiki_propose', 'spawn_subagent', 'mcp_call_tool', 'files_write']) {
      expect(planRefusal(tool, readOnly), tool).toContain('Plan mode is research-only')
    }
  })

  it('admits Bash for the read-only sandbox but refuses outside scope and system-acting commands', () => {
    for (const command of ['git log --oneline -5', 'rg -n planRefusal src | head', 'ls -la && cat package.json', 'ssh host uname', 'cat x | /usr/bin/ssh host', 'curl https://example.com']) {
      expect(planRefusal('bash', new Set(), { command }), command).toBeNull()
    }
    expect(planRefusal('bash', new Set(), { command: 'ls', workspaceWriteScope: 'outside' })).toContain('Plan mode Bash is read-only')
    for (const command of ['sudo ls', 'ls; osascript -e 1', 'echo $(defaults read x)', 'true && kill 1', '(open .)']) {
      expect(planRefusal('bash', new Set(), { command }), command).toContain('Plan mode Bash is read-only')
    }
    expect(deniedPlanBashCommand('git open-pr')).toBeNull()
  })

  it('allows delegation only when the tool validates a named research profile', () => {
    const eligible = (args: Record<string, unknown>) => args.agent === 'explorer'
    expect(planRefusal('spawn_subagent', new Set(), { agent: 'explorer' }, eligible)).toBeNull()
    expect(planRefusal('spawn_subagent', new Set(), { agent: 'worker' }, eligible)).toContain('research-only')
  })

  it('allows only provider calls whose arguments are explicitly classified as research-safe', () => {
    const safeBrowserCall = (input: Record<string, unknown>) => input.op === 'navigate' || input.op === 'scroll'
    expect(planRefusal('browser', new Set(), { op: 'navigate' }, safeBrowserCall)).toBeNull()
    expect(planRefusal('browser', new Set(), { op: 'click' }, safeBrowserCall)).toContain('research-only')
    expect(planRefusal('browser', new Set(), { op: 'submit' }, safeBrowserCall)).toContain('research-only')
  })

  it('adds its instructions while on, withdraws them once after, and is absent otherwise', () => {
    const section = planSection(true, null)!
    expect(section).toMatchObject({ id: PLAN_SECTION_ID, body: PLAN_INSTRUCTIONS, budget: 8_000, dynamic: true })
    expect(fit(PLAN_INSTRUCTIONS, section.budget, '')).toEqual({ body: PLAN_INSTRUCTIONS, cut: false })
    expect(planSection(true, null, true)?.body).toContain('read-only research subagent')
    expect(PLAN_INSTRUCTIONS).toContain('<proposed_plan>')
    expect(PLAN_INSTRUCTIONS).toContain('path:line')
    expect(PLAN_INSTRUCTIONS).toContain('never edit remote files, change remote data')
    expect(PLAN_INSTRUCTIONS).toContain('Start each plan with a concise `Goal` or `Summary` section')
    expect(PLAN_INSTRUCTIONS).toContain('Scale detail, not word count')
    expect(PLAN_INSTRUCTIONS).toContain('specific verification')
    expect(PLAN_INSTRUCTIONS).toContain('expected results')
    expect(PLAN_INSTRUCTIONS).toContain('only to a named profile in the plan-specific Subagents list')
    expect(PLAN_INSTRUCTIONS).toContain('use ask_user before finalizing—even if you have a recommended default')
    expect(PLAN_INSTRUCTIONS).toContain('Do not ask about discoverable facts')
    expect(PLAN_INSTRUCTIONS).toContain('use ask_user with `uiSketch: true`')
    expect(PLAN_INSTRUCTIONS).toContain('Do not force sketches for routine changes')
    expect(PLAN_INSTRUCTIONS).toContain('Respect a request to decide autonomously')
    expect(PLAN_INSTRUCTIONS).toContain('After resolving material user-owned choices')
    expect(PLAN_INSTRUCTIONS).toContain('say that no plan is needed')
    expect(PLAN_INSTRUCTIONS).toContain('that instruction outranks this section')
    expect(PLAN_INSTRUCTIONS).toContain('is a valid ending')
    expect(PLAN_INSTRUCTIONS).toContain('Do not plan work that exists')
    expect(planSection(false, null)).toBeNull()
    expect(planSection(false, history(['blocks']))).toBeNull()
    expect(planSection(false, history(['blocks', PLAN_SECTION_ID]))).toMatchObject({ id: PLAN_SECTION_ID, body: null, dynamic: true })
  })

  it('requires ask_user for necessary input in planning and repair', () => {
    for (const instructions of [PLAN_INSTRUCTIONS, PLAN_REPAIR_INSTRUCTIONS]) {
      expect(instructions).toContain('ask_user')
      expect(instructions).toContain('<plan_blocked>')
      expect(instructions).toContain('unavailable')
      expect(instructions).toContain('free text')
      expect(instructions).not.toContain('<plan_clarification>')
    }
    expect(PLAN_REPAIR_INSTRUCTIONS).toContain('then return a complete plan')
    expect(PLAN_REPAIR_INSTRUCTIONS).toContain('Do not research again')
    expect(PLAN_REPAIR_INSTRUCTIONS).toContain('end with no block')
  })
})

describe('structured plan outcomes', () => {
  it('accepts one complete plan block, one blocked block, or a reply that needs no plan', () => {
    expect(parsePlanOutcome('<proposed_plan># Title\nSteps</proposed_plan>')).toMatchObject({ kind: 'plan_ready', plan: { title: 'Title' } })
    expect(parsePlanOutcome('<plan_blocked> Input unavailable. </plan_blocked>')).toEqual({ kind: 'blocked', reason: 'Input unavailable.' })
    for (const text of ['Just an answer.', 'Nothing to plan: src/cache.ts:41 already stores the selection.']) {
      expect(parsePlanOutcome(text), text).toEqual({ kind: 'no_plan' })
    }
    for (const text of ['', '   ', '<proposed_plan>x', '<proposed_plan> </proposed_plan>', '<plan_blocked> </plan_blocked>', '<plan_blocked>x', '</plan_blocked><plan_blocked>x', '<plan_blocked>x</plan_blocked><plan_blocked>y</plan_blocked>', '<plan_clarification>Which?</plan_clarification>', '<proposed_plan>x</proposed_plan><plan_clarification>y</plan_clarification>', '<proposed_plan>x</proposed_plan><plan_blocked>y</plan_blocked>', '<proposed_plan>x</proposed_plan><proposed_plan>y</proposed_plan>', '</proposed_plan><proposed_plan>x']) {
      expect(parsePlanOutcome(text), text).toEqual({ kind: 'invalid' })
    }
  })

  it('reads a tag the reply quotes inside code as text, not as an outcome', () => {
    const fenced = 'Plan mode expects a plan block:\n```\n<proposed_plan>\n# Example\n</proposed_plan>\n```\nThe work is already done, so there is nothing to plan.'
    expect(parsePlanOutcome(fenced)).toEqual({ kind: 'no_plan' })
    expect(parsePlanOutcome('End with one `<proposed_plan>` block and nothing else.\nThe cache already does this.')).toEqual({ kind: 'no_plan' })
    const beside = '<proposed_plan># Real\n\n1. Do it.</proposed_plan>\n\nQuoted: `<plan_blocked>` is for missing input.'
    expect(parsePlanOutcome(beside)).toMatchObject({ kind: 'plan_ready', plan: { title: 'Real' } })
  })

  it('repairs a malformed block once and never repairs a reply that needs no plan', async () => {
    let calls = 0
    const repair = async () => { calls++; return '<plan_blocked>Input unavailable.</plan_blocked>' }
    expect(await finalizePlanOutcome('<proposed_plan>x</proposed_plan>', repair)).toMatchObject({ outcome: { kind: 'plan_ready' }, repaired: false })
    expect(await finalizePlanOutcome('Nothing to plan.', repair)).toEqual({ outcome: { kind: 'no_plan' }, repaired: false })
    expect(calls).toBe(0)
    expect(await finalizePlanOutcome('<proposed_plan>x', repair)).toEqual({ outcome: { kind: 'blocked', reason: 'Input unavailable.' }, repaired: true })
    expect(calls).toBe(1)
    expect(await finalizePlanOutcome('<proposed_plan>x', async () => { throw new Error('failed') })).toEqual({ outcome: { kind: 'invalid' }, repaired: true })
  })
})

describe('parseProposedPlan', () => {
  it('returns the title, body and surrounding text of a closed block', () => {
    expect(parseProposedPlan('Here is what I found.\n<proposed_plan>\n# Add cache\n\n1. Edit `src/a.ts`\n</proposed_plan>\nAsk me to start.')).toEqual({
      before: 'Here is what I found.',
      title: 'Add cache',
      body: '1. Edit `src/a.ts`',
      after: 'Ask me to start.',
      complete: true
    })
  })

  it('treats a missing closing tag as a plan still streaming', () => {
    expect(parseProposedPlan('<proposed_plan># Draft\n\n1. Read')).toMatchObject({ title: 'Draft', body: '1. Read', after: '', complete: false })
  })

  it('falls back to a generic title when the block has no heading', () => {
    expect(parseProposedPlan('<proposed_plan>1. Only steps</proposed_plan>')).toMatchObject({ title: 'Plan', body: '1. Only steps', complete: true })
  })

  it('uses the last block when a reply has several', () => {
    const plan = parseProposedPlan('<proposed_plan># First</proposed_plan>\n<proposed_plan># Second</proposed_plan>')
    expect(plan).toMatchObject({ title: 'Second', complete: true })
    expect(plan?.before).toContain('# First')
  })

  it('returns null when the reply has no block', () => {
    expect(parseProposedPlan('Just an answer.')).toBeNull()
  })

  it('ignores a block quoted inside a fenced example', () => {
    expect(parseProposedPlan('For example:\n```\n<proposed_plan>\n# Quoted\n</proposed_plan>\n```\nNothing to do.')).toBeNull()
  })
})

describe('normalToolsForBranch', () => {
  const declared = (added: string[], removed: string[] = []) => ({ type: 'message', message: { role: 'system', toolsAdded: added.map(name => ({ name })), toolsRemoved: removed.map(name => ({ name })) } })
  const patch = { type: 'message', message: { role: 'system' } }
  const user = { type: 'message', message: { role: 'user' } }
  const begin = (normal: string[]) => ({ type: 'custom', customType: PLAN_TOOLS_ENTRY, data: { phase: 'begin', normal } })
  const end = { type: 'custom', customType: PLAN_TOOLS_ENTRY, data: { phase: 'end' } }
  const normal = ['read', 'bash', 'edit', 'write']

  it('leaves a branch alone when its last tool set was declared in normal mode', () => {
    expect(normalToolsForBranch([])).toBeNull()
    expect(normalToolsForBranch([declared(normal), user])).toBeNull()
    expect(normalToolsForBranch([declared(normal), begin(normal), declared(['ask_user'], ['edit', 'write']), end, declared(['edit', 'write'], ['ask_user']), user])).toBeNull()
  })

  it('returns the normal tools when the last tool set is a plan set, ended or not', () => {
    expect(normalToolsForBranch([declared(normal), begin(normal), declared(['ask_user'], ['edit', 'write']), user, end])).toEqual(normal)
    expect(normalToolsForBranch([declared(normal), begin(normal), declared(['ask_user'], ['edit', 'write']), user])).toEqual(normal)
  })

  it('looks past a later plan that declared nothing new and past messages without tool changes', () => {
    const later = ['read', 'bash', 'edit', 'write', 'web_fetch']
    expect(normalToolsForBranch([declared(normal), begin(normal), declared(['ask_user'], ['edit']), end, begin(later), patch, end, user])).toEqual(normal)
  })

  it('ignores malformed entries', () => {
    const broken = { type: 'custom', customType: PLAN_TOOLS_ENTRY, data: { phase: 'begin', normal: 'edit' } }
    expect(normalToolsForBranch([declared(normal), broken, declared(['ask_user'], ['edit'])])).toBeNull()
  })
})
