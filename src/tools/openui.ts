// OpenUI generative UI (`AOS-0001`): the model calls `render_ui` with a declarative JSON
// specification of interactive cards, metric grids, charts, tables, tabs, timelines, callouts,
// forms, and follow-up action buttons. The App renders interactive components inline in chat and
// in the Artifacts gallery; the terminal renders a clean ASCII representation (INV-PAR-4).
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ActiveRun } from '../sessions/registry'
import type { ToolSpec } from './types'

export const RENDER_UI = 'render_ui'

export const openUiMetricItemSchema = z.object({
  label: z.string().min(1).max(120),
  value: z.string().min(1).max(120),
  delta: z.string().max(80).optional(),
  tone: z.enum(['default', 'positive', 'negative', 'warning']).optional()
})

export const openUiChartPointSchema = z.object({
  label: z.string().min(1).max(120),
  value: z.number().finite(),
  secondaryValue: z.number().finite().optional(),
  color: z.string().max(40).optional()
})

export const openUiFormFieldSchema = z.object({
  name: z.string().min(1).max(80),
  label: z.string().min(1).max(160),
  fieldType: z.enum(['text', 'select', 'number', 'boolean']).default('text'),
  options: z.array(z.string().min(1).max(120)).max(24).optional(),
  defaultValue: z.string().max(240).optional()
})

export const openUiActionItemSchema = z.object({
  label: z.string().min(1).max(120),
  prompt: z.string().min(1).max(1_000),
  variant: z.enum(['primary', 'secondary', 'outline']).optional()
})

export const openUiBlockSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('metrics'),
    items: z.array(openUiMetricItemSchema).min(1).max(12)
  }),
  z.object({
    kind: z.literal('chart'),
    chartType: z.enum(['bar', 'line', 'pie']).default('bar'),
    title: z.string().max(160).optional(),
    unit: z.string().max(32).optional(),
    series: z.array(openUiChartPointSchema).min(1).max(24)
  }),
  z.object({
    kind: z.literal('table'),
    title: z.string().max(160).optional(),
    columns: z.array(z.string().min(1).max(120)).min(1).max(16),
    rows: z.array(z.array(z.string().max(500)).max(16)).max(100)
  }),
  z.object({
    kind: z.literal('tabs'),
    tabs: z.array(z.object({
      id: z.string().min(1).max(64),
      label: z.string().min(1).max(80),
      content: z.string().max(2_000),
      metrics: z.array(openUiMetricItemSchema).max(8).optional()
    })).min(1).max(8)
  }),
  z.object({
    kind: z.literal('callout'),
    tone: z.enum(['info', 'warning', 'success', 'danger']).default('info'),
    title: z.string().max(160).optional(),
    body: z.string().min(1).max(2_000)
  }),
  z.object({
    kind: z.literal('timeline'),
    title: z.string().max(160).optional(),
    items: z.array(z.object({
      title: z.string().min(1).max(160),
      time: z.string().max(80).optional(),
      detail: z.string().max(600).optional(),
      status: z.enum(['done', 'active', 'upcoming']).default('done')
    })).min(1).max(20)
  }),
  z.object({
    kind: z.literal('form'),
    title: z.string().max(160).optional(),
    submitLabel: z.string().max(80).default('Apply & Continue'),
    promptTemplate: z.string().max(1_000).optional(),
    fields: z.array(openUiFormFieldSchema).min(1).max(12)
  }),
  z.object({
    kind: z.literal('actions'),
    items: z.array(openUiActionItemSchema).min(1).max(8)
  })
])

export const openUiSpecSchema = z.object({
  version: z.literal(1).default(1),
  title: z.string().min(1).max(200),
  subtitle: z.string().max(300).optional(),
  blocks: z.array(openUiBlockSchema).min(1).max(16)
})

export type OpenUiSpec = z.infer<typeof openUiSpecSchema>
export type OpenUiBlock = z.infer<typeof openUiBlockSchema>

/** Renders an OpenUI specification as a structured ASCII block for terminal parity (INV-PAR-4). */
export function renderOpenUiAscii(spec: OpenUiSpec, width = 76): string {
  const inner = Math.max(36, width - 4)
  const rule = '─'.repeat(inner)
  const lines: string[] = [
    `╭─ ${spec.title} ${'─'.repeat(Math.max(1, inner - spec.title.length - 3))}╮`
  ]
  if (spec.subtitle) {
    lines.push(`│ ${spec.subtitle.slice(0, inner)}`)
    lines.push(`├${rule}┤`)
  }
  for (const block of spec.blocks) {
    switch (block.kind) {
      case 'metrics': {
        for (const item of block.items) {
          const delta = item.delta ? ` (${item.delta})` : ''
          lines.push(`│ • ${item.label}: ${item.value}${delta}`)
        }
        break
      }
      case 'chart': {
        if (block.title) lines.push(`│ [${block.chartType.toUpperCase()}] ${block.title}`)
        const maxVal = Math.max(1, ...block.series.map((point) => Math.abs(point.value)))
        const barMax = Math.max(10, Math.min(28, inner - 28))
        for (const point of block.series) {
          const filled = Math.max(1, Math.round((Math.abs(point.value) / maxVal) * barMax))
          const bar = '█'.repeat(filled)
          const unit = block.unit ? ` ${block.unit}` : ''
          lines.push(`│   ${point.label.padEnd(16).slice(0, 16)} │ ${bar} ${point.value}${unit}`)
        }
        break
      }
      case 'table': {
        if (block.title) lines.push(`│ ${block.title}`)
        lines.push(`│   ${block.columns.join(' │ ')}`)
        for (const row of block.rows.slice(0, 12)) {
          lines.push(`│   ${row.join(' │ ')}`)
        }
        break
      }
      case 'tabs': {
        for (const tab of block.tabs) {
          lines.push(`│ [${tab.label}] ${tab.content}`)
        }
        break
      }
      case 'callout': {
        const heading = block.title ? `${block.title}: ` : ''
        lines.push(`│ ! [${block.tone.toUpperCase()}] ${heading}${block.body}`)
        break
      }
      case 'timeline': {
        if (block.title) lines.push(`│ ${block.title}`)
        for (const item of block.items) {
          const mark = item.status === 'done' ? '●' : item.status === 'active' ? '◉' : '○'
          const when = item.time ? ` (${item.time})` : ''
          lines.push(`│   ${mark} ${item.title}${when}${item.detail ? ` — ${item.detail}` : ''}`)
        }
        break
      }
      case 'form': {
        lines.push(`│ [Interactive Form${block.title ? `: ${block.title}` : ''}]`)
        for (const field of block.fields) {
          const opts = field.options?.length ? ` [${field.options.join(' / ')}]` : ''
          lines.push(`│   - ${field.label} (${field.name})${opts}${field.defaultValue ? ` = ${field.defaultValue}` : ''}`)
        }
        break
      }
      case 'actions': {
        lines.push(`│ Actions: ${block.items.map((item) => `[${item.label}]`).join('  ')}`)
        break
      }
    }
  }
  lines.push(`╰${rule}╯`)
  return lines.join('\n')
}

export function renderUiTool(
  run?: Pick<ActiveRun, 'emit'> | null,
  onSave?: (spec: OpenUiSpec, artifactId: string) => Promise<unknown> | unknown
): ToolSpec {
  return {
    name: RENDER_UI,
    label: 'Render interactive UI card',
    description:
      'Render an interactive OpenUI card in the conversation and save it as a Data artifact. ' +
      'Use this when structured metrics, bar/line/pie charts, data tables, tabbed comparisons, timelines, callouts, ' +
      'interactive parameter forms, or follow-up action buttons make your answer clearer and more actionable. ' +
      'Pass a title, optional subtitle, and an array of blocks (metrics, chart, table, tabs, callout, timeline, form, actions).',
    readOnly: true,
    planModeSafe: () => true,
    parameters: (Type) =>
      Type.Object({
        title: Type.String({ description: 'Card title shown in the header and Artifacts list' }),
        subtitle: Type.Optional(Type.String({ description: 'Optional subtitle or context line' })),
        blocks: Type.Array(
          Type.Object(
            {
              kind: Type.Union([
                Type.Literal('metrics'),
                Type.Literal('chart'),
                Type.Literal('table'),
                Type.Literal('tabs'),
                Type.Literal('callout'),
                Type.Literal('timeline'),
                Type.Literal('form'),
                Type.Literal('actions')
              ])
            },
            { additionalProperties: true }
          ),
          { description: 'Ordered visual blocks inside the OpenUI card' }
        )
      }),
    execute: async (input) => {
      const parsed = openUiSpecSchema.safeParse({ version: 1, ...input })
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        return `Invalid OpenUI specification (${issue?.path.join('.') || 'root'}): ${issue?.message ?? 'validation failed'}.`
      }
      const spec = parsed.data
      const saved = onSave ? await onSave(spec, `openui-${randomUUID()}`) : undefined
      const record = saved && typeof saved === 'object' && typeof (saved as { id?: unknown }).id === 'string' && typeof (saved as { revision?: unknown }).revision === 'string'
        ? saved as { id: string; revision: string }
        : null
      const artifactId = record?.id ?? `openui-${randomUUID()}`
      run?.emit('artifact.added', {
        artifactId,
        name: spec.title,
        kind: 'openui',
        preset: 'chat',
        ...(record ? { type: 'data', revision: record.revision, artifact: record } : saved !== undefined ? { file: saved } : {}),
        openui: spec
      })
      const ascii = renderOpenUiAscii(spec)
      return {
        text: `Rendered interactive UI card "${spec.title}" (${spec.blocks.length} block${spec.blocks.length === 1 ? '' : 's'}).\n\n${ascii}`,
        details: {
          openui: spec,
          artifactId
        }
      }
    }
  }
}
