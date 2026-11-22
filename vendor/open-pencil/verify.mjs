// Checks a packed engine before it replaces the checked-in one: the files a host runs and the
// licences it must carry.
import { execFileSync } from 'node:child_process'

const tarball = process.argv[2]
if (!tarball) throw new Error('Usage: node verify.mjs <package.tgz>')
const files = new Set(execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' }).split('\n').filter(Boolean))
const required = [
  'package/package.json',
  'package/worker.mjs',
  'package/taffy.wasm',
  'package/harfbuzz.wasm',
  'package/canvaskit/canvaskit.wasm',
  'package/canvaskit/LICENSE',
  'package/html-engine/html-engine.wasm',
  'package/core/package.json',
  'package/core/assets/InterVariable.ttf',
  'package/core/assets/Inter-OFL.txt',
  'package/LICENSE',
  'package/LICENSES/harfbuzzjs.txt',
  'package/README.md'
]
const missing = required.filter((file) => !files.has(file))
if (missing.length) throw new Error(`The package is missing: ${missing.join(', ')}`)
const manifest = JSON.parse(execFileSync('tar', ['-xzOf', tarball, 'package/package.json'], { encoding: 'utf8' }))
if (manifest.name !== '@xingular/open-pencil-headless') throw new Error(`Unexpected package ${manifest.name}`)
console.log(`${manifest.name}@${manifest.version}: ${files.size} files`)
