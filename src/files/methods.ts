import { invalid } from '../core/errors'
import { optional, text, type Params } from '../server/params'
import type { Handler } from '../server/rpc'
import { createEntry, deleteEntry, listDirectory, projectFolder, projectSummaries, readFile, renameEntry, searchNames, writeFile } from './projectFiles'

/** A person's file browsing of a project. The host and the trusted terminal call the same table. */
export function filesMethods(root: () => string): Record<string, Handler> {
  const folder = (params: Params): string => projectFolder(root(), text(params, 'projectId'))
  const path = (params: Params): string => optional(params, 'path') ?? ''
  return {
    'files.projects': () => projectSummaries(root()),
    'files.list': (params: Params) => listDirectory(folder(params), path(params)),
    'files.read': (params: Params) => readFile(folder(params), text(params, 'path')),
    'files.write': (params: Params) => {
      if (typeof params.text !== 'string') throw invalid('text is required.')
      const expectedRevision = params.expectedRevision
      if (expectedRevision !== undefined && (typeof expectedRevision !== 'string' || !expectedRevision)) {
        throw invalid('expectedRevision must be a non-empty string.')
      }
      return writeFile(folder(params), text(params, 'path'), params.text, expectedRevision)
    },
    'files.create': (params: Params) => {
      const kind = params.kind
      if (kind !== 'file' && kind !== 'directory') throw invalid('kind must be file or directory.')
      return createEntry(folder(params), text(params, 'path'), kind)
    },
    'files.rename': (params: Params) => renameEntry(folder(params), text(params, 'from'), text(params, 'to')),
    'files.delete': (params: Params) => { deleteEntry(folder(params), text(params, 'path')); return { deleted: true } },
    'files.search': (params: Params) => searchNames(folder(params), text(params, 'query'))
  }
}
