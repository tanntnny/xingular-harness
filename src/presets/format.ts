// A preset inspection as plain text, for the terminal's scrollable page. The App draws the same
// data its own way; nothing here is needed to read it.
import type { InspectSection, PresetInspection, SectionOwner } from './inspect'

const OWNER_LABEL: Record<SectionOwner, string> = {
  base: 'Foundation',
  preset: 'Foundation role',
  variant: 'Variation (c1–c8)',
  application: 'App add-ons',
  plugin: 'Plugins'
}

const STATE_LABEL: Record<string, string> = { inherited: 'inherited', pinned: 'pinned', removed: 'removed', injected: 'added', baseChanged: 'base changed' }

type WithState = InspectSection & { state?: string | null }

/** The rows with their Variation state, when the inspection came from `agents.inspect`. */
function rowsOf(result: PresetInspection): WithState[] {
  const groups = (result as PresetInspection & { groups?: { system: WithState[]; context: WithState[] } }).groups
  return groups ? [...groups.system, ...groups.context] : result.sections
}

/** One section's exact text with who owns it and, for a Variation part, its state (inspect-05). */
export function formatSection(result: PresetInspection, query: string): { title: string; text: string } | null {
  const wanted = query.trim().toLowerCase()
  const rows = rowsOf(result)
  const section = rows.find((row) => row.id.toLowerCase() === wanted || row.title.toLowerCase() === wanted) ?? rows.find((row) => row.title.toLowerCase().startsWith(wanted) || row.id.toLowerCase().startsWith(wanted))
  if (!section) return null
  const state = section.state ? ` · ${STATE_LABEL[section.state] ?? section.state}` : ''
  const edit = section.edit ? ` · ${section.edit.component} (${section.edit.path})` : ''
  return { title: section.title, text: `${OWNER_LABEL[section.owner]}${edit}${state} · ${section.tokens} tokens · ${section.delivery === 'context' ? 'sent with each request' : 'system prompt'}\n\n${section.body}` }
}

export function formatInspection(result: PresetInspection, view: 'breakdown' | 'prompt' = 'breakdown'): string {
  if (view === 'prompt') return result.prompt.text
  const { preset, variant } = result
  const lines: string[] = [
    `${preset.label} — ${preset.description}`,
    `Variant ${variant.scope} @ ${variant.fingerprint.slice(0, 8)} (${variant.source}${variant.note ? `: ${variant.note}` : ''}), ${variant.versions} version${variant.versions === 1 ? '' : 's'}${variant.tags.length ? `, tags ${variant.tags.join(', ')}` : ''}`,
    `System prompt: ${result.prompt.chars.toLocaleString()} characters, about ${result.prompt.tokens.toLocaleString()} tokens`,
    '',
    'Who wrote it',
    ...(Object.keys(OWNER_LABEL) as SectionOwner[]).map((owner) => `  ${OWNER_LABEL[owner].padEnd(28)} ${String(result.totals[owner].tokens).padStart(6)} tokens`),
    '',
    'Sections, in prompt order'
  ]
  const stateOf = new Map(rowsOf(result).map((row) => [row.id, row.state ?? null]))
  for (const section of result.sections) {
    const where = section.delivery === 'context' ? 'sent with each request' : 'system prompt'
    const edit = section.edit ? ` · edit ${section.edit.component} (${section.edit.path})` : ''
    const state = stateOf.get(section.id) ? ` · ${STATE_LABEL[stateOf.get(section.id)!] ?? stateOf.get(section.id)}` : ''
    lines.push('', `## ${section.title} — ${OWNER_LABEL[section.owner]}${section.pluginId ? ` (${section.pluginId})` : ''} · ${section.tokens} tokens · ${where}${section.cut ? ' · cut to fit' : ''}${edit}${state}`, section.body)
  }
  lines.push('', 'Tools')
  const byGroup = new Map<string, string[]>()
  for (const tool of result.tools) byGroup.set(tool.group, [...(byGroup.get(tool.group) ?? []), tool.pluginId ? `${tool.name} (${tool.pluginId})` : tool.name])
  for (const [group, names] of byGroup) lines.push(`  ${group}: ${names.join(', ')}`)
  lines.push('', `Plugins reaching this agent: ${result.plugins.reaching.join(', ') || 'none'}`, `Plugins off for it: ${result.plugins.others.join(', ') || 'none'}`, '', 'Type /space inspect <space> prompt for the exact system prompt, or /space inspect <space> <section> for one section.')
  return lines.join('\n')
}
