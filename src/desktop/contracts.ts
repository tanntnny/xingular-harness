// The desktop tools as data: names, descriptions and input schemas. Importing this starts nothing.
// Refs look like `@<snapshot id>:e<n>` and belong to one snapshot; a stale one is refused by the program.
const app = { type: 'string', minLength: 1, maxLength: 200, description: 'The app: its bundle id (best) or its exact name, as desktop_apps lists it.' }
const ref = { type: 'string', pattern: '^@[A-Za-z0-9]+:e[0-9]+$', maxLength: 64, description: 'A ref from the latest snapshot or find, like @s1abc:e5.' }
const none = { type: 'object', properties: {}, additionalProperties: false } as const

export interface DesktopToolDefinition {
  name: string
  label: string
  description: string
  inputSchema: Record<string, unknown>
}

export const DESKTOP_TOOLS: readonly DesktopToolDefinition[] = [
  {
    name: 'desktop_apps', label: 'List running apps',
    description: 'List the apps running on this computer, with their bundle ids. Use a bundle id to name an app in the other desktop tools.',
    inputSchema: none
  },
  {
    name: 'desktop_windows', label: 'List an app\'s windows',
    description: 'List an app\'s windows with their ids. Use an id as windowId when an app has several windows and a read or find says the target is ambiguous.',
    inputSchema: { type: 'object', properties: { app }, required: ['app'], additionalProperties: false }
  },
  {
    name: 'desktop_snapshot', label: 'Read an app window',
    description: 'Read an app\'s window as an accessibility tree: each actionable element gets a ref. Look, act on a ref, then snapshot again to check. Start with mode "skeleton" for a dense app, then read one region with root.',
    inputSchema: { type: 'object', properties: {
      app,
      mode: { type: 'string', enum: ['interactive', 'full', 'skeleton'], description: 'interactive (default): only elements you can act on. skeleton: a shallow map. full: everything.' },
      root: { ...ref, description: 'Read only inside this ref of an earlier snapshot.' },
      windowId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$', description: 'One window, when the app has several.' },
      maxDepth: { type: 'integer', minimum: 1, maximum: 12 }
    }, required: ['app'], additionalProperties: false }
  },
  {
    name: 'desktop_find', label: 'Find elements',
    description: 'Search an app\'s window for elements by role, name or text. Give at least one of role, name or text.',
    inputSchema: { type: 'object', properties: {
      app,
      role: { type: 'string', maxLength: 60 }, name: { type: 'string', maxLength: 200 }, text: { type: 'string', maxLength: 200 },
      exact: { type: 'boolean', description: 'Require an exact (case-insensitive) match.' },
      limit: { type: 'integer', minimum: 1, maximum: 50 }
    }, required: ['app'], additionalProperties: false }
  },
  {
    name: 'desktop_screenshot', label: 'Screenshot an app window',
    description: 'A picture of one app window, for what the accessibility tree does not show. Needs Screen Recording permission.',
    inputSchema: { type: 'object', properties: { app, windowId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' } }, required: ['app'], additionalProperties: false }
  },
  {
    name: 'desktop_wait', label: 'Wait for the app',
    description: 'Wait instead of sleeping: for an element, text in the window, or a window title. Give exactly one of element, text, window, or ms.',
    inputSchema: { type: 'object', properties: {
      app,
      element: { ...ref, description: 'Wait until this ref can be acted on.' },
      text: { type: 'string', maxLength: 200 }, window: { type: 'string', maxLength: 200 },
      ms: { type: 'integer', minimum: 1, maximum: 10000 },
      timeoutMs: { type: 'integer', minimum: 100, maximum: 30000 }
    }, required: ['app'], additionalProperties: false }
  },
  {
    name: 'desktop_click', label: 'Click an element',
    description: 'Press an element by its ref, through the accessibility action (the pointer does not move). Sending, buying, deleting and account changes ask the person first.',
    inputSchema: { type: 'object', properties: { ref }, required: ['ref'], additionalProperties: false }
  },
  {
    name: 'desktop_type', label: 'Type into an element',
    description: 'Insert text into a text element by its ref. Never use it for a password, code or card number: the person types those.',
    inputSchema: { type: 'object', properties: { ref, text: { type: 'string', minLength: 1, maxLength: 10000 } }, required: ['ref', 'text'], additionalProperties: false }
  },
  {
    name: 'desktop_set_value', label: 'Set an element\'s value',
    description: 'Replace an element\'s value outright (a field, a slider). Never use it for a password, code or card number.',
    inputSchema: { type: 'object', properties: { ref, value: { type: 'string', maxLength: 10000 } }, required: ['ref', 'value'], additionalProperties: false }
  },
  {
    name: 'desktop_select', label: 'Choose an option',
    description: 'Choose an option in a list or dropdown by its ref.',
    inputSchema: { type: 'object', properties: { ref, option: { type: 'string', minLength: 1, maxLength: 200 } }, required: ['ref', 'option'], additionalProperties: false }
  },
  {
    name: 'desktop_toggle', label: 'Toggle a checkbox',
    description: 'Flip a checkbox or switch by its ref. Snapshot again to see which way it went.',
    inputSchema: { type: 'object', properties: { ref }, required: ['ref'], additionalProperties: false }
  },
  {
    name: 'desktop_scroll', label: 'Scroll an element',
    description: 'Scroll an element by its ref.',
    inputSchema: { type: 'object', properties: { ref, direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, amount: { type: 'integer', minimum: 1, maximum: 20 } }, required: ['ref', 'direction'], additionalProperties: false }
  },
  {
    name: 'desktop_press', label: 'Press keys',
    description: 'Send a key combination to an app, like escape, tab or cmd+c. Return, which usually submits, asks the person first. Quit and close shortcuts are refused.',
    inputSchema: { type: 'object', properties: { app, keys: { type: 'string', pattern: '^[A-Za-z0-9]+(\\+[A-Za-z0-9]+){0,3}$', maxLength: 40 } }, required: ['app', 'keys'], additionalProperties: false }
  }
]

export const DESKTOP_TOOL_NAMES: readonly string[] = DESKTOP_TOOLS.map((tool) => tool.name)
