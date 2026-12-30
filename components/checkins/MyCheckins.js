// Profile → Check-in'lerim (CHECKINS gate). The switch only decides whether the user's
// check-ins appear in the two feeds (decision 2026-10-02: feeds only, no profile history).
// It writes profiles.checkins_public, owner-writable like route_badges_public. NULL (never
// chosen, not yet consented) reads as hidden, so the switch shows ON for it.
// Loads its own columns rather than widening the screen's profiles select (RouteBadges' rule).
import { useEffect, useState } from 'react'
import { View, Text, Switch, StyleSheet } from 'react-native'
import { supabase, isGuest } from '../../lib/supabase'
import { loadCheckinPrefs, loadMine, deleteCheckin, setCheckinsPublic, MINE_PAGE } from '../../utils/checkins'
import { useGoogleNames, notifyCheckinsChanged } from '../../utils/googlePlaces'
import GoogleMapsAttribution from './GoogleMapsAttribution'
import { IconButton, ConfirmDialog, Button } from '../ui'
import ProfileSection from '../ProfileSection'
import { colors, type } from '../../constants/theme'
import { t, LANG_CODES, dateLocale, localDigits } from '../../constants/i18n'

function placeLabel(row, lang, names) {
  if (row.google_place_id) return names[row.google_place_id] ?? '…'
  const place = row.places
  if (!place) return t('checkinPlaceGone', lang)
  const code = LANG_CODES[lang] ?? lang
  return (place.name_i18n && (place.name_i18n[code] ?? place.name_i18n.en)) || place.name || ''
}

export default function MyCheckins({ session, lang, drop, sectionStyle, titleStyle, labelStyle, rowStyle, hintStyle }) {
  const uid = session?.user?.id
  const [hidden, setHidden] = useState(true)
  const [rows, setRows] = useState(null)
  const [more, setMore] = useState(false)       // the last page came back full
  const [paging, setPaging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(null)     // the row being deleted
  const [delBusy, setDelBusy] = useState(false)
  const [delError, setDelError] = useState(null)
  const names = useGoogleNames(supabase, (rows ?? []).map(r => r.google_place_id), lang)

  useEffect(() => {
    if (!uid || isGuest(session)) return
    let gone = false
    Promise.all([loadCheckinPrefs(supabase, uid), loadMine(supabase, uid)]).then(([p, m]) => {
      if (gone) return
      if (p.ok) setHidden(p.prefs.checkins_public !== true)
      setRows(m); setMore((m?.length ?? 0) === MINE_PAGE)
    })
    return () => { gone = true }
  }, [uid, session])

  async function toggle(nextHidden) {
    if (busy) return
    setBusy(true); setHidden(nextHidden)
    const res = await setCheckinsPublic(supabase, uid, !nextHidden)
    setHidden(res === null ? !nextHidden : !res)
    setBusy(false)
  }

  async function doDelete() {
    setDelBusy(true); setDelError(null)
    const ok = await deleteCheckin(supabase, confirm.id)
    setDelBusy(false)
    if (!ok) { setDelError(t('checkinDeleteFailed', lang)); return }
    setRows(r => r.filter(x => x.id !== confirm.id)); setConfirm(null)
    notifyCheckinsChanged()
  }

  async function loadMore() {
    if (paging) return
    setPaging(true)
    const next = await loadMine(supabase, uid, rows.length)
    setPaging(false)
    if (!next) return
    setRows(r => [...r, ...next.filter(n => !r.some(x => x.id === n.id))]); setMore(next.length === MINE_PAGE)
  }

  if (!uid || isGuest(session) || rows === null) return null
  const summary = rows.length ? `${localDigits(rows.length, lang)}${more ? '+' : ''}` : more ? null : t('profileNoneYet', lang)
  return (
    <ProfileSection id="checkins" drop={drop} title={t('checkinMineTitle', lang)} summary={summary} sectionStyle={sectionStyle} titleStyle={titleStyle}>
      <View style={rowStyle}>
        <Text style={labelStyle}>{t('checkinHideLabel', lang)}</Text>
        <Switch value={hidden} onValueChange={toggle} disabled={busy}
          trackColor={{ true: colors.primary }} thumbColor="#fff" accessibilityLabel={t('checkinHideLabel', lang)} />
      </View>
      <Text style={hintStyle}>{t('checkinHideHint', lang)}</Text>
      {rows.length === 0
        ? <Text style={s.empty}>{t('checkinMineEmpty', lang)}</Text>
        : rows.map(r => (
          <View key={r.id} style={s.row}>
            <View style={s.text}>
              <Text style={s.place} numberOfLines={1}>{placeLabel(r, lang, names)}</Text>
              {!!r.google_place_id && <GoogleMapsAttribution />}
              <Text style={s.date}>{new Date(r.created_at).toLocaleDateString(dateLocale(lang), { day: 'numeric', month: 'short', year: 'numeric' })}</Text>
            </View>
            <IconButton icon="trash-outline" color={colors.dangerInk} onPress={() => { setDelError(null); setConfirm(r) }}
              accessibilityLabel={t('checkinDelete', lang)} />
          </View>
        ))}
      {more && <Button variant="text" title={t('checkinShowMore', lang)} onPress={loadMore} loading={paging} />}
      <ConfirmDialog visible={!!confirm} lang={lang} destructive title={t('checkinDeleteTitle', lang)}
        message={confirm ? placeLabel(confirm, lang, names) : ''} confirmLabel={t('checkinDelete', lang)}
        onConfirm={doDelete} onCancel={() => setConfirm(null)} loading={delBusy} error={delError} />
    </ProfileSection>
  )
}

const s = StyleSheet.create({
  empty: { ...type.small, color: colors.textSecondary, marginTop: 10 },
  row:   { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6,
           borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingTop: 6 },
  text:  { flex: 1 },
  place: { ...type.rowTitle, color: colors.textPrimary },
  date:  { ...type.meta, color: colors.textSecondary },
})
