import { useState, useEffect, useRef } from 'react'
import { View, Text, TextInput, ScrollView, TouchableOpacity, Linking, StyleSheet } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../lib/supabase'
import { ScreenHeader, PageCanvas, Button, BottomSheet, InlineAlert } from '../components/ui'
import KeyboardAwareForm from '../components/KeyboardAwareForm'
import { colors, type, radii, font, elevation, press, TAP, listBottomPad } from '../constants/theme'
import { t } from '../constants/i18n'
import { REGION_LABEL_KEY } from '../constants/regions'
import { ORGANISER_TERMS_VERSION, needsOrganiserTerms } from '../constants/legal'
import { organiserErrorKind } from '../utils/organiserErrors'
import { normalizeLinkCode, formatLinkCode, LINK_CODE_MIN } from '../utils/placeLink'

// ─── İşletmeni bağla (events organiser, slice 1) ────────────────────────────────────────────────────
// Two ways in on one screen: a code from the ADA team (filled in by the QR link, ada://isletme-bagla/<code>), or WhatsApp proof for a
// place with no code. The WhatsApp path stores no phone number and no message text anywhere: the number is read, the link opened, both
// forgotten. The code lives in this screen's state only and is never logged.

const SEARCH_MIN = 2
const SEARCH_LIMIT = 20

function Illustration() {
  return (
    <View style={s.illus} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={s.illusGround} />
      <View style={s.illusItem}><Ionicons name="storefront-outline" size={44} color={colors.primary} /></View>
      <View style={s.illusDash} />
      <View style={s.illusItem}>
        <Ionicons name="phone-portrait-outline" size={44} color={colors.textPrimary} />
        <View style={s.illusCheck}><Ionicons name="checkmark" size={14} color={colors.onPrimary} /></View>
      </View>
    </View>
  )
}

// A place the search found: name and its district. Defined outside the screen.
function PlaceResult({ place, on, lang, onPress }) {
  const region = REGION_LABEL_KEY[place.region] ? t(REGION_LABEL_KEY[place.region], lang) : ''
  return (
    <TouchableOpacity style={[s.result, on && s.resultOn]} onPress={onPress} activeOpacity={press.small}
      accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={region ? `${place.name}, ${region}` : place.name}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={s.resultName} numberOfLines={1}>{place.name}</Text>
        {!!region && <Text style={s.resultMeta} numberOfLines={1}>{region}</Text>}
      </View>
      {on && <Ionicons name="checkmark-circle" size={20} color={colors.primary} />}
    </TouchableOpacity>
  )
}

export default function LinkPlaceScreen({ session, lang, initialCode = '', onBack, onLinked }) {
  const insets = useSafeAreaInsets()
  const uid = session?.user?.id
  const [code, setCode] = useState(() => formatLinkCode(initialCode))
  const [codeErr, setCodeErr] = useState(null)       // i18n key
  const [busy, setBusy] = useState(false)
  const [needsTerms, setNeedsTerms] = useState(true)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState(null)       // null = not searched, [] = none found
  const [picked, setPicked] = useState(null)         // { id, name, region }
  const [waBusy, setWaBusy] = useState(false)
  const [waMsg, setWaMsg] = useState(null)           // { key, ok }
  const [sheet, setSheet] = useState(null)           // 'adult' | 'banned' | null
  const searchSeq = useRef(0)

  // The rules line shows until the account has accepted the current organiser terms. Unknown (read failed) = still needed.
  useEffect(() => {
    let gone = false
    ;(async () => {
      try {
        const { data, error } = await supabase.from('profiles').select('organiser_terms_at, organiser_terms_version').eq('id', uid).maybeSingle()
        if (!gone && !error && data) setNeedsTerms(needsOrganiserTerms(data.organiser_terms_at, data.organiser_terms_version))
      } catch { /* the line stays shown */ }
    })()
    return () => { gone = true }
  }, [uid])

  // A second deep link while this screen is open: show its code.
  useEffect(() => { if (initialCode) { setCode(formatLinkCode(initialCode)); setCodeErr(null) } }, [initialCode])

  // Search active Keşfet places by name, after a short pause in typing.
  useEffect(() => {
    const q = query.trim().replace(/[%_\\]/g, ' ').replace(/\s+/g, ' ')
    if (picked || Array.from(q).length < SEARCH_MIN) { setResults(null); return }
    const seq = ++searchSeq.current
    const timer = setTimeout(async () => {
      try {
        const { data, error } = await supabase.from('places').select('id, name, region').eq('status', 'active')
          .ilike('name', `%${q}%`).order('name').limit(SEARCH_LIMIT)
        if (seq !== searchSeq.current) return
        setResults(error ? null : Array.isArray(data) ? data : [])
        if (error) setWaMsg({ key: 'evOrgConnErr', ok: false })
      } catch { if (seq === searchSeq.current) { setResults(null); setWaMsg({ key: 'evOrgConnErr', ok: false }) } }
    }, 300)
    return () => clearTimeout(timer)
  }, [query, picked])

  function fail(e, fallbackKey) {
    const kind = organiserErrorKind(e)
    if (kind === 'adult') { setSheet('adult'); return null }
    if (kind === 'banned') { setSheet('banned'); return null }
    return kind === 'closed' ? 'evOrgErrClosed' : kind === 'net' ? 'evOrgConnErr' : fallbackKey
  }

  // The rules line promises that continuing accepts the organiser terms: record them BEFORE the link call; a failure stops the action.
  async function acceptTerms() {
    if (!needsTerms) return
    const { error } = await supabase.rpc('accept_organiser_terms', { p_version: ORGANISER_TERMS_VERSION })
    if (error) throw error
    setNeedsTerms(false)
  }

  async function link() {
    if (busy) return
    setCodeErr(null)
    if (normalizeLinkCode(code).length < LINK_CODE_MIN) { setCodeErr('evOrgCodeBad'); return }
    setBusy(true)
    try {
      await acceptTerms()
      const { data, error } = await supabase.rpc('redeem_place_link_code', { p_code: code })
      if (error) throw error
      if (data?.ok === true && data.place_id) {
        setBusy(false)
        onLinked?.({ place_id: data.place_id, name: data.name })
        return
      }
      setCodeErr(data?.reason === 'too_many' ? 'evOrgCodeTooMany' : 'evOrgCodeBad')
    } catch (e) { setCodeErr(fail(e, 'evOrgSomethingErr')) }
    setBusy(false)
  }

  async function verifyOnWhatsApp() {
    if (!picked || waBusy) return
    setWaBusy(true); setWaMsg(null)
    try {
      // The number first: with none set there is nothing to send to, so no request is made.
      const cfg = await supabase.from('app_public_config').select('value').eq('key', 'ada_whatsapp').maybeSingle()
      if (cfg.error) throw cfg.error
      const digits = String(cfg.data?.value ?? '').replace(/\D/g, '')
      if (!digits) { setWaMsg({ key: 'evOrgWaOff', ok: false }); setWaBusy(false); return }
      await acceptTerms()
      const { data, error } = await supabase.rpc('request_place_link', { p_place_id: picked.id })
      if (error) throw error
      if (data?.ok !== true || !data.code) {
        setWaMsg({ key: data?.reason === 'too_many_open' ? 'evOrgWaTooMany' : 'evOrgWaUnavailable', ok: false })
        setWaBusy(false)
        return
      }
      const text = t('evOrgWaMsg', lang).replace(/\{(place|code)\}/g, (_, k) => (k === 'place' ? picked.name : data.code))
      try {
        await Linking.openURL(`https://wa.me/${digits}?text=${encodeURIComponent(text)}`)
        setWaMsg({ key: 'evOrgWaNext', ok: true })
      } catch { setWaMsg({ key: 'evOrgWaOff', ok: false }) }
    } catch (e) {
      const key = fail(e, 'evOrgSomethingErr')
      if (key) setWaMsg({ key, ok: false })
    }
    setWaBusy(false)
  }

  function pick(p) { setPicked(p); setQuery(p.name); setResults(null); setWaMsg(null) }
  function onQuery(v) { setQuery(v); if (picked) setPicked(null); if (waMsg) setWaMsg(null) }

  return (
    <PageCanvas>
      <SafeAreaView style={s.safe} edges={['top']}>
        <View style={s.headerWrap}><ScreenHeader title={t('evOrgLinkRow', lang)} onBack={onBack} lang={lang} /></View>
        <KeyboardAwareForm>
          <ScrollView style={s.scroll} contentContainerStyle={[s.content, { paddingBottom: listBottomPad(insets) }]}
            keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>

            <View style={s.card0}>
              <Illustration />
              <View style={s.intro}>
                <Text style={s.head} accessibilityRole="header">{t('evOrgLinkHead', lang)}</Text>
                <Text style={s.introText}>{t('evOrgLinkIntro', lang)}</Text>
              </View>
            </View>

            <View style={s.card}>
              <Text style={s.cardTitle}>{t('evOrgLinkCodeQ', lang)}</Text>
              <View style={{ gap: 6 }}>
                <Text style={s.label}>{t('evOrgLinkCodeLabel', lang)}</Text>
                <TextInput
                  style={[s.codeInput, !!codeErr && s.codeInputBad]} value={code}
                  onChangeText={v => { setCode(v.toUpperCase()); if (codeErr) setCodeErr(null) }}
                  autoCapitalize="characters" autoCorrect={false} autoComplete="off" spellCheck={false} maxLength={32}
                  returnKeyType="done" onSubmitEditing={link} accessibilityLabel={t('evOrgLinkCodeLabel', lang)}
                />
                {!!codeErr
                  ? <InlineAlert message={t(codeErr, lang)} />
                  : <Text style={s.hint}>{t('evOrgLinkCodeHint', lang)}</Text>}
              </View>
              {needsTerms && <Text style={s.hint}>{t('evOrgLinkRules', lang)}</Text>}
              <Button title={t('evOrgLinkBtn', lang)} size="lg" onPress={link} loading={busy} disabled={!code.trim()} fullWidth />
            </View>

            <View style={s.orRow}>
              <View style={s.orLine} /><Text style={s.orText}>{t('evOrgOr', lang)}</Text><View style={s.orLine} />
            </View>

            <View style={s.card}>
              <View style={s.waHead}>
                <View style={s.waWell}><Ionicons name="logo-whatsapp" size={20} color={colors.primaryDark} /></View>
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={s.cardTitle}>{t('evOrgNoCodeQ', lang)}</Text>
                  <Text style={s.waBody}>{t('evOrgNoCodeBody', lang)}</Text>
                </View>
              </View>
              <View style={s.searchWrap}>
                <Ionicons name="search" size={18} color={colors.textSecondary} style={s.searchIcon} />
                <TextInput style={s.searchInput} value={query} onChangeText={onQuery} placeholder={t('evOrgSearchPlace', lang)}
                  placeholderTextColor={colors.textSecondary} autoCorrect={false} returnKeyType="search"
                  accessibilityLabel={t('evOrgSearchPlace', lang)} />
              </View>
              {results && results.length > 0 && (
                <View style={{ gap: 6 }}>
                  {results.map(p => <PlaceResult key={p.id} place={p} on={picked?.id === p.id} lang={lang} onPress={() => pick(p)} />)}
                </View>
              )}
              {results && results.length === 0 && <Text style={s.hint}>{t('evOrgSearchNone', lang)}</Text>}
              {!!waMsg && (waMsg.ok
                ? <Text style={s.hint} accessibilityLiveRegion="polite">{t(waMsg.key, lang)}</Text>
                : <InlineAlert message={t(waMsg.key, lang)} />)}
              {needsTerms && <Text style={s.hint}>{t('evOrgLinkRules', lang)}</Text>}
              <Button title={t('evOrgVerifyWa', lang)} variant="outline" onPress={verifyOnWhatsApp} loading={waBusy} disabled={!picked} fullWidth />
            </View>
          </ScrollView>
        </KeyboardAwareForm>
      </SafeAreaView>

      <BottomSheet visible={sheet === 'adult'} onClose={() => setSheet(null)} title={t('evOrgRow', lang)} lang={lang}>
        <Text style={s.sheetBody}>{t('evOrgAdultOnly', lang)}</Text>
        <Button title={t('done', lang)} onPress={() => setSheet(null)} fullWidth style={{ marginTop: 16 }} />
      </BottomSheet>
      <BottomSheet visible={sheet === 'banned'} onClose={() => setSheet(null)} title={t('evOrgLinkRow', lang)} lang={lang}>
        <Text style={s.sheetBody}>{t('contentBannedUser', lang)}</Text>
        <Button title={t('done', lang)} onPress={() => setSheet(null)} fullWidth style={{ marginTop: 16 }} />
      </BottomSheet>
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  safe:        { flex: 1 },
  headerWrap:  { flexShrink: 0 },
  scroll:      { flex: 1 },
  content:     { paddingHorizontal: 16, paddingTop: 4, gap: 12 },

  card0:       { backgroundColor: colors.card, borderRadius: radii.widget, overflow: 'hidden', ...elevation.card },
  illus:       { height: 150, backgroundColor: colors.primaryLight, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 14, overflow: 'hidden' },
  illusGround: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 26, backgroundColor: colors.pageTop },
  illusItem:   { width: 84, height: 84, borderRadius: 24, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' },
  illusDash:   { width: 44, borderTopWidth: 3, borderStyle: 'dashed', borderColor: colors.primary, backgroundColor: 'transparent' },
  illusCheck:  { position: 'absolute', right: 8, top: 8, width: 22, height: 22, borderRadius: 11, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  intro:       { padding: 16, gap: 6 },
  head:        { ...type.detailTitle, color: colors.textPrimary },
  introText:   { ...type.body, color: colors.tileInk },

  card:        { backgroundColor: colors.card, borderRadius: radii.widget, padding: 16, gap: 12, ...elevation.card },
  cardTitle:   { ...type.rowTitle, color: colors.textPrimary },
  label:       { ...type.small, fontFamily: font.semibold, color: colors.tileInk },
  hint:        { ...type.meta, color: colors.textSecondary },
  codeInput:   { height: 52, borderRadius: radii.tile, borderWidth: 1.5, borderColor: colors.primary, backgroundColor: 'transparent', paddingHorizontal: 16,
                 fontFamily: font.bold, fontSize: 20, letterSpacing: 3, color: colors.textPrimary },
  codeInputBad:{ borderColor: colors.dangerInk },

  orRow:       { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8 },
  orLine:      { flex: 1, height: 1, backgroundColor: colors.border },
  orText:      { ...type.meta, fontFamily: font.semibold, color: colors.textSecondary },

  waHead:      { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  waWell:      { width: 40, height: 40, borderRadius: radii.md, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  waBody:      { ...type.small, color: colors.tileInk },
  searchWrap:  { justifyContent: 'center' },
  searchIcon:  { position: 'absolute', left: 14, zIndex: 1 },
  searchInput: { height: 48, borderRadius: radii.tile, borderWidth: 1.5, borderColor: colors.fieldBorder, backgroundColor: colors.canvas, paddingLeft: 42, paddingRight: 14,
                 fontFamily: font.regular, fontSize: 16, color: colors.textPrimary },
  result:      { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: TAP + 4, paddingHorizontal: 12, borderRadius: radii.md, backgroundColor: colors.canvas,
                 borderWidth: 1.5, borderColor: 'transparent' },
  resultOn:    { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  resultName:  { ...type.rowTitle, color: colors.textPrimary },
  resultMeta:  { ...type.meta, color: colors.textSecondary },

  sheetBody:   { ...type.body, color: colors.textPrimary, marginTop: 4 },
})
