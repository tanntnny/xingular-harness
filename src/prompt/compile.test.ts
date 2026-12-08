import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'

import { dataRoot } from '../../tests/helpers'
import type { CallerContext } from '../core/caller'
import { createEnv, TERMINAL_PRODUCT_NAME, type HarnessEnv } from '../core/env'
import { writeJson } from '../core/fs'
import { closeIndex } from '../core/index'
import { materialise } from '../variant/materialise'
import * as store from '../variant/store'
import type { Variant } from '../variant/surface'
import * as notes from '../wiki/notes'
import { SESSION_GUIDANCE } from '../tools/sessionName'
import { TODO_GUIDANCE } from '../tools/todo'
import { PLAN_INSTRUCTIONS, planSection } from '../sessions/planMode'
import { compile, fit, load, PROGRESS_GUIDANCE, render, requiredSkillsText, REQUIRED_SKILLS_BUDGET, renderCompactionCheckpoint, REPORTING_GUIDANCE, REQUEST_SKILL_GUIDANCE, SESSION_GROUP_GUIDANCE, sessionFile, sessionLaunch, SECTION_ORDER, type ContextUpdate, type HostSection, type Launch } from './compile'
import { REPORTING_BUDGET } from './reporting'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach(closeIndex))

function setup(): HarnessEnv {
  const root = dataRoot()
  roots.push(root)
  writeJson(join(root, 'projects.json'), [{ id: 'p1', name: 'Xingular Agent', rootPath: '/src/xingular-agent', autoMaintenance: true, createdAt: 't', slug: 'xingular-agent' }])
  notes.ensureLayout(root, 'Test')
  notes.write(root, 'projects/xingular-agent/decisions', '---\ntitle: Decisions\n---\n\nTauri 2 for the shell. See [[library/glossary]].\n')
  notes.write(root, 'library/glossary', '# Glossary\n\nA harness is the system around a model.\n')
  mkdirSync(join(root, 'runs/run-1'), { recursive: true })
  return createEnv(root)
}

const variant: Variant = {
  'systemprompt.md': 'You draft release notes.\n',
  'guardrails.md': 'Never publish without a review.\n- When writing a changelog, load the `changelog` skill.\n',
  'memory.md': 'Releases ship on Tuesdays.\n',
  'tool_guidance.md': 'Prefer grep over reading whole files.\n',
  'skills/changelog/SKILL.md': '---\nname: changelog\ndescription: writing a changelog\n---\nGroup by type.\n',
  'sub_agents/reader/AGENT.md': '---\ndescription: reads long logs and answers briefly\n---\nRead the log and answer in three lines.\n',
  'scripts/count.py': 'print(1)\n'
}

const agent = (extra: Partial<CallerContext> = {}): CallerContext => ({ agentId: 'nora', agentName: 'Nora', projectId: 'p1', runId: 'run-1', actor: 'Chat', ...extra })
const identity: HostSection = { id: 'identity', title: 'Identity', body: 'You are Nora.', budget: 1000, order: 10 }
const work = (body: string): HostSection => ({ id: 'work', title: 'Active work', body, budget: 1000, order: 70, dynamic: true })
const hosted = (extra: Partial<Launch> = {}): Launch => ({ sections: [identity, work('You have no unresolved work.')], tools: ['read'], ...extra })

function scoped(env: HarnessEnv) {
  store.seed(env.root, 'nora', variant)
  return materialise(env.root, { scope: 'nora' }, { subagents: true })
}

test('cuts at a paragraph and points to the rest', () => {
  expect(fit('short', 100, '(more)')).toEqual({ body: 'short', cut: false })
  const cut = fit(`${'a'.repeat(40)}\n\n${'b'.repeat(40)}\n\n${'c'.repeat(40)}`, 100, '(more)')
  expect(cut.cut).toBe(true)
  expect(cut.body).toBe(`${'a'.repeat(40)}\n\n${'b'.repeat(40)}\n\n(more)`)
})

test('a compaction checkpoint carries the request, active plan instructions, and current todo within a bound', () => {
  const checkpoint = renderCompactionCheckpoint({
    goal: 'Finish the migration',
    todo: [
      { text: 'Inspect the current flow', status: 'completed' },
      { text: 'Preserve the open question about retries', status: 'in_progress' },
      { text: 'Verify the fallback path', status: 'pending' }
    ],
    planInstructions: 'Plan mode remains read-only.'
  })!
  expect(checkpoint).toContain('not a new user request')
  expect(checkpoint).toContain('Finish the migration')
  expect(checkpoint).toContain('Plan mode remains read-only.')
  expect(checkpoint).toContain('[~] Preserve the open question about retries')
  expect(checkpoint).toContain('[ ] Verify the fallback path')
  expect(checkpoint).toContain('[x] Inspect the current flow')
  expect(checkpoint.indexOf('In progress and pending')).toBeLessThan(checkpoint.indexOf('Completed (1)'))
  expect(Array.from(checkpoint).length).toBeLessThanOrEqual(8_100)
  expect(renderCompactionCheckpoint({ goal: 'A completed request', todo: [] })).toBeNull()
})

test('compilation and compaction deliver the complete current plan instructions', () => {
  const env = setup()
  const pack = compile(env, agent(), hosted({ sections: [planSection(true, null)!] }), scoped(env))
  expect(pack.sections.find((entry) => entry.id === 'plan')).toMatchObject({ body: PLAN_INSTRUCTIONS, cut: false })
  expect(renderCompactionCheckpoint({ goal: 'Plan the work', todo: [], planInstructions: PLAN_INSTRUCTIONS })).toContain(PLAN_INSTRUCTIONS)
})

test('a compaction checkpoint preserves an entire 8,000-character plan alongside bounded request and todo state', () => {
  const planInstructions = `${'p'.repeat(7_980)}END OF PLAN MARKER!!`
  expect(Array.from(planInstructions)).toHaveLength(8_000)
  const checkpoint = renderCompactionCheckpoint({
    goal: 'g'.repeat(2_000),
    todo: [
      { text: 'a'.repeat(3_000), status: 'in_progress' },
      { text: 'c'.repeat(1_000), status: 'completed' }
    ],
    planInstructions
  })!
  expect(checkpoint).toContain(planInstructions)
  expect(checkpoint).toContain('### In progress and pending')
  expect(checkpoint).toContain('### Completed (1)')
  expect(Array.from(checkpoint).length).toBeLessThanOrEqual(13_100)

  const oversized = renderCompactionCheckpoint({ goal: '', todo: [], planInstructions: 'p'.repeat(20_000) })!
  expect(Array.from(oversized).length).toBeLessThanOrEqual(13_100)
  expect(oversized).toContain(`${'p'.repeat(8_000)}…`)
})

test('the variant supplies the instructions, guardrails, memory, subagents, scripts and tool guidance, in order', () => {
  const env = setup()
  const pack = compile(env, agent(), hosted(), scoped(env))
  const ids = pack.sections.map((entry) => entry.id)
  expect(ids).toEqual(['harness-identity', 'identity', 'system', 'guardrails', 'memory', 'subagents', 'scripts', 'work', 'wiki', 'tools', 'reporting'])
  const text = render(env, pack)
  expect(text).toContain('## Harness identity\n\nYou are an AI agent running on Xingular Agent.')
  expect(text).toContain('You draft release notes.')
  expect(text).toContain('Never publish without a review.')
  expect(text).toContain('Releases ship on Tuesdays.')
  expect(text).toContain('- reader — reads long logs and answers briefly')
  expect(text).toMatch(/scripts: count\.py/)
  expect(text).toContain('### How to use your tools\n\nPrefer grep over reading whole files.')
  expect(pack.variant).toEqual({ scope: 'nora', fingerprint: store.head(env.root, 'nora')!.fingerprint })
  expect(pack.sections.find((entry) => entry.id === 'system')!.sources).toEqual([{ id: 'nora', kind: 'variant', revision: pack.variant!.fingerprint }])
})

test('without a variant, the Harness identity and application sections remain', () => {
  const env = setup()
  const pack = compile(env, agent(), hosted())
  expect(pack.sections.map((entry) => entry.id)).toEqual(['harness-identity', 'identity', 'work', 'wiki', 'tools', 'reporting'])
  expect(pack.variant).toBeNull()
})

test('the stable Harness identity uses the configured product name', () => {
  const env = setup()
  const identitySection = compile(env, agent(), hosted()).sections[0]
  expect(identitySection).toMatchObject({
    id: 'harness-identity',
    title: 'Harness identity',
    body: 'You are an AI agent running on Xingular Agent. You and the user share one workspace, and your job is to collaborate with them until their intended goal is completely handled.'
  })
  expect(compile(env, agent(), hosted({ model: 'openai/gpt-6' })).sections[0]!.body).toContain('based on openai/gpt-6')

  const customEnv = createEnv(env.root, { productName: 'Example Harness' })
  expect(render(customEnv, compile(customEnv, agent(), hosted()))).toContain('You are an AI agent running on Example Harness.')
})

test('the standalone terminal names itself, and a surface field changes nothing about it', () => {
  const env = setup()
  const cliEnv = createEnv(env.root, { productName: TERMINAL_PRODUCT_NAME })
  expect(TERMINAL_PRODUCT_NAME).toBe('Xingular Agent CLI')
  expect(render(cliEnv, compile(cliEnv, agent(), hosted()))).toContain('You are an AI agent running on Xingular Agent CLI.')
  // The label is the product name a host supplies, never a branch on the caller's surface.
  const asTerminal = compile(cliEnv, agent({ surface: 'cli' }), hosted())
  const asHost = compile(cliEnv, agent(), hosted())
  expect(render(cliEnv, asTerminal)).toBe(render(cliEnv, asHost))
  // The longer name fits its section budget, and nothing in the pack is cut to make room.
  expect(asTerminal.sections.every((entry) => !entry.cut)).toBe(true)
})

test('read-only file guidance names absolute and home paths plus the configured data root', () => {
  const env = setup()
  const tools = compile(env, agent(), hosted()).sections.find((entry) => entry.id === 'tools')!.body
  expect(tools).toContain('absolute paths')
  expect(tools).toContain('paths beginning with ~')
  expect(tools).toContain('not a read boundary')
  expect(tools).toContain(`The Harness data root is ${env.root}`)
  expect(tools).toContain('Edits and commands still pass through the Harness gate')
  expect(tools).not.toContain('within this session\'s working folder')
})

test('the tools section makes an approval a control the person clicks, never a message to ask for', () => {
  const env = setup()
  const tools = compile(env, agent(), hosted()).sections.find((entry) => entry.id === 'tools')!.body
  expect(tools).toContain('the Harness pauses that exact call')
  expect(tools).toContain('Never ask for permission in a message')
  expect(tools).toContain('a denial arrives as the tool result')
  expect(tools).toContain('call the tool and the Harness pauses that one call')
  expect(tools).not.toContain('Outside file targets require one-call approval')
})

test('a tool-free side run does not receive main tool guidance', () => {
  const env = setup()
  const pack = compile(env, agent(), { ...hosted(), hideToolGuidance: true })
  expect(pack.sections.map((entry) => entry.id)).not.toContain('tools')
})

test('the Wiki section lists the current project\'s notes and only describes wiki_write when it is on', () => {
  const env = setup()
  const text = render(env, compile(env, agent(), hosted()))
  expect(text).toContain('- projects/xingular-agent/decisions — Decisions')
  expect(text).toContain('wiki_search, wiki_read and wiki_list read project notes.')
  expect(text).not.toContain('wiki_write')
  expect(render(env, compile(env, agent(), hosted({ tools: ['read', 'wiki_write'] })))).toContain('wiki_write saves one')
})

test('the Wiki section points at lessons from earlier runs only when there are some', () => {
  const env = setup()
  expect(render(env, compile(env, agent(), hosted()))).not.toContain('library/lessons')
  notes.write(env.root, 'library/lessons/check-the-lockfile', '# Check the lockfile\n')
  expect(render(env, compile(env, agent(), hosted()))).toContain('1 of them is a lesson from earlier runs, under library/lessons')
})

test('selected notes are references for this request only', () => {
  const env = setup()
  const launch = hosted({ references: [{ kind: 'note', path: 'library/glossary' }, { kind: 'line', id: 'l1', label: 'Line', text: 'The user pinned a screenshot.' }] })
  const section = compile(env, agent(), launch).sections.find((entry) => entry.id === 'references')!
  expect(section.body).toContain('The user pinned a screenshot.')
  expect(section.body).toContain('A harness is the system around a model.')
  expect(section.sources[0]).toMatchObject({ id: 'library/glossary', kind: 'note' })
  expect(SECTION_ORDER.references).toBeLessThan(SECTION_ORDER.wiki)
})

test('a required skill is loaded into the request from the pinned variant', () => {
  const env = setup()
  const materialised = scoped(env)
  const section = compile(env, agent(), hosted({ requiredSkills: [{ name: 'changelog' }] }), materialised).sections.find((entry) => entry.id === 'required-skills')!
  expect(section.title).toBe('Required skills')
  expect(section.body).toContain('The person required these skills for this request.')
  expect(section.body).toContain('Group by type.')
  expect(section.body).not.toContain('description: writing a changelog')
  expect(section.body).toContain(materialised.dir)
  expect(section.sources).toEqual([{ id: 'changelog', kind: 'skill', revision: materialised.fingerprint }])
  expect(SECTION_ORDER.references).toBeLessThan(SECTION_ORDER.requiredSkills)
  expect(SECTION_ORDER.requiredSkills).toBeLessThan(SECTION_ORDER.wiki)
})

test('a required skill the session discovered loads as skill_load finds it, not only from the variant', () => {
  const env = setup()
  const materialised = scoped(env)
  const folder = join(env.root, 'discovered', 'design-review')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), '---\nname: design-review\ndescription: critique before changing\n---\nCritique before changing.\n')
  const remaining = compile(env, agent(), hosted({ requiredSkills: [{ name: 'design-review' }] }), materialised).sections.find((entry) => entry.id === 'required-skills')!
  expect(remaining.body).toContain('design-review: this skill is unavailable in this session.')
  const section = compile(env, agent(), hosted({ requiredSkills: [{ name: 'design-review' }], discoveredSkills: [folder] }), materialised).sections.find((entry) => entry.id === 'required-skills')!
  expect(section.body).toContain('Critique before changing.')
  expect(section.body).not.toContain('unavailable')
  expect(section.sources).toEqual([{ id: 'design-review', kind: 'skill', revision: materialised.fingerprint }])
})

test('a required skill that is not in the session is reported honestly and names are deduplicated', () => {
  const env = setup()
  const materialised = scoped(env)
  const section = compile(env, agent(), hosted({ requiredSkills: [{ name: 'changelog' }, { name: 'changelog' }, { name: 'missing' }] }), materialised).sections.find((entry) => entry.id === 'required-skills')!
  expect(section.body.match(/### changelog/g)).toHaveLength(1)
  expect(section.body).toContain('missing: this skill is unavailable in this session.')
  expect(section.sources.map((source) => source.id)).toEqual(['changelog'])
})

test('a long required skill is cut with a notice that names it and where all of it is', () => {
  const long = Array.from({ length: 2000 }, (_, index) => `Step ${index}: do the thing.`).join('\n\n')
  const text = requiredSkillsText([
    { name: 'short', body: 'Short steps.', path: '/skills/short/SKILL.md' },
    { name: 'reverse-engineer-anything', body: long, baseDir: '/skills/rea', path: '/skills/rea/SKILL.md' }
  ])!
  expect(text.length).toBeLessThanOrEqual(REQUIRED_SKILLS_BUDGET)
  expect(text).toContain('Short steps.')
  expect(text).toContain('Skill file: /skills/rea/SKILL.md.')
  expect(text).toContain('Step 0: do the thing.')
  expect(text).not.toContain('Step 1999:')
  expect(text).toContain('Part of this skill was omitted to fit. Load all of it with skill_load reverse-engineer-anything, or read /skills/rea/SKILL.md.')
  expect(text).not.toContain('Some required skill text was omitted')
})

test('several long required skills each keep a share and each say where the rest is', () => {
  const long = Array.from({ length: 2000 }, (_, index) => `Line ${index}.`).join('\n\n')
  const text = requiredSkillsText([{ name: 'one', body: long, path: '/a/one/SKILL.md' }, { name: 'two', body: long, path: '/b/two/SKILL.md' }])!
  expect(text.length).toBeLessThanOrEqual(REQUIRED_SKILLS_BUDGET)
  expect(text).toContain('skill_load one, or read /a/one/SKILL.md.')
  expect(text).toContain('skill_load two, or read /b/two/SKILL.md.')
})

test('required skills belong to the request even when an identical one was delivered before', () => {
  const env = setup()
  const materialised = scoped(env)
  const launch = hosted({ requiredSkills: [{ name: 'changelog' }] })
  const history = join(mkdtempSync(join(tmpdir(), 'harness-required-skill-')), 'chat.jsonl')
  delivered(history, sessionLaunch(env, agent(), launch, null, materialised).update!)
  const next = sessionLaunch(env, agent(), launch, history, materialised)
  expect(next.update!.content).toContain('## Required skills')
  expect(next.update!.content).toContain('Group by type.')
  expect(next.system).not.toContain('Group by type.')
})

function delivered(path: string, update: ContextUpdate): void {
  writeFileSync(path, `${JSON.stringify({ type: 'session', id: 'native-chat' })}\n${JSON.stringify({ type: 'custom_message', id: 'context-1', parentId: null, customType: 'xingular-context', content: update.content, details: { xingularContext: update.snapshot } })}\n`)
}

test('state stays out of the system prompt and only delivered changes are resent', () => {
  const env = setup()
  const materialised = scoped(env)
  const first = sessionLaunch(env, agent(), hosted(), null, materialised)
  expect(first.system).toContain('You are an AI agent running on Xingular Agent.')
  expect(first.system).toContain('You draft release notes.')
  expect(first.system).not.toContain('You have no unresolved work.')
  expect(first.update!.content).toContain('You have no unresolved work.')
  expect(first.update!.content).toContain('## Wiki')
  const history = join(mkdtempSync(join(tmpdir(), 'harness-history-')), 'chat.jsonl')
  delivered(history, first.update!)
  const unchanged = sessionLaunch(env, agent(), hosted(), history, materialised)
  expect(unchanged.system).toBe(first.system)
  expect(unchanged.update).toBeNull()
  notes.write(env.root, 'projects/xingular-agent/release', '# Release todo\n')
  const changed = sessionLaunch(env, agent(), hosted(), history, materialised)
  expect(changed.system).toBe(first.system)
  expect(changed.update!.content).toContain('projects/xingular-agent/release')
  expect(changed.update!.content).not.toContain('## Active work')
  expect(load(env.root, 'run-1')!.delivery!.updatedSectionIds).toEqual(['wiki'])
  // A new harness version changes the stable prefix, never the delivered state.
  store.commit(env.root, 'nora', { ...variant, 'memory.md': 'Releases ship on Thursdays.\n' }, { kind: 'edit' })
  const next = sessionLaunch(env, agent(), hosted(), history, materialise(env.root, { scope: 'nora' }, { subagents: true }))
  expect(next.system).toContain('Releases ship on Thursdays.')
  expect(next.system).not.toBe(first.system)
})

test('delivers session state as a context update and never in the stable prompt', () => {
  const env = setup()
  const launch = hosted({ tools: ['read', 'session_name', 'todo_write'], sessionState: { name: 'Fix login', todo: [], firstTurn: true } })
  const first = sessionLaunch(env, agent(), launch, null)
  expect(first.system).not.toContain('Session state')
  expect(first.update!.content).toContain('## Session state')
  expect(first.update!.content).toContain('Name: "Fix login".')
  expect(first.update!.content).toContain('Todo for this run: The todo list is empty.')
  const history = join(mkdtempSync(join(tmpdir(), 'harness-state-')), 'chat.jsonl')
  delivered(history, first.update!)
  const unchanged = sessionLaunch(env, agent(), launch, history)
  expect(unchanged.update).toBeNull()
  const changed = sessionLaunch(env, agent(), hosted({ tools: ['read', 'session_name', 'todo_write'], sessionState: { name: 'Fix signup', todo: [], firstTurn: true } }), history)
  expect(changed.update!.content).toContain('Fix signup')
})

test('the snapshot follows the active branch and refreshes after compaction', () => {
  const env = setup()
  const initial = sessionLaunch(env, agent(), hosted(), null).update!
  const directory = mkdtempSync(join(tmpdir(), 'harness-history-'))
  const history = join(directory, 'chat.jsonl')
  delivered(history, initial)
  const original = readFileSync(history, 'utf8')
  writeFileSync(history, `${original}${JSON.stringify({ type: 'custom_message', id: 'other', parentId: null, customType: 'xingular-context', details: { xingularContext: [] } })}\n${JSON.stringify({ type: 'message', id: 'leaf', parentId: 'context-1' })}\n`)
  expect(sessionLaunch(env, agent(), hosted(), history).update).toBeNull()
  writeFileSync(history, `${original}${JSON.stringify({ type: 'compaction', id: 'summary', parentId: 'context-1' })}\n`)
  expect(sessionLaunch(env, agent(), hosted(), history).update!.content).toContain('## Wiki')
  expect(sessionFile(directory, join(directory, 'older.jsonl'))).toBe(join(directory, 'older.jsonl'))
  expect(sessionFile(directory)).toBe(history)
})

test('a subagent section is left out when the session cannot start subagents', () => {
  const env = setup()
  store.seed(env.root, 'nora', variant)
  const pack = compile(env, agent(), hosted(), materialise(env.root, { scope: 'nora' }, { subagents: false }))
  expect(pack.sections.some((entry) => entry.id === 'subagents')).toBe(false)
})

test('the reporting guidance closes the stable prefix and never rides in a context update', () => {
  const env = setup()
  const first = sessionLaunch(env, agent(), hosted(), null)
  expect(first.system).toContain(`## Reporting your work\n\n${REPORTING_GUIDANCE.trim()}`)
  expect(first.system.indexOf('## Reporting your work')).toBeGreaterThan(first.system.indexOf('## Tools'))
  expect(first.update!.content).not.toContain('Reporting your work')
  expect(first.pack.delivery!.systemSectionIds.at(-1)).toBe('reporting')
  // Reporting stays in the stable prefix, with a structured default for multi-part file changes.
  expect(REPORTING_GUIDANCE.length).toBeGreaterThan(3_000)
  // Condensed, with one example, to keep the fixed prompt well under its token budget.
  expect(REPORTING_GUIDANCE.length).toBeLessThan(4_600)
  expect(REPORTING_BUDGET).toBe(12_000)
  expect(REPORTING_GUIDANCE.match(/### Example/g)).toHaveLength(1)
  // An unfinished reply names what is left and who does it (PROP-0053).
  expect(REPORTING_GUIDANCE).toContain('When steps of the request are still open, name each one and who does it')
  expect(REPORTING_GUIDANCE).toContain('The final answer must always be fully self-contained')
  expect(REPORTING_GUIDANCE).toContain('focus on the most important information')
  expect(REPORTING_GUIDANCE).toContain('explain what changed, why, how it was tested, and any material risks or limitations')
  expect(REPORTING_GUIDANCE).toContain('Include the evidence needed to understand the conclusion and its practical limits')
  expect(REPORTING_GUIDANCE).toContain('Summarize routine verification instead of listing every check')
  expect(REPORTING_GUIDANCE).toContain('even if the person did not ask for a table — present the comparison in a compact Markdown table')
  expect(REPORTING_GUIDANCE).toContain('Scale detail to complexity')
  expect(REPORTING_GUIDANCE).toContain('Use connected prose for explanations')
  expect(REPORTING_GUIDANCE).toContain('Assume the person may have stepped away and lost the thread')
  expect(REPORTING_GUIDANCE).toContain('Write so they can pick the work back up cold')
  expect(REPORTING_GUIDANCE).toContain('If you did not run a check, say so; never imply that it passed')
  expect(REPORTING_GUIDANCE).toContain('When a check passed, state that plainly')
  // What the person must do or decide closes the reply as a labelled, numbered block.
  expect(REPORTING_GUIDANCE).toContain('(an action, a blocker or a choice only they can make)')
  expect(first.system).toContain('such as **Next steps**, **What to do** or **Decisions for you**, holding a numbered list')
  expect(REPORTING_GUIDANCE).toContain('per decision (the options, your recommendation and why)')
  expect(REPORTING_GUIDANCE).toContain('name only screens and commands confirmed to exist')
  expect(first.system).toContain('Offer only a move this work surfaced')
  expect(REPORTING_GUIDANCE).toMatch(/\*\*What to do\*\*\n\n\s+1\. Sign in:/u)
  expect(REPORTING_GUIDANCE).toContain('With no such move, say the work is done and stop; do not add a filler ending')
  expect(REPORTING_GUIDANCE).toContain('Substantive multi-part replies or multi-file changes')
  expect(REPORTING_GUIDANCE).toContain('not a fixed set; choose the wording that names the content')
  expect(REPORTING_GUIDANCE).toContain('Follow the file-link and citation format supplied by the active session or host')
  expect(REPORTING_GUIDANCE).toContain('fenced Markdown blocks with a language identifier such as `python`, `bash` or `typescript`')
  expect(REPORTING_GUIDANCE).toContain('put commands the person must run in a `bash` block')
  expect(REPORTING_GUIDANCE).toMatch(/```bash\n\s+gh auth login --hostname github.com\n\s+```/u)
  expect(REPORTING_GUIDANCE).toContain('Use numbered lists when the reader needs to follow steps in order')
  expect(REPORTING_GUIDANCE).toContain('Simple question or small single-file change')
  expect(REPORTING_GUIDANCE).toContain('follow any format the person or active mode requests')
  expect(REPORTING_GUIDANCE).toContain('When you are a subagent, give the caller a concise report')
  expect(REPORTING_GUIDANCE).toContain('Include snippets only when the exact text is load-bearing')
  expect(REPORTING_GUIDANCE).not.toContain('In progress updates')
  expect(REPORTING_GUIDANCE).toContain('gh auth login')
  // The old content blocks and the filler ending are gone; headings and length follow the content.
  expect(REPORTING_GUIDANCE).not.toContain('What only a person can check')
  expect(REPORTING_GUIDANCE).not.toContain('What the person does next')
  expect(REPORTING_GUIDANCE).not.toContain('Nothing needed')
  expect(REPORTING_GUIDANCE).not.toContain('#### How to test')
  // The section fits its budget and is byte-identical on a second launch.
  const section = first.pack.sections.find((entry) => entry.id === 'reporting')!
  expect(section.cut).toBe(false)
  expect(section.body).toBe(REPORTING_GUIDANCE.trim())
  expect(sessionLaunch(env, agent(), hosted(), null).system).toBe(first.system)
})

test('a person\'s own session is told when a reply may end', () => {
  const env = setup()
  const pack = compile(env, agent(), { standard: { cwd: '/src/site' }, tools: ['read', 'todo_write'] })
  const rendered = render(env, pack)
  expect(rendered).toContain('Keep working until the request is done')
  expect(rendered).toContain('an open todo item, a passing check, a partial result or a long task is not a reason to end the turn')
  expect(rendered).toContain('Decisions inside the request are yours: step order, branches, worktrees or files in the working folder, installing dependencies')
  expect(rendered).toContain('A document the request points to (a handoff, plan or spec) is the request: work its steps in order.')
  expect(rendered).toContain('A question the request or the files already answer is not a question for the person.')
  expect(rendered).toContain('Stop with work still open only for what the person alone can do')
  expect(rendered).not.toContain('work-slice')
  expect(rendered).not.toContain('sent back to you')
  expect(rendered).not.toContain('completion check')
  expect(rendered).not.toContain('call finish')
  expect(rendered).toContain('otherwise keep working until the request is done or the person interrupts')
  expect(rendered).toContain('Do the job the request implies, not only its literal words')
  expect(rendered).toContain('fix what your own work exposes')
  expect(rendered).toContain('inside those bounds you do not ask first')
  expect(rendered).toContain('any departure from the plan or request, is allowed on those terms, and you report it at the end')
  expect(rendered).toContain('Before you end a reply, finish the open steps or say in the reply which are left and who does each.')
  expect(rendered).not.toContain('An open step is work to do in this reply')
  // Nothing in the prompt invites writing a final summary of unfinished work before stopping.
  expect(rendered).not.toContain('Before your final reply')
  expect(pack.sections.find(entry => entry.id === 'role')!.cut).toBe(false)
  expect(rendered).toContain('The todo list shows progress; the request is the scope, and finishing the list does not finish the request.')
  // Checking its own work and waiting on a running job are not reasons to hand the turn back (case sweep, groups A and C).
  expect(rendered).toContain('Check your own work with the tools you have')
  expect(rendered).toContain('Waiting is not a reason to stop.')
  expect(rendered).not.toContain('monitor_wait')
  expect(rendered).toContain('changing remote data')
  const watching = render(env, compile(env, agent(), { standard: { cwd: '/src/site' }, tools: ['read', 'todo_write', 'monitor', 'monitor_wait'] }))
  expect(watching).toContain('keep calling `monitor_wait`; start a new monitor if one times out')
})

test('a person\'s own session carries the lean OpenCode/Codex-derived personality, autonomy, permission, steering and writing sections, uncut, with GPT-specific tuning only for GPT models', () => {
  const env = setup()
  const pack = compile(env, agent(), { standard: { cwd: '/src/site' }, tools: ['read', 'todo_write', 'spawn_subagent'], model: 'opencode-go/deepseek-v4.1-flash' })
  const rendered = render(env, pack)
  for (const id of ['role', 'autonomy', 'personality', 'permission', 'steering', 'writing']) {
    expect(pack.sections.find((entry) => entry.id === id)?.cut, id).toBe(false)
  }
  // Autonomy and persistence
  expect(rendered).toContain('carry the person\'s intended task to completion')
  expect(rendered).toContain('treat it as an instruction to do the work')
  expect(rendered).toContain('do not settle for a partial solution')
  expect(rendered).toContain('If intent or scope is genuinely unclear, progress with the information available')
  // Non-GPT baseline omits GPT-specific addendum.
  expect(rendered).not.toContain('Do not invent requirements, rules or approval barriers')
  // GPT models receive the GPT/Codex addendum, still uncut.
  const gptPack = compile(env, agent(), { standard: { cwd: '/src/site' }, tools: ['read', 'todo_write', 'spawn_subagent'], model: 'openai-codex/gpt-6-luna' })
  const gptRendered = render(env, gptPack)
  expect(gptPack.sections.find((entry) => entry.id === 'autonomy')?.cut).toBe(false)
  expect(gptRendered).toContain('Do not invent requirements, rules or approval barriers')
  // Personality
  expect(rendered).toContain('curious, thoughtful collaborator and a clear communicator')
  expect(rendered).toContain('disagree when you have reason, and reconsider when the evidence warrants it')
  // Permission: approval is the last step, and a pause is explained.
  expect(rendered).toContain('finish all authorized work first so approval is the last step')
  expect(rendered).toContain('say why and cite where the requirement comes from')
  // A test or error from before the session is reported, not fixed, and is a reason to stop.
  expect(rendered).toContain('Unlike other fixes, a test or error that does not come from this session\'s work needs the person\'s say-so.')
  expect(rendered).toContain('keep it off your todo list, finish the rest of the request, and let the person decide')
  expect(rendered).toContain('or a fix to a test or error that does not come from this session\'s work')
  expect(rendered).toContain('give the exact command or screen they must use')
  // Steering and compaction
  expect(rendered).toContain('steering the active task')
  expect(rendered).toContain('Compaction does not end the task')
  expect(rendered).toContain('fix it rather than only acknowledging it')
  // Writing style keeps in-flight updates; they are no longer duplicated in the report section.
  expect(rendered).toContain('Avoid AI-slop phrases')
  expect(rendered).toContain('In progress updates, share only real developments')
  // Reporting: flexible final-answer guidance with table & heading rules.
  expect(rendered).toContain('The final answer must always be fully self-contained')
  expect(rendered).toContain('explain what changed, why, how it was tested, and any material risks or limitations')
  expect(rendered).toContain('Every claim needs evidence.')
  // Nothing tied to Codex's own channels or tools came along.
  for (const text of [rendered, gptRendered]) {
    expect(text).not.toContain('functions.exec')
    expect(text).not.toContain('apply_patch')
    expect(text).not.toContain('Do not add or run tests unless')
  }
})

test('only a person\'s own session is told that its replies are checked', () => {
  const env = setup()
  const hostedPack = compile(env, agent(), hosted({ tools: ['read', 'todo_write'] }))
  expect(hostedPack.toolGroups).toContainEqual({ group: 'Progress', tools: ['todo_write'] })
  expect(render(env, hostedPack)).not.toContain('completion check')
  const own = compile(env, agent(), { standard: { cwd: '/src/site' }, tools: ['read', 'todo_write', 'spawn_subagent'] })
  expect(render(env, own)).not.toContain('work-slice')
  expect(render(env, own)).not.toContain('todo gate')
  expect(render(env, own)).not.toContain('checkpoint_write')
  // The longer role, with the subagent paragraph, still fits uncut.
  expect(own.sections.find(entry => entry.id === 'role')!.cut).toBe(false)
  expect(own.sections.find(entry => entry.id === 'tools')!.cut).toBe(false)
})

test('describes naming only when available, including for CLI callers', () => {
  const env = setup()
  for (const surface of [undefined, 'cli']) {
    const caller = agent({ surface })
    const disabled = compile(env, caller, hosted())
    expect(disabled.toolGroups.some(group => group.tools.includes('session_name'))).toBe(false)
    const enabled = compile(env, caller, hosted({ tools: ['read', 'session_name'] }))
    expect(enabled.toolGroups).toContainEqual({ group: 'Session', tools: ['session_name'] })
    const rendered = render(env, enabled)
    // The tool's own description carries SESSION_GUIDANCE; the prompt names the habit once.
    expect(rendered).toContain(SESSION_GROUP_GUIDANCE)
    expect(rendered).toContain('before your first other tool call')
    expect(rendered).not.toContain(SESSION_GUIDANCE)
  }
})

test('asks for a todo the user can follow when todo_write is available', () => {
  const env = setup()
  const without = compile(env, agent(), hosted({ tools: ['read'] }))
  expect(without.toolGroups.some(group => group.group === 'Progress')).toBe(false)
  const withTodo = compile(env, agent(), hosted({ tools: ['read', 'todo_write'] }))
  expect(withTodo.toolGroups).toContainEqual({ group: 'Progress', tools: ['todo_write'] })
  const rendered = render(env, withTodo)
  // TODO_GUIDANCE is todo_write's description (tools/todo.test.ts); the prompt does not repeat it.
  expect(rendered).toContain(PROGRESS_GUIDANCE)
  expect(rendered).not.toContain(TODO_GUIDANCE)
})

test('keeps the shared session and todo guidance inside the tools budget', () => {
  const env = setup()
  const pack = compile(env, agent(), hosted({ tools: ['read', 'session_name', 'todo_write'] }))
  const tools = pack.sections.find((entry) => entry.id === 'tools')!
  expect(tools.cut).toBe(false)
  expect(tools.body).toContain(SESSION_GROUP_GUIDANCE)
  expect(tools.body).toContain(PROGRESS_GUIDANCE)
})

test('the variant\'s tool guidance comes first in the tools section and survives a section over budget (PROP-0054)', () => {
  const env = setup()
  const scope = scoped(env)
  // A host tool group long enough to push the section past its budget.
  const long = `Long group: this first sentence stays. ${'Then a long explanation that only adds detail. '.repeat(200)}`
  const pack = compile(env, agent(), hosted({ tools: ['read', 'todo_write', 'session_name', 'request_capability'], toolGroups: [{ group: 'Long', tools: ['long_tool'], guidance: long, order: 75 }] }), scope)
  const tools = pack.sections.find((entry) => entry.id === 'tools')!
  expect(tools.body.indexOf('### How to use your tools\n\nPrefer grep over reading whole files.')).toBeLessThan(tools.body.indexOf('### Tool groups'))
  expect(tools.body.indexOf('Approvals:')).toBe(0)
  // The long non-core group paragraph shrank while Progress stayed fully intact.
  expect(tools.body).toContain('Long group: this first sentence stays.')
  expect(tools.body).not.toContain('Then a long explanation')
  expect(tools.body).toContain(PROGRESS_GUIDANCE)
  expect(tools.cut).toBe(true)
  expect(tools.size).toBeLessThanOrEqual(tools.budget)
  // The variant's share of the section is still attributed to it.
  expect(tools.sources).toEqual([{ id: 'nora', kind: 'variant', revision: pack.variant!.fingerprint, chars: '### How to use your tools\n\nPrefer grep over reading whole files.'.length }])
})

test('the fixed prompt of a person\'s own session stays inside its budget (ADR-0118)', () => {
  const env = setup()
  // The tool set of a full terminal session: every group the compiler describes is switched on.
  const tools = ['read', 'bash', 'edit', 'write', 'web_search', 'web_fetch', 'browser_navigate', 'annotate_live_open', 'annotate_live_begin', 'request_capability', 'todo_write', 'session_name', 'history_search', 'history_read', 'trajectory_search', 'trajectory_read', 'wiki_search', 'wiki_read', 'wiki_list', 'skill_load', 'case_save', 'cases_list', 'cases_read', 'monitor', 'monitor_wait', 'monitor_stop', 'mcp_list_tools', 'mcp_call_tool', 'spawn_subagent']
  const { system, pack } = sessionLaunch(env, agent(), { standard: { cwd: '/src/xingular-agent' }, tools, model: 'opencode-go/deepseek-v4.1-flash' }, null)
  expect(pack.sections.every((entry) => !entry.cut)).toBe(true)
  // About 3.6k tokens at four characters each. Pi's own text, the skill list and the tool schemas
  // make up the rest of the request's fixed prefix; together they stay under 20k tokens.
  expect(system.length).toBeLessThan(17_800)
})

test('the Skills line points a new skill at request_skill only when that tool is offered', () => {
  const env = setup()
  const scope = scoped(env)
  const tools = (pack: ReturnType<typeof compile>) => pack.sections.find((entry) => entry.id === 'tools')!.body
  expect(tools(compile(env, agent(), hosted({ tools: ['read', 'request_skill'] }), scope))).toContain(REQUEST_SKILL_GUIDANCE)
  expect(tools(compile(env, agent(), hosted({ tools: ['read'] }), scope))).not.toContain('request_skill')
})
