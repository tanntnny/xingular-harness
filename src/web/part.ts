import type { SecretStore } from '../accounts/secrets'
import type { WorldPart } from '../world/world'
import type { ToolSession, ToolSpec } from '../tools/types'
import { browseTool } from './browseTool'
import type { HeadlessEngine } from './headless'
import type { WebRequest } from './safeRequest'
import { KEYLESS_SEARCH, WEB_PLUGIN, webTools } from './tools'

export function webPart(options: { secrets: SecretStore; request?: WebRequest; keyless: () => boolean; headless?: HeadlessEngine | null }): WorldPart {
  const provider = webTools({ secrets: options.secrets, request: options.request, keyless: options.keyless, renderer: options.headless ?? undefined })
  return {
    plugin: WEB_PLUGIN,
    tools: (context) => {
      const base = provider({} as ToolSession) as ToolSpec[]
      return options.headless ? [...base, browseTool(options.headless, context.sessionKey)] : base
    }
  }
}

export { KEYLESS_SEARCH }
