// The only two hosts the Hub downloads from, and how a branch name becomes a full commit.
// Both are public GitHub endpoints that need no credentials.
import { createGunzip } from 'node:zlib'

import { invalid } from '../core/errors'
import { isRepo } from './claudeSupport'

export type HubFetch = typeof globalThis.fetch

export const RAW_HOST = 'raw.githubusercontent.com'
export const CODELOAD_HOST = 'codeload.github.com'


/** A commit-addressed archive. A branch or tag form exists only to learn the commit it points at. */
export function archiveUrl(repo: string, ref: string): string {
  if (!isRepo(repo)) throw invalid('Use a GitHub repository written as owner/name.')
  if (!/^(?:[0-9a-f]{40}|HEAD|refs\/(?:heads|tags)\/[A-Za-z0-9_./-]{1,200})$/.test(ref) || ref.includes('..')) throw invalid('Use a full commit, HEAD, or a branch or tag name.')
  return `https://${CODELOAD_HOST}/${repo}/tar.gz/${ref}`
}

/** True for a public HTTPS URL on one of the two download hosts, with no credentials, query or port. */
export function isDownloadUrl(value: string): boolean {
  let url: URL
  try { url = new URL(value) } catch { return false }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port) return false
  if (url.hostname === RAW_HOST) return true
  return url.hostname === CODELOAD_HOST && /^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/tar\.gz\/(?:[0-9a-f]{40}|HEAD|refs\/(?:heads|tags)\/[A-Za-z0-9_./-]{1,200})$/.test(url.pathname) && !url.pathname.includes('..')
}

/** Streams the body in chunks, failing as soon as it passes the limit. */
export async function* bodyChunks(response: Response, maxBytes: number): AsyncGenerator<Uint8Array> {
  if (!response.ok) throw new Error(`The source returned ${response.status}.`)
  if (Number(response.headers.get('content-length') ?? 0) > maxBytes) throw invalid('The download is larger than the limit.')
  if (!response.body) throw invalid('The download has no body.')
  const reader = response.body.getReader()
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      size += value.byteLength
      if (size > maxBytes) throw invalid('The download is larger than the limit.')
      yield value
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export async function download(fetcher: HubFetch, url: string, options: { timeoutMs?: number } = {}): Promise<Response> {
  if (!isDownloadUrl(url)) throw invalid('Downloads must use public raw.githubusercontent.com or codeload.github.com HTTPS addresses.')
  return fetcher(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(options.timeoutMs ?? 30_000) })
}

/**
 * Reads the commit GitHub records in an archive's first block. The archive is built with git, so
 * its global header names the commit it was made from. Only the first kilobyte is read.
 */
export async function resolveCommit(fetcher: HubFetch, repo: string, ref: string | null): Promise<string> {
  if (ref && /^[0-9a-f]{40}$/.test(ref)) return ref
  // A bare name may be a branch or a tag.
  const names = !ref ? ['HEAD'] : /^refs\//.test(ref) ? [ref] : [`refs/heads/${ref}`, `refs/tags/${ref}`]
  let failure: unknown
  for (const name of names) {
    try { return await commitOf(fetcher, repo, name) } catch (error) { failure = error }
  }
  throw failure
}

async function commitOf(fetcher: HubFetch, repo: string, name: string): Promise<string> {
  const response = await download(fetcher, archiveUrl(repo, name))
  if (!response.ok) throw new Error(`GitHub returned ${response.status} for ${repo}.`)
  if (!response.body) throw invalid('The archive has no body.')
  const gunzip = createGunzip()
  const reader = response.body.getReader()
  const head: Buffer[] = []
  let length = 0
  // Flowing mode, so decompressed bytes never wait for a reader and a write never stalls on backpressure.
  gunzip.on('data', (chunk: Buffer) => { head.push(chunk); length += chunk.length })
  // A damaged stream may fail without ever calling the write callback, so the error event ends the wait too.
  const failed = new Promise<never>((_, reject) => gunzip.once('error', reject))
  failed.catch(() => undefined)
  try {
    while (length < 1024) {
      const { done, value } = await reader.read()
      if (done) break
      await Promise.race([failed, new Promise<void>((resolve, reject) => gunzip.write(value, (error) => (error ? reject(error) : resolve())))])
    }
  } catch { /* a damaged archive is reported below */ } finally {
    gunzip.destroy()
    await reader.cancel().catch(() => undefined)
  }
  const first = Buffer.concat(head).subarray(0, 1024)
  const match = /\bcomment=([0-9a-f]{40})\n/.exec(first.toString('latin1'))
  if (!match || first[156] !== 0x67 /* 'g' */) throw invalid(`GitHub did not report a commit for ${repo}.`)
  return match[1]
}
