// Do the call and directions buttons of a duty card fit side by side with their text at full size (16pt)?
// If not they stack: the text is never shrunk to make the row fit. Widths are Inter SemiBold 16 at font scale 1,
// widest digits; __tests__/dutyActions.test.js re-measures them from the font file.
export const CALL_SHARE = 1.63         // call : directions = 1.63 : 1
export const BTN_PAD = 5
const DIGIT = 10.7                     // the widest digit, so cards with the same number format look the same
const SIGN = { ' ': 4.1, '(': 6, ')': 6, '+': 10.8 }   // any other sign counts as a digit
export const LABEL_W = { Spanish: 93.2, default: 79.1 }   // "Cómo llegar"; the longest other label is "Directions"
const OUTSIDE = 32 + 32 + 8            // screen gutters, card padding, the gap between the two
const ICON = 15 + 6
const BORDER = 3

export const numberWidth = phone => [...(phone || '')].reduce((sum, ch) => sum + (SIGN[ch] ?? DIGIT), 0)

export function dutyActionsStacked({ width, fontScale, lang, phone }) {
  // Flex shares out what is left after both buttons' padding and border.
  const room = width - OUTSIDE - 4 * BTN_PAD - BORDER
  const scale = fontScale || 1
  const call = room * CALL_SHARE / (CALL_SHARE + 1) - ICON
  const directions = room / (CALL_SHARE + 1) - ICON
  return call < numberWidth(phone) * scale || directions < (LABEL_W[lang] || LABEL_W.default) * scale
}
