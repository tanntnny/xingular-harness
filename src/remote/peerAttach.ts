// Desktop-to-Desktop / VM Remote Attach over authenticated paired peers.
// Lets a paired computer list live sessions on a remote peer, stream events, send follow-ups,
// answer reviewable approvals/questions, and trigger "Pull to this computer" (full handoff).
import { HarnessError } from '../core/errors'
import type { SyncEngine } from '../sync/engine'
import { callPeerRpc } from '../sync/peerTransport'
import { checkPrompt, projectEvent, projectRequest, type PhoneEvent, type RemoteSessionPort } from './service'

export interface RemoteLiveSessionInfo {
  sessionId: string
  title: string
  active: boolean
  ready: boolean
  deviceId: string
  deviceLabel: string
  platform: NodeJS.Platform
}

interface AttachedBuffer {
  port: RemoteSessionPort
  stop: () => void
  sequence: number
  events: Array<{ sequence: number; event: PhoneEvent }>
}

export interface PeerRemoteAttachOptions {
  sync: SyncEngine
  listLiveIds: () => string[]
  makePort: (sessionId: string) => RemoteSessionPort
  onPullRequest: (sessionId: string, requesterDeviceId: string) => Promise<{ handoffId: string; delivery: 'peer' | 'async-store' }>
}

export class PeerRemoteAttach {
  private readonly buffers = new Map<string, AttachedBuffer>()

  constructor(private readonly options: PeerRemoteAttachOptions) {
    this.rebindPeerServer()
  }

  private getOrAttach(sessionId: string): AttachedBuffer {
    const existing = this.buffers.get(sessionId)
    if (existing) return existing
    const port = this.options.makePort(sessionId)
    const buf: AttachedBuffer = { port, stop: () => {}, sequence: 0, events: [] }
    buf.stop = port.listen((event) => {
      const projected = projectEvent(event)
      if (!projected) return
      buf.events.push({ sequence: ++buf.sequence, event: projected })
      if (buf.events.length > 1000) buf.events.shift()
    })
    this.buffers.set(sessionId, buf)
    return buf
  }

  close(): void {
    for (const buf of this.buffers.values()) {
      buf.stop()
      buf.port.close?.()
    }
    this.buffers.clear()
  }

  rebindPeerServer(): void {
    const server = this.options.sync.getPeerServer()
    if (!server) return
    server.onRpc('remote', async (method, params, peer) => {
      const self = await this.options.sync.devices.self()
      switch (method) {
        case 'remote.list': {
          const ids = this.options.listLiveIds()
          const sessions: RemoteLiveSessionInfo[] = ids.map((sessionId) => {
            const port = this.getOrAttach(sessionId).port
            const st = port.state()
            return {
              sessionId,
              title: port.title(),
              active: st.active,
              ready: st.ready,
              deviceId: self.id,
              deviceLabel: self.label,
              platform: self.platform
            }
          })
          return { sessions }
        }
        case 'remote.snapshot': {
          const sessionId = String(params.sessionId ?? '')
          const buf = this.getOrAttach(sessionId)
          const pending = (await buf.port.control('terminal.pending.wait', {})) as { requests?: Record<string, unknown>[] }
          const history = buf.port.history().map(projectEvent).filter((e): e is PhoneEvent => e !== null).slice(-400)
          return {
            sessionId,
            title: buf.port.title(),
            state: buf.port.state(),
            events: history,
            pending: (pending?.requests ?? []).map(projectRequest),
            cursor: buf.sequence
          }
        }
        case 'remote.events': {
          const sessionId = String(params.sessionId ?? '')
          const cursor = Number(params.cursor ?? 0)
          const buf = this.getOrAttach(sessionId)
          return {
            events: buf.events.filter((e) => e.sequence > cursor),
            cursor: buf.sequence
          }
        }
        case 'remote.send': {
          const sessionId = String(params.sessionId ?? '')
          const text = checkPrompt(params.text)
          const buf = this.getOrAttach(sessionId)
          return buf.port.send(text, typeof params.context === 'string' ? params.context : undefined)
        }
        case 'remote.control': {
          const sessionId = String(params.sessionId ?? '')
          const action = String(params.action ?? '')
          const buf = this.getOrAttach(sessionId)
          if (action === 'interrupt') return buf.port.control('terminal.interrupt', {})
          if (action === 'approve') {
            return buf.port.control('terminal.approve', {
              requestId: params.requestId,
              decision: params.decision,
              alwaysAllow: false
            })
          }
          if (action === 'answer') return buf.port.control('terminal.answer', { requestId: params.requestId, answer: params.answer })
          if (action === 'answers') return buf.port.control('terminal.answers', { batchId: params.batchId, answers: params.answers })
          throw new HarnessError('invalid_request', `Unsupported remote control action: ${action}`)
        }
        case 'remote.pull': {
          const sessionId = String(params.sessionId ?? '')
          return this.options.onPullRequest(sessionId, peer.id)
        }
        default:
          throw new HarnessError('not_found', `Unknown remote attach method: ${method}`)
      }
    })
  }

  private async peerById(peerDeviceId: string) {
    const peer = await this.options.sync.devices.findPeer(peerDeviceId)
    if (!peer) throw new HarnessError('not_found', 'Paired remote device was not found.')
    return peer
  }

  async listRemote(peerDeviceId: string): Promise<RemoteLiveSessionInfo[]> {
    const peer = await this.peerById(peerDeviceId)
    const res = await callPeerRpc<{ sessions: RemoteLiveSessionInfo[] }>(this.options.sync.devices, peer, 'remote.list', {})
    return res.sessions
  }

  async attachRemote(peerDeviceId: string, sessionId: string) {
    const peer = await this.peerById(peerDeviceId)
    return callPeerRpc(this.options.sync.devices, peer, 'remote.snapshot', { sessionId })
  }

  async pollRemoteEvents(peerDeviceId: string, sessionId: string, cursor: number) {
    const peer = await this.peerById(peerDeviceId)
    return callPeerRpc(this.options.sync.devices, peer, 'remote.events', { sessionId, cursor })
  }

  async sendRemote(peerDeviceId: string, sessionId: string, text: string, context?: string) {
    const peer = await this.peerById(peerDeviceId)
    return callPeerRpc(this.options.sync.devices, peer, 'remote.send', { sessionId, text, context })
  }

  async controlRemote(peerDeviceId: string, sessionId: string, action: string, params: Record<string, unknown> = {}) {
    const peer = await this.peerById(peerDeviceId)
    return callPeerRpc(this.options.sync.devices, peer, 'remote.control', { sessionId, action, ...params })
  }

  async pullRemote(peerDeviceId: string, sessionId: string) {
    const peer = await this.peerById(peerDeviceId)
    return callPeerRpc<{ handoffId: string; delivery: 'peer' | 'async-store' }>(this.options.sync.devices, peer, 'remote.pull', { sessionId })
  }
}
