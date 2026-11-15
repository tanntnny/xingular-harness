import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'

import { extractTarGz } from './tar'
import { SHA, archive, block, pax, type Entry } from './tarFixture'
import { treeDigest } from './snapshotTree'

const folders: string[] = []
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }) })
const temp = (): string => { const folder = mkdtempSync(join(tmpdir(), 'tar-test-')); folders.push(folder); return folder }

async function* chunked(bytes: Buffer, size = 700): AsyncGenerator<Uint8Array> {
  for (let offset = 0; offset < bytes.length; offset += size) yield bytes.subarray(offset, offset + size)
}
async function extract(bytes: Buffer, subPath = '.', limits = {}) {
  const destination = temp()
  const result = await extractTarGz(chunked(bytes), { subPath, destination, limits })
  return { result, destination }
}
const top = 'repo-aaaa'
const file = (path: string, content: string | Buffer = 'x', extra: Partial<Entry> = {}): Entry => ({ name: `${top}/${path}`, content, ...extra })

describe('tar extraction', () => {
  it('extracts only the requested folder, re-rooted, and reports the commit', async () => {
    const { result, destination } = await extract(archive([
      { name: `${top}/`, type: '5' }, file('README.md', 'root'), { name: `${top}/plugins/`, type: '5' },
      file('plugins/a/.claude-plugin/plugin.json', '{"name":"a"}'), file('plugins/a/skills/one/SKILL.md', 'skill'), file('plugins/b/other.txt', 'no')
    ]), 'plugins/a')
    expect(result.commit).toBe(SHA)
    expect(result.files).toBe(2)
    expect(readdirSync(destination).sort()).toEqual(['.claude-plugin', 'skills'])
    expect(readFileSync(join(destination, 'skills', 'one', 'SKILL.md'), 'utf8')).toBe('skill')
    expect(existsSync(join(destination, 'README.md'))).toBe(false)
  })

  it('has a digest that matches the folder read back from disk, however the stream is chunked', async () => {
    const bytes = archive([file('a.txt', 'alpha'), file('dir/b.sh', 'echo', { mode: 0o755 }), file('big.bin', Buffer.alloc(5000, 7))])
    const first = await extract(bytes)
    const second = await (async () => { const destination = temp(); return { destination, result: await extractTarGz(chunked(bytes, 13), { subPath: '.', destination }) } })()
    expect(second.result.digest).toBe(first.result.digest)
    expect(treeDigest(first.destination)).toEqual({ digest: first.result.digest, files: 3, bytes: first.result.bytes })
    expect(statSync(join(first.destination, 'dir', 'b.sh')).mode & 0o777).toBe(0o755)
    expect(statSync(join(first.destination, 'a.txt')).mode & 0o777).toBe(0o644)
  })

  it('changes the digest when one byte changes', async () => {
    const one = await extract(archive([file('a.txt', 'alpha')]))
    const two = await extract(archive([file('a.txt', 'alphb')]))
    expect(one.result.digest).not.toBe(two.result.digest)
  })

  it('refuses links, devices and pipes inside the folder but skips them outside it', async () => {
    for (const type of ['1', '2', '3', '4', '6']) {
      await expect(extract(archive([file('p/ok.txt'), file('p/link', '', { type, link: '/etc/passwd' })]), 'p')).rejects.toThrow('something other than a file or folder')
    }
    const { result } = await extract(archive([file('p/ok.txt'), file('elsewhere/link', '', { type: '2', link: '/etc/passwd' })]), 'p')
    expect(result.files).toBe(1)
  })

  it('refuses unsafe paths anywhere in the archive', async () => {
    for (const name of ['../escape.txt', `${top}/../escape.txt`, '/etc/passwd', `${top}/a\\b.txt`, `${top}/a/./b.txt`, `${top}/a//b.txt`, `C:/x`]) {
      await expect(extract(archive([{ name, content: 'x' }]))).rejects.toThrow(/unsafe path|top-level/)
    }
    await expect(extract(archive([file('ok/a.txt'), file('zzz/../../x.txt')]), 'ok')).rejects.toThrow('unsafe path')
    await expect(extract(archive([], { raw: [pax({ path: `${top}/${'x'.repeat(256)}` }), block({ name: 'short', content: 'x' })] }))).rejects.toThrow('unsafe path')
    await expect(extract(archive([], { raw: [pax({ path: `${top}/${'d/'.repeat(250)}f` }), block({ name: 'short', content: 'x' })] }))).rejects.toThrow('too long')
  })

  it('refuses a path with a NUL or control character from an extended header', async () => {
    await expect(extract(archive([], { raw: [pax({ path: `${top}/a\u0001b` }), block({ name: 'ignored', content: 'x' })] }))).rejects.toThrow('unsafe path')
  })

  it('honours long names from pax and ustar prefixes', async () => {
    const long = `${top}/${'d'.repeat(60)}/${'e'.repeat(60)}/file.txt`
    const { destination } = await extract(archive([], { raw: [pax({ path: long }), block({ name: 'short', content: 'long' }), block({ name: 'file2.txt', prefix: `${top}/pre`, content: 'prefixed' })] }))
    expect(readFileSync(join(destination, 'd'.repeat(60), 'e'.repeat(60), 'file.txt'), 'utf8')).toBe('long')
    expect(readFileSync(join(destination, 'pre', 'file2.txt'), 'utf8')).toBe('prefixed')
  })

  it('refuses duplicates, case collisions and file/folder conflicts', async () => {
    await expect(extract(archive([file('a.txt'), file('a.txt')]))).rejects.toThrow('more than once')
    await expect(extract(archive([file('a.txt'), file('A.TXT')]))).rejects.toThrow('more than once')
    await expect(extract(archive([file('a'), file('a/b.txt')]))).rejects.toThrow('both a file and a folder')
    await expect(extract(archive([file('a/b.txt'), file('a')]))).rejects.toThrow('more than once')
    await expect(extract(archive([file('a/b.txt'), { name: `${top}/a/b.txt/`, type: '5' }]))).rejects.toThrow('both a file and a folder')
  })

  it('refuses an archive without a single top-level folder', async () => {
    await expect(extract(archive([file('a.txt'), { name: 'other/b.txt', content: 'x' }]))).rejects.toThrow('top-level')
  })

  it('enforces the size, count, depth and time limits', async () => {
    await expect(extract(archive([file('big', Buffer.alloc(2000))]), '.', { fileBytes: 1000 })).rejects.toThrow('file limit')
    await expect(extract(archive([file('a', Buffer.alloc(600)), file('b', Buffer.alloc(600))]), '.', { selectedBytes: 1000 })).rejects.toThrow('size limit')
    await expect(extract(archive([file('a'), file('b'), file('c')]), '.', { files: 2 })).rejects.toThrow('too many files')
    await expect(extract(archive([file('a/b/c/d.txt')]), '.', { depth: 3 })).rejects.toThrow('too deeply')
    await expect(extract(archive([file('a', Buffer.alloc(100_000))]), '.', { expandedBytes: 10_000 })).rejects.toThrow('expands beyond')
    await expect(extract(archive([file('a', Buffer.alloc(3000, 1))]), '.', { compressedBytes: 50 })).rejects.toThrow('download limit')
    await expect(extract(archive([file('a')]), '.', { timeoutMs: -1 })).rejects.toThrow('too long to download')
  })

  it('refuses damaged, truncated and non-gzip input', async () => {
    const good = archive([file('a.txt', 'alpha')])
    await expect(extract(Buffer.from('not gzip at all'))).rejects.toThrow('valid gzip')
    const raw = Buffer.concat([block(file('a.txt', 'alpha'))])
    const damaged = Buffer.from(raw); damaged[10] ^= 0xff
    await expect(extract(gzipSync(Buffer.concat([damaged, Buffer.alloc(1024)])))).rejects.toThrow('damaged header')
    await expect(extract(gzipSync(raw.subarray(0, 600)))).rejects.toThrow('ended before')
    expect(good.length).toBeGreaterThan(0)
  })

  it('refuses an empty selection and a file where the folder should be', async () => {
    await expect(extract(archive([file('a.txt')]), 'missing')).rejects.toThrow('empty or missing')
    await expect(extract(archive([file('a.txt')]), 'a.txt/sub')).rejects.toThrow('empty or missing')
    await expect(extract(archive([file('a.txt')]), '../x')).rejects.toThrow('not safe')
  })

  it('reads no commit when the archive has none, and creates only plain files and folders', async () => {
    const { result, destination } = await extract(archive([file('d/a.txt', 'x')], { commit: null }))
    expect(result.commit).toBeNull()
    expect(lstatSync(join(destination, 'd')).isDirectory()).toBe(true)
    expect(lstatSync(join(destination, 'd', 'a.txt')).isFile()).toBe(true)
  })

  it('digest verification notices a symlink or a changed file after extraction', async () => {
    const { destination, result } = await extract(archive([file('a.txt', 'alpha')]))
    const { symlinkSync, writeFileSync } = await import('node:fs')
    writeFileSync(join(destination, 'a.txt'), 'ALPHA')
    expect(treeDigest(destination).digest).not.toBe(result.digest)
    rmSync(join(destination, 'a.txt'))
    symlinkSync('/etc/hosts', join(destination, 'a.txt'))
    expect(() => treeDigest(destination)).toThrow('something other than a file or folder')
  })
})
