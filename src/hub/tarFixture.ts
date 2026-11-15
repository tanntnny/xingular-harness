// Builds the tar.gz archives GitHub serves, so tests can feed the extractor and the Hub without a network.
import { gzipSync } from 'node:zlib'

export interface Entry { name: string; type?: string; content?: string | Buffer; mode?: number; link?: string; prefix?: string; size?: number }

export function field(value: string | number, length: number): Buffer {
  const buffer = Buffer.alloc(length)
  buffer.write(typeof value === 'number' ? value.toString(8).padStart(length - 1, '0') : value)
  return buffer
}

export function block(entry: Entry): Buffer {
  const content = Buffer.from(entry.content ?? '')
  const header = Buffer.alloc(512)
  field(entry.name, 100).copy(header, 0)
  field(entry.mode ?? 0o644, 8).copy(header, 100)
  field(0, 8).copy(header, 108)
  field(0, 8).copy(header, 116)
  field(entry.size ?? content.length, 12).copy(header, 124)
  field(0, 12).copy(header, 136)
  header.fill(0x20, 148, 156)
  header[156] = (entry.type ?? '0').charCodeAt(0)
  if (entry.link) field(entry.link, 100).copy(header, 157)
  header.write('ustar\0', 257)
  header.write('00', 263)
  if (entry.prefix) field(entry.prefix, 155).copy(header, 345)
  let sum = 0
  for (const byte of header) sum += byte
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
  const padding = Buffer.alloc((512 - (content.length % 512)) % 512)
  return Buffer.concat([header, content, padding])
}

export function pax(records: Record<string, string>, type = 'x'): Buffer {
  const body = Object.entries(records).map(([key, value]) => {
    const rest = ` ${key}=${value}\n`
    let length = Buffer.byteLength(rest) + 1
    while (String(length).length + Buffer.byteLength(rest) !== length) length = String(length).length + Buffer.byteLength(rest)
    return `${length}${rest}`
  }).join('')
  return block({ name: 'pax_header', type, content: body })
}

export const SHA = 'a'.repeat(40)
export function archive(entries: Entry[], options: { commit?: string | null; raw?: Buffer[] } = {}): Buffer {
  const parts = [...(options.commit === null ? [] : [pax({ comment: options.commit ?? SHA }, 'g')]), ...entries.map(block), ...(options.raw ?? []), Buffer.alloc(1024)]
  return gzipSync(Buffer.concat(parts))
}
