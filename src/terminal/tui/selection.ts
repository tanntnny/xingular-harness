/**
 * One selection palette for every terminal surface: the App's accent blue (`--accent`, the same
 * colour as the welcome `/help` hint) as the selected-row field, with the App's accent foreground
 * (`--accent-foreground`) as its text. The App paints the field at 58% opacity; a terminal cell has
 * no opacity, so the field is solid, which keeps the text at about 8:1 contrast. The muted tone is
 * the text 20% toward the field, for descriptions.
 */
export const SELECTION_COLORS = {
  dark: {
    background: '#b3b9f4',
    text: '#1d2252',
    muted: '#3b4072'
  },
  light: {
    background: '#b3b9f4',
    text: '#1d2252',
    muted: '#3b4072'
  }
} as const
