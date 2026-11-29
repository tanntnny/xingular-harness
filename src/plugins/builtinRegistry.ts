import type { Harness } from '../harness'
import type { Handler } from '../server/rpc'
import type { WorldOptions, WorldPart } from '../world/world'
import type { BrowserEngine } from '../browser/index'
import type { HeadlessEngine } from '../web/headless'
import type { CallerContext } from '../core/caller'
import type { DispatchEnv } from '../tools/dispatch'
import type { ToolSpec } from '../tools/types'
import type { CapabilityRequestPort } from '../tools/requestCapability'
import type { Subagents } from '../sessions/subagentService'
import type { MonitorHost, Monitors } from '../monitor/monitors'
import type { ActiveRun } from '../sessions/registry'
import type { ArtifactStore } from '../artifacts/store'
import type { Availability, PluginDescriptor } from './types'
import { validateOptional } from './optional'

export interface BuiltinPluginCommand {
  pluginId: string
  prefix: string
  name: string
  description: string
  legacyBare: boolean
  /** Reached only as the namespace root (`/annotate:`); it has no `/<prefix>:<name>` route and is not listed by name. */
  rootOnly?: boolean
}

export interface BuiltinWorldContext {
  options: WorldOptions
  setting(pluginId: string, key: string): number
  browserEngine: BrowserEngine | null
  headlessEngine?: HeadlessEngine | null
}

export interface BuiltinToolContext {
  env: DispatchEnv
  caller: CallerContext
  variantDir: string | null
  builtinContributions?: readonly string[]
  /** `SKILL.md` paths this run's plugins loaded, for `skill_load`. */
  skillPaths?: readonly string[]
  run: ActiveRun
  runId: string
  /** The run's working folder. */
  cwd?: string
  /** A tool wrote a file in the working folder (a design file); a plan turn reports planning files. */
  onFileWritten?: (path: string, existed: boolean) => void | Promise<void>
  allowedTools: readonly string[]
  harnessTools: boolean
  subagents: Subagents
  /** Background commands, and this run's side of them (ADR-0097). */
  monitors?: Monitors
  monitorHost?: MonitorHost
  sessionName: ToolSpec
  /** The shared artifact store; absent in a session built without one. */
  artifacts?: ArtifactStore
  /** Whether the run is in Plan Mode: a design file target must then be inside the planning folder. */
  planMode?: boolean
  connectionTools?: () => ToolSpec[]
  /** Present only in an attended top-level run that may ask for a capability that is off. */
  capabilityRequests?: CapabilityRequestPort | null
}

export interface BuiltinPluginModule {
  descriptor: PluginDescriptor
  /** Stable terminal command namespace; defaults to the plugin id. */
  commandPrefix?: string
  /** Command invoked by the namespace root, such as `/annotate:`. Mark it `rootOnly` to give it no named route. */
  defaultCommand?: string
  /** Stable order for model tools, independent of descriptor display order. */
  toolOrder?: number
  tools?: (context: BuiltinToolContext) => ToolSpec[]
  commands?: readonly Omit<BuiltinPluginCommand, 'pluginId' | 'prefix' | 'legacyBare'>[]
  createWorldPart?: (context: BuiltinWorldContext) => WorldPart | null
  serverMethods?: (harness: Harness) => Record<string, Handler>
  /** Whether an optional plugin could work now. Cheap and side-effect free: it spawns nothing and asks nothing. */
  availability?: (context: BuiltinAvailabilityContext) => Availability
}

export interface BuiltinAvailabilityContext {
  root: string
  stateDir: string
}

export interface BuiltinPluginRegistry {
  readonly modules: readonly BuiltinPluginModule[]
  descriptors(): PluginDescriptor[]
  commands(): BuiltinPluginCommand[]
  command(prefix: string, name: string): BuiltinPluginCommand | undefined
  commandsNamed(name: string): BuiltinPluginCommand[]
  defaultCommand(prefix: string): BuiltinPluginCommand | undefined
  tools(context: BuiltinToolContext): ToolSpec[]
  worldParts(context: BuiltinWorldContext): WorldPart[]
  serverMethods(harness: Harness): Record<string, Handler>
}

/** One checked registry for the Harness-owned plugin modules and their surface contributions. */
export function createBuiltinPluginRegistry(modules: readonly BuiltinPluginModule[]): BuiltinPluginRegistry {
  const pluginIds = new Set<string>()
  const prefixOwners = new Map<string, string>()
  const routeKeys = new Set<string>()
  for (const module of modules) {
    const id = module.descriptor.id
    if (pluginIds.has(id)) throw new Error(`Duplicate built-in plugin id: ${id}`)
    pluginIds.add(id)
    const prefix = module.commandPrefix ?? id
    if (!/^[a-z][a-z0-9-]*$/.test(prefix) || prefix === 'plugin' || prefix === 'skill') throw new Error(`Invalid built-in plugin command prefix: ${prefix}`)
    if ((module.commands?.length || module.defaultCommand) && prefixOwners.has(prefix)) {
      throw new Error(`Duplicate built-in plugin command prefix: ${prefix}`)
    }
    if (module.commands?.length || module.defaultCommand) prefixOwners.set(prefix, id)
    for (const command of module.commands ?? []) {
      if (!/^[a-z][a-z0-9-]*$/.test(command.name)) throw new Error(`Invalid built-in plugin command: ${command.name}`)
      const key = `${prefix}:${command.name}`
      if (routeKeys.has(key)) throw new Error(`Duplicate built-in plugin command: ${key}`)
      routeKeys.add(key)
    }
    if (module.defaultCommand && !module.commands?.some(command => command.name === module.defaultCommand)) {
      throw new Error(`Unknown default command for built-in plugin ${id}: ${module.defaultCommand}`)
    }
    for (const command of module.commands ?? []) {
      if (command.rootOnly && command.name !== module.defaultCommand) throw new Error(`Root-only command ${prefix}:${command.name} must be the default command of built-in plugin ${id}.`)
    }
  }

  validateOptional(modules.map(module => module.descriptor))
  for (const module of modules) {
    if (module.availability && !module.descriptor.optional) throw new Error(`Built-in plugin ${module.descriptor.id} reports availability but is not optional.`)
  }

  const commands = modules.flatMap(module => (module.commands ?? []).map(command => ({
    pluginId: module.descriptor.id,
    prefix: module.commandPrefix ?? module.descriptor.id,
    ...command,
    legacyBare: !!module.descriptor.required
  })))
  const allRoutes = new Map(commands.map(command => [`${command.prefix}:${command.name}`, command]))
  const routed = commands.filter(command => !command.rootOnly)
  const byRoute = new Map(routed.map(command => [`${command.prefix}:${command.name}`, command]))
  const byName = new Map<string, BuiltinPluginCommand[]>()
  for (const command of routed) byName.set(command.name, [...(byName.get(command.name) ?? []), command])
  const defaults = new Map(modules.flatMap(module => module.defaultCommand
    ? [[module.commandPrefix ?? module.descriptor.id, allRoutes.get(`${module.commandPrefix ?? module.descriptor.id}:${module.defaultCommand}`)!] as const]
    : []))
  const toolModules = modules.map((module, index) => ({ module, index })).filter(({ module }) => module.tools)
    .sort((left, right) => (left.module.toolOrder ?? left.index) - (right.module.toolOrder ?? right.index))

  return {
    modules,
    descriptors: () => modules.map(module => module.descriptor),
    commands: () => [...commands],
    command: (prefix, name) => byRoute.get(`${prefix}:${name}`),
    commandsNamed: name => [...(byName.get(name) ?? [])],
    defaultCommand: prefix => defaults.get(prefix),
    tools: context => toolModules.flatMap(({ module }) => module.tools!(context)),
    worldParts: context => modules.flatMap(module => {
      const part = module.createWorldPart?.(context)
      return part ? [part] : []
    }),
    serverMethods: harness => {
      const methods: Record<string, Handler> = {}
      for (const module of modules) {
        const contributed = module.serverMethods?.(harness) ?? {}
        for (const [name, handler] of Object.entries(contributed)) {
          if (name in methods) throw new Error(`Duplicate built-in server method: ${name}`)
          methods[name] = handler
        }
      }
      return methods
    }
  }
}
