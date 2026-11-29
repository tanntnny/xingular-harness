// Generative visuals: the model calls `render_widget` with a self-contained HTML/SVG/JS fragment
// (a diagram, a custom chart, a simulation, a small interactive tool). It is saved as a Web
// artifact; a host that can run it shows it in an isolated frame with no network, and the terminal
// shows its title, description and artifact id as the text fallback.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ActiveRun } from '../sessions/registry'
import type { ToolSpec } from './types'

export const RENDER_WIDGET = 'render_widget'

/** The largest widget source accepted, in characters. */
export const MAX_WIDGET_HTML = 256 * 1024

/** The libraries a host serves to widgets at `/_lib/<file>`; widgets have no network otherwise. */
export const WIDGET_LIBRARIES: Readonly<Record<string, string>> = {
  'chart.js': '/_lib/chart.umd.js',
  d3: '/_lib/d3.min.js'
}

export const widgetSpecSchema = z.object({
  title: z.string().trim().min(1).max(160),
  html: z.string().min(1).max(MAX_WIDGET_HTML),
  description: z.string().trim().max(400).optional(),
  height: z.number().int().min(80).max(900).optional()
})

export type WidgetSpec = z.infer<typeof widgetSpecSchema>

const escapeHtml = (text: string): string => text.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!)

/** A full document for the widget: its own when it wrote one, otherwise its fragment in a plain page. */
export function widgetDocument(spec: WidgetSpec): string {
  if (/<html[\s>]/i.test(spec.html)) return spec.html
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(spec.title)}</title>`,
    '<style>',
    '  :root { color-scheme: light dark; }',
    '  html, body { margin: 0; background: var(--xa-bg, transparent); color: var(--xa-fg, CanvasText); font: 14px/1.5 var(--xa-font, system-ui, sans-serif); }',
    '  body { padding: 12px; }',
    '</style>',
    '</head>',
    '<body>',
    spec.html,
    '</body>',
    '</html>',
    ''
  ].join('\n')
}

/** What the terminal, and the model, read in place of the visual. */
export function widgetFallback(spec: WidgetSpec, artifactId: string | null): string {
  const lines = [`▣ Visual: ${spec.title}${spec.description ? ` — ${spec.description}` : ''}`]
  if (artifactId) lines.push(`  Saved as Web artifact ${artifactId}; open it in the App, or export it as HTML.`)
  return lines.join('\n')
}

export function renderWidgetTool(
  run?: Pick<ActiveRun, 'emit'> | null,
  onSave?: (spec: WidgetSpec, document: string) => Promise<{ id: string; revision: string } | null | undefined> | { id: string; revision: string } | null | undefined
): ToolSpec {
  return {
    name: RENDER_WIDGET,
    label: 'Render interactive visual',
    description:
      'Show a custom interactive visual inline in the reply: a diagram, a custom chart, an animation, a simulation, a calculator ' +
      'or another small tool, written as self-contained HTML with inline <style> and <script>. It runs in an isolated frame with ' +
      `no network; the only libraries are Chart.js (<script src="${WIDGET_LIBRARIES['chart.js']}">) and D3 (<script src="${WIDGET_LIBRARIES.d3}">). ` +
      'Use the CSS variables --xa-bg, --xa-fg, --xa-muted, --xa-border, --xa-accent and --xa-font so it fits light and dark themes. ' +
      'Call xagent.ask("…") from a button to send the person\'s follow-up as their next message. ' +
      'Pass a title, the html (a body fragment, or a full document), a one-line description of what it shows, and optionally a height in pixels. ' +
      'Prefer render_ui for plain metrics, tables and standard charts.',
    readOnly: true,
    planModeSafe: () => true,
    parameters: (Type) =>
      Type.Object({
        title: Type.String({ description: 'Short title shown above the visual and in Artifacts' }),
        html: Type.String({ description: 'Self-contained HTML: a body fragment or a full document, with inline CSS and JavaScript' }),
        description: Type.Optional(Type.String({ description: 'One line saying what the visual shows; the text fallback' })),
        height: Type.Optional(Type.Number({ description: 'Starting height in pixels (80–900); the frame then follows the content' }))
      }),
    execute: async (input) => {
      const parsed = widgetSpecSchema.safeParse({ ...input, height: typeof input.height === 'number' ? Math.round(input.height) : input.height })
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        return `Invalid visual (${issue?.path.join('.') || 'root'}): ${issue?.message ?? 'validation failed'}.`
      }
      const spec = parsed.data
      const document = widgetDocument(spec)
      const record = onSave ? await onSave(spec, document) : null
      const artifactId = record?.id ?? `widget-${randomUUID()}`
      run?.emit('artifact.added', {
        artifactId,
        name: spec.title,
        kind: 'widget',
        preset: 'chat',
        ...(record ? { type: 'web', revision: record.revision, artifact: record } : {}),
        widget: { title: spec.title, ...(spec.description ? { description: spec.description } : {}), ...(spec.height ? { height: spec.height } : {}) }
      })
      return {
        text: `Rendered visual "${spec.title}".\n\n${widgetFallback(spec, record ? artifactId : null)}`,
        details: { artifactId, widget: { title: spec.title, description: spec.description ?? null, height: spec.height ?? null } }
      }
    }
  }
}
