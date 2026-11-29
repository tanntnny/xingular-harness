// One entry point for every History, Wiki and skill call a session makes, whichever way it
// reaches the harness (a Pi tool, the bundled server, a terminal session).
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Bus } from '../core/bus'
import { projectOf, type CallerContext } from '../core/caller'
import type { HarnessEnv } from '../core/env'
import { HarnessError, invalid } from '../core/errors'
import * as caseStore from '../cases/store'
import * as recall from '../history/recall'
import * as trajectory from '../history/trajectory'
import * as notes from '../wiki/notes'
import * as proposals from '../plugins/proposals'
import { findRun, updateRun } from '../sessions/runStore'
import { isActiveStatus } from '../sessions/contracts'
import type { HarnessCall } from './definitions'
import { readSkillFile, SKILL_NAME, skillFiles } from './defaultSkills'

export type DispatchEnv = HarnessEnv & { bus?: Bus }
export type Params = Record<string, unknown>

export interface DispatchOptions {
  /** The run's variant on disk, for `skill_load`. */
  variantDir?: string | null
  builtinContributions?: readonly string[]
  /** `SKILL.md` paths the session discovered (`.agents/skills`, plugins, packages), loadable by name. */
  skillPaths?: readonly string[]
}

function str(params: Params, key: string): string {
  const value = params[key]
  return typeof value === 'string' ? value : ''
}

/** Runs one call and returns its reply as text for a model. */
export function dispatch(env: DispatchEnv, context: CallerContext, call: HarnessCall | string, params: Params, options: DispatchOptions = {}): string {
  switch (call) {
    case 'recall.search':
      return recall.searchTool(env, context, params)
    case 'recall.read':
      return recall.readTool(env, context, params)
    case 'trajectory.search':
      return trajectory.searchTool(env, context, params)
    case 'trajectory.read':
      return trajectory.readTool(env, context, params)
    case 'wiki.search': {
      const project = str(params, 'project') || projectOf(env.root, context)?.slug || null
      const hits = notes.search(env.root, str(params, 'query'), { project, limit: typeof params.limit === 'number' ? params.limit : 10 })
      if (!hits.length) return 'No note matches.'
      return hits.map((hit) => `- ${hit.path} — ${hit.title}\n  ${hit.excerpt}`).join('\n')
    }
    case 'wiki.read': {
      const note = notes.read(env.root, str(params, 'path'))
      const tail = [note.links.length ? `Links to: ${note.links.join(', ')}` : '', note.backlinks.length ? `Linked from: ${note.backlinks.join(', ')}` : ''].filter(Boolean).join('\n')
      return `# ${note.title} (${note.path}, updated ${note.updatedAt})\n\n${note.body}${tail ? `\n\n---\n${tail}` : ''}`
    }
    case 'wiki.list': {
      const project = str(params, 'project')
      const found = notes.list(env.root, project ? { project: project === 'library' ? null : project } : {})
      const shown = project === 'library' ? found.filter((note) => note.path.startsWith('library/')) : found
      return shown.length ? shown.map((note) => `- ${note.path} — ${note.title}`).join('\n') : 'No notes yet.'
    }
    case 'wiki.write': {
      const note = notes.write(env.root, str(params, 'path'), str(params, 'text'), { actor: context.agentName ?? context.agentId ?? 'agent', reason: 'Written by an agent' })
      env.bus?.emit({ type: 'wiki.changed' })
      return `Saved ${note.path}.`
    }
    case 'case.save': {
      const saved = caseStore.save(env.root, {
        note: str(params, 'note'),
        ...(str(params, 'title') ? { title: str(params, 'title') } : {}),
        ...(Array.isArray(params.tags) ? { tags: params.tags.filter((entry): entry is string => typeof entry === 'string') } : {}),
        ...(context.runId ? { runId: context.runId } : context.sessionId ? { sessionId: context.sessionId } : {})
      })
      const count = saved.case.runs.length
      return `Saved case ${saved.case.id} with ${count} settled run${count === 1 ? '' : 's'}.${saved.runningExcluded ? ' The reply in progress is not included.' : ''} Read it with cases_read, or list cases with cases_list.`
    }
    case 'cases.save': {
      const saved = caseStore.save(env.root, {
        note: str(params, 'note'),
        ...(str(params, 'title') ? { title: str(params, 'title') } : {}),
        ...(Array.isArray(params.tags) ? { tags: params.tags.filter((entry): entry is string => typeof entry === 'string') } : {}),
        ...(str(params, 'runId') ? { runId: str(params, 'runId') } : {}),
        ...(str(params, 'sessionId') ? { sessionId: str(params, 'sessionId') } : {}),
        ...(str(params, 'nativeSessionId') ? { nativeSessionId: str(params, 'nativeSessionId') } : {})
      })
      const count = saved.case.runs.length
      return `Saved case ${saved.case.id} with ${count} settled run${count === 1 ? '' : 's'}.${saved.runningExcluded ? ' The reply in progress is not included.' : ''}`
    }
    case 'cases.list': {
      const found = caseStore.list(env.root, {
        query: str(params, 'query') || null,
        tag: str(params, 'tag') || null,
        project: str(params, 'project') || null,
        since: str(params, 'since') || null,
        limit: typeof params.limit === 'number' ? params.limit : null
      })
      return caseStore.formatList(found)
    }
    case 'cases.read': {
      const offset = typeof params.offset === 'number' ? params.offset : 0
      const limit = typeof params.limit === 'number' ? params.limit : undefined
      return caseStore.formatRead(caseStore.read(env.root, str(params, 'id'), { offset, ...(limit !== undefined ? { limit } : {}) }))
    }
    case 'cases.remove': {
      const removed = caseStore.remove(env.root, str(params, 'id'))
      return `Removed case ${removed.id}. Its runs are unchanged.`
    }
    case 'plugin.propose': {
      const proposal = proposals.create(env.root, params.name, params.description, params.files, { sessionId: context.sessionId ?? null, runId: context.runId ?? null })
      env.bus?.emit({ type: 'plugins.changed' })
      return `Proposed ${proposal.name} (${proposal.id}). A person can review it in the plugin manager; it is not installed or enabled.`
    }
    case 'plugin.requestSkill': {
      if (params.action !== undefined && params.action !== 'create' && params.action !== 'edit') throw invalid('Choose create or edit.')
      const request = params.action === 'edit' ? proposals.editSkill : proposals.createSkill
      const proposal = request(env.root, params.name, params.description, params.instructions, { sessionId: context.sessionId ?? null, runId: context.runId ?? null }, params.files)
      env.bus?.emit({ type: 'plugins.changed' })
      if (proposal.edit) return `Proposed changes to $${proposal.name} (${proposal.id}). The person can review and apply the diff in Proposals; the skill has not changed.`
      const prefix = `skills/${proposal.name}/`
      const support = Object.keys(proposal.files).map((path) => path.slice(prefix.length)).filter((path) => path !== 'SKILL.md').sort()
      const body = proposal.files[`${prefix}SKILL.md`] ?? ''
      const unlinked = support.filter((path) => !body.includes(path))
      const listed = support.length ? ` with ${support.length} supporting file${support.length === 1 ? '' : 's'}: ${support.join(', ')}` : ''
      const note = unlinked.length ? ` Note: SKILL.md never names ${unlinked.join(', ')}, so a reader may not find ${unlinked.length === 1 ? 'it' : 'them'}; request the skill again with the paths linked if they matter.` : ''
      return `Requested the skill ${proposal.name} (${proposal.id})${listed}. A person reviews proposals in the plugin manager; it is not created or loaded until they accept it.${note}`
    }
    case 'skill.load':
      return loadSkill(options.variantDir ?? null, str(params, 'name'), (name) => {
        if (!context.runId) return
        const run = findRun(env.root, context.runId)
        if (!run || !isActiveStatus(run.status) || !run.loadedSkills) return
        updateRun(env.root, context.runId, (record) => {
          if (record.loadedSkills && !record.loadedSkills.includes(name)) record.loadedSkills.push(name)
        })
      }, options.builtinContributions, options.skillPaths)
    default:
      throw new HarnessError('unknown_method', `Unknown harness call ${call}.`)
  }
}

/** A skill's text from the run's variant, the shipped skills or the session's discovered ones, or the list of them. */
export function loadSkill(variantDir: string | null, name: string, onLoad?: (name: string) => void, contributions: readonly string[] = [], discovered: readonly string[] = []): string {
  const skills = [...skillFiles(variantDir, contributions, discovered).keys()].sort()
  const wanted = name.trim().replace(/^skills\//, '').replace(/`/g, '')
  if (!wanted) return skills.length ? `Your skills: ${skills.join(', ')}. Load one with skill_load and its name.` : 'You have no skills.'
  if (!SKILL_NAME.test(wanted)) throw invalid('A skill name is lowercase letters, digits, _ or -.')
  if (!skills.includes(wanted)) return `There is no skill named ${wanted}.${skills.length ? ` Your skills: ${skills.join(', ')}.` : ''}`
  const skill = readSkillFile(variantDir, wanted, contributions, discovered)
  if (!skill) return `There is no skill named ${wanted}.${skills.length ? ` Your skills: ${skills.join(', ')}.` : ''}`
  const helperNote = skill.helpers.length ? `\n\n(This skill's helpers are in ${join(skill.baseDir, 'scripts')}: ${skill.helpers.join(', ')}.)` : ''
  const text = readFileSync(skill.path, 'utf8')
  // A skill outside the pinned variant with its own references (or discovered outside the harness) says where it is.
  const outsideVariant = !variantDir || !skill.path.startsWith(join(variantDir, 'skills'))
  const hasReferences = existsSync(join(skill.baseDir, 'references'))
  const shipped = skillFiles(variantDir, contributions).has(wanted)
  const locationNote = outsideVariant && (hasReferences || (discovered.length > 0 && !shipped)) ? `\n\n(Skill file: ${skill.path}. References in this skill resolve against ${skill.baseDir}.)` : ''
  onLoad?.(wanted)
  return `${text}${locationNote}${helperNote}`
}
