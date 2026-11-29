import { invalid } from '../core/errors'
import type { Harness } from '../harness'
import { optional, text, type Params } from '../server/params'
import type { Handler } from '../server/rpc'
import { artifactAnchorSchema, type ArtifactAuthor, type ArtifactFileInput } from './contracts'
import type { ArtifactStore } from './store'
import { ARTIFACT_TYPES, artifactType, slideDiscovery } from './types'
import { previewSlideConversion } from './slideConversion'
import { artifactShareMethods } from './share/methods'

const PERSON: ArtifactAuthor = { kind: 'person' }

function files(value: unknown): ArtifactFileInput[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw invalid('files must be a list.')
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object' || typeof (entry as ArtifactFileInput).path !== 'string') throw invalid('Each file needs a path.')
    const file = entry as ArtifactFileInput
    return { path: file.path, ...(typeof file.text === 'string' ? { text: file.text } : {}), ...(typeof file.data === 'string' ? { data: file.data } : {}) }
  })
}

const strings = (value: unknown): string[] | undefined => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : undefined)

/** The artifact methods a host calls; the terminal reaches the same store through its own commands. */
export function artifactServerMethods(harness: Harness): Record<string, Handler> {
  return { ...artifactMethods(() => harness.artifacts), ...artifactShareMethods(() => harness.artifactSharing) }
}

export function artifactMethods(store: () => ArtifactStore): Record<string, Handler> {
  return {
    'artifacts.types': () => Object.values(ARTIFACT_TYPES).map((spec) => ({ type: spec.type, label: spec.label, purpose: spec.purpose, main: spec.main, exports: spec.exports.map((entry) => ({ id: entry.id, label: entry.label, extension: entry.extension })) })),
    'artifacts.slides.discovery': () => slideDiscovery(),
    'artifacts.slides.previewConversion': async (params: Params) => previewSlideConversion(await store().read(text(params, 'id'), { revision: optional(params, 'revision') })),
    'artifacts.list': (params: Params) => store().list({
      type: optional(params, 'type') ? artifactType(optional(params, 'type')!).type : null,
      query: optional(params, 'query'),
      sessionId: optional(params, 'sessionId'),
      limit: typeof params.limit === 'number' ? params.limit : null
    }),
    'artifacts.get': (params: Params) => store().get(text(params, 'id')),
    'artifacts.read': (params: Params) => store().read(text(params, 'id'), { revision: optional(params, 'revision'), paths: strings(params.paths) ?? null }),
    'artifacts.digest': (params: Params) => store().digest(text(params, 'id'), optional(params, 'revision')),
    'artifacts.preview': (params: Params) => store().preview(text(params, 'id'), optional(params, 'revision')),
    'artifacts.create': (params: Params) => store().create({
      type: artifactType(text(params, 'type')).type,
      title: text(params, 'title'),
      files: files(params.files),
      author: PERSON,
      origin: { sessionId: optional(params, 'sessionId'), projectId: optional(params, 'projectId') }
    }),
    'artifacts.update': (params: Params) => store().commit(text(params, 'id'), {
      files: files(params.files),
      remove: strings(params.remove),
      replace: params.replace === true,
      expectedRevision: optional(params, 'expectedRevision'),
      author: PERSON,
      message: optional(params, 'message'),
      sessionId: optional(params, 'sessionId')
    }),
    'artifacts.rename': (params: Params) => store().rename(text(params, 'id'), text(params, 'title')),
    'artifacts.duplicate': (params: Params) => store().duplicate(text(params, 'id'), PERSON),
    'artifacts.remove': (params: Params) => store().remove(text(params, 'id')),
    'artifacts.revisions': (params: Params) => store().revisions(text(params, 'id')),
    'artifacts.restore': (params: Params) => store().restore(text(params, 'id'), text(params, 'revision'), PERSON),
    'artifacts.upgrade': (params: Params) => store().upgrade(text(params, 'id'), PERSON),
    'artifacts.export': (params: Params) => store().export(text(params, 'id'), text(params, 'format'), optional(params, 'destination')),
    'artifacts.comments.list': (params: Params) => store().comments(text(params, 'id')),
    'artifacts.comments.add': (params: Params) => store().comment(text(params, 'id'), {
      text: text(params, 'text'),
      author: PERSON,
      anchor: params.anchor ? artifactAnchorSchema.parse(params.anchor) : null,
      threadId: optional(params, 'threadId')
    }),
    'artifacts.comments.resolve': (params: Params) => store().resolveComment(text(params, 'id'), text(params, 'commentId'), params.resolved !== false)
  }
}
