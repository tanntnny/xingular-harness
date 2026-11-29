// Excalidraw boards: the rules a product board follows, and what changed between two versions,
// frame by frame. `xagent specs check` validates with it and Changes summarises boards with it.
import { createHash } from 'node:crypto'

import { invalid } from '../core/errors'

type Element = Record<string, unknown> & { id: string; type: string }
const bookkeeping = new Set(['version', 'versionNonce', 'updated', 'seed', 'index', 'created', 'isDeleted'])
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([key]) => !bookkeeping.has(key)).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, canonical(child)])) : value
const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export interface BoardFrameChange { name: string; kind: 'added' | 'changed' | 'removed' }

function elements(text: string, path: string): Element[] {
  let scene: { type?: unknown; elements?: unknown }
  try { scene = JSON.parse(text) } catch { throw invalid(`${path} is not valid Excalidraw JSON.`) }
  if (scene?.type !== 'excalidraw' || !Array.isArray(scene.elements)) throw invalid(`${path} needs an Excalidraw scene with elements.`)
  if (!scene.elements.every(e => e && typeof e.id === 'string' && e.id && typeof e.type === 'string')) throw invalid(`${path} contains an invalid drawing element.`)
  return scene.elements.filter(e => !e.isDeleted)
}

/** Throws the first rule the board breaks: a named frame, unique ids, bound arrows, no arrow characters as text. */
export function validateBoard(text: string, path: string): void {
  const list = elements(text, path)
  const ids = new Map(list.map(e => [e.id, e]))
  if (ids.size !== list.length) throw invalid(`${path} has duplicate element IDs.`)
  if (!list.some(e => e.type === 'frame' && typeof e.name === 'string' && e.name.trim())) throw invalid(`${path} needs at least one named frame.`)
  for (const e of list) {
    if (typeof e.frameId === 'string' && ids.get(e.frameId)?.type !== 'frame') throw invalid(`${path} has a missing frame for ${e.id}.`)
    if (e.type === 'text' && typeof e.text === 'string' && /^[\s→←↑↓⇒⟶]+$/u.test(e.text) && e.text.trim()) throw invalid(`${path} uses arrow characters instead of a connector.`)
    if (e.type === 'text' && typeof e.containerId === 'string' && !ids.has(e.containerId)) throw invalid(`${path} has an unattached label at ${e.id}.`)
    if (e.type !== 'arrow') continue
    if (!Array.isArray(e.points) || e.points.length < 2) throw invalid(`${path} contains an arrow without points.`)
    for (const end of [e.startBinding, e.endBinding]) {
      const target = end && typeof end === 'object' && 'elementId' in end && typeof end.elementId === 'string' ? ids.get(end.elementId) : undefined
      if (!target || !Array.isArray(target.boundElements) || !target.boundElements.some(link => link?.id === e.id && link?.type === 'arrow')) {
        throw invalid(`${path} has an unbound arrow at ${e.id}.`)
      }
    }
  }
}

function frames(text: string | null, path: string): Map<string, { name: string; digest: string }> {
  if (text === null) return new Map()
  const groups = new Map<string, { name: string; items: Element[] }>()
  const list = elements(text, path)
  const frameIds = new Set(list.filter(e => e.type === 'frame').map(e => e.id))
  for (const e of list) {
    const id = e.type === 'frame' ? e.id : typeof e.frameId === 'string' && frameIds.has(e.frameId) ? e.frameId : ''
    const group = groups.get(id) ?? { name: id ? 'Untitled frame' : 'Outside frames', items: [] }
    if (e.type === 'frame' && typeof e.name === 'string' && e.name.trim()) group.name = e.name
    group.items.push(e)
    groups.set(id, group)
  }
  return new Map([...groups].map(([id, group]) => [id, { name: group.name, digest: hash(group.items.map(canonical)) }]))
}

/** The frames added, changed and removed between two versions; empty when either version does not parse. */
export function compareFrames(before: string | null, after: string | null, path: string): BoardFrameChange[] {
  try {
    const first = frames(before, path)
    const next = frames(after, path)
    return [...new Set([...first.keys(), ...next.keys()])].flatMap(id => {
      const old = first.get(id)
      const current = next.get(id)
      return old?.digest === current?.digest ? [] : [{ name: current?.name ?? old!.name, kind: !old ? 'added' as const : !current ? 'removed' as const : 'changed' as const }]
    })
  } catch {
    return []
  }
}
