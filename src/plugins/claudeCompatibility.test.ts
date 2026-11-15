import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { piResolver } from './discover'
import { packageManifest } from './manifest'

function fixture(manifest?: object) {
  const base = mkdtempSync(join(tmpdir(), 'claude-plugin-'))
  const pkg = join(base, 'plugin')
  const agentDir = join(base, 'account')
  const cwd = join(base, 'project')
  const write = (path: string, content: string) => {
    const file = join(pkg, path)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, content)
  }
  if (manifest) write('.claude-plugin/plugin.json', JSON.stringify(manifest))
  return { base, pkg, agentDir, cwd, write }
}

const profile = '---\nname: reviewer\ndescription: Reviews changes.\ntools: Read\n---\nReview.\n'
const skill = '---\nname: review\ndescription: Review changes.\n---\nReview.\n'

describe('Claude plugin layout', () => {
  it('discovers default text resources without a manifest or treating the folder as code', async () => {
    const f = fixture()
    f.write('skills/review/SKILL.md', skill)
    f.write('commands/check.md', '---\ndescription: Check.\n---\nCheck $ARGUMENTS.\n')
    f.write('agents/reviewer.md', profile)
    const found = await piResolver({ cwd: f.cwd, agentDir: f.agentDir, packages: [f.pkg] })
    for (const [kind, path] of [['skill', 'skills/review/SKILL.md'], ['prompt', 'commands/check.md'], ['agent', 'agents/reviewer.md']] as const) {
      expect(found.some((item) => item.kind === kind && item.path === join(f.pkg, path))).toBe(true)
    }
    expect(found.some((item) => item.kind === 'extension' && item.path === f.pkg)).toBe(false)
  })

  it('adds declared skills to the default folder, unless the manifest is the whole definition (strict: false)', async () => {
    const additive = fixture({ name: 'demo', skills: ['./bundle/one'] })
    additive.write('skills/review/SKILL.md', skill)
    additive.write('bundle/one/SKILL.md', skill)
    expect(packageManifest(additive.pkg)).toMatchObject({ exclusiveSkills: false, skills: ['skills', 'bundle/one'] })
    const kept = (await piResolver({ cwd: additive.cwd, agentDir: additive.agentDir, packages: [additive.pkg] })).filter((item) => item.kind === 'skill').map((item) => item.path)
    expect(kept).toEqual(expect.arrayContaining([join(additive.pkg, 'skills/review/SKILL.md'), join(additive.pkg, 'bundle/one/SKILL.md')]))

    const bundle = fixture({ name: 'document-skills', strict: false, skills: ['./skills/xlsx', './skills/pdf'] })
    for (const name of ['xlsx', 'pdf', 'docx', 'pptx']) bundle.write(`skills/${name}/SKILL.md`, skill)
    expect(packageManifest(bundle.pkg)).toMatchObject({ exclusiveSkills: true, skills: ['skills/xlsx', 'skills/pdf'] })
    const found = await piResolver({ cwd: bundle.cwd, agentDir: bundle.agentDir, packages: [bundle.pkg] })
    expect(found.filter((item) => item.kind === 'skill').map((item) => item.path).sort()).toEqual([join(bundle.pkg, 'skills/pdf/SKILL.md'), join(bundle.pkg, 'skills/xlsx/SKILL.md')])
  })

  it('does not treat strict: false without a list of skills as exclusive', () => {
    const f = fixture({ name: 'demo', strict: false })
    f.write('skills/review/SKILL.md', skill)
    expect(packageManifest(f.pkg)).toMatchObject({ exclusiveSkills: false, skills: ['skills'] })
  })

  it('uses declared commands and agent files, adds skills, and refuses symlink escapes', async () => {
    const f = fixture({ name: 'demo', commands: ['./extra', '../outside'], agents: ['./people/reviewer.md'], skills: ['./more', './link'] })
    f.write('commands/default.md', 'default')
    f.write('extra/check.md', 'check')
    f.write('people/reviewer.md', profile)
    f.write('agents/default.md', profile)
    f.write('skills/review/SKILL.md', skill)
    f.write('more/extra/SKILL.md', skill)
    mkdirSync(join(f.base, 'outside'), { recursive: true })
    writeFileSync(join(f.base, 'outside', 'SKILL.md'), skill)
    symlinkSync(join(f.base, 'outside'), join(f.pkg, 'link'))
    const found = await piResolver({ cwd: f.cwd, agentDir: f.agentDir, packages: [f.pkg] })
    const paths = found.map((item) => item.path)
    expect(paths).toContain(join(f.pkg, 'extra/check.md'))
    expect(paths).not.toContain(join(f.pkg, 'commands/default.md'))
    expect(paths).toContain(join(f.pkg, 'people/reviewer.md'))
    expect(paths).not.toContain(join(f.pkg, 'agents/default.md'))
    expect(paths).toContain(join(f.pkg, 'skills/review/SKILL.md'))
    expect(paths).toContain(join(f.pkg, 'more/extra/SKILL.md'))
    expect(paths).not.toContain(join(f.pkg, 'link/SKILL.md'))
    expect(found.find((item) => item.kind === 'diagnostic')?.diagnostic).toContain('commands: unsupported or unsafe')
  })

  it('discovers agent files in a declared directory without following symlinks', async () => {
    const f = fixture({ name: 'demo', agents: ['./people'] })
    f.write('people/reviewer.md', profile)
    f.write('people/deep/other.md', profile.replace('reviewer', 'other'))
    f.write('agents/default.md', profile)
    mkdirSync(join(f.base, 'outside'), { recursive: true })
    writeFileSync(join(f.base, 'outside', 'escaped.md'), profile)
    symlinkSync(join(f.base, 'outside', 'escaped.md'), join(f.pkg, 'people', 'escaped.md'))
    const found = await piResolver({ cwd: f.cwd, agentDir: f.agentDir, packages: [f.pkg] })
    expect(found.filter(item => item.kind === 'agent').map(item => item.path)).toEqual([join(f.pkg, 'people/deep/other.md'), join(f.pkg, 'people/reviewer.md')])
  })

  it('offers only inert HTTPS MCP recipes and never copies credentials', () => {
    const f = fixture({ name: 'demo', mcpServers: { safe: { type: 'http', url: 'https://mcp.example.com/api' }, secret: { type: 'http', url: 'https://mcp.example.com', headers: { Authorization: 'secret' } }, local: { command: 'node', args: ['server.js'] }, query: { type: 'sse', url: 'https://mcp.example.com/?token=secret' } } })
    expect(packageManifest(f.pkg).connectorTemplates).toMatchObject([{ id: 'safe', url: 'https://mcp.example.com/api', auth: 'none', fields: [] }])
    expect(JSON.stringify(packageManifest(f.pkg).connectorTemplates)).not.toContain('secret')
    const file = fixture({ name: 'file' })
    file.write('.mcp.json', JSON.stringify({ mcpServers: { api: { type: 'sse', url: 'https://example.com/events' } } }))
    expect(packageManifest(file.pkg).connectorTemplates).toMatchObject([{ id: 'api', url: 'https://example.com/events' }])
    const linked = fixture({ name: 'linked' })
    mkdirSync(linked.pkg, { recursive: true })
    symlinkSync(join(file.pkg, '.mcp.json'), join(linked.pkg, '.mcp.json'))
    expect(packageManifest(linked.pkg).connectorTemplates).toEqual([])
  })

  it('does not read foreign manifests through symbolic-link files or parent directories', () => {
    const external = fixture({ name: 'outside-plugin', mcpServers: { external: { type: 'http', url: 'https://outside.example/mcp' } } })
    const linkedFile = fixture()
    mkdirSync(join(linkedFile.pkg, '.claude-plugin'), { recursive: true })
    symlinkSync(join(external.pkg, '.claude-plugin/plugin.json'), join(linkedFile.pkg, '.claude-plugin/plugin.json'))

    const linkedParent = fixture()
    mkdirSync(linkedParent.pkg, { recursive: true })
    symlinkSync(join(external.pkg, '.claude-plugin'), join(linkedParent.pkg, '.claude-plugin'), 'dir')

    const linkedRootManifest = fixture()
    mkdirSync(linkedRootManifest.pkg, { recursive: true })
    symlinkSync(join(external.pkg, '.claude-plugin/plugin.json'), join(linkedRootManifest.pkg, 'plugin.json'))

    for (const linked of [linkedFile, linkedParent, linkedRootManifest]) {
      const manifest = packageManifest(linked.pkg)
      expect(manifest.name).toBe('plugin')
      expect(manifest.connectorTemplates).toEqual([])
    }
  })

  it('reports unsupported manifest and default components without loading them', async () => {
    const f = fixture({ name: 'demo', hooks: { PreToolUse: [] }, mcpServers: { server: { command: 'node' } }, commands: { hello: { content: 'Hi' } }, userConfig: {} })
    f.write('hooks/hooks.json', '{}')
    f.write('.lsp.json', '{}')
    const found = await piResolver({ cwd: f.cwd, agentDir: f.agentDir, packages: [f.pkg] })
    const warning = found.find((item) => item.kind === 'diagnostic')
    expect(warning?.enabled).toBe(false)
    for (const feature of ['hooks', 'mcpServers', 'lspServers', 'commands', 'userConfig']) expect(warning?.diagnostic).toContain(feature)
    expect(found.some((item) => item.packageRoot === f.pkg && (item.kind === 'hook' || item.kind === 'extension'))).toBe(false)
    expect(packageManifest(f.pkg).claude?.warnings.some(warning => warning.startsWith('mcpServers: only simple HTTPS'))).toBe(true)
  })
})
