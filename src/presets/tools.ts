// The tools a preset adds on top of every session's own. One answer for a real run, a terminal
// session and the preview, so what a person inspects is what a run gets.
import { OFFICE_TOOL_NAMES } from '../office/tools'
import { RENDER_UI } from '../tools/openui'
import { RENDER_WIDGET } from '../tools/widget'

/** Whether a preset's sessions get the Office tools and `render_ui` (Chat, Workbench and legacy Office). */
export function usesOfficeTools(preset?: string | null): boolean {
  return preset === 'chat' || preset === 'workbench' || preset === 'office'
}

/** Whether a preset's sessions get `render_widget`, the HTML visuals only the Chat preset shows. */
export function usesWidgets(preset?: string | null): boolean {
  return preset === 'chat'
}

/** The tool names a preset adds to the session's own. */
export function presetTools(preset?: string | null): string[] {
  return usesOfficeTools(preset) ? [RENDER_UI, ...(usesWidgets(preset) ? [RENDER_WIDGET] : []), ...OFFICE_TOOL_NAMES] : []
}
