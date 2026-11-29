// Review comments: lines a person commented on in Changes, sent with their message. The Harness
// renders them into the message itself, so every host and the model see the same text, and keeps
// them on the run record.
import { invalid } from '../core/errors'
import { MAX_REVIEW_COMMENTS, reviewCommentSchema, type ReviewComment } from '../sessions/contracts'
import { repoPath } from './service'

export const REVIEW_COMMENTS_DEFAULT_TEXT = 'Please address these review comments.'

/** Validates the comments a caller sent; undefined when there are none. */
export function parseReviewComments(value: unknown): ReviewComment[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw invalid('reviewComments must be a list.')
  if (value.length > MAX_REVIEW_COMMENTS) throw invalid(`Send at most ${MAX_REVIEW_COMMENTS} review comments at once.`)
  if (!value.length) return undefined
  return value.map((entry, index) => {
    const parsed = reviewCommentSchema.safeParse(entry)
    if (!parsed.success) throw invalid(`reviewComments[${index}] is invalid: ${parsed.error.issues[0]?.path.join('.') || 'value'} ${parsed.error.issues[0]?.message ?? ''}`.trim())
    const comment = parsed.data as ReviewComment
    comment.path = repoPath(comment.path, `reviewComments[${index}].path`)
    if (comment.endLine !== undefined && comment.endLine < comment.line) throw invalid(`reviewComments[${index}].endLine is before its line.`)
    return comment
  })
}

function entry(comment: ReviewComment): string {
  const where = `${comment.path}:${comment.line}${comment.endLine && comment.endLine !== comment.line ? `-${comment.endLine}` : ''}${comment.side === 'old' ? ' (old)' : ''}`
  const quote = comment.quote ? comment.quote.split('\n').map(line => `> ${line}`).join('\n') : ''
  return [`\`${where}\``, quote, comment.text].filter(Boolean).join('\n')
}

/** The person's message with the comments added as a quoted block, one entry per comment. */
export function withReviewComments(text: string, comments: readonly ReviewComment[] | undefined): string {
  if (!comments?.length) return text
  const lead = text.trim() || REVIEW_COMMENTS_DEFAULT_TEXT
  return `${lead}\n\nReview comments:\n\n${comments.map(entry).join('\n\n')}`
}
