// The page server for share links: one listener on one private or Tailscale address. It answers
// only GET and HEAD for `/s/<token>/<path>`, checks the Host (DNS rebinding), the path and the
// token before it reads anything, slows down guessing, and never logs a request URL.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'

import { plain, type SharePage } from './pages'

export interface ShareListening {
  host: string
  port: number
  close(): Promise<void>
}

export interface ShareRoutes {
  /** Whether a token is a live share on this listener; the caller compares in constant time. */
  known(token: string): boolean
  /** The response for a known token's path; null if it stopped meanwhile. */
  page(token: string, path: string, download: boolean, authority: string): Promise<SharePage | null>
}

/** Unknown tokens one client may try in a window before it is refused. */
export const GUESS_LIMIT = 20
export const GUESS_WINDOW_MS = 60_000

const TOKEN = /^[A-Za-z0-9_-]{43}$/

/** The path after the token, decoded and checked; null when it may not be served. */
export function sharePath(rest: string): string | null {
  if (!rest) return ''
  const parts = rest.split('/')
  const decoded: string[] = []
  for (const part of parts) {
    let value: string
    try {
      value = decodeURIComponent(part)
    } catch {
      return null
    }
    // Artifact paths never hold empty, dot or dot-file segments (reviewable/folder.ts).
    if (!value || value.startsWith('.') || /[\\\0/]/.test(value)) return null
    decoded.push(value)
  }
  return decoded.join('/')
}

function send(response: ServerResponse, page: SharePage, head: boolean): void {
  response.writeHead(page.status, { ...page.headers, 'content-length': String(page.body.length) })
  response.end(head ? undefined : page.body)
}

export async function listenShares(host: string, port: number, routes: ShareRoutes, clock: () => number = Date.now): Promise<ShareListening> {
  const sockets = new Set<Socket>()
  const guesses = new Map<string, { start: number; count: number }>()
  let authority = ''

  const limited = (client: string): boolean => {
    const entry = guesses.get(client)
    if (!entry) return false
    if (clock() - entry.start >= GUESS_WINDOW_MS) {
      guesses.delete(client)
      return false
    }
    return entry.count >= GUESS_LIMIT
  }
  const guessed = (client: string): void => {
    const entry = guesses.get(client)
    if (guesses.size >= 4096) for (const [key, value] of guesses) if (clock() - value.start >= GUESS_WINDOW_MS) guesses.delete(key)
    if (!entry || clock() - entry.start >= GUESS_WINDOW_MS) guesses.set(client, { start: clock(), count: 1 })
    else entry.count += 1
  }

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const head = request.method === 'HEAD'
    if (request.headers.host !== authority) return send(response, plain(421, 'Open the share link exactly as it was given.'), head)
    if (request.method !== 'GET' && !head) {
      response.setHeader('allow', 'GET, HEAD')
      return send(response, plain(405, 'Only reading is allowed.'), head)
    }
    const origin = request.headers.origin
    if (origin !== undefined && origin !== 'null' && origin !== `http://${authority}`) return send(response, plain(403, 'Requests from other sites are refused.'), head)
    // The raw path, not a URL's: a URL would fold `.` and `..` segments before they are checked.
    const raw = request.url ?? '/'
    const queryAt = raw.indexOf('?')
    const pathname = queryAt === -1 ? raw : raw.slice(0, queryAt)
    const query = new URLSearchParams(queryAt === -1 ? '' : raw.slice(queryAt + 1))
    const match = /^\/s\/([^/]*)(\/(.*))?$/.exec(pathname)
    if (!match) return send(response, plain(404, 'Not found.'), head)
    const [, token = '', slash, rest = ''] = match
    const path = sharePath(rest)
    if (path === null) return send(response, plain(400, 'That path cannot be served.'), head)
    const client = request.socket.remoteAddress ?? ''
    if (limited(client)) return send(response, plain(429, 'Too many wrong links. Wait a minute and try again.'), head)
    const gone = () => send(response, plain(404, 'This link is not shared, or it has been stopped.'), head)
    if (!TOKEN.test(token) || !routes.known(token)) {
      guessed(client)
      return gone()
    }
    if (!slash) {
      // Relative files resolve against the link's folder, so the link always ends in a slash.
      response.writeHead(308, { location: `/s/${token}/`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
      return void response.end()
    }
    const page = await routes.page(token, path, query.has('download'), authority)
    if (!page) return gone()
    send(response, page, head)
  }

  const server: Server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) send(response, plain(500, 'The artifact could not be read.'), request.method === 'HEAD')
      else response.destroy()
    })
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen({ host, port, exclusive: true }, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const bound = (server.address() as AddressInfo).port
  authority = `${host.includes(':') ? `[${host}]` : host}:${bound}`
  return {
    host,
    port: bound,
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve())
      for (const socket of sockets) socket.destroy()
    })
  }
}
