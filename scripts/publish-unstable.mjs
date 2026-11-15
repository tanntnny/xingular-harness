import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const registry = 'https://registry.npmjs.org'
const unstableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-unstable(?:\.(0|[1-9]\d*))?$/

export function isUnstableVersion(version) {
  return typeof version === 'string' && unstableVersion.test(version)
}

export function suggestNextUnstableVersion(version) {
  const match = unstableVersion.exec(version)
  if (!match) throw new Error(`Cannot suggest an unstable version from ${version}.`)
  const [, major, minor, patch, serial] = match
  return serial === undefined
    ? `${major}.${minor}.${Number(patch) + 1}-unstable`
    : `${major}.${minor}.${patch}-unstable.${Number(serial) + 1}`
}

function headingSection(markdown, heading) {
  const expression = /^## (.+)$/gm
  let current
  while ((current = expression.exec(markdown))) {
    if (current[1] !== heading) continue
    const bodyStart = expression.lastIndex
    const next = expression.exec(markdown)
    return {
      start: current.index,
      bodyStart,
      bodyEnd: next ? next.index : markdown.length,
      body: markdown.slice(bodyStart, next ? next.index : markdown.length).trim()
    }
  }
  return null
}

export function promoteUnreleased(markdown, version) {
  if (!isUnstableVersion(version)) throw new Error(`Invalid unstable version: ${version}.`)
  const unreleased = headingSection(markdown, 'Unreleased')
  if (!unreleased) throw new Error('CHANGELOG.md has no Unreleased section.')
  if (!unreleased.body) throw new Error('CHANGELOG.md Unreleased section is empty.')
  if (headingSection(markdown, version)) throw new Error(`CHANGELOG.md already has a ${version} section.`)
  const notice = '- Automated tests, CI jobs, release smoke checks and OIDC provenance were skipped for this fast local publish. No GitHub tag or release was created.'
  const changelog = `${markdown.slice(0, unreleased.start)}## Unreleased\n\n## ${version}\n\n${unreleased.body}\n\n${notice}\n\n${markdown.slice(unreleased.bodyEnd)}`
  return { changelog, notes: unreleased.body }
}

export function createReleaseNotes(version, previousVersion, notes) {
  if (!isUnstableVersion(version)) throw new Error(`Invalid unstable version: ${version}.`)
  if (!notes.trim()) throw new Error('Release notes cannot be empty.')
  return `# Xingular Harness ${version}\n\nUnstable preview building on ${previousVersion}. Install with \`npm install @xingular/harness@unstable\`.\n\n${notes.trim()}\n\nThis fast local publish skipped automated tests, CI and release smoke checks. It used local npm credentials and has no OIDC provenance or GitHub tag/release.\n`
}

export function prepareReleaseMetadata({ manifest, lockfile, changelog, version, existingReleaseNotes = false }) {
  if (!isUnstableVersion(version)) throw new Error(`Invalid unstable version: ${version}.`)
  if (manifest.name !== '@xingular/harness' || lockfile.name !== manifest.name) throw new Error('Unexpected package identity.')

  if (manifest.version === version) {
    const existingSection = headingSection(changelog, version)
    if (!existingReleaseNotes || !existingSection) throw new Error(`Version ${version} is only partially prepared; inspect the release files before continuing.`)
    return { manifest, lockfile, changelog, releaseNotes: null, alreadyPrepared: true }
  }

  if (existingReleaseNotes || headingSection(changelog, version)) throw new Error(`Release files for ${version} already exist; refusing to overwrite them.`)
  const promoted = promoteUnreleased(changelog, version)
  const nextManifest = { ...manifest, version }
  const nextLockfile = {
    ...lockfile,
    version,
    packages: {
      ...lockfile.packages,
      '': { ...lockfile.packages?.[''], version }
    }
  }
  return {
    manifest: nextManifest,
    lockfile: nextLockfile,
    changelog: promoted.changelog,
    releaseNotes: createReleaseNotes(version, manifest.version, promoted.notes),
    alreadyPrepared: false
  }
}

export async function checkVersionUnused(version, fetcher = fetch) {
  if (!isUnstableVersion(version)) throw new Error(`Invalid unstable version: ${version}.`)
  const response = await fetcher(`${registry}/@xingular%2fharness/${version}`, { signal: AbortSignal.timeout(5_000) })
  if (response.status === 404) return
  if (!response.ok) throw new Error(`Could not check npm version availability (HTTP ${response.status}).`)
  throw new Error(`@xingular/harness@${version} already exists on npm; choose another version.`)
}

export async function publishOnce(publish, tarball) {
  try {
    await publish(tarball)
    return { published: true }
  } catch (error) {
    return { published: false, error }
  }
}

export async function confirmAndPublish(answer, publish, tarball) {
  if (!/^y(es)?$/i.test(answer.trim())) return { status: 'canceled' }
  const result = await publishOnce(publish, tarball)
  return result.published
    ? { status: 'published' }
    : { status: 'unknown', error: result.error }
}

export function selectPackedPackage(packResult, packageName, version) {
  const packed = Array.isArray(packResult)
    ? packResult[0]
    : packResult && typeof packResult === 'object'
      ? packResult[packageName]
      : null
  if (!packed || typeof packed !== 'object') throw new Error(`npm pack did not return metadata for ${packageName}.`)

  const actualName = typeof packed.name === 'string' ? packed.name : 'unknown'
  const actualVersion = typeof packed.version === 'string' ? packed.version : 'unknown'
  if (actualName !== packageName || actualVersion !== version) {
    throw new Error(`Packed tarball identity mismatch: expected ${packageName}@${version}, received ${actualName}@${actualVersion}.`)
  }
  if (!Array.isArray(packed.files) || typeof packed.filename !== 'string' || typeof packed.integrity !== 'string') {
    throw new Error(`npm pack returned incomplete metadata for ${packageName}@${version}.`)
  }
  return packed
}

function writeAtomic(path, contents) {
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, contents)
  renameSync(temporary, path)
}

function promptForVersion(question, suggestion) {
  return question(`New unstable version [${suggestion}]: `)
}

async function main() {
  const manifestPath = join(root, 'package.json')
  const lockfilePath = join(root, 'package-lock.json')
  const changelogPath = join(root, 'CHANGELOG.md')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const lockfile = JSON.parse(readFileSync(lockfilePath, 'utf8'))
  if (manifest.name !== '@xingular/harness' || !isUnstableVersion(manifest.version)) throw new Error('This command only publishes an unstable @xingular/harness package.')
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('Run npm run publish:unstable from an interactive terminal.')

  try {
    execFileSync('npm', ['whoami', '--registry', registry], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'], timeout: 5_000 })
  } catch {
    throw new Error('npm authentication is unavailable. Run `npm login --registry https://registry.npmjs.org/` and retry.')
  }

  const rl = createInterface({ input: stdin, output: stdout })
  try {
    const suggested = suggestNextUnstableVersion(manifest.version)
    const entered = (await promptForVersion((message) => rl.question(message), suggested)).trim()
    const version = entered || suggested
    if (!isUnstableVersion(version)) throw new Error(`Expected X.Y.Z-unstable or X.Y.Z-unstable.N; received ${version}.`)

    const notesPath = join(root, 'docs', 'releases', `${version}.md`)
    const prepared = prepareReleaseMetadata({
      manifest,
      lockfile,
      changelog: readFileSync(changelogPath, 'utf8'),
      version,
      existingReleaseNotes: existsSync(notesPath)
    })

    await checkVersionUnused(version)
    if (!prepared.alreadyPrepared) {
      writeAtomic(manifestPath, `${JSON.stringify(prepared.manifest, null, 2)}\n`)
      writeAtomic(lockfilePath, `${JSON.stringify(prepared.lockfile, null, 2)}\n`)
      writeAtomic(changelogPath, prepared.changelog)
      writeAtomic(notesPath, prepared.releaseNotes)
    }

    console.log(`Preparing @xingular/harness@${version} from the current worktree.`)
    console.log('The package build will run; tests, CI, release smoke checks and GitHub release steps will be skipped.')
    console.log('Direct npm publishing uses local credentials and does not create OIDC provenance.')

    execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' })
    const stamp = new Date().toISOString().replaceAll(/[:.]/g, '-')
    const output = join(root, 'outputs', 'releases', `fast-${version}-${stamp}`)
    mkdirSync(output, { recursive: true })
    const packResult = JSON.parse(execFileSync('npm', [
      'pack', '--ignore-scripts', '--json', '--pack-destination', output,
      '--cache', process.env.XINGULAR_RELEASE_NPM_CACHE ?? join(root, 'outputs', 'npm-cache')
    ], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }))
    const packed = selectPackedPackage(packResult, manifest.name, version)

    const files = packed.files.map((file) => file.path)
    const required = [
      'CHANGELOG.md', `docs/releases/${version}.md`, 'LICENSE', 'NOTICE.md',
      'THIRD_PARTY_LICENSES.md', 'dist/cli.js', 'dist/terminal-opentui.js',
      'dist/terminal-pi.js', 'dist/sdk/index.js', 'dist/sdk/index.d.ts'
    ]
    for (const path of required) if (!files.includes(path)) throw new Error(`The tarball is missing ${path}.`)
    const cli = packed.files.find((file) => file.path === 'dist/cli.js')
    if (!(cli?.mode & 0o111)) throw new Error('The CLI is not executable in the tarball.')
    if (files.some((path) => /(?:^|\/)(?:src|tests|node_modules|outputs|external|\.git)(?:\/|$)|\.test\.|\.map$/.test(path))) throw new Error('Development files entered the package tarball.')

    const tarball = join(output, packed.filename)
    const sha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex')
    console.log(`Candidate: ${tarball}`)
    console.log(`SHA-256: ${sha256}`)
    console.log(`npm integrity: ${packed.integrity}`)
    const answer = await rl.question(`Publish @xingular/harness@${version} to npm tag unstable? [y/N]: `)
    const result = await confirmAndPublish(answer, (candidate) => execFileSync('npm', [
      'publish', candidate, '--ignore-scripts', '--access', 'public', '--tag', 'unstable', '--registry', registry
    ], { cwd: root, stdio: 'inherit' }), tarball)
    if (result.status === 'canceled') {
      console.log('Canceled before publishing. Release metadata and the candidate tarball were kept.')
      return
    }
    if (result.status === 'unknown') {
      console.error(`npm publish did not confirm success. The outcome may be unknown; do not retry until checking the registry.`)
      console.error(`Check with: npm view @xingular/harness@${version} version --registry ${registry}`)
      process.exitCode = 1
      return
    }
    console.log(`npm accepted @xingular/harness@${version} for the unstable dist-tag.`)
    console.log(`The registry dist-tag can take time to appear; check with: npm view @xingular/harness dist-tags.unstable --registry ${registry}`)
  } finally {
    rl.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
