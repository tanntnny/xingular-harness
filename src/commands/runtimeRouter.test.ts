import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentSession } from '@earendil-works/pi-coding-agent'
import { describe, expect, it } from 'vitest'

import { COMMAND_EXPANSION_TYPE, installPluginCommandRouter } from './runtimeRouter'

interface CustomMessage { customType: string; content: string; display: boolean; details: unknown }

function setup(options: { prompts?: Array<{ name: string; content: string }>; skills?: Array<{ name: string; filePath: string; baseDir: string }> } = {}) {
  const sent: Array<{ text: string; options: Record<string, unknown> | undefined }> = []
  const custom: Array<{ message: CustomMessage; options: Record<string, unknown> | undefined }> = []
  const session = {
    extensionRunner: {
      getRegisteredCommands: () => [],
      getCommand: () => undefined,
      createCommandContext: () => ({})
    },
    // A prompt needs no template fields beyond the two the expansion reads.
    resourceLoader: {
      getPrompts: () => ({ prompts: options.prompts ?? [] }),
      getSkills: () => ({ skills: options.skills ?? [] })
    },
    prompt: async (text: string, promptOptions?: Record<string, unknown>) => { sent.push({ text, options: promptOptions }) },
    sendCustomMessage: async (message: CustomMessage, messageOptions?: Record<string, unknown>) => { custom.push({ message, options: messageOptions }) }
  }
  installPluginCommandRouter(session as unknown as AgentSession, [], new Set())
  return { session, sent, custom }
}

describe('a typed command keeps its own text and sends the expansion hidden (ADR-0089)', () => {
  it('expands a prompt template into a hidden note and sends the typed command as the message', async () => {
    const { session, sent, custom } = setup({ prompts: [{ name: 'review', content: 'Review $ARGUMENTS for concurrency problems.' }] })
    await session.prompt('/review the cache')
    expect(custom).toHaveLength(1)
    expect(custom[0]!.message).toMatchObject({ customType: COMMAND_EXPANSION_TYPE, display: false, details: { command: 'review' } })
    expect(custom[0]!.message.content).toContain('Review the cache for concurrency problems.')
    expect(custom[0]!.message.content.startsWith('Expanded from /review the cache:')).toBe(true)
    expect(custom[0]!.options).toEqual({ triggerTurn: false })
    // Pi would expand it again, which would put the whole template back in the transcript.
    expect(sent).toEqual([{ text: '/review the cache', options: { expandPromptTemplates: false } }])
  })

  it('sends a skill body hidden and keeps `/skill:name` as the message', async () => {
    const root = mkdtempSync(join(tmpdir(), 'router-skill-'))
    const file = join(root, 'SKILL.md')
    writeFileSync(file, '---\nname: helper\ndescription: Helps\n---\n\nDo the helper thing.\n')
    const { session, sent, custom } = setup({ skills: [{ name: 'helper', filePath: file, baseDir: root }] })
    await session.prompt('/skill:helper please apply')
    expect(custom[0]!.message.display).toBe(false)
    expect(custom[0]!.message.content).toContain('<skill name="helper"')
    expect(custom[0]!.message.content).toContain('Do the helper thing.')
    expect(custom[0]!.message.content).toContain('please apply')
    expect(sent).toEqual([{ text: '/skill:helper please apply', options: { expandPromptTemplates: false } }])
  })

  it('leaves text alone when it names no template or skill', async () => {
    const { session, sent, custom } = setup({ prompts: [{ name: 'review', content: 'Review $1' }] })
    await session.prompt('/unknown thing')
    expect(custom).toEqual([])
    expect(sent).toEqual([{ text: '/unknown thing', options: undefined }])
    await session.prompt('review the cache')
    expect(custom).toEqual([])
    expect(sent.at(-1)).toEqual({ text: 'review the cache', options: undefined })
  })

  it('never expands when the caller already said not to', async () => {
    const { session, sent, custom } = setup({ prompts: [{ name: 'review', content: 'Review $1' }] })
    await session.prompt('/review the cache', { expandPromptTemplates: false })
    expect(custom).toEqual([])
    expect(sent).toEqual([{ text: '/review the cache', options: { expandPromptTemplates: false } }])
  })

  it('queues the note with the same disposition as a prompt sent into a running reply', async () => {
    const { session, custom, sent } = setup({ prompts: [{ name: 'review', content: 'Review $1' }] })
    await session.prompt('/review the cache', { streamingBehavior: 'steer' })
    expect(custom[0]!.options).toEqual({ deliverAs: 'steer' })
    expect(sent).toEqual([{ text: '/review the cache', options: { streamingBehavior: 'steer', expandPromptTemplates: false } }])
  })
})
