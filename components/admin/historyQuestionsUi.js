// Styles and small pieces shared by the three "History questions" files.
import { Text, StyleSheet } from 'react-native'
import { colors, type, radii, font, elevation, space, TAP } from '../../constants/theme'
import { RTL_LANGS } from '../../utils/adminQuestions'

export const textDirection = lang => (RTL_LANGS.includes(lang) ? s.rtl : null)

// msg: { ok, text }
export function Message({ msg, style }) {
  if (!msg) return null
  return <Text style={[s.msg, msg.ok ? s.ok : s.error, style]} accessibilityRole="alert" accessibilityLiveRegion="polite">{msg.text}</Text>
}

export const s = StyleSheet.create({
  fill:       { flex: 1 },
  hidden:     { display: 'none' },
  content:    { paddingBottom: space[32] },
  pad:        { padding: space[16], alignItems: 'center' },
  fixed:      { flexShrink: 0 },
  card:       { backgroundColor: colors.card, borderRadius: radii.card, padding: space[12], marginBottom: space[12], ...elevation.card },
  title:      { ...type.rowTitle, color: colors.textPrimary },
  heading:    { ...type.rowTitle, color: colors.textPrimary, marginTop: space[12] },
  body:       { ...type.body, color: colors.textPrimary, marginTop: space[4] },
  meta:       { ...type.meta, color: colors.textSecondary, marginTop: space[4] },
  state:      { ...type.small, fontFamily: font.semibold, color: colors.primaryDark, marginTop: space[4] },
  closed:     { color: colors.textPrimary },
  msg:        { ...type.small, marginTop: space[8] },
  ok:         { color: colors.successInk },
  error:      { ...type.small, color: colors.dangerInk, marginTop: space[4] },
  rtl:        { textAlign: 'right', writingDirection: 'rtl', alignSelf: 'stretch' },
  row:        { flexDirection: 'row', alignItems: 'center', gap: space[8] },
  rowText:    { flex: 1 },
  header:     { flexDirection: 'row', alignItems: 'center', gap: space[8], minHeight: TAP },
  item:       { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, marginTop: space[12] },
  option:     { flexDirection: 'row', alignItems: 'flex-start', gap: space[8], marginTop: space[4], padding: space[8], borderRadius: radii.sm, backgroundColor: colors.soft },
  right:      { backgroundColor: colors.successLight },
  rightLabel: { ...type.meta, fontFamily: font.semibold, color: colors.successInk },
  actions:    { flexDirection: 'row', flexWrap: 'wrap', gap: space[8], marginTop: space[12] },
  gapTop:     { marginTop: space[8] },
  label:      { ...type.small, fontFamily: font.medium, color: colors.textPrimary, marginTop: space[12], marginBottom: space[4] },
  input:      { ...type.body, color: colors.textPrimary, minHeight: TAP, borderWidth: 1, borderColor: colors.fieldBorder, borderRadius: radii.md, backgroundColor: 'transparent', paddingHorizontal: space[12], paddingVertical: space[8], textAlignVertical: 'top' },
  inputBad:   { borderColor: colors.dangerInk },
  paste:      { height: 160 },
  // Opaque page ground, gap included: the results scroll under it and never touch the buttons.
  barGround:  { backgroundColor: colors.pageBase, paddingBottom: space[12] },
  bar:        { backgroundColor: colors.card, borderRadius: radii.card, paddingHorizontal: space[12], paddingVertical: space[8] },
  barActions: { marginTop: 0, alignItems: 'center' },
  stateRow:   { marginTop: space[4] },
  flat:       { marginTop: 0 },
  choice:     { flexDirection: 'row', alignItems: 'center', gap: space[8], minHeight: TAP },
})
