import type { Harness } from '../harness'
import type { Handler } from '../server/rpc'
import { invalid } from '../core/errors'
import { PAGE_SCRIPT } from './pageScript'
import { cleanupAllActive, discoverEntryCandidates, injectScript, removeScript, resolveTargetFile } from './autoInject'
import { optional, text, type Params } from '../server/params'

/**
 * Annotate live's server methods (ADR-0106). The conversation, the batches and the review live in the
 * agent's run and its journal; a host only needs to start the page bridge, and watch the live session.
 * Pages load the bridge script from the project the agent injected it into. There is no note store, send or review call: the person's
 * decisions travel through the toolbar into the journal.
 */
export function annotationServerMethods(harness: Harness): Record<string, Handler> {
  return {
    'annotations.pageScript': () => ({ script: PAGE_SCRIPT }),
    'annotations.live.status': (params: Params) => {
      const state = harness.liveAnnotate.status(text(params, 'sessionId'))
      return {
        queuedComments: state.queued.length,
        batches: state.batches.map(batch => ({ id: batch.id, mode: batch.mode, status: batch.status, view: batch.view, changedFiles: batch.changedFiles, noteCount: batch.noteIds.length })),
        waitingEvents: state.outbox.map(entry => ({ eventId: entry.eventId, type: entry.event.type })),
        ended: state.ended
      }
    },
    'annotations.capture.attach': (params: Params) => {
      if (params.kind !== undefined && params.kind !== 'bridge') throw invalid('The only capture target is the page bridge.')
      return harness.noteCapture.attach(text(params, 'key'), { kind: 'bridge', name: optional(params, 'name') })
    },
    'annotations.capture.target': (params: Params) => ({ ...harness.noteCapture.describe(text(params, 'key')), windows: harness.noteCapture.windows(text(params, 'key')) }),
    'annotations.capture.selectWindow': async (params: Params) => { await harness.noteCapture.selectWindow(text(params, 'key'), text(params, 'window')); return {} },
    'annotations.capture.release': async (params: Params) => { await harness.noteCapture.release(text(params, 'key')); return {} },
    'annotations.bridge.start': () => harness.noteCapture.bridge.start(),
    'annotations.bridge.inject': async (params: Params) => {
      const cwd = optional(params, 'cwd') ?? harness.env.root
      const target = resolveTargetFile(cwd, optional(params, 'file'))
      if (!target) throw invalid('Specify an entry file to inject into.')
      const info = await harness.noteCapture.bridge.start()
      const ok = injectScript(target, info.scriptUrl)
      return { ok, file: target, port: info.port, scriptUrl: info.scriptUrl, snippet: info.snippet }
    },
    'annotations.bridge.cleanup': (params: Params) => {
      const file = optional(params, 'file')
      const cwd = optional(params, 'cwd') ?? harness.env.root
      if (file) {
        return { ok: removeScript(resolveTargetFile(cwd, file) ?? file) }
      }
      return { cleaned: cleanupAllActive() }
    },
    'annotations.bridge.candidates': (params: Params) => {
      const cwd = optional(params, 'cwd') ?? harness.env.root
      return { ...discoverEntryCandidates(cwd), primary: null }
    }
  }
}
