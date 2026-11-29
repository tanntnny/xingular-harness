// What a device receives for a share link: the artifact's own files at its head revision, or a
// generated read-only page. Every response carries a sandbox policy, so any page, the main one or
// a second `.html` or `.svg`, runs in an opaque origin with no network access.
import { ARTIFACT_TYPES } from '../types'
import type { ArtifactStore } from '../store'
import type { ArtifactShare } from './records'

export interface SharePage {
  status: number
  headers: Record<string, string>
  body: Buffer
}

/** The generated file list's path; it wins over an artifact file of the same name. */
export const FILE_LIST = '_files'

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8', excalidraw: 'application/json; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
  txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8',
  pdf: 'application/pdf'
}

const mimeOf = (path: string): string | null => MIME[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? null

const BASE_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  // A sandboxed page's own modules and fonts are requested with `Origin: null`; the token, not the
  // origin, is the key.
  'access-control-allow-origin': '*'
}

/** For the artifact's own files: its scripts run, its relative files load, nothing else does. */
export function contentPolicy(authority: string): string {
  const self = `http://${authority}`
  return [
    'sandbox allow-scripts allow-forms allow-modals',
    `default-src ${self} 'unsafe-inline' data: blob:`,
    `script-src ${self} 'unsafe-inline' 'unsafe-eval' blob:`,
    `style-src ${self} 'unsafe-inline'`,
    `img-src ${self} data: blob:`,
    `font-src ${self} data:`,
    `media-src ${self} data: blob:`,
    "connect-src 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    `base-uri ${self}`
  ].join('; ')
}

/** For the pages the Harness writes: no scripts at all. */
export const GENERATED_POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"

export function plain(status: number, message: string): SharePage {
  return { status, headers: { ...BASE_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'content-security-policy': GENERATED_POLICY }, body: Buffer.from(`${message}\n`, 'utf8') }
}

const escape = (value: string): string => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)

const href = (path: string): string => path.split('/').map(encodeURIComponent).join('/')

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const STYLE = 'body{font:16px/1.5 -apple-system,system-ui,sans-serif;max-width:760px;margin:0 auto;padding:24px 16px;color:#1d1d1f;background:#fff}h1{font-size:24px;margin:0 0 4px}p.meta{color:#6e6e73;margin:0 0 20px}pre{white-space:pre-wrap;background:#f5f5f7;padding:12px;border-radius:8px}ul{list-style:none;padding:0}li{display:flex;gap:12px;align-items:baseline;padding:10px 0;border-bottom:1px solid #e5e5ea}li a.name{flex:1;word-break:break-all}span.size{color:#6e6e73;font-size:14px}a{color:#0066cc}@media (prefers-color-scheme:dark){body{color:#f5f5f7;background:#1c1c1e}pre{background:#2c2c2e}li{border-color:#38383a}p.meta,span.size{color:#98989d}a{color:#64a8ff}}'

function generated(title: string, body: string): SharePage {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>\n`
  return { status: 200, headers: { ...BASE_HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': GENERATED_POLICY }, body: Buffer.from(html, 'utf8') }
}

async function headFiles(store: ArtifactStore, id: string): Promise<{ title: string; type: string; preview: string; files: { path: string; bytes: number }[] }> {
  const record = await store.get(id)
  const head = (await store.revisions(id)).find((revision) => revision.revision === record.revision)
  return { title: record.title, type: record.type, preview: record.preview, files: (head?.files ?? []).map((file) => ({ path: file.path, bytes: file.bytes })).sort((a, b) => a.path.localeCompare(b.path)) }
}

function fileList(files: readonly { path: string; bytes: number }[], prefix: string): string {
  if (!files.length) return '<p>This artifact has no files yet.</p>'
  return `<ul>${files.map((file) => `<li><a class="name" href="${prefix}${href(file.path)}">${escape(file.path)}</a><span class="size">${size(file.bytes)}</span><a href="${prefix}${href(file.path)}?download=1">Download</a></li>`).join('')}</ul>`
}

/**
 * The response for `path` (relative to the link, already checked) of a live share. `download` asks
 * for a file as an attachment.
 */
export async function sharePage(store: ArtifactStore, share: ArtifactShare, path: string, authority: string, download = false): Promise<SharePage> {
  if (path === FILE_LIST) {
    const info = await headFiles(store, share.artifactId)
    return generated(`${info.title}: files`, `<h1>${escape(info.title)}</h1><p class="meta">${info.files.length} file${info.files.length === 1 ? '' : 's'} · <a href="./">Open</a></p>${fileList(info.files, './')}`)
  }
  let target = path
  if (!target) {
    const record = await store.get(share.artifactId)
    const main = ARTIFACT_TYPES[record.type].main
    if (/\.html?$/i.test(main)) target = main
    else {
      const info = await headFiles(store, share.artifactId)
      const preview = info.preview.trim() ? `<pre>${escape(info.preview)}</pre>` : ''
      return generated(info.title, `<h1>${escape(info.title)}</h1><p class="meta">A ${escape(ARTIFACT_TYPES[record.type].label.toLowerCase())}, read only · <a href="${FILE_LIST}">All files</a></p>${preview}${fileList(info.files, './')}`)
    }
  }
  let read
  try {
    read = await store.read(share.artifactId, { paths: [target] })
  } catch {
    return plain(404, 'Not found.')
  }
  const file = read.files[0]!
  const bytes = file.text !== null ? Buffer.from(file.text, 'utf8') : Buffer.from(file.data ?? '', 'base64')
  const type = mimeOf(file.path)
  const name = file.path.slice(file.path.lastIndexOf('/') + 1)
  const headers: Record<string, string> = { ...BASE_HEADERS, 'content-type': type ?? 'application/octet-stream', 'content-security-policy': contentPolicy(authority) }
  if (download || !type) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`
  return { status: 200, headers, body: bytes }
}
