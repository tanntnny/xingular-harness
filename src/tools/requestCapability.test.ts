import { describe, expect, it } from 'vitest'

import type { Availability, PluginDescriptor } from '../plugins/types'
import type { QuestionAnswer, QuestionInput } from '../sessions/registry'
import { cleanReason, DONT_ASK_AGAIN, ENABLE, NOT_NOW, requestCapabilityTool, type CapabilityRequestPort, type CapabilityState } from './requestCapability'

const ready: Availability = { state: 'ready' }
const descriptor = (id: string, extra: Partial<PluginDescriptor> = {}): PluginDescriptor => ({
  id, title: id.toUpperCase(), description: `${id} does a thing.`, switchable: { on: false },
  optional: { useWhen: `Use ${id} when needed.`, risk: 'low', enable: { kind: 'attach' } }, ...extra
})

function harness(state: Record<string, CapabilityState>, choice: string | null, descriptors = [descriptor('a'), descriptor('b', { optional: { useWhen: 'B.', risk: 'sensitive', enable: { kind: 'attach' } } })]) {
  const questions: QuestionInput[] = []
  const calls: string[] = []
  let follow = true
  const port: CapabilityRequestPort = {
    descriptors,
    state: (id) => state[id] ?? { kind: 'unknown' },
    enable: async (id) => { calls.push(`enable:${id}`) },
    decline: (id) => { calls.push(`decline:${id}`) },
    continueAfterReply: (title) => { calls.push(`continue:${title}`); return follow }
  }
  const run = { requestAnswer: async (input: QuestionInput): Promise<QuestionAnswer> => { questions.push(input); return { selected: choice ? [choice] : [] } } }
  const tool = requestCapabilityTool({ run, descriptors, port })
  return { tool, questions, calls, noFollowUp: () => { follow = false } }
}
const call = (tool: ReturnType<typeof requestCapabilityTool>, input: Record<string, unknown>) => tool.execute(input) as Promise<string>

describe('request_capability', () => {
  it('lists what can be requested in a description that does not depend on state', () => {
    const on = harness({ a: { kind: 'on' } }, null).tool.description
    const off = harness({ a: { kind: 'ask', unmet: [], availability: ready } }, null).tool.description
    expect(on).toBe(off)
    expect(on).toContain('- a: Use a when needed.')
    expect(on).toContain('- b: B.')
  })

  it('asks a question with three choices, recommends Enable, and takes no free text', async () => {
    const { tool, questions } = harness({ b: { kind: 'ask', unmet: [], availability: ready } }, NOT_NOW)
    await call(tool, { id: 'b', reason: 'I need to read a window.' })
    expect(questions).toHaveLength(1)
    const [question] = questions
    expect(question.kind).toBe('capability')
    expect(question.options.map((option) => option.label)).toEqual([ENABLE, NOT_NOW, DONT_ASK_AGAIN])
    expect(question.options.filter((option) => option.recommended).map((option) => option.label)).toEqual([ENABLE])
    expect(question.allowText).toBe(false)
    expect(question.multiSelect).toBe(false)
    expect(question.question).toContain('b does a thing.')
    expect(question.question).toContain('The agent says: "I need to read a window."')
    expect(question.question).toContain('each sensitive action still asks you')
  })

  it('switches on after Enable and asks for one follow-up', async () => {
    const { tool, calls } = harness({ a: { kind: 'ask', unmet: [], availability: ready } }, ENABLE)
    const result = await call(tool, { id: 'a', reason: 'x' })
    expect(calls).toEqual(['enable:a', 'continue:A'])
    expect(result).toContain('is switched on')
    expect(result).toContain('follow-up')
  })

  it('tells the model to say so when no follow-up can be sent', async () => {
    const h = harness({ a: { kind: 'ask', unmet: [], availability: ready } }, ENABLE)
    h.noFollowUp()
    expect(await call(h.tool, { id: 'a', reason: 'x' })).toContain('send a message to continue')
  })

  it('records Don\'t ask again and does nothing on Not now', async () => {
    const decline = harness({ a: { kind: 'ask', unmet: [], availability: ready } }, DONT_ASK_AGAIN)
    expect(await call(decline.tool, { id: 'a', reason: 'x' })).toContain('not to be asked')
    expect(decline.calls).toEqual(['decline:a'])
    const later = harness({ a: { kind: 'ask', unmet: [], availability: ready } }, NOT_NOW)
    await call(later.tool, { id: 'a', reason: 'x' })
    expect(later.calls).toEqual([])
  })

  it('treats no answer as Not now', async () => {
    const { tool, calls } = harness({ a: { kind: 'ask', unmet: [], availability: ready } }, null)
    expect(await call(tool, { id: 'a', reason: 'x' })).toContain('not now')
    expect(calls).toEqual([])
  })

  it('asks about the same capability only once in a reply', async () => {
    const { tool, questions } = harness({ a: { kind: 'ask', unmet: [], availability: ready } }, NOT_NOW)
    await call(tool, { id: 'a', reason: 'x' })
    expect(await call(tool, { id: 'a', reason: 'again' })).toContain('already asked')
    expect(questions).toHaveLength(1)
  })

  it('does not ask when the answer is already known', async () => {
    const cases: [CapabilityState, RegExp][] = [
      [{ kind: 'on' }, /already switched on/],
      [{ kind: 'scoped-off', scope: 'project' }, /switched off for this project/],
      [{ kind: 'declined' }, /asked not to be asked/],
      [{ kind: 'ask', unmet: ['b'], availability: ready }, /needs B first/],
      [{ kind: 'ask', unmet: [], availability: { state: 'unavailable', reason: 'No binary.' } }, /No binary\./]
    ]
    for (const [state, expected] of cases) {
      const { tool, questions, calls } = harness({ a: state }, ENABLE)
      expect(await call(tool, { id: 'a', reason: 'x' })).toMatch(expected)
      expect(questions).toEqual([])
      expect(calls).toEqual([])
    }
  })

  it('only points at a setup step, and never asks', async () => {
    const setup = descriptor('s', { switchable: undefined, optional: { useWhen: 'S.', risk: 'low', enable: { kind: 'setup', page: 'Settings > Browser' } } })
    const { tool, questions, calls } = harness({ s: { kind: 'ask', unmet: [], availability: ready } }, ENABLE, [setup])
    expect(await call(tool, { id: 's', reason: 'x' })).toContain('Settings > Browser')
    expect(questions).toEqual([])
    expect(calls).toEqual([])
  })

  it('mentions missing setup in the question instead of refusing', async () => {
    const { tool, questions } = harness({ a: { kind: 'ask', unmet: [], availability: { state: 'needs-setup', reason: 'Grant access.', action: 'open Settings' } } }, NOT_NOW)
    await call(tool, { id: 'a', reason: 'x' })
    expect(questions[0].question).toContain('It needs setup first: Grant access. (open Settings).')
  })

  it('rejects an unknown id and lists the valid ones', async () => {
    const { tool, questions } = harness({}, ENABLE)
    const result = await call(tool, { id: 'nope', reason: 'x' })
    expect(result).toContain('Valid ids: a, b')
    expect(questions).toEqual([])
  })

  it('reports a failed switch without claiming success', async () => {
    const h = harness({ a: { kind: 'ask', unmet: [], availability: ready } }, ENABLE)
    const failing = requestCapabilityTool({
      run: { requestAnswer: async () => ({ selected: [ENABLE] }) },
      descriptors: [descriptor('a')],
      port: { descriptors: [descriptor('a')], state: () => ({ kind: 'ask', unmet: [], availability: ready }), enable: async () => { throw new Error('disk full') }, decline: () => undefined, continueAfterReply: () => true }
    })
    expect(await call(failing, { id: 'a', reason: 'x' })).toContain('Could not switch on A: disk full')
    expect(h.calls).toEqual([])
  })

  it('shows the model\'s reason as one bounded line', () => {
    expect(cleanReason('line one\n\u0007line two   \t three')).toBe('line one line two three')
    expect(cleanReason('x'.repeat(500))).toHaveLength(240)
    expect(cleanReason(42)).toBe('')
  })
})
