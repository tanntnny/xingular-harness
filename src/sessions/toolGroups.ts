// Stable approval groups. A group grant applies to tools added to that group later.
const NATIVE_FILES = new Set(['read', 'write', 'edit', 'grep', 'find', 'ls'])
const NATIVE_SHELL = new Set(['bash', 'monitor', 'monitor_wait', 'monitor_stop'])

export function toolApprovalGroup(tool: string): string {
  if (NATIVE_FILES.has(tool) || tool.startsWith('file_') || tool.startsWith('files_')) return 'files'
  if (NATIVE_SHELL.has(tool) || tool.startsWith('shell_') || tool.startsWith('monitor_')) return 'shell'
  if (tool.startsWith('page_notes_') || tool.startsWith('annotate_live_')) return 'browser'
  const separator = tool.indexOf('_')
  return separator > 0 ? tool.slice(0, separator) : tool
}

export function toolGroupGrant(group: string): string {
  return `group:${group}`
}
