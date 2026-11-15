import { expect, test } from 'vitest'

import type { InteractiveProfile } from '../core/interactiveProfile'
import { daemonUsesHostSecrets } from './daemon'

const profile = (secretBackend: InteractiveProfile['secretBackend']): InteractiveProfile => ({
  version: 1, dataRoot: '/h/data', stateDir: '/h/state', defaultVariantScope: 'default', secretBackend
})
const hostProfile = profile({ kind: 'host', id: 'keychain' })
const fileProfile = profile({ kind: 'file', path: '/h/state/secrets.json' })

test('a host-backed profile or launch is served by its host', () => {
  expect(daemonUsesHostSecrets(undefined, hostProfile, {})).toBe(true)
  expect(daemonUsesHostSecrets({ secrets: 'host' }, fileProfile, {})).toBe(true)
})

test('a file-backed profile with no host launch keeps its own credential file', () => {
  expect(daemonUsesHostSecrets(undefined, fileProfile, {})).toBe(false)
  expect(daemonUsesHostSecrets({}, fileProfile, { accountState: null })).toBe(false)
})

test('naming another state\'s accounts takes that state\'s credential file, even for a host-backed profile', () => {
  expect(daemonUsesHostSecrets(undefined, hostProfile, { accountState: '/real/state' })).toBe(false)
  expect(daemonUsesHostSecrets({ secrets: 'host' }, hostProfile, { accountState: '/real/state' })).toBe(false)
})
