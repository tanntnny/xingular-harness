export const APPROVED_SPEC_REF = 'refs/xingular/visual-spec/approved'
export const SPEC_BOARDS = ['specs/user-flow.excalidraw', 'specs/data-flow.excalidraw'] as const
export const SPEC_GLOSSARIES = ['GLOSSARY.md', 'docs/GLOSSARY.md', 'specs/GLOSSARY.md'] as const

export interface SpecRevision {
  id: string
  approvedAt: string
  baseline: string | null
}

export interface SpecChange {
  path: string
  kind: 'added' | 'modified' | 'removed'
  frames: { name: string; kind: 'added' | 'modified' | 'removed' }[]
}

export interface SpecComparison {
  checkout: string
  /** The folder that holds `specs/`, relative to the checkout: `''` for the checkout root, or e.g. `'v1'`. */
  specRoot: string
  base: string | null
  target: string | null
  token: string
  changes: SpecChange[]
  canApprove: boolean
}

export interface SpecFileComparison {
  before: string | null
  after: string | null
}
