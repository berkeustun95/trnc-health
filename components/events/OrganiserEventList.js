// The three lists of an organiser (Upcoming / Drafts / Past) with their rows, shared by Etkinliklerim and the İşletmem hub (EVENTS_ORGANISER).
// Takes the rows of my_event_submissions() it should show and draws the segments, month groups and status lines.
import { useState, useEffect, useMemo } from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { EmptyState, RemoteImage } from '../ui'
import { colors, category, type, radii, font, elevation, press } from '../../constants/theme'
import { t, tCount, localDigits, hasOwnTranslation } from '../../constants/i18n'
import { sortFixItems, fixReasonText, removeReasonText } from '../../utils/orgSend'
import {
  buildLists, groupByMonth, repeatCandidate, missingCount, draftDeleteInfo, fixItems, fixSource, metaLine,
  firstPhoto, eventPrivatePoster, dayNumber, weekdayShort, monthTitle, rowTap, rowActions,
} from '../../utils/myEvents'
import OrganiserRowActions from './OrganiserRowActions'

const POSTER_BUCKET = 'event-submissions'
const POSTER_SIGN_SECONDS = 3600

const cap = s => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)

// ─── Pieces (defined outside so a re-render never remounts them) ───────────────────────────────────

function Segments({ tab, counts, lang, onChange }) {
  const items = [['upcoming', 'evOrgTabUpcoming'], ['drafts', 'evOrgTabDrafts'], ['past', 'evOrgTabPast']]
  return (
    <View style={s.segTrack} accessibilityRole="tablist">
      {items.map(([key, label]) => {
        const on = tab === key
        const n = counts[key]
        return (
          <TouchableOpacity key={key} style={[s.seg, on && s.segOn]} onPress={() => onChange(key)} activeOpacity={press.small}
            accessibilityRole="tab" accessibilityState={{ selected: on }}>
            <Text style={[s.segText, on && s.segTextOn]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>{n ? `${t(label, lang)} · ${n}` : t(label, lang)}</Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

// The status line of a row: { text, color } and the optional box under it.
function statusOf(row, lang) {
  const raw = row.raw
  switch (row.kind) {
    case 'draft': {
      const n = missingCount(raw)
      return { text: n > 0 ? `${t('evOrgSDraft', lang)} · ${tCount('evOrgMissing', n, lang)}` : t('evOrgSDraft', lang), color: colors.textSecondary }
    }
    case 'pending': return { text: t('evOrgSReview', lang), color: category.explore.ink }
    case 'needs_fix': return { text: t('evOrgSFix', lang), color: colors.dangerInk }
    case 'live': {
      if (fixSource(row)) return { text: t('evOrgSFix', lang), color: colors.dangerInk }
      const going = Number(raw.going) || 0
      return { text: going >= 3 ? `${t('evOrgSLive', lang)} · ${t('evGoingCount', lang).replace('{n}', String(going))}` : t('evOrgSLive', lang), color: colors.primaryDark }
    }
    case 'hidden': return { text: t('evOrgSHidden', lang), color: colors.textSecondary, icon: 'eye-off-outline' }
    case 'cancelled': return { text: t('evOrgSCancelled', lang), color: colors.textSecondary }
    case 'removed': return { text: t('evOrgSRemoved', lang), color: colors.dangerInk, dot: colors.dangerInk }
    default: return null
  }
}

function fixBoxText(row, lang) {
  const items = sortFixItems(fixItems(row))
  const first = fixReasonText(items[0], k => hasOwnTranslation(k, lang), k => t(k, lang), lang) || t('evOrgFixGeneric', lang)
  return items.length > 1 ? t('evOrgFixMore', lang).replace('{first}', first).replace('{n}', String(items.length - 1)) : first
}

function FixBox({ row, lang }) {
  const text = fixBoxText(row, lang)
  return (
    <View style={s.fixBox}>
      <Text style={s.fixText}>{text}</Text>
      <Text style={s.fixCta}>{t('evOrgFixCta', lang)}</Text>
    </View>
  )
}

function GreyBox({ text }) {
  return <View style={s.greyBox}><Text style={s.greyText}>{text}</Text></View>
}

function EventRow({ row, lang, posterUri, onOpen }) {
  const [badUri, setBadUri] = useState(null)   // a link that failed to load (a moved public photo): the icon, never an empty box
  const raw = row.raw
  const status = statusOf(row, lang)
  const dated = !!row.startIso
  const title = String(raw.title ?? '').trim() || t('evOrgUntitled', lang)
  const meta = metaLine(row)
  const del = row.kind === 'draft' ? draftDeleteInfo(raw.last_touched_at, lang) : null
  const note = String(raw.admin_note ?? '').trim()
  const removeReason = row.kind === 'removed' ? removeReasonText(raw, k => hasOwnTranslation(k, lang), k => t(k, lang), lang) : ''
  const Wrap = onOpen ? TouchableOpacity : View
  const hasFix = row.kind === 'needs_fix' || (row.kind === 'live' && !!fixSource(row))
  const a11y = [title, meta, status?.text, hasFix ? fixBoxText(row, lang) : null,
    row.kind === 'live' && !hasFix && row.edit?.state === 'pending' ? t('evOrgEditInReview', lang) : null,
    row.kind === 'hidden' ? `${t('evOrgHiddenNote', lang)} ${t('evOrgHiddenNote2', lang)}` : null,
    row.kind === 'removed' ? [t('evOrgRemovedNote', lang), removeReason || null, note ? t('evOrgAdminNote', lang).replace('{note}', note) : null].filter(Boolean).join(' ') : null,
  ].filter(Boolean).join(', ')
  return (
    <Wrap style={s.row} accessible={!onOpen ? true : undefined} accessibilityLabel={a11y} {...(onOpen ? { onPress: onOpen, activeOpacity: press.card, accessibilityRole: 'button' } : {})}>
      <View style={s.rowTop}>
        <View style={s.dayBlock}>
          <Text style={s.dayNum}>{dated ? dayNumber(row.startIso) : '–'}</Text>
          {dated && <Text style={s.dayWeek} numberOfLines={1}>{weekdayShort(row.startIso, lang)}</Text>}
        </View>
        <View style={s.poster}>
          {posterUri && posterUri !== badUri
            ? <RemoteImage source={{ uri: posterUri }} style={StyleSheet.absoluteFill} resizeMode="cover" testID="org-row-poster" onError={() => setBadUri(posterUri)} />
            : <Ionicons name="image-outline" size={22} color={colors.textSecondary} />}
        </View>
        <View style={s.rowBody}>
          <Text style={s.rowTitle} numberOfLines={2}>{title}</Text>
          {!!meta && <Text style={s.rowMeta} numberOfLines={1}>{meta}</Text>}
          {!!status && (
            <View style={s.statusLine}>
              {!!status.icon && <Ionicons name={status.icon} size={14} color={status.color} />}
              {!!status.dot && <View style={[s.dot, { backgroundColor: status.dot }]} />}
              <Text style={[s.rowStatus, { color: status.color }]}>{status.text}</Text>
            </View>
          )}
          {!!del && <Text style={s.rowMeta}>{del.today ? t('evOrgDeleteToday', lang) : t('evOrgDeleteOn', lang).replace('{date}', del.date)}</Text>}
        </View>
        {!!onOpen && <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} style={{ alignSelf: 'center' }} accessibilityElementsHidden importantForAccessibility="no" />}
      </View>
      {(row.kind === 'needs_fix' || (row.kind === 'live' && fixSource(row))) && <FixBox row={row} lang={lang} />}
      {row.kind === 'live' && !fixSource(row) && row.edit?.state === 'pending' && <GreyBox text={t('evOrgEditInReview', lang)} />}
      {row.kind === 'hidden' && <GreyBox text={`${t('evOrgHiddenNote', lang)}\n${t('evOrgHiddenNote2', lang)}`} />}
      {row.kind === 'removed' && <GreyBox text={removeReason ? `${t('evOrgRemovedNote', lang)}\n${removeReason}` : t('evOrgRemovedNote', lang)} />}
      {row.kind === 'removed' && !!note && <View style={s.noteBox}><Text style={s.noteText}>{t('evOrgAdminNote', lang).replace('{note}', note)}</Text></View>}
    </Wrap>
  )
}

function RepeatCard({ row, lang, onPress }) {
  const Wrap = onPress ? TouchableOpacity : View
  return (
    <Wrap style={s.repeat} {...(onPress ? { onPress, activeOpacity: press.card, accessibilityRole: 'button' } : {})}>
      <Ionicons name="repeat" size={20} color={colors.primaryDark} />
      <View style={s.repeatBody}>
        <Text style={s.repeatQ}>{t('evOrgRepeatQ', lang).replace('{event}', String(row.raw.title).trim())}</Text>
        <Text style={s.repeatCta}>{t('evOrgRepeatCta', lang)}</Text>
      </View>
    </Wrap>
  )
}

// Sticky white bar: how many events are active at once (live, in review, sent back, hidden), under `children` (the hub's add button) when given.
// `limit` null = no limit (or unknown): no line; with no children either, no bar. At the limit the sentence replaces the button.
export function AllowanceBar({ used, limit, lang, bottomInset = 0, children = null }) {
  if (limit == null && !children) return null
  const lim = limit == null ? '' : localDigits(limit, lang)
  const blocked = limit != null && used != null && used >= limit
  const text = limit == null || used == null ? null : blocked
    ? t('evOrgAtLimit', lang).replace('{limit}', lim)
    : t('evOrgActive', lang).replace('{n}', localDigits(used, lang)).replace('{limit}', lim)
  return (
    <View style={[s.bar, { paddingBottom: Math.max(bottomInset, 12) + 4 }]}>
      {!blocked && children}
      {!!text && <Text style={[s.barText, !!children && !blocked && { marginTop: 6 }]}>{text}</Text>}
    </View>
  )
}

// The tab last used survives the add form (it takes the screen over and this list remounts when the form closes).
const lastTab = { value: 'upcoming' }

// rows = my_event_submissions() rows to show (already filtered by the caller). Poster links of private photos are signed here.
// onOpenDraft(raw): a draft, a waiting or a fix-requested submission (and a live event's waiting edit) opens in the form, which shows the right
// screen for its state; a live / past event opens the actions sheet (utils/myEvents.js rowTap). onChanged() = reload, uid = the signed-in account, onPreview(row) = a Preview sample row was tapped (view only).
export default function OrganiserEventList({ rows, now, lang, uid, onOpenDraft, onChanged, onPreview }) {
  const [actionRow, setActionRow] = useState(null)
  const [tab, setTabState] = useState(lastTab.value)
  const setTab = k => { lastTab.value = k; setTabState(k) }
  const [posters, setPosters] = useState({})   // private path → signed url
  const lists = useMemo(() => buildLists(rows, now), [rows, now])

  // Submission photos are private paths, and so are the photos of an event that is no longer live once they leave the public folder: one batch of
  // signed links. A failure just leaves the neutral placeholder.
  useEffect(() => {
    const paths = rows.filter(r => r?.type === 'submission' && r.kind !== 'edit').map(firstPhoto).filter(p => typeof p === 'string' && p && !/^https?:/i.test(p))
    rows.forEach(r => { if (r?.type === 'event' && r.status !== 'live') { const p = eventPrivatePoster(r, uid); if (p) paths.push(p) } })
    if (!paths.length) return
    let gone = false
    ;(async () => {
      try {
        const { data, error } = await supabase.storage.from(POSTER_BUCKET).createSignedUrls(paths, POSTER_SIGN_SECONDS)
        if (gone || error || !Array.isArray(data)) return
        const map = {}
        data.forEach(d => { if (d?.signedUrl && !d.error) map[d.path] = d.signedUrl })
        setPosters(map)
      } catch { /* placeholders stay */ }
    })()
    return () => { gone = true }
  }, [rows, uid])

  function posterOf(row) {
    if (row.type === 'event') {
      // Photos leave the public folder once an event ends, is cancelled, hidden or removed: the private copy, else the public one until it has moved.
      const pub = Array.isArray(row.raw.images) && /^https?:/i.test(row.raw.images[0] ?? '') ? row.raw.images[0] : null
      if (row.kind === 'live') return pub
      const p = eventPrivatePoster(row.raw, uid)
      return (p && posters[p]) || pub
    }
    const p = firstPhoto(row.raw)
    if (typeof p !== 'string' || !p) return null
    return /^https?:/i.test(p) ? p : posters[p] ?? null
  }

  function openOf(r) {
    if (r.raw?.preview) return onPreview && !['hidden', 'removed'].includes(r.kind) ? () => onPreview(r) : null
    const tap = rowTap(r)
    if (tap === 'open') return onOpenDraft ? () => onOpenDraft(r.type === 'event' ? r.edit : r.raw) : null
    if (tap === 'sheet') return () => setActionRow(r)
    return null
  }

  const counts = { upcoming: lists.upcoming.length, drafts: lists.drafts.length, past: 0 }
  const allEmpty = !lists.upcoming.length && !lists.drafts.length && !lists.past.length
  const list = lists[tab]
  const repeat = tab === 'upcoming' ? repeatCandidate(lists, now) : null

  if (allEmpty) {
    return <EmptyState icon="calendar-outline" category="explore" style={{ marginTop: 8 }} title={t('evOrgEmpty1', lang)} message={t('evOrgEmpty2', lang)} />
  }
  return (
    <>
      <Segments tab={tab} counts={counts} lang={lang} onChange={setTab} />
      {tab === 'drafts' && list.length > 0 && <Text style={s.draftNote}>{t('evOrgDraftNote', lang)}</Text>}
      {list.length === 0 ? <Text style={s.emptyTab}>{t('evOrgEmptyTab', lang)}</Text> : groupByMonth(list).map(g => (
        <View key={g.key ?? 'undated'}>
          {!!g.key && <Text style={s.month}>{cap(monthTitle(g.key, lang))}</Text>}
          {g.rows.map(r => <EventRow key={r.key} row={r} lang={lang} posterUri={posterOf(r)}
            onOpen={openOf(r)} />)}
        </View>
      ))}
      {!!repeat && <RepeatCard row={repeat} lang={lang} onPress={rowActions(repeat).length ? () => setActionRow(repeat) : null} />}
      <OrganiserRowActions row={actionRow} uid={uid} lang={lang} onClose={() => setActionRow(null)} onOpenDraft={onOpenDraft} onChanged={onChanged} />
    </>
  )
}

const s = StyleSheet.create({
  segTrack:    { flexDirection: 'row', backgroundColor: colors.card, borderRadius: radii.md, padding: 4, marginBottom: 12 },
  seg:         { flex: 1, minHeight: 40, borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  segOn:       { backgroundColor: colors.primaryLight },
  segText:     { ...type.small, fontFamily: font.medium, color: colors.textSecondary },
  segTextOn:   { fontFamily: font.semibold, color: colors.primaryDark },

  draftNote:   { ...type.small, color: colors.textSecondaryOnPage, marginBottom: 10 },
  emptyTab:    { ...type.body, color: colors.textSecondaryOnPage, textAlign: 'center', marginTop: 32 },
  month:       { ...type.meta, fontFamily: font.semibold, color: colors.textSecondaryOnPage, marginTop: 8, marginBottom: 8 },

  row:         { backgroundColor: colors.card, borderRadius: radii.card, padding: 12, marginBottom: 10, ...elevation.card },
  rowTop:      { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  dayBlock:    { width: 36, alignItems: 'center', paddingTop: 2 },
  dayNum:      { ...type.sheetTitle, color: colors.textPrimary },
  dayWeek:     { ...type.caption, color: colors.textSecondary },
  poster:      { width: 56, height: 70, borderRadius: radii.md, overflow: 'hidden', backgroundColor: colors.soft, alignItems: 'center', justifyContent: 'center' },
  rowBody:     { flex: 1, minWidth: 0, gap: 2 },
  rowTitle:    { ...type.rowTitle, color: colors.textPrimary },
  rowMeta:     { ...type.small, color: colors.textSecondary },
  rowStatus:   { ...type.small, fontFamily: font.semibold },
  statusLine:  { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  dot:         { width: 8, height: 8, borderRadius: 4 },
  noteBox:     { marginTop: 8, padding: 10, borderRadius: radii.md, backgroundColor: colors.dangerLight },
  noteText:    { ...type.small, color: colors.textPrimary },

  fixBox:      { marginTop: 10, padding: 10, borderRadius: radii.md, backgroundColor: colors.dangerLight },
  fixText:     { ...type.small, color: colors.textPrimary },
  fixCta:      { ...type.small, fontFamily: font.semibold, color: colors.dangerInk, marginTop: 6 },
  greyBox:     { marginTop: 10, padding: 10, borderRadius: radii.md, backgroundColor: colors.soft },
  greyText:    { ...type.small, color: colors.textSecondary },

  repeat:      { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 6, padding: 14, borderRadius: radii.card,
                 borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.fieldBorder, backgroundColor: 'transparent' },
  repeatBody:  { flex: 1, minWidth: 0 },
  repeatQ:     { ...type.rowTitle, color: colors.textPrimary },
  repeatCta:   { ...type.small, color: colors.textSecondary, marginTop: 2 },

  bar:         { flexShrink: 0, backgroundColor: colors.card, paddingHorizontal: 20, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  barText:     { ...type.small, color: colors.textSecondary, textAlign: 'center' },
})
