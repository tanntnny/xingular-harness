import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'

import { HarnessError } from '../core/errors'
import { checkPrompt, projectEvent, projectRequest, type PhoneEvent, type RemoteSessionPort } from '../remote/service'
import { followUpContext } from '../sessions/live'
import { SessionShareGrants } from './sessionShareGrants'

// A client must never approve or answer a request whose projection hides material text.
function reviewable(request: Record<string, unknown>): boolean {
  const within = (value: unknown, max: number) => typeof value !== 'string' || value.length <= max
  if (!within(request.action, 64_000) || !within(request.target, 400) || !within(request.summary, 2_000) || !within(request.question, 4_000)) return false
  if (Array.isArray(request.options) && (request.options.length > 12 || request.options.some((option) => {
    if (!option || typeof option !== 'object') return true
    const item = option as Record<string, unknown>
    return !within(item.label, 200) || !within(item.description, 600)
  }))) return false
  return request.allowText !== true && request.multiSelect !== true && !request.uiSketch
}

function sharedRequest(request: Record<string, unknown>): Record<string, unknown> {
  return { ...projectRequest(request), reviewable: reviewable(request) }
}

interface Share {
  sessionId: string
  port: RemoteSessionPort
  stop: () => void
  sequence: number
  eventBytes: number
  events: Array<{ sequence: number; event: PhoneEvent; bytes: number }>
}

/** A loopback-only, bearer-authenticated conversation endpoint, separate from the host protocol. */
export class SessionSharing {
  private readonly grants = new SessionShareGrants()
  private readonly shares = new Map<string, Share>()
  private server: Server | null = null
  private starting: Promise<number> | null = null
  private port = 0
  private readonly sockets = new Set<Socket>()
  private readonly stopEnd: () => void
  private closed = false
  private generation = 0

  constructor(private readonly options: {
    live(sessionId: string): boolean
    makePort(sessionId: string): RemoteSessionPort
    onEnd(listener: (sessionId: string) => void): () => void
  }) {
    this.stopEnd = options.onEnd((sessionId) => {
      this.generation += 1
      for (const [id, share] of this.shares) if (share.sessionId === sessionId) this.stop(id)
    })
  }

  async grant(sessionId: string): Promise<{ id: string; token: string; url: string }> {
    if (this.closed || !this.options.live(sessionId)) throw new HarnessError('not_found', 'A live session is required.')
    const generation = this.generation
    const portNumber = await this.listen()
    if (generation !== this.generation || this.closed || !this.options.live(sessionId)) throw new HarnessError('not_found', 'The live session ended.')
    const credential = this.grants.issue(sessionId)
    let port: RemoteSessionPort | undefined
    try {
      port = this.options.makePort(sessionId)
      const share: Share = { sessionId, port, stop: () => {}, sequence: 0, eventBytes: 0, events: [] }
      share.stop = port.listen((event) => {
        const projected = projectEvent(event)
        if (!projected) return
        const bytes = Buffer.byteLength(JSON.stringify(projected))
        share.events.push({ sequence: ++share.sequence, event: projected, bytes })
        share.eventBytes += bytes
        while (share.events.length > 1000 || share.eventBytes > 4_000_000) share.eventBytes -= share.events.shift()!.bytes
      })
      this.shares.set(credential.id, share)
      return { ...credential, url: `http://127.0.0.1:${portNumber}/session` }
    } catch (error) {
      this.grants.revoke(credential.id)
      port?.close?.()
      throw error
    }
  }

  stop(id: string): { stopped: boolean } {
    this.grants.revoke(id)
    const share = this.shares.get(id)
    if (!share) return { stopped: false }
    this.shares.delete(id)
    share.stop()
    share.port.close?.()
    return { stopped: true }
  }

  stopForSession(id: string, sessionId: string): { stopped: boolean } {
    if (this.shares.get(id)?.sessionId !== sessionId) return { stopped: false }
    return this.stop(id)
  }

  revokeAll(): void {
    this.generation += 1
    for (const id of this.shares.keys()) this.stop(id)
  }

  async close(): Promise<void> {
    this.closed = true
    this.stopEnd()
    if (this.starting) await this.starting.catch(() => undefined)
    this.revokeAll()
    const server = this.server
    this.server = null
    if (server) await new Promise<void>((resolve) => {
      server.close(() => resolve())
      for (const socket of this.sockets) socket.destroy()
    })
  }

  private async listen(): Promise<number> {
    if (this.server) return this.port
    if (this.starting) return this.starting
    this.starting = new Promise<number>((resolve, reject) => {
      const server = createServer((req, res) => { void this.handle(req, res) })
      server.on('connection', (socket) => {
        this.sockets.add(socket)
        socket.on('close', () => this.sockets.delete(socket))
      })
      server.once('error', reject)
      server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
        server.off('error', reject)
        this.server = server
        this.port = (server.address() as AddressInfo).port
        resolve(this.port)
      })
    })
    try { return await this.starting } finally { this.starting = null }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (status: number, value: unknown) => {
      if (res.destroyed) return
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
      res.end(JSON.stringify(value))
    }
    if (req.headers.host !== `127.0.0.1:${this.port}` || req.headers.origin !== undefined || req.method !== 'POST' || req.url !== '/session') return reply(403, { error: 'forbidden' })
    const id = req.headers['x-session-grant']
    const authorization = req.headers.authorization
    const token = typeof authorization === 'string' && authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
    const sessionId = typeof id === 'string' ? this.grants.authorize(id, token) : null
    const share = typeof id === 'string' ? this.shares.get(id) : undefined
    if (!sessionId || !share || share.sessionId !== sessionId || !this.options.live(sessionId)) return reply(401, { error: 'unauthorized' })
    try {
      let size = 0
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        const data = Buffer.from(chunk as Buffer)
        size += data.length
        if (size > 1_200_000) return reply(413, { error: 'too_large' })
        chunks.push(data)
      }
      // Revocation must win over a request whose body arrived slowly.
      if (this.grants.authorize(id as string, token) !== sessionId || !this.options.live(sessionId)) return reply(401, { error: 'unauthorized' })
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reply(400, { error: 'invalid_request' })
      const { method, params: raw } = body as Record<string, unknown>
      const params = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
      const port = share.port
      let result: unknown
      switch (method) {
        case 'snapshot': {
          const pending = await port.control('terminal.pending.wait', {}) as { revision: number; requests: Record<string, unknown>[] }
          const history = port.history().map(projectEvent).filter((event): event is PhoneEvent => event !== null)
          const completed = new Set(history.filter((event) => event.kind === 'message').map((event) => `${event.runId}\0${event.messageId}`))
          const events = history.filter((event) => event.kind !== 'delta' || !completed.has(`${event.runId}\0${event.messageId}`)).slice(-400)
          result = { title: port.title(), state: port.state(), events, pending: pending.requests.map(sharedRequest), cursor: share.sequence }
          break
        }
        case 'events': {
          const cursor = params.cursor
          if (!Number.isSafeInteger(cursor) || (cursor as number) < 0 || (cursor as number) > share.sequence) throw new HarnessError('invalid_request', 'A valid cursor is required.')
          const first = share.events[0]?.sequence ?? share.sequence + 1
          result = { events: share.events.filter((event) => event.sequence > (cursor as number)).map(({ sequence, event }) => ({ sequence, event })), cursor: share.sequence, truncated: (cursor as number) < first - 1 }
          break
        }
        case 'pending': {
          const pending = await port.control('terminal.pending.wait', {}) as { revision: number; requests: Record<string, unknown>[] }
          result = { revision: pending.revision, requests: pending.requests.map(sharedRequest) }
          break
        }
        case 'send': {
          // The context note travels to the run as data; the text keeps the terminal's command rules.
          const text = checkPrompt(params.text)
          const context = followUpContext(params.context)
          result = context ? await port.send(text, context) : await port.send(text)
          break
        }
        case 'interrupt': result = await port.control('terminal.interrupt', {}); break
        case 'approve':
        case 'answer':
        case 'answers': {
          const pending = await port.control('terminal.pending.wait', {}) as { requests: Record<string, unknown>[] }
          const requests = pending.requests.filter((request) => method === 'answers' ? request.batchId === params.batchId : request.requestId === params.requestId)
          if (!requests.length || requests.some((request) => !reviewable(request))) throw new HarnessError('invalid_request', 'Review this decision in the originating application.')
          if (method === 'approve') result = await port.control('terminal.approve', { requestId: params.requestId, decision: params.decision, alwaysAllow: false })
          else if (method === 'answer') result = await port.control('terminal.answer', { requestId: params.requestId, answer: params.answer })
          else result = await port.control('terminal.answers', { batchId: params.batchId, answers: params.answers })
          break
        }
        default: return reply(404, { error: 'unknown_method' })
      }
      if (this.grants.authorize(id as string, token) !== sessionId || !this.options.live(sessionId)) return reply(401, { error: 'unauthorized' })
      reply(200, { result })
    } catch (error) {
      const code = error instanceof HarnessError ? error.code : 'invalid_request'
      reply(400, { error: code })
    }
  }
}
