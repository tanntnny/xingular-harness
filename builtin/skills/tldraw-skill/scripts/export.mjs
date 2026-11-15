import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'

try {
  const entry = fileURLToPath(import.meta.resolve('@kitschpatrol/tldraw-cli'))
  const cli = join(dirname(entry), '..', 'bin', 'cli.js')
  const result = spawnSync(process.execPath, [cli, 'export', ...process.argv.slice(2)], { encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.error) throw result.error
  if (/Couldn't parse tldr file/i.test(`${result.stdout ?? ''}\n${result.stderr ?? ''}`)) {
    console.error('Export rejected: the drawing could not be parsed; do not use any output image.')
    process.exitCode = 1
  } else {
    process.exitCode = result.status ?? 1
  }
} catch (error) {
  console.error(`tldraw export is unavailable: ${error.message}`)
  process.exitCode = 1
}
