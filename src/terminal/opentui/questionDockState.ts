import { questionAnswerProblem } from '../../sessions/contracts'
import type { QuestionAnswer } from '../../sessions/registry'
import type { TerminalDecision } from '../tui/runtime'

export type QuestionDockQuestion = Omit<TerminalDecision, 'options'> & {
  type: 'question'
  options: NonNullable<TerminalDecision['options']>
}
type QuestionOption = QuestionDockQuestion['options'][number]

export type QuestionDockFocus = 'options' | 'note' | 'answer' | 'action'

export interface QuestionDockOptionView extends QuestionOption {
  selected: boolean
  focused: boolean
  note: string
  noteOpen: boolean
  noteFocused: boolean
}

export interface QuestionDockView {
  questionId: string
  question: string
  summary: string
  tabs: { label: string; index: number; active: boolean }[]
  activeIndex: number
  count: number
  options: QuestionDockOptionView[]
  sketchPreview?: { label: string; sketch: string }
  /** The question's linked files; `o` opens the focused choice's own file in the reader. */
  files: { path: string; kind: string }[]
  selected: readonly string[]
  text: string
  multiSelect: boolean
  allowText: boolean
  optionIndex: number
  focus: QuestionDockFocus
  actionLabel: string
  /** Why the last submission was refused; the drafts stay exactly as they were. */
  error?: string
  submitting: boolean
}

export type QuestionDockAnswers = { questionId: string; answer: QuestionAnswer }[]

interface AnswerDraft {
  selected: string[]
  text: string
  notes: Record<string, string>
  openNotes: string[]
  skipped: boolean
}

const emptyAnswer = (): AnswerDraft => ({ selected: [], text: '', notes: {}, openNotes: [], skipped: false })

function orderedOptions(options: readonly QuestionOption[]): QuestionOption[] {
  return options
    .map((option, index) => ({ option, index }))
    .sort((left, right) => Number(right.option.recommended === true) - Number(left.option.recommended === true) || left.index - right.index)
    .map(({ option }) => option)
}

function questionLabel(question: QuestionDockQuestion): string {
  const summary = question.summary?.trim()
  const source = summary || question.question || 'Question'
  return source.split(/\s+/u).filter(Boolean).slice(0, 2).join(' ') || 'Question'
}

export interface QuestionAnswerRefusal {
  message: string
  /** Position of the question the refusal is about, so the dock can open it. */
  index: number
}

/**
 * The same rule the server applies, checked before the answer leaves the terminal. The message says
 * which question it is about and, for a choice that belongs elsewhere, which question owns it.
 */
export function questionAnswerRefusal(questions: readonly QuestionDockQuestion[], answers: QuestionDockAnswers): QuestionAnswerRefusal | undefined {
  for (const { questionId, answer } of answers) {
    const index = questions.findIndex(item => item.requestId === questionId)
    const question = questions[index]
    if (!question) continue
    const problem = questionAnswerProblem(question, answer)
    if (!problem) continue
    const place = `question ${index + 1} of ${questions.length}`
    const foreign = problem.field === 'selection'
      ? answer.selected.find(label => !question.options.some(option => option.label === label))
      : undefined
    const ownerIndex = foreign === undefined ? -1 : questions.findIndex((item, at) => at !== index && item.options.some(option => option.label === foreign))
    if (foreign !== undefined && ownerIndex >= 0) {
      const owner = questions[ownerIndex]!.summary?.trim() || `question ${ownerIndex + 1}`
      return { index, message: `${problem.message} It belongs to question ${ownerIndex + 1} "${owner}". Choose again on ${place}.` }
    }
    return { index, message: `${problem.message} (${place})` }
  }
  return undefined
}

export class QuestionDockState {
  private resultPromise: Promise<QuestionDockAnswers | undefined>
  private readonly drafts: AnswerDraft[]
  private activeIndex = 0
  private optionIndex = 0
  private focus: QuestionDockFocus
  private noteLabel?: string
  private settled = false
  private submittingValue = false
  private errorValue?: string
  private resolveResult!: (answers: QuestionDockAnswers | undefined) => void

  constructor(readonly questions: readonly QuestionDockQuestion[]) {
    if (questions.length === 0) throw new Error('A question dock needs at least one question.')
    if (questions.some(question => !Array.isArray(question.options) || question.options.length === 0)) throw new Error('Every question needs at least one choice.')
    if (questions.some(question => !question.options.some(option => option.recommended))) throw new Error('Every question needs at least one recommended choice.')
    this.drafts = questions.map(() => emptyAnswer())
    this.focus = this.firstFocus()
    this.resultPromise = new Promise(resolve => { this.resolveResult = resolve })
  }

  /** Resolves on each submit attempt; a refused answer resolves nothing and re-arms after `fail`. */
  get result(): Promise<QuestionDockAnswers | undefined> { return this.resultPromise }

  /** Sends the form back to editing with the refusal reason; no draft is changed. A refusal about one question opens that question. */
  fail(message: string, questionIndex?: number): void {
    if (questionIndex !== undefined) this.selectQuestion(questionIndex)
    this.errorValue = message
    this.submittingValue = false
    this.settled = false
    this.resultPromise = new Promise(resolve => { this.resolveResult = resolve })
  }

  setSubmitting(value: boolean): void {
    this.submittingValue = value
  }

  get view(): QuestionDockView {
    const question = this.questions[this.activeIndex]!
    const draft = this.drafts[this.activeIndex]!
    const options = orderedOptions(question.options)
    const allOtherQuestionsAnswered = this.drafts.every((answer, index) => index === this.activeIndex || this.isAnswered(index, answer))
    const action = this.hasAnswer(this.activeIndex, draft) ? 'Continue' : 'Skip'
    return {
      questionId: question.requestId,
      question: question.question ?? 'Question',
      summary: questionLabel(question),
      tabs: this.questions.map((item, index) => ({ label: questionLabel(item), index, active: index === this.activeIndex })),
      activeIndex: this.activeIndex,
      count: this.questions.length,
      options: options.map((option, index) => {
        const selected = draft.selected.includes(option.label)
        return {
          ...option,
          selected,
          focused: this.focus === 'options' && index === this.optionIndex,
          note: draft.notes[option.label] ?? '',
          noteOpen: selected && draft.openNotes.includes(option.label),
          noteFocused: this.focus === 'note' && this.noteLabel === option.label
        }
      }),
      ...(question.uiSketch === true && options[this.optionIndex]?.sketch !== undefined
        ? { sketchPreview: { label: options[this.optionIndex]!.label, sketch: options[this.optionIndex]!.sketch! } }
        : {}),
      files: [...(question.files ?? [])],
      // The terminal reconciles this view into a Solid store, which writes changed array entries in place.
      selected: [...draft.selected],
      text: draft.text,
      multiSelect: question.multiSelect === true,
      allowText: question.allowText !== false,
      optionIndex: this.optionIndex,
      focus: this.focus,
      actionLabel: `${action}${allOtherQuestionsAnswered ? ' and Submit' : ''}`,
      ...(this.errorValue ? { error: this.errorValue } : {}),
      submitting: this.submittingValue
    }
  }

  moveQuestion(direction: -1 | 1): void {
    this.selectQuestion(this.activeIndex + direction)
  }

  selectQuestion(index: number): boolean {
    if (!Number.isInteger(index) || index < 0 || index >= this.questions.length) return false
    if (index === this.activeIndex) return true
    this.errorValue = undefined
    this.activeIndex = index
    this.optionIndex = Math.min(this.optionIndex, Math.max(0, orderedOptions(this.current.options).length - 1))
    if (this.focus === 'note') {
      this.noteLabel = undefined
      this.focus = this.firstFocus()
    }
    if (this.focus === 'answer' && this.current.allowText === false) this.focus = this.firstFocus()
    return true
  }

  moveOption(direction: -1 | 1): void {
    const count = orderedOptions(this.current.options).length
    if (count === 0) return
    this.optionIndex = Math.min(count - 1, Math.max(0, this.optionIndex + direction))
  }

  focusOption(index: number): boolean {
    const count = orderedOptions(this.current.options).length
    if (!Number.isInteger(index) || index < 0 || index >= count) return false
    this.optionIndex = index
    this.focus = 'options'
    this.noteLabel = undefined
    return true
  }

  activateOption(index: number): boolean {
    if (!this.focusOption(index)) return false
    this.toggleOption(index)
    return true
  }

  toggleOption(index = this.optionIndex): void {
    const question = this.current
    const option = orderedOptions(question.options)[index]
    if (!option) return
    this.errorValue = undefined
    const answer = this.currentDraft
    if (question.multiSelect) {
      if (answer.selected.includes(option.label)) {
        answer.selected = answer.selected.filter(label => label !== option.label)
        delete answer.notes[option.label]
        answer.openNotes = answer.openNotes.filter(label => label !== option.label)
        if (this.focus === 'note' && this.noteLabel === option.label) {
          this.focus = 'options'
          this.noteLabel = undefined
        }
      } else {
        answer.selected = [...answer.selected, option.label]
      }
    } else if (answer.selected.includes(option.label)) {
      answer.selected = []
      delete answer.notes[option.label]
      answer.openNotes = answer.openNotes.filter(label => label !== option.label)
      if (this.focus === 'note' && this.noteLabel === option.label) {
        this.focus = 'options'
        this.noteLabel = undefined
      }
    } else {
      answer.selected = [option.label]
      answer.notes = {}
      answer.openNotes = []
      this.noteLabel = undefined
    }
    answer.skipped = false
  }

  focusNote(label: string): boolean {
    const options = orderedOptions(this.current.options)
    const index = options.findIndex(option => option.label === label)
    if (index < 0 || !this.currentDraft.selected.includes(label)) return false
    const draft = this.currentDraft
    if (!draft.openNotes.includes(label)) draft.openNotes.push(label)
    this.optionIndex = index
    this.noteLabel = label
    this.focus = 'note'
    return true
  }

  openFocusedNote(): boolean {
    const option = orderedOptions(this.current.options)[this.optionIndex]
    return option ? this.focusNote(option.label) : false
  }

  setNote(label: string, text: string): void {
    if (!this.currentDraft.selected.includes(label) || !this.currentDraft.openNotes.includes(label)) return
    this.errorValue = undefined
    this.currentDraft.notes[label] = text
    this.currentDraft.skipped = false
  }

  setText(text: string): void {
    if (this.current.allowText === false) return
    this.errorValue = undefined
    const answer = this.currentDraft
    answer.text = text
    answer.skipped = false
  }

  focusNext(reverse = false): void {
    const options = orderedOptions(this.current.options)
    const selectedLabels = options.filter(option => this.currentDraft.selected.includes(option.label)).map(option => option.label)
    const noteLabels = selectedLabels.filter(label => this.currentDraft.openNotes.includes(label))
    const nextFocus = (): 'answer' | 'action' => this.current.allowText === false ? 'action' : 'answer'

    if (!reverse) {
      if (this.focus === 'options') {
        const option = options[this.optionIndex]
        if (option && this.currentDraft.selected.includes(option.label) && this.currentDraft.openNotes.includes(option.label)) {
          this.focusNote(option.label)
          return
        }
        this.focus = nextFocus()
        return
      }
      if (this.focus === 'note') {
        const currentIndex = noteLabels.indexOf(this.noteLabel ?? '')
        const nextLabel = noteLabels[currentIndex + 1]
        if (nextLabel) {
          this.focusNote(nextLabel)
          return
        }
        this.noteLabel = undefined
        this.focus = nextFocus()
        return
      }
      if (this.focus === 'answer') this.focus = 'action'
      else if (this.focus === 'action') this.focus = this.firstFocus()
      else this.focus = this.firstFocus()
      return
    }

    if (this.focus === 'note') {
      this.optionIndex = options.findIndex(option => option.label === this.noteLabel)
      this.noteLabel = undefined
      this.focus = 'options'
    } else if (this.focus === 'answer') {
      const previous = noteLabels.at(-1)
      if (previous) this.focusNote(previous)
      else this.focus = 'options'
    } else if (this.focus === 'action') {
      const previous = this.current.allowText === false ? noteLabels.at(-1) : undefined
      if (previous) this.focusNote(previous)
      else this.focus = this.current.allowText === false ? 'options' : 'answer'
    } else this.focus = 'action'
  }

  setFocus(focus: QuestionDockFocus): void {
    this.focus = focus
    if (focus !== 'note') this.noteLabel = undefined
  }

  activateAction(): void {
    if (this.settled || this.submittingValue) return
    const answer = this.currentDraft
    if (!this.hasAnswer(this.activeIndex, answer)) {
      answer.selected = []
      answer.text = ''
      answer.skipped = true
    }
    const next = this.nextUnanswered()
    if (next !== undefined) {
      this.activeIndex = next
      this.optionIndex = 0
      this.focus = this.firstFocus()
      this.noteLabel = undefined
      return
    }
    this.settled = true
    this.resolveResult(this.answers())
  }

  cancel(): void {
    if (this.settled) return
    this.settled = true
    this.resolveResult(undefined)
  }

  private get current(): QuestionDockQuestion {
    return this.questions[this.activeIndex]!
  }

  private get currentDraft(): AnswerDraft {
    return this.drafts[this.activeIndex]!
  }

  private firstFocus(): QuestionDockFocus {
    return 'options'
  }

  private hasAnswer(index: number, answer: AnswerDraft): boolean {
    return answer.selected.length > 0 || (this.questions[index]?.allowText !== false && Boolean(answer.text.trim()))
  }

  private isAnswered(index: number, answer: AnswerDraft): boolean {
    return answer.skipped || this.hasAnswer(index, answer)
  }

  private nextUnanswered(): number | undefined {
    for (let offset = 1; offset <= this.questions.length; offset += 1) {
      const index = (this.activeIndex + offset) % this.questions.length
      if (!this.isAnswered(index, this.drafts[index]!)) return index
    }
  }

  private answers(): QuestionDockAnswers {
    return this.questions.map((question, index) => {
      const draft = this.drafts[index]!
      const skipped = draft.skipped || !this.isAnswered(index, draft)
      const selected = skipped ? [] : [...new Set(draft.selected)]
      const text = skipped || question.allowText === false ? '' : draft.text.trim()
      const notes: Record<string, string> = {}
      if (!skipped) {
        for (const label of selected) {
          const note = draft.notes[label]?.trim()
          if (note) notes[label] = note
        }
      }
      return {
        questionId: question.requestId,
        answer: {
          selected,
          ...(text ? { text } : {}),
          ...(Object.keys(notes).length ? { notes } : {})
        }
      }
    })
  }
}
