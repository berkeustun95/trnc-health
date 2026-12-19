// Düzeltme istendi (events organiser slice 3, screen 5): the ADA team asked for a fix. Approved board V3Fix, ONE item: a red-tint "ADA ekibinden
// not" with the reason, "everything else is fine", a jump button, the other rows with a teal tick, "Etkinliği iptal et", and the sticky
// "Düzelt ve tekrar gönder". `items` = fix_items ({ field, reason_key, note }); one item or several (boards M1 / M1b / M1c: one line per item in page order,
// a changed item dimmed with a tick and "Değiştirildi", one button to the next open item, "Diğer" with its tick). It only draws and calls back: the form screen owns the server calls.
import { View, Text, ScrollView, TouchableOpacity, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { PageCanvas, Button, IconButton } from '../ui'
import { colors, type, radii, font, elevation, press, TAP } from '../../constants/theme'
import { t, tCount, hasOwnTranslation } from '../../constants/i18n'
import { dateLineOf } from '../../utils/myEvents'
import { formatOrganiserPrice } from '../../utils/eventDraft'
import { fixFieldKey, sortFixItems, nextOpenItem, fixReasonText } from '../../utils/orgSend'

// The summary rows and the fix fields that sit on them.
const CAT_LABEL = { music: 'catMusic', nightlife: 'catNightlife', sports: 'catSports', arts: 'catArts', family: 'catFamily', other: 'catOther' }
const ROWS = [
  { key: 'category', label: 'evOrgFCategory', fields: ['category'] },
  { key: 'title', label: 'evOrgFTitle', fields: ['title'] },
  { key: 'start', label: 'evOrgFStart', fields: ['start'] },
  { key: 'venue', label: 'evOrgFVenue', fields: ['venue', 'hint'] },
  { key: 'price', label: 'evOrgFPrice', fields: ['price', 'ticket'] },
  { key: 'organiser', label: 'evOrgFOrganiser', fields: ['organiser'] },
  { key: 'genre', label: 'evOrgGenreRow', fields: ['genre'] },
  { key: 'performers', label: 'evOrgPerfRow', fields: ['performers'] },
  { key: 'photos', label: 'evOrgPhotosTitle', fields: ['poster', 'photos'] },
  { key: 'description', label: 'evOrgAbout', fields: ['description'] },
]

function valueOf(key, raw, lang) {
  switch (key) {
    case 'category': return CAT_LABEL[raw?.category] ? t(CAT_LABEL[raw.category], lang) : ''
    case 'genre': return raw?.music_genre ? String(raw.music_genre).replace(/_/g, ' ') : ''
    case 'performers': return Array.isArray(raw?.performers) ? raw.performers.join(', ') : ''
    case 'description': return String(raw?.description ?? '').trim().slice(0, 80)
    case 'title': return String(raw?.title ?? '').trim()
    case 'start': return raw?.start_date ? dateLineOf(raw.start_date, lang) : ''
    case 'venue': return String(raw?.venue_name ?? '').trim()
    case 'price': return raw?.is_free === true ? t('evOrgPriceFree', lang) : raw?.is_free === false ? formatOrganiserPrice(raw.price_amount, raw.price_currency) : ''
    case 'organiser': return String(raw?.organizer_name ?? '').trim()
    case 'photos': return Array.isArray(raw?.photos) && raw.photos.length ? tCount('evOrgPhotoCount', raw.photos.length, lang) : ''
    default: return ''
  }
}

// An item's line: field name · reason, dimmed with a teal tick and "Değiştirildi" once its field changed.
function ItemLine({ item, lang, changed, otherFixed, busy, onToggleOther }) {
  const reason = fixReasonText(item, k => hasOwnTranslation(k, lang), k => t(k, lang), lang) || t('evOrgFixGeneric', lang)
  const isOther = item.field === 'other'
  const done = isOther ? !!otherFixed : changed
  return (
    <View style={s.item}>
      <Ionicons name={done ? 'checkmark-circle' : 'ellipse-outline'} size={22} color={done ? colors.primary : colors.dangerInk} accessibilityElementsHidden importantForAccessibility="no" />
      <View style={s.rowBody}>
        <Text style={[s.itemField, done && s.itemTextDone]}>{t(fixFieldKey(item.field), lang)}{!isOther || reason ? ' · ' : ''}<Text style={[s.itemReason, done && s.itemTextDone]}>{reason}</Text></Text>
        {!isOther && done && <Text style={s.changed}>{t('evOrgChanged', lang)}</Text>}
        {isOther && (
          <TouchableOpacity onPress={onToggleOther} disabled={busy} style={s.check} activeOpacity={press.small} accessibilityRole="checkbox" accessibilityState={{ checked: !!otherFixed }}>
            <Ionicons name={otherFixed ? 'checkbox' : 'square-outline'} size={24} color={otherFixed ? colors.primary : colors.dangerInk} />
            <Text style={s.checkText}>{t('evOrgFixedIt', lang)}</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  )
}

export default function OrganiserFixView({
  lang, raw, items, changed = [], hasLimit, canCancel, busy, errText, otherFixed,
  onJump, onToggleOther, onResend, onCancel, onBack,
}) {
  const insets = useSafeAreaInsets()
  const list = sortFixItems(items)
  const shown = list.length ? list : [{ field: 'other', note: '' }]
  const multi = shown.length > 1
  const next = nextOpenItem(shown, changed, otherFixed)
  const anyDone = shown.some(i => (i.field === 'other' ? otherFixed : changed.includes(i.field)))
  const jumpLabel = !next || next.field === 'other' ? null
    : anyDone ? t('evOrgFixNext', lang).replace('{field}', t(fixFieldKey(next.field), lang))
    : next.field === 'poster' || next.field === 'photos' ? t('evOrgFixJumpPoster', lang) : t('evOrgFixJump', lang)
  const openFields = shown.filter(i => i.field !== 'other' && !changed.includes(i.field)).map(i => i.field)
  // An open item with no summary row (Diğer, or a field this screen does not know) gets a red row of its own, so a tick never says "fine" about it.
  const strays = shown.filter(i => !ROWS.some(r => r.fields.includes(i.field)) && (i.field === 'other' ? !otherFixed : !changed.includes(i.field)))
  return (
    <View style={StyleSheet.absoluteFill}>
      <PageCanvas>
        <ScrollView contentContainerStyle={[s.content, { paddingTop: insets.top + 64 }]} showsVerticalScrollIndicator={false}>
          <View style={s.pill}><Text style={s.pillText}>{t('evOrgSFix', lang)}</Text></View>
          <View style={s.noteCard}>
            <View style={s.noteHead}>
              <Ionicons name="chatbubble-ellipses-outline" size={18} color={colors.dangerInk} />
              <Text style={s.noteTitle} accessibilityRole="header">{t('evOrgFixNoteTitle', lang)}</Text>
            </View>
            {multi && <Text style={s.noteCount}>{tCount('evOrgFixCount', shown.length, lang)}</Text>}
            {shown.map((it, i) => (
              <ItemLine key={`${i}:${it.field}:${it.reason_key ?? ''}`} item={it} lang={lang} changed={changed.includes(it.field)} otherFixed={otherFixed} busy={busy} onToggleOther={onToggleOther} />
            ))}
            {!multi && <Text style={s.noteRest}>{t('evOrgFixRestOk', lang)}</Text>}
            {!!jumpLabel && <Button title={jumpLabel} variant="outline" onPress={() => onJump?.(next)} disabled={busy} wrap fullWidth style={{ marginTop: 12 }} />}
          </View>
          <View style={s.rows}>
            {ROWS.map((r, i) => {
              const flagged = r.fields.some(f => openFields.includes(f))
              const reasonItem = shown.find(it => r.fields.includes(it.field) && openFields.includes(it.field))
              const v = valueOf(r.key, raw, lang)
              return (
                <View key={r.key} style={[s.row, i > 0 && s.rowDivider]}>
                  <Ionicons name={flagged ? 'alert-circle' : 'checkmark-circle'} size={22} color={flagged ? colors.dangerInk : colors.primary} accessibilityElementsHidden importantForAccessibility="no" />
                  <View style={s.rowBody}>
                    <Text style={s.rowLabel} numberOfLines={1}>{t(r.label, lang)}</Text>
                    {!!v && <Text style={[s.rowValue, flagged && { color: colors.dangerInk }]} numberOfLines={2}>{v}</Text>}
                    {flagged && !!reasonItem && <Text style={s.rowReason} numberOfLines={2}>{fixReasonText(reasonItem, k => hasOwnTranslation(k, lang), k => t(k, lang), lang) || t('evOrgFixGeneric', lang)}</Text>}
                  </View>
                  {flagged && (
                    <TouchableOpacity onPress={() => onJump?.(reasonItem)} disabled={busy} style={s.chip} activeOpacity={press.small} accessibilityRole="button"
                      accessibilityLabel={`${t('evOrgFixCta', lang)}: ${t(r.label, lang)}`}>
                      <Text style={s.chipText}>{t('evOrgFixCta', lang)}</Text>
                    </TouchableOpacity>
                  )}
                </View>
              )
            })}
            {strays.map((it, i) => (
              <View key={`stray:${i}:${it.field}`} style={[s.row, s.rowDivider]}>
                <Ionicons name="alert-circle" size={22} color={colors.dangerInk} accessibilityElementsHidden importantForAccessibility="no" />
                <View style={s.rowBody}>
                  <Text style={s.rowLabel} numberOfLines={1}>{t(fixFieldKey(it.field), lang)}</Text>
                  <Text style={s.rowReason} numberOfLines={3}>{fixReasonText(it, k => hasOwnTranslation(k, lang), k => t(k, lang), lang) || t('evOrgFixGeneric', lang)}</Text>
                </View>
              </View>
            ))}
          </View>
          {canCancel && (
            <TouchableOpacity onPress={onCancel} disabled={busy} style={s.link} activeOpacity={press.small} accessibilityRole="button">
              <Ionicons name="close-circle-outline" size={18} color={colors.dangerInk} accessibilityElementsHidden importantForAccessibility="no" />
              <Text style={s.linkText}>{t('evOrgCancelEvent', lang)}</Text>
            </TouchableOpacity>
          )}
        </ScrollView>
        <View style={[s.bar, { paddingBottom: Math.max(insets.bottom, 12) + 4 }]}>
          {!!errText && <Text style={s.barErr} accessibilityRole="alert">{errText}</Text>}
          <Button title={t('evOrgFixResend', lang)} onPress={onResend} loading={busy} fullWidth wrap size="lg" />
          {hasLimit && <Text style={s.barHint}>{t('evOrgFixFree', lang)}</Text>}
        </View>
        <IconButton icon="close" variant="frosted" iconSize={22} onPress={onBack} accessibilityLabel={t('uiClose', lang)} style={[s.close, { top: insets.top + 8 }]} />
      </PageCanvas>
    </View>
  )
}

const s = StyleSheet.create({
  content:   { paddingHorizontal: 16, paddingBottom: 24, gap: 12 },
  close:     { position: 'absolute', left: 12, width: 44, height: 44, borderRadius: 22 },
  pill:      { alignSelf: 'flex-start', minHeight: 28, paddingHorizontal: 12, borderRadius: 14, backgroundColor: colors.dangerLight, justifyContent: 'center' },
  pillText:  { ...type.meta, fontFamily: font.semibold, color: colors.dangerInk },
  noteCard:  { backgroundColor: colors.dangerLight, borderRadius: radii.card, padding: 16 },
  noteHead:  { flexDirection: 'row', alignItems: 'center', gap: 8 },
  noteCount: { ...type.rowTitle, color: colors.textPrimary, marginTop: 8 },
  item:      { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 10 },
  itemTextDone: { color: colors.textSecondary },
  itemField: { ...type.small, fontFamily: font.bold, color: colors.textPrimary },
  itemReason:{ fontFamily: font.regular, color: colors.textPrimary },
  changed:   { ...type.meta, fontFamily: font.semibold, color: colors.primaryDark, marginTop: 2 },
  rowReason: { ...type.small, color: colors.dangerInk, marginTop: 2 },
  chip:      { minHeight: TAP, minWidth: TAP, paddingHorizontal: 12, borderRadius: 16, backgroundColor: colors.dangerLight, alignItems: 'center', justifyContent: 'center' },
  chipText:  { ...type.meta, fontFamily: font.semibold, color: colors.dangerInk },
  barErr:    { ...type.small, fontFamily: font.semibold, color: colors.dangerInk, marginBottom: 8 },
  noteTitle: { ...type.small, fontFamily: font.bold, color: colors.dangerInk },
  noteRest:  { ...type.small, color: colors.textSecondary, marginTop: 8 },
  check:     { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: TAP, marginTop: 8 },
  checkText: { ...type.body, fontFamily: font.semibold, color: colors.textPrimary, flexShrink: 1 },
  rows:      { backgroundColor: colors.card, borderRadius: radii.card, paddingHorizontal: 14, ...elevation.card },
  row:       { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 10 },
  rowDivider:{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  rowBody:   { flex: 1, minWidth: 0 },
  rowLabel:  { ...type.meta, color: colors.textSecondary },
  rowValue:  { ...type.rowTitle, color: colors.textPrimary },
  link:      { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: TAP, alignSelf: 'flex-start', paddingHorizontal: 12 },
  linkText:  { ...type.small, fontFamily: font.semibold, color: colors.dangerInk },
  bar:       { flexShrink: 0, backgroundColor: colors.card, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  barHint:   { ...type.small, color: colors.textSecondary, textAlign: 'center', marginTop: 6 },
})
