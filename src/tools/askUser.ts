// Asking the person a question and waiting for the answer: part of every session.
import { existsSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

import { QUESTION_SKETCH_MAX_LENGTH, QUESTION_SKETCH_PATTERN, questionSketchError, type QuestionFile } from '../sessions/contracts'
import { PLANNING_DIR, planningKind } from '../sessions/planningFolder'
import type { ActiveRun, QuestionAnswer } from '../sessions/registry'
import type { ToolSpec } from './types'

export const ASK_USER = 'ask_user'
const MAX_OPTIONS = 6

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/** The answer as the model reads it. */
export function describeAnswer(answer: QuestionAnswer): string {
  const parts: string[] = []
  if (answer.selected.length) parts.push(`The user chose: ${answer.selected.join(', ')}.`)
  if (answer.text) parts.push(answer.selected.length ? `They added: ${answer.text}` : `The user answered: ${answer.text}`)
  for (const [choice, note] of Object.entries(answer.notes ?? {})) parts.push(`Their note for ${choice}: ${note}`)
  return parts.join(' ') || 'The user did not answer.'
}

export const MAX_QUESTION_FILES = 6

/**
 * A linked file as the question reports it: its path relative to the cwd and its kind, or why it is
 * refused. The file must exist under the cwd; a file outside the planning folder is `other`.
 */
export function questionFile(cwd: string, value: unknown, field: string): QuestionFile | string {
  if (typeof value !== 'string' || !value.trim()) return `${field} must be a path under the working folder.`
  const path = value.trim()
  if (isAbsolute(path)) return `${field} must be a path under the working folder, not an absolute path.`
  let base: string
  let real: string
  try {
    base = realpathSync(cwd)
    const target = resolve(base, path)
    if (!existsSync(target) || !statSync(target).isFile()) return `${field} names a file that does not exist: ${path}.`
    real = realpathSync(target)
  } catch {
    return `${field} names a file that does not exist: ${path}.`
  }
  const rel = relative(base, real)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return `${field} must be under the working folder: ${path}.`
  const relativePath = rel.split(sep).join('/')
  const plan = relative(join(base, PLANNING_DIR), real)
  const kind = !plan.startsWith('..') && !isAbsolute(plan) ? planningKind(plan.split(sep).join('/')) : 'other'
  return { path: relativePath, kind }
}

export function askUserTool(run: Pick<ActiveRun, 'requestAnswers'>, options: { cwd?: string } = {}): ToolSpec {
  return {
    name: ASK_USER,
    label: 'Ask the user',
    description:
      'Ask the user one to five related questions in one request and wait until they answer the batch. Give each question a concise 1–2 word label and aim to keep each question to 25 words or fewer. ' +
      'Every question must offer 1–6 short choices, each with a helpful description of 25 words or fewer, and at least one choice must be marked recommended: true. Recommendations are visual only: they never preselect an answer, and submitted choices keep their original labels. Mark at most one recommended choice for a single-choice question, or several when multiSelect is true. Every question also includes a free-text “Something else” answer. Set multiSelect when several can apply. When a UI diagram helps compare choices, set uiSketch: true and give every choice a Sketch draft (sketchFile, an HTML page in the planning folder) or a detailed ASCII wireframe on a fixed 80-column canvas, and list the Sketch drafts in the question files. Use the full canvas to show the affected element and relevant neighboring UI with readable labels, controls and spacing; keep rows aligned but omit trailing spaces where convenient. Keep each panel’s outer `+` corners in fixed columns, include side edges at those same columns on every content row, and run horizontal borders corner to corner; if a title sits in a top border, leave at least two dashes on both sides. Keep framing consistent across alternatives and concentrate detail on what changes. Do not substitute a symbolic logo or one-line illustration. The preview supplies its outer border; draw internal borders only for actual UI panels. Use it when you need a decision the request and the files do not answer, not for small talk and never to ask permission for work inside the request. If no answer arrives, continue with your best judgment instead of asking again or treating the turn as blocked. Never use it to ask for a login, a secret or a credential: give the exact command in the reply instead.',
    parameters: (Type) =>
      Type.Object({
        questions: Type.Array(Type.Object({
          summary: Type.String({ description: 'A concise label of one or two words' }),
          question: Type.String({ description: 'A clear, standalone question; aim for 25 words or fewer' }),
          uiSketch: Type.Optional(Type.Literal(true, { description: 'Enable sketch previews; when true, every choice must include a sketch or a sketchFile.' })),
          files: Type.Optional(Type.Array(Type.String(), { maxItems: MAX_QUESTION_FILES, description: 'Up to six files under the working folder the person should see with this question, such as the Sketch drafts in .xagent/plan/<slug>/sketches/' })),
          options: Type.Array(Type.Object({
            label: Type.String({ description: 'A short choice; do not add a recommendation suffix to the label' }),
            description: Type.String({ description: 'Required. Briefly explain this choice in 25 words or fewer.' }),
            recommended: Type.Optional(Type.Boolean({ description: 'Whether to show this choice as a visual recommendation; at least one choice per question must be recommended, it is not preselected, and answers use the original label' })),
            sketchFile: Type.Optional(Type.String({ description: 'This choice\'s Sketch draft: an HTML file under the working folder, such as .xagent/plan/<slug>/sketches/a.html. The person can open it from the question.' })),
            sketch: Type.Optional(Type.String({ minLength: 1, maxLength: QUESTION_SKETCH_MAX_LENGTH, pattern: QUESTION_SKETCH_PATTERN, description: 'Literal ASCII UI wireframe on a fixed 80-column canvas: 1–24 LF-separated lines, at most 80 printable ASCII characters per line; shorter rows are padded in the terminal preview. Include the affected element and neighboring UI using structured table/panel borders with fixed, matching outer-edge columns on every row. Required for every choice when uiSketch is true.' }))
          }), {
            minItems: 1,
            maxItems: MAX_OPTIONS,
            contains: Type.Object({ recommended: Type.Literal(true) })
          }),
          multiSelect: Type.Optional(Type.Boolean())
        }), { minItems: 1, maxItems: 5 })
      }),
    execute: async (input) => {
      if (!Array.isArray(input.questions) || input.questions.length < 1 || input.questions.length > 5) return 'Ask between one and five questions.'
      let invalidSketchMode = false
      let invalidSketchValue = false
      let linkError: string | null = null
      const link = (value: unknown, field: string): QuestionFile | null => {
        if (!options.cwd) { linkError ??= `${field}: linked files are not available in this session.`; return null }
        const file = questionFile(options.cwd, value, field)
        if (typeof file === 'string') { linkError ??= file; return null }
        return file
      }
      const questions = input.questions.map((raw, questionIndex) => {
        const item = raw as Record<string, unknown>
        const summary = text(item.summary)
        const question = text(item.question)
        if (item.uiSketch !== undefined && item.uiSketch !== true) invalidSketchMode = true
        const options = (Array.isArray(item.options) ? item.options : [])
          .map((option, optionIndex) => {
            const choice = option as { label?: unknown; description?: unknown; recommended?: unknown; sketch?: unknown; sketchFile?: unknown }
            if (choice.sketch !== undefined && typeof choice.sketch !== 'string') invalidSketchValue = true
            const sketchFile = choice.sketchFile === undefined ? null : link(choice.sketchFile, `questions[${questionIndex}].options[${optionIndex}].sketchFile`)
            return {
              label: text(choice.label),
              description: text(choice.description),
              ...(choice.recommended === true ? { recommended: true } : {}),
              ...(typeof choice.sketch === 'string' ? { sketch: choice.sketch } : {}),
              ...(sketchFile ? { sketchFile: sketchFile.path } : {})
            }
          })
          .filter((option) => option.label)
          .slice(0, MAX_OPTIONS)
        const multiSelect = options.length > 1 && item.multiSelect === true
        let files: QuestionFile[] | undefined
        if (item.files !== undefined) {
          if (!Array.isArray(item.files)) linkError ??= `questions[${questionIndex}].files must be a list of paths.`
          else if (item.files.length > MAX_QUESTION_FILES) linkError ??= `questions[${questionIndex}].files holds at most ${MAX_QUESTION_FILES} files; it has ${item.files.length}.`
          else files = item.files.map((value, index) => link(value, `questions[${questionIndex}].files[${index}]`)).filter((file): file is QuestionFile => file !== null)
        }
        return { summary, question, options, ...(item.uiSketch === true ? { uiSketch: true as const } : {}), ...(files?.length ? { files } : {}), multiSelect, allowText: true }
      })
      if (questions.some((question) => !question.summary || question.summary.length > 100 || question.summary.split(/\s+/u).filter(Boolean).length > 2)) return 'Each question needs a concise 1–2 word summary label of no more than 100 characters.'
      if (questions.some((question) => !question.question)) return 'Every question needs a question sentence.'
      if (questions.some((question) => question.options.length === 0)) return 'Every question needs at least one choice.'
      if (questions.some((question) => !question.options.some((option) => option.recommended))) return 'Every question needs at least one recommended choice.'
      if (questions.some((question) => !question.multiSelect && question.options.filter((option) => option.recommended).length > 1)) return 'A single-choice question may recommend at most one option.'
      if (questions.some((question) => question.options.some((option) => !option.description))) return 'Every choice needs a short description. Aim for 25 words or fewer.'
      if (linkError) return linkError
      if (invalidSketchMode) return 'Set uiSketch to true to enable question sketches.'
      if (invalidSketchValue) return 'Each choice sketch must be text.'
      const sketchError = questions.map((question) => questionSketchError(question.uiSketch, question.options)).find(Boolean)
      if (sketchError) return sketchError
      const answers = await run.requestAnswers(questions)
      return questions.map((question, index) => `${question.summary}: ${describeAnswer(answers[index])}`).join('\n')
    }
  }
}
