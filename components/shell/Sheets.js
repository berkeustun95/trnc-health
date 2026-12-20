import { useEffect, useState } from 'react'
import { View, Text, TouchableOpacity, ScrollView, Linking, StyleSheet, Switch, useWindowDimensions } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import Constants from 'expo-constants'
import * as Updates from 'expo-updates'
import { colors, category, type, radii, press, TAP } from '../../constants/theme'
import { t, LANGUAGES } from '../../constants/i18n'
import { MODULE_FLAGS } from '../../constants/flags'
import { MUNICIPALITIES } from '../../constants/municipalities'
import { BottomSheet, CategoryIcon, IconButton } from '../ui'
import { SAMPLE_ENABLED, SAMPLE_TITLE, useSampleLive, setSampleLive } from '../../utils/sampleLiveEvent'
import { SAMPLE_GISE_ENABLED, useSampleGiseHide, setSampleGiseHide } from '../../utils/sampleGiseHide'
import { AGE_PREVIEW_ENABLED, requestAgeSheet } from '../../utils/orgAgePreview'
import { ORG_STATE_PREVIEW_ENABLED, useOrgStatePreview, setOrgStatePreview } from '../../utils/orgStatePreview'

// The shell's three popups, now BottomSheets (redesign Slice 2): emergency, municipal and
// language — plus About, which was an English-only Alert.

// ─── Emergency ───────────────────────────────────────────────────────────────
// ⚠ THIS SHEET IS THE ESCAPE FROM THE FORCE-UPDATE BLOCK. App.js derives the block from
//   `showEmergencyModal`, so opening this hides the force modal and closing it brings it
//   back. The state flag is unchanged; only the surface is new. The force tier still needs
//   its device pass on BOTH platforms before blocking is ever switched on (CLAUDE.md).
const EMERGENCY = [
  { key: 'menuPolice',     number: '155', icon: 'shield-outline' },
  { key: 'menuAmbulance',  number: '112', icon: 'medkit-outline' },
  { key: 'menuFire',       number: '199', icon: 'flame-outline' },
  { key: 'menuCoastGuard', number: '158', icon: 'boat-outline' },
  { key: 'menuCWRI',       number: '+905488111190', icon: 'paw-outline', subKey: 'menuCWRISubtitle' },
]

export function EmergencySheet({ visible, onClose, lang, onShowTowing }) {
  const call = number => { onClose(); Linking.openURL(`tel:${number}`).catch(() => {}) }
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('menuEmergency', lang)} lang={lang}>
      <Text style={s.sub}>{t('emergencySubtitle', lang)}</Text>
      {EMERGENCY.map(e => {
        const label = t(e.key, lang)
        return (
          <View key={e.number} style={s.row}>
            <CategoryIcon icon={e.icon} category="health" size={40} />
            <View style={s.rowText}>
              <Text style={s.rowTitle}>{label}</Text>
              {!!e.subKey && <Text style={s.rowSub}>{t(e.subKey, lang)}</Text>}
              <Text style={s.number}>{e.number}</Text>
            </View>
            <TouchableOpacity style={s.callBtn} activeOpacity={press.small} onPress={() => call(e.number)}
              accessibilityRole="button"
              accessibilityLabel={t('hrCallA11y', lang).replace('{label}', label).replace('{number}', e.number)}>
              <Ionicons name="call" size={20} color={colors.onPrimary} />
            </TouchableOpacity>
          </View>
        )
      })}
      {/* Towing sits AFTER the state numbers, never among them: 155/112/199/158 are
          life-safety lines and nothing commercial may appear above them. */}
      {MODULE_FLAGS.towing && (
        <TouchableOpacity style={[s.row, s.towRow]} activeOpacity={press.small}
          onPress={() => { onClose(); onShowTowing?.() }} accessibilityRole="button">
          <CategoryIcon icon="car-outline" category="city" size={40} />
          <View style={s.rowText}>
            <Text style={s.rowTitle}>{t('menuTowing', lang)}</Text>
            <Text style={s.rowSub}>{t('towingFromEmergencySub', lang)}</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
        </TouchableOpacity>
      )}
    </BottomSheet>
  )
}

// ─── Municipalities ──────────────────────────────────────────────────────────
export function MunicipalSheet({ visible, onClose, lang }) {
  const { height } = useWindowDimensions()
  const [open, setOpen] = useState(null)
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('menuMunicipalities', lang)} lang={lang}>
      <Text style={s.sub}>{t('hrMuniUnion', lang)}</Text>
      <ScrollView style={{ maxHeight: height * 0.6 }} showsVerticalScrollIndicator={false}>
        {MUNICIPALITIES.map(({ name, phone, mapQuery }) => {
          const expanded = open === name
          return (
            <View key={name} style={s.muniItem}>
              <View style={s.row}>
                <TouchableOpacity style={[s.rowText, s.muniName]} activeOpacity={press.small}
                  onPress={() => setOpen(expanded ? null : name)} accessibilityRole="button"
                  accessibilityState={{ expanded }} accessibilityLabel={t('hrMuniHoursA11y', lang).replace('{name}', name)}>
                  <Text style={s.rowTitle}>{name}</Text>
                  <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textSecondary} />
                </TouchableOpacity>
                <IconButton icon="map-outline" variant="soft" color={colors.textPrimary}
                  onPress={() => Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery)}`).catch(() => {})}
                  accessibilityLabel={t('hrMuniMapA11y', lang).replace('{name}', name)} />
                <IconButton icon="call" variant="soft" color={colors.primaryDark}
                  onPress={() => { onClose(); Linking.openURL(`tel:${phone}`).catch(() => {}) }}
                  accessibilityLabel={t('hrMuniCallA11y', lang).replace('{name}', name)} />
              </View>
              {expanded && (
                <View style={s.hours}>
                  <Ionicons name="time-outline" size={14} color={colors.primaryDark} style={{ marginTop: 2 }} />
                  <View>
                    <Text style={s.hoursText}>{t('hrMuniHoursWeek', lang)}</Text>
                    <Text style={s.hoursText}>{t('hrMuniHoursThu', lang)}</Text>
                    <Text style={s.hoursText}>{t('hrMuniHoursWeekend', lang)}</Text>
                  </View>
                </View>
              )}
            </View>
          )
        })}
      </ScrollView>
    </BottomSheet>
  )
}

// ─── Language ────────────────────────────────────────────────────────────────
// One setting, one behaviour: onSelect is App.js's selectLang, which applies immediately
// (AsyncStorage + profile row), whether opened from Profil or anywhere else.
export function LanguageSheet({ visible, onClose, lang, onSelect }) {
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('menuLanguage', lang)} lang={lang}>
      {LANGUAGES.map(({ key, label }) => {
        const active = lang === key
        return (
          <TouchableOpacity key={key} style={[s.row, s.langRow]} activeOpacity={press.small} onPress={() => onSelect(key)}
            accessibilityRole="radio" accessibilityState={{ selected: active }}>
            <Text style={[s.rowTitle, active && { color: colors.primaryDark }]}>{label}</Text>
            {active && <Ionicons name="checkmark" size={20} color={colors.primaryDark} />}
          </TouchableOpacity>
        )
      })}
    </BottomSheet>
  )
}

// ADA Preview only: why an OTA did not apply (no device logs from TestFlight testers otherwise).
const IS_PREVIEW = Constants.expoConfig?.extra?.appVariant === 'preview'
function useUpdatesDiagnostics(visible) {
  const [text, setText] = useState(null)
  useEffect(() => {
    if (!IS_PREVIEW || !visible) return
    const head = `${Updates.channel ?? '?'} · ${Updates.runtimeVersion ?? '?'}${Updates.isEmergencyLaunch ? ` · EMERGENCY: ${Updates.emergencyLaunchReason ?? ''}` : ''}`
    Updates.readLogEntriesAsync(24 * 3600 * 1000)
      .then(entries => {
        const bad = entries.filter(e => e.level === 'error' || e.level === 'fatal' || e.level === 'warn').slice(-3)
        setText([head, ...bad.map(e => `${e.code}: ${e.message}`.slice(0, 160))].join('\n'))
      })
      .catch(e => setText(`${head}\nlog: ${e.message}`))
  }, [visible])
  return text
}

// ─── About ───────────────────────────────────────────────────────────────────
// The real version and the PLATFORM update id (first 8 chars — the one the About screen has
// always quoted, never the EAS group id), or "Built-in" when running the embedded bundle.
export function AboutSheet({ visible, onClose, lang }) {
  const version = Constants.expoConfig?.version ?? '—'
  const update = !Updates.isEmbeddedLaunch && Updates.updateId ? Updates.updateId.slice(0, 8) : t('hrAboutEmbedded', lang)
  const diag = useUpdatesDiagnostics(visible)
  const { height } = useWindowDimensions()
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('menuAbout', lang)} lang={lang}>
      {/* Scrolls: with the Preview test rows the content is taller than the sheet, and the last row ran under Android's navigation bar. */}
      <ScrollView style={{ maxHeight: height * 0.7 }} showsVerticalScrollIndicator={false}>
      <Text style={s.aboutBody}>{t('aboutDescription', lang)}</Text>
      <View style={s.kv}><Text style={s.k}>{t('hrAboutVersion', lang)}</Text><Text style={s.v} selectable>{version}</Text></View>
      <View style={s.kv}><Text style={s.k}>{t('hrAboutUpdate', lang)}</Text><Text style={s.v} selectable>{update}</Text></View>
      {diag ? <Text style={s.sub} selectable>{diag}</Text> : null}
      {SAMPLE_ENABLED ? <SampleLiveSwitch /> : null}
      {SAMPLE_GISE_ENABLED ? <SampleGiseSwitch /> : null}
      {AGE_PREVIEW_ENABLED ? <AgeSheetButtons onClose={onClose} /> : null}
      {ORG_STATE_PREVIEW_ENABLED ? <OrgStateButtons /> : null}
      </ScrollView>
    </BottomSheet>
  )
}

// ADA Preview only (utils/orgAgePreview.js): opens E1 / E2 without changing the account. Turkish only, never in the store app.
function AgeSheetButtons({ onClose }) {
  const open = kind => { onClose(); setTimeout(() => requestAgeSheet(kind), 350) }
  return (
    <View style={s.testRow}>
      <View style={s.rowText}>
        <Text style={s.k}>Organizatör yaş sayfaları (test)</Text>
        <Text style={s.sub}>Hesabı değiştirmeden açar.</Text>
      </View>
      <TouchableOpacity onPress={() => open('adult')} style={s.testBtn} accessibilityRole="button" accessibilityLabel="E1 göster (test)">
        <Text style={s.testBtnText}>E1</Text>
      </TouchableOpacity>
      <TouchableOpacity onPress={() => open('nodob')} style={s.testBtn} accessibilityRole="button" accessibilityLabel="E2 göster (test)">
        <Text style={s.testBtnText}>E2</Text>
      </TouchableOpacity>
    </View>
  )
}

// ADA Preview only (utils/orgStatePreview.js): shows organiser states that need an admin action, without any server call. Turkish only, never in the store app.
const ORG_STATE_BUTTONS = [['zero', 'Sınırda'], ['brake', 'Fren'], ['fix', 'Düzeltme'], ['fixmulti', 'Çoklu düzeltme'], ['editlive', 'Düzenleme'], ['hidden', 'Görünmüyor'], ['removed', 'Kaldırıldı']]
function OrgStateButtons() {
  const on = useOrgStatePreview()
  return (
    <View style={[s.testRow, { flexWrap: 'wrap' }]}>
      <View style={[s.rowText, { flexBasis: '100%' }]}>
        <Text style={s.k}>Organizatör durumları (test)</Text>
        <Text style={s.sub}>Etkinliklerim'de örnek gösterir, sunucuya bir şey göndermez.</Text>
      </View>
      {ORG_STATE_BUTTONS.map(([kind, label]) => (
        <TouchableOpacity key={kind} onPress={() => setOrgStatePreview(kind)} style={[s.testBtn, { paddingHorizontal: 12 }, on === kind && s.testBtnOn]} accessibilityRole="button"
          accessibilityState={{ selected: on === kind }} accessibilityLabel={`${label} (test)`}>
          <Text style={s.testBtnText}>{label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  )
}

// ADA Preview only (utils/sampleLiveEvent.js): a Preview test tool, Turkish only, never in the store app.
function SampleLiveSwitch() {
  const on = useSampleLive()
  return (
    <View style={s.kv}>
      <View style={s.rowText}>
        <Text style={s.k}>Örnek Şimdi etkinliği (test)</Text>
        <Text style={s.sub}>{`Keşfet haritasında Lefkoşa'da "${SAMPLE_TITLE}". Uygulama kapanınca kapanır.`}</Text>
      </View>
      <Switch value={on} onValueChange={setSampleLive} accessibilityLabel="Örnek Şimdi etkinliği (test)" />
    </View>
  )
}

// ADA Preview only (utils/sampleGiseHide.js): Events 2C sample data (hidden + cancelled plan, auto hide, one local notification).
function SampleGiseSwitch() {
  const on = useSampleGiseHide()
  return (
    <View style={s.kv}>
      <View style={s.rowText}>
        <Text style={s.k}>Örnek Gişe'den kalkan etkinlik (test)</Text>
        <Text style={s.sub}>Planlarım'da bir uyarılı ve bir iptal edilen plan, admin Gizlenen'de bir otomatik gizleme, bir yerel bildirim. Uygulama kapanınca kapanır.</Text>
      </View>
      <Switch value={on} onValueChange={setSampleGiseHide} accessibilityLabel="Örnek Gişe'den kalkan etkinlik (test)" />
    </View>
  )
}

const s = StyleSheet.create({
  sub:       { ...type.small, color: colors.textSecondary, marginBottom: 8 },
  row:       { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: TAP + 12, paddingVertical: 6 },
  towRow:    { marginTop: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider, paddingTop: 12 },
  rowText:   { flex: 1 },
  rowTitle:  { ...type.rowTitle, color: colors.textPrimary },
  rowSub:    { ...type.small, color: colors.textSecondary },
  number:    { ...type.body, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary, marginTop: 1 },
  // 48pt filled call button: the primary action of every row, labelled for screen readers.
  callBtn:   { width: 48, height: 48, borderRadius: 24, backgroundColor: category.health.ink,
               justifyContent: 'center', alignItems: 'center' },
  muniItem:  { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider },
  muniName:  { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: TAP },
  hours:     { flexDirection: 'row', gap: 8, backgroundColor: colors.primaryLight, borderRadius: radii.md,
               padding: 10, marginBottom: 10 },
  hoursText: { ...type.small, color: colors.primaryDark },
  langRow:   { justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider },
  aboutBody: { ...type.body, color: colors.textSecondary, marginBottom: 16 },
  kv:        { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 12,
               borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  k:         { ...type.body, color: colors.textSecondary },
  v:         { ...type.body, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  testRow:   { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  testBtn:   { minWidth: TAP, minHeight: TAP, borderRadius: radii.md, borderWidth: 1, borderColor: colors.primary,
               backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  testBtnOn:   { backgroundColor: colors.primaryLight },
  testBtnText: { ...type.body, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },
})
