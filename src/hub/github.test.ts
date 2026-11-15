import { randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

import { archiveUrl, bodyChunks, download, isDownloadUrl, resolveCommit } from './github'
import { SHA, archive } from './tarFixture'

const responseOf = (bytes: Buffer, size = 16 * 1024): Response => {
  let offset = 0
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) { controller.close(); return }
      controller.enqueue(new Uint8Array(bytes.subarray(offset, offset + size)))
      offset += size
    }
  }))
}
const top = 'repo-cccc'

describe('download policy', () => {
  it('allows only the two GitHub download hosts, over HTTPS without credentials, a query or a port', () => {
    expect(isDownloadUrl('https://raw.githubusercontent.com/o/r/main/a.json')).toBe(true)
    expect(isDownloadUrl(`https://codeload.github.com/o/r/tar.gz/${SHA}`)).toBe(true)
    expect(isDownloadUrl('https://codeload.github.com/o/r/tar.gz/HEAD')).toBe(true)
    expect(isDownloadUrl('https://codeload.github.com/o/r/tar.gz/refs/heads/feature/x')).toBe(true)
    for (const url of [
      'http://raw.githubusercontent.com/o/r/main/a.json', 'https://github.com/o/r/archive/HEAD.tar.gz', 'https://api.github.com/repos/o/r',
      'https://user:pw@raw.githubusercontent.com/o/r/main/a.json', 'https://raw.githubusercontent.com:8443/o/r/main/a.json', 'https://raw.githubusercontent.com/o/r/main/a.json?x=1',
      'https://codeload.github.com/o/r/zip/HEAD', 'https://codeload.github.com/o/r/tar.gz/not-a-ref', 'https://codeload.github.com/o/r/tar.gz/refs/heads/../x',
      'https://codeload.github.com.evil.example/o/r/tar.gz/HEAD', 'not a url'
    ]) expect(isDownloadUrl(url), url).toBe(false)
  })

  it('builds only commit, HEAD, branch and tag archive addresses', () => {
    expect(archiveUrl('o/r', SHA)).toBe(`https://codeload.github.com/o/r/tar.gz/${SHA}`)
    expect(() => archiveUrl('o/r', 'main')).toThrow('full commit')
    expect(() => archiveUrl('o/r', 'refs/heads/../x')).toThrow('full commit')
    expect(() => archiveUrl('../r', 'HEAD')).toThrow('owner/name')
  })

  it('never follows redirects or sends credentials', async () => {
    const fetcher = vi.fn(async () => new Response('x')) as unknown as typeof fetch
    await download(fetcher, 'https://raw.githubusercontent.com/o/r/main/a.json')
    expect(fetcher).toHaveBeenCalledWith('https://raw.githubusercontent.com/o/r/main/a.json', expect.objectContaining({ redirect: 'error', credentials: 'omit' }))
    await expect(download(fetcher, 'https://example.com/a')).rejects.toThrow('Downloads must use')
  })

  it('stops a body that passes the limit, by header or by size', async () => {
    await expect((async () => { for await (const chunk of bodyChunks(new Response('x', { headers: { 'content-length': '999' } }), 10)) void chunk })()).rejects.toThrow('larger than the limit')
    await expect((async () => { for await (const chunk of bodyChunks(responseOf(Buffer.alloc(100)), 50)) void chunk })()).rejects.toThrow('larger than the limit')
    await expect((async () => { for await (const chunk of bodyChunks(new Response('', { status: 503 }), 10)) void chunk })()).rejects.toThrow('503')
  })
})

describe('resolving a commit', () => {
  it('reads the commit from the archive header', async () => {
    const fetcher = vi.fn(async () => responseOf(archive([{ name: `${top}/a.txt`, content: 'x' }], { commit: SHA }))) as unknown as typeof fetch
    expect(await resolveCommit(fetcher, 'o/r', null)).toBe(SHA)
    expect(fetcher).toHaveBeenCalledWith(`https://codeload.github.com/o/r/tar.gz/HEAD`, expect.anything())
  })

  it('reads it from a large archive without reading the rest, and does not hang', async () => {
    // Random data does not compress: the response is several megabytes streamed in small chunks.
    const big = archive([{ name: `${top}/big.bin`, content: randomBytes(6 * 1024 * 1024) }], { commit: SHA })
    expect(big.length).toBeGreaterThan(5 * 1024 * 1024)
    let sent = 0
    const fetcher = vi.fn(async () => {
      const response = responseOf(big)
      const reader = response.body!.getReader()
      return new Response(new ReadableStream<Uint8Array>({
        async pull(controller) { const { done, value } = await reader.read(); if (done) controller.close(); else { sent += value.length; controller.enqueue(value) } },
        cancel() { void reader.cancel() }
      }))
    }) as unknown as typeof fetch
    expect(await resolveCommit(fetcher, 'o/r', 'main')).toBe(SHA)
    expect(sent).toBeLessThan(big.length)
  })

  it('needs no request for a full commit, and tries a branch before a tag', async () => {
    const none = vi.fn() as unknown as typeof fetch
    expect(await resolveCommit(none, 'o/r', SHA)).toBe(SHA)
    expect(none).not.toHaveBeenCalled()
    const urls: string[] = []
    const fetcher = (async (input: unknown) => {
      urls.push(String(input))
      return String(input).includes('refs/tags/') ? responseOf(archive([{ name: `${top}/a.txt` }], { commit: SHA })) : new Response('', { status: 404 })
    }) as unknown as typeof fetch
    expect(await resolveCommit(fetcher, 'o/r', 'v1')).toBe(SHA)
    expect(urls).toEqual(['https://codeload.github.com/o/r/tar.gz/refs/heads/v1', 'https://codeload.github.com/o/r/tar.gz/refs/tags/v1'])
  })

  it('fails when GitHub gives no commit, a missing repository, or something that is not an archive', async () => {
    await expect(resolveCommit((async () => responseOf(archive([{ name: `${top}/a.txt` }], { commit: null }))) as unknown as typeof fetch, 'o/r', null)).rejects.toThrow('did not report a commit')
    await expect(resolveCommit((async () => new Response('', { status: 404 })) as unknown as typeof fetch, 'o/r', null)).rejects.toThrow('404')
    await expect(resolveCommit((async () => responseOf(Buffer.from('<html>not gzip</html>'))) as unknown as typeof fetch, 'o/r', null)).rejects.toThrow('did not report a commit')
  })
})
