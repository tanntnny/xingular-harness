// A preset inspection as plain text, for the terminal's scrollable page. The App draws the same
// data its own way; nothing here is needed to read it.
import type { PresetInspection, SectionOwner } from './inspect'

const OWNER_LABEL: Record<SectionOwner, string> = {
  base: 'Shared base',
  preset: 'Preset role',
  variant: 'Your instructions (c1–c8)',
  application: 'App add-ons',
  plugin: 'Plugins'
}

export function formatInspection(result: PresetInspection, view: 'breakdown' | 'prompt' = 'breakdown'): string {
  if (view === 'prompt') return result.prompt.text
  const { preset, variant } = result
  const lines: string[] = [
    `${preset.label} preset — ${preset.description}`,
    `Variant ${variant.scope} @ ${variant.fingerprint.slice(0, 8)} (${variant.source}${variant.note ? `: ${variant.note}` : ''}), ${variant.versions} version${variant.versions === 1 ? '' : 's'}${variant.tags.length ? `, tags ${variant.tags.join(', ')}` : ''}`,
    `System prompt: ${result.prompt.chars.toLocaleString()} characters, about ${result.prompt.tokens.toLocaleString()} tokens`,
    '',
    'Who wrote it',
    ...(Object.keys(OWNER_LABEL) as SectionOwner[]).map((owner) => `  ${OWNER_LABEL[owner].padEnd(28)} ${String(result.totals[owner].tokens).padStart(6)} tokens`),
    '',
    'Sections, in prompt order'
  ]
  for (const section of result.sections) {
    const where = section.delivery === 'context' ? 'sent with each request' : 'system prompt'
    const edit = section.edit ? ` · edit ${section.edit.component} (${section.edit.path})` : ''
    lines.push('', `## ${section.title} — ${OWNER_LABEL[section.owner]}${section.pluginId ? ` (${section.pluginId})` : ''} · ${section.tokens} tokens · ${where}${section.cut ? ' · cut to fit' : ''}${edit}`, section.body)
  }
  lines.push('', 'Tools')
  const byGroup = new Map<string, string[]>()
  for (const tool of result.tools) byGroup.set(tool.group, [...(byGroup.get(tool.group) ?? []), tool.pluginId ? `${tool.name} (${tool.pluginId})` : tool.name])
  for (const [group, names] of byGroup) lines.push(`  ${group}: ${names.join(', ')}`)
  lines.push('', `Plugins reaching this preset: ${result.plugins.reaching.join(', ') || 'none'}`, `Plugins off for it: ${result.plugins.others.join(', ') || 'none'}`, '', 'Type /preset inspect <preset> prompt for the exact system prompt.')
  return lines.join('\n')
}
