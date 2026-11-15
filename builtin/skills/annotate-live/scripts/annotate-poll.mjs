#!/usr/bin/env node
// One-shot Annotate live poll. Reads the session journal (the Harness is its only writer), prints the
// first agent event nobody has acknowledged as one JSON line, and exits. The agent runs it as a
// monitor, handles the event, answers through its tools, and starts it again.
//
//   node annotate-poll.mjs <journal.jsonl> [--timeout=SECONDS] [--interval=MS]
//
// Exit 0: a JSON line was printed: an event, {"type":"timeout"} or {"type":"exit"}.
// Exit 2: the journal is missing or unreadable ({"type":"error"}).
// It never writes, takes no credentials, and an event stays in the journal until the agent acknowledges
// it, so a restart or a lost reply repeats the same event rather than losing it.
import { existsSync, readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const path = args.find(arg => !arg.startsWith('--'))
const option = (name, fallback) => {
  const found = args.find(arg => arg.startsWith(`--${name}=`))
  const value = found ? Number(found.slice(name.length + 3)) : fallback
  return Number.isFinite(value) && value > 0 ? value : fallback
}
const timeoutMs = option('timeout', 540) * 1000
const intervalMs = Math.max(50, option('interval', 250))

const print = (value, code = 0) => {
  process.stdout.write(`${JSON.stringify(value)}\n`, () => process.exit(code))
}

if (!path) print({ type: 'error', error: 'usage: annotate-poll.mjs <journal.jsonl> [--timeout=SECONDS]' }, 2)

/** The same projection the Harness uses, reduced to what the helper needs. */
function pending(text) {
  const events = []
  const acked = new Set()
  let ended = false
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let record
    try { record = JSON.parse(line) } catch { continue }
    if (!record || typeof record.type !== 'string') continue
    if (record.type === 'agent.event') events.push(record)
    else if (record.type === 'agent.ack') acked.add(record.eventId)
    else if (record.type === 'session.started') ended = false
    else if (record.type === 'session.ended') ended = true
  }
  return { next: events.find(record => !acked.has(record.eventId)) ?? null, ended }
}

const started = Date.now()
const poll = () => {
  if (!existsSync(path)) {
    if (Date.now() - started > 5000) return print({ type: 'error', error: 'journal_missing', path }, 2)
    return setTimeout(poll, intervalMs)
  }
  let text
  try { text = readFileSync(path, 'utf8') } catch (error) { return print({ type: 'error', error: 'journal_unreadable', message: String(error?.message ?? error) }, 2) }
  const { next, ended } = pending(text)
  if (next) return print({ ...next.event, eventId: next.eventId })
  if (ended) return print({ type: 'exit', reason: 'ended' })
  if (Date.now() - started >= timeoutMs) return print({ type: 'timeout' })
  setTimeout(poll, intervalMs)
}
poll()
