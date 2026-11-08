// Capabilities that ship dormant and may be requested by an attended agent. This module only
// checks and formats their metadata; the request tool and the approval are elsewhere.
import type { Availability, PluginDescriptor } from './types'

const USE_WHEN_MAX = 160

/** Throws on metadata that would mislead a model or a person. Run once when the registry is built. */
export function validateOptional(descriptors: readonly PluginDescriptor[]): void {
  const byId = new Map(descriptors.map((descriptor) => [descriptor.id, descriptor]))
  for (const descriptor of descriptors) {
    const optional = descriptor.optional
    if (!optional) continue
    const where = `Optional plugin ${descriptor.id}`
    if (descriptor.required) throw new Error(`${where} cannot also be required: a required plugin is never off.`)
    if (!optional.useWhen.trim() || /[\r\n]/.test(optional.useWhen) || optional.useWhen.length > USE_WHEN_MAX) {
      throw new Error(`${where} needs a one-line useWhen of at most ${USE_WHEN_MAX} characters.`)
    }
    if (optional.enable.kind === 'attach' && !descriptor.switchable) throw new Error(`${where} is enabled by attachment but is not switchable.`)
    if (optional.enable.kind === 'setup' && !optional.enable.page.trim()) throw new Error(`${where} needs a setup page.`)
    for (const id of optional.requires ?? []) {
      if (id === descriptor.id) throw new Error(`${where} cannot require itself.`)
      if (!byId.has(id)) throw new Error(`${where} requires unknown plugin ${id}.`)
    }
  }
  for (const descriptor of descriptors) {
    const seen = new Set<string>()
    const walk = (id: string): void => {
      if (seen.has(id)) throw new Error(`Optional plugin ${descriptor.id} has a requirement cycle through ${id}.`)
      seen.add(id)
      for (const next of byId.get(id)?.optional?.requires ?? []) walk(next)
      seen.delete(id)
    }
    if (descriptor.optional) walk(descriptor.id)
  }
}

/** The optional descriptors, in a fixed order, so the text built from them is the same in every run. */
export function optionalDescriptors(descriptors: readonly PluginDescriptor[]): PluginDescriptor[] {
  return descriptors.filter((descriptor) => descriptor.optional).sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * One line per optional capability, for the request tool's description. It depends only on what the
 * release ships, never on what a person switched on, so it can sit in the stable prefix (INV-PRM-2).
 */
export function optionalManifest(descriptors: readonly PluginDescriptor[]): string {
  return optionalDescriptors(descriptors).map((descriptor) => `- ${descriptor.id}: ${descriptor.optional!.useWhen}`).join('\n')
}

/** Whether an optional plugin could work now, from its module; a plugin that reports nothing is ready. */
export function availabilityOf(
  modules: readonly { descriptor: PluginDescriptor; availability?: (context: { root: string; stateDir: string }) => Availability }[],
  id: string,
  context: { root: string; stateDir: string }
): Availability {
  try {
    return modules.find((module) => module.descriptor.id === id)?.availability?.(context) ?? { state: 'ready' }
  } catch (error) {
    // A check that throws must not take the plugin list down with it.
    return { state: 'unavailable', reason: error instanceof Error ? error.message : 'The readiness check failed.' }
  }
}
