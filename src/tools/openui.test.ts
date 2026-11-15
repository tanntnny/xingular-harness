import { describe, expect, it, vi } from 'vitest'
import { openUiSpecSchema, renderOpenUiAscii, renderUiTool } from './openui'

describe('OpenUI tool and ASCII fallback (AOS-0001 / INV-PAR-4)', () => {
  it('validates OpenUI specifications and renders terminal ASCII fallback', () => {
    const parsed = openUiSpecSchema.parse({
      title: 'Q3 Revenue Overview',
      subtitle: 'North America & Europe',
      blocks: [
        {
          kind: 'metrics',
          items: [
            { label: 'Total ARR', value: '$14.2M', delta: '+18% YoY', tone: 'positive' },
            { label: 'Net Retention', value: '116%', tone: 'positive' }
          ]
        },
        {
          kind: 'chart',
          chartType: 'bar',
          title: 'Regional Breakdown',
          unit: '$M',
          series: [
            { label: 'North America', value: 8.6 },
            { label: 'Europe', value: 5.6 }
          ]
        },
        {
          kind: 'form',
          title: 'Scenario Filter',
          fields: [
            { name: 'region', label: 'Region', fieldType: 'select', options: ['All', 'NA', 'EU'], defaultValue: 'All' }
          ]
        },
        {
          kind: 'actions',
          items: [
            { label: 'Drill into Q4 Forecast', prompt: 'Show the Q4 forecast breakdown by region.' }
          ]
        }
      ]
    })

    const ascii = renderOpenUiAscii(parsed)
    expect(ascii).toContain('Q3 Revenue Overview')
    expect(ascii).toContain('Total ARR: $14.2M (+18% YoY)')
    expect(ascii).toContain('North America')
    expect(ascii).toContain('[Interactive Form: Scenario Filter]')
    expect(ascii).toContain('[Drill into Q4 Forecast]')
  })

  it('emits artifact.added with openui payload when render_ui executes', async () => {
    const emit = vi.fn()
    const tool = renderUiTool({ emit })
    const result = await tool.execute({
      title: 'System Health',
      blocks: [
        {
          kind: 'callout',
          tone: 'success',
          title: 'All checks passed',
          body: 'Latency is within SLO across all regions.'
        }
      ]
    })

    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit.mock.calls[0]?.[0]).toBe('artifact.added')
    expect(emit.mock.calls[0]?.[1]).toMatchObject({
      name: 'System Health',
      kind: 'openui',
      preset: 'chat'
    })
    expect(typeof result).toBe('object')
    if (typeof result === 'object') {
      expect(result.text).toContain('System Health')
      expect(result.details?.openui).toBeDefined()
    }
  })
})
