import { describe, expect, it } from 'vitest'

import type { QuestionAnswer, QuestionInput } from '../sessions/registry'
import { NOT_NOW } from './requestCapability'
import {
  CONNECT, describeEndpoint, proposalFrom, questionFor, requestConnectionTool,
  type ConnectionProposal, type ConnectionRequestPort, type ConnectionScope
} from './requestConnection'

const local: ConnectionProposal = { name: 'Roblox Studio', kind: 'local', command: '/usr/local/bin/roblox-mcp', args: ['--port', '44755'], url: null, auth: 'none', envKeys: [], headerKeys: [] }

function harness(options: {
  choice: string | null
  problem?: string | null
  result?: { tools: number; error: string | null }
  fails?: boolean
  scope?: ConnectionScope
  followUp?: boolean
}) {
  const questions: QuestionInput[] = []
  const connected: ConnectionProposal[] = []
  const followUps: string[] = []
  const port: ConnectionRequestPort = {
    scope: options.scope ?? 'agent',
    problem: () => options.problem ?? null,
    connect: async (proposal) => {
      connected.push(proposal)
      if (options.fails) throw new Error('disk full')
      return options.result ?? { tools: 3, error: null }
    },
    continueAfterReply: (title) => { followUps.push(title); return options.followUp ?? true }
  }
  const run = { requestAnswer: async (input: QuestionInput): Promise<QuestionAnswer> => { questions.push(input); return { selected: options.choice ? [options.choice] : [] } } }
  return { tool: requestConnectionTool({ run, port }), questions, connected, followUps }
}
const call = (tool: ReturnType<typeof requestConnectionTool>, input: Record<string, unknown>) => tool.execute(input) as Promise<string>

describe('request_connection', () => {
  it('shows the exact command, where it is switched on, and that it is the agent\'s choice', () => {
    const { tool } = harness({ choice: NOT_NOW })
    const question = questionFor(local, 'agent', 'I need to inspect the open place.')
    expect(question).toContain('The agent asks to connect Roblox Studio, an MCP server.')
    expect(question).toContain('It runs on this computer: "/usr/local/bin/roblox-mcp --port 44755".')
    expect(question).toContain('It is switched on for this agent only.')
    expect(question).toContain('The agent says: "I need to inspect the open place."')
    expect(question).not.toContain('You enter')
    expect(tool.description).toContain('Never pass a credential')
  })

  it('asks a card with Connect recommended and no free text', async () => {
    const { tool, questions } = harness({ choice: NOT_NOW })
    await call(tool, { ...local, reason: 'It reads the open place.' })
    expect(questions).toHaveLength(1)
    const [question] = questions
    expect(question.kind).toBe('capability')
    expect(question.summary).toBe('Connect Roblox Studio')
    expect(question.options.map((option) => option.label)).toEqual([CONNECT, NOT_NOW])
    expect(question.options.filter((option) => option.recommended).map((option) => option.label)).toEqual([CONNECT])
    expect([question.multiSelect, question.allowText]).toEqual([false, false])
  })

  it('adds the server on Connect and says its tools load next message', async () => {
    const { tool, connected, questions, followUps } = harness({ choice: CONNECT })
    const result = await call(tool, { ...local, reason: 'It reads the open place.' })
    expect(connected).toHaveLength(1)
    expect(connected[0].command).toBe('/usr/local/bin/roblox-mcp')
    expect(result).toContain('Roblox Studio is connected and offers 3 tools')
    expect(result).toContain('next message')
    expect(result).toContain('sends a short follow-up')
    expect(followUps).toEqual(['Roblox Studio'])
    expect(questions).toHaveLength(1)
  })

  it('tells the model to ask the person to send a message when no follow-up can be sent', async () => {
    const { tool } = harness({ choice: CONNECT, followUp: false })
    expect(await call(tool, { ...local, reason: 'x' })).toContain('should send a message to continue')
  })

  it('names the address for a remote server and the values the person must enter', async () => {
    const { tool, questions } = harness({ choice: CONNECT, scope: 'project' })
    await call(tool, {
      name: 'Linear', kind: 'remote', url: 'https://mcp.linear.app/mcp', auth: 'headers', headerKeys: ['Authorization'], reason: 'Read my issues.'
    })
    const question = questions[0].question
    expect(question).toContain('Its address is https://mcp.linear.app/mcp, with headers you fill in.')
    expect(question).toContain('You enter Authorization yourself in Settings → Connections')
    expect(question).toContain('the agent never sees a value')
    expect(question).toContain('It is switched on for this project.')
  })

  it('adds nothing on Not now, on no answer, or when the port refuses the proposal', async () => {
    for (const choice of [NOT_NOW, null]) {
      const { tool, connected } = harness({ choice })
      expect(await call(tool, { ...local, reason: 'x' })).toContain('Do not ask again in this reply')
      expect(connected).toEqual([])
    }
    const refused = harness({ choice: CONNECT, problem: 'A connection named "Roblox Studio" already exists. Use mcp_list_tools.' })
    expect(await call(refused.tool, { ...local, reason: 'x' })).toContain('already exists')
    expect(refused.questions).toEqual([])
    expect(refused.connected).toEqual([])
  })

  it('reports a server that was added but did not connect, and keeps it', async () => {
    const { tool } = harness({ choice: CONNECT, result: { tools: 0, error: 'spawn ENOENT' } })
    const result = await call(tool, { ...local, reason: 'x' })
    expect(result).toContain('Added Roblox Studio, but it did not connect: spawn ENOENT')
    expect(result).toContain('Settings → Connections')
    expect(result).toContain('Carry on without it')
  })

  it('reports a failed save without claiming success', async () => {
    const { tool } = harness({ choice: CONNECT, fails: true })
    expect(await call(tool, { ...local, reason: 'x' })).toContain('Could not add Roblox Studio: disk full')
  })

  it('asks about one server only once in a reply', async () => {
    const { tool, questions } = harness({ choice: NOT_NOW })
    await call(tool, { ...local, reason: 'x' })
    expect(await call(tool, { ...local, reason: 'again' })).toContain('already asked about Roblox Studio')
    expect(questions).toHaveLength(1)
  })

  it('never carries a credential, and refuses the fields that would', async () => {
    for (const field of ['env', 'headers', 'values', 'envValues', 'headerValues']) {
      const { tool, questions } = harness({ choice: CONNECT })
      const result = await call(tool, { ...local, reason: 'x', [field]: { TOKEN: 'secret' } })
      expect(result).toContain('Never pass a credential')
      expect(questions).toEqual([])
    }
  })

  it('refuses a proposal a person could not read or run', async () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ ...local, name: '' }, /needs a name/],
      [{ ...local, kind: 'server' }, /Set kind to "local"/],
      [{ ...local, command: '' }, /needs the executable/],
      [{ ...local, command: 'roblox mcp --port 1' }, /Put the executable alone in command/],
      [{ ...local, kind: 'remote', url: 'http://mcp.example.com/mcp' }, /https:\/\//],
      [{ ...local, kind: 'remote', url: 'https://mcp.example.com/mcp', auth: 'password' }, /auth must be/],
      [{ ...local, kind: 'remote', url: 'https://x.dev/mcp', auth: 'none', headerKeys: ['Authorization'] }, /Only auth "headers" takes header keys/],
      [{ ...local, envKeys: ['BAD-KEY'] }, /not a valid environment variable name/],
      [{ ...local, headerKeys: ['X-Key'] }, /takes envKeys, not header keys/]
    ]
    for (const [input, expected] of cases) {
      const { tool, questions } = harness({ choice: CONNECT })
      expect(await call(tool, { ...input, reason: 'x' })).toMatch(expected)
      expect(questions).toEqual([])
    }
  })

  it('quotes only the parts of a command line that need it', () => {
    expect(describeEndpoint({ ...local, args: ['a b', 'plain'] })).toBe('/usr/local/bin/roblox-mcp "a b" plain')
    expect(proposalFrom({ name: 'R', kind: 'remote', url: 'https://x.dev/mcp' })).toEqual({
      proposal: { name: 'R', kind: 'remote', command: '', args: [], url: 'https://x.dev/mcp', auth: 'none', envKeys: [], headerKeys: [] }
    })
  })
})
