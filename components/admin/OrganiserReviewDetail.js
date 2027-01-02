// A2: one event to review (slice 4). Shows exactly the version that Approve sends: the photos are loaded here (signed URL -> bytes + eTag, checked against
// the recorded tag), and Approve sends the version shown. No account name, phone, email or id anywhere. English only.
import { useState, useEffect, useCallback, useRef } from 'react'
import { Modal, View, Text, ScrollView, Image, TouchableOpacity, Pressable, StyleSheet, ActivityIndicator, useWindowDimensions, Linking } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, font, elevation, press, TAP } from '../../constants/theme'
import { addBackListener } from '../../utils/backHandler'
import Button from '../ui/Button'
import OrganiserFixSheet from './OrganiserFixSheet'
import OrganiserRemoveSheet from './OrganiserRemoveSheet'
import OrganiserDeleteSheet from './OrganiserDeleteSheet'
import { StuckBar, ReviewTag, WarnTag } from './OrganiserNotice'
import useOrganiserDecision from './useOrganiserDecision'
import { loadReviewPhotos, openCheck, COULDNT_CHECK } from '../../utils/organiserReviewPhotos'
import { approveSubmission, NOT_PENDING_TEXT } from '../../utils/organiserReviewActions'
import { cardTags, prevFixLine, prevFixChanged, whenLine, timeText, shortDate, sentAgainText, changedFields, posterChanged } from '../../utils/organiserReviewText'

const categoryText = c => String(c ?? '').replace(/_/g, ' ').replace(/^./, x => x.toUpperCase())

// Changed against the live version (an edit): a word, never colour alone.
function ChangedMark() {
  return <Text style={s.changed} accessibilityLabel="Changed">Changed</Text>
}

function Row({ label, value, changed, onPress }) {
  if (!value) return null
  const Wrap = onPress ? TouchableOpacity : View
  return (
    <Wrap style={s.row} {...(onPress ? { onPress, activeOpacity: press.small, accessibilityRole: 'link', accessibilityLabel: `${label}: ${value}` } : {})}>
      <Text style={s.rowLabel}>{label}</Text>
      <View style={s.rowBody}>
        <Text style={[s.rowValue, !!onPress && s.rowLink]}>{value}</Text>
        {changed && <ChangedMark />}
      </View>
    </Wrap>
  )
}

function Photos({ photos, loading, width, onLookAgain, changed, newPoster }) {
  const [i, setI] = useState(0)
  if (loading) return <View style={[s.photoBox, { width }]}><ActivityIndicator color={colors.primary} /></View>
  if (!photos.length) return null
  const bad = photos.filter(p => p.status === 'unchecked').length
  return (
    <View style={s.photoWrap}>
      {bad > 0 && <Text style={s.photoBadLine} accessibilityRole="alert">{`${bad} of ${photos.length} photos couldn’t be checked. Look again.`}</Text>}
      <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false} style={{ width }}
        onMomentumScrollEnd={e => setI(Math.round(e.nativeEvent.contentOffset.x / width))}>
        {photos.map((p, k) => (
          <View key={k} style={[s.photoBox, { width }]}>
            {k === 0 && newPoster && <View style={s.posterBadge}><Text style={s.posterBadgeText}>New poster</Text></View>}
            {p.uri && p.status !== 'unchecked' ? <Image source={{ uri: p.uri }} style={s.photo} resizeMode="contain" accessibilityLabel={`Photo ${k + 1}`} />
              : (
                <View style={s.photoBad}>
                  <Ionicons name="alert-circle-outline" size={22} color={colors.dangerInk} />
                  <Text style={s.photoBadText}>{COULDNT_CHECK}</Text>
                  <TouchableOpacity onPress={onLookAgain} accessibilityRole="button" style={s.linkBtn}><Text style={s.linkText}>Look again</Text></TouchableOpacity>
                </View>
              )}
          </View>
        ))}
      </ScrollView>
      <View style={s.photoMeta}>
        <Text style={s.photoCount}>{`${Math.min(i + 1, photos.length)} / ${photos.length} ${photos.length === 1 ? 'photo' : 'photos'}`}</Text>
        {changed && <ChangedMark />}
      </View>
    </View>
  )
}

// item = a queue item from admin_event_review_queue. onClose(); onChanged(message, { sticky }) after any decision (the list reloads and closes this).
// onClosedAnyway(target) after "Close anyway" on a stuck decision (the list reloads and leaves a notice from a fresh read).
export default function OrganiserReviewDetail({ item, visible, onClose, onChanged, onClosedAnyway }) {
  const { width } = useWindowDimensions()
  const [photos, setPhotos] = useState([])
  const [loading, setLoading] = useState(false)
  const [menu, setMenu] = useState(false)
  const [sheet, setSheet] = useState(null)   // 'fix' | 'remove' | 'delete'
  const [sheetBusy, setSheetBusy] = useState(false)
  const seq = useRef(0)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const load = useCallback(async () => {
    if (!item) return
    const mine = ++seq.current
    setLoading(true)
    const r = await loadReviewPhotos(supabase, item)
    if (mine === seq.current) { setPhotos(r); setLoading(false) }
  }, [item])

  const opening = useOrganiserDecision(() => { if (mounted.current) load() })
  const approving = useOrganiserDecision(r => onChanged?.(r.message, { sticky: r.sticky === true }))
  const busy = opening.busy || approving.busy || sheetBusy
  const stuck = opening.stuck || approving.stuck
  const error = approving.error ?? opening.error
  const gone = !!error && !stuck && error === NOT_PENDING_TEXT
  const locked = approving.busy || sheetBusy || stuck   // a running or stuck decision cannot be walked away from (only Try again / Close anyway); the open check can (reopening recovers)

  useEffect(() => {
    if (visible !== true || !item) return
    approving.clear(); opening.clear(); setMenu(false); setSheet(null); setPhotos([])
    opening.run(() => openCheck(supabase, item))
  }, [visible, item])

  const live = useRef({})
  live.current = { menu, sheet, locked }
  useEffect(() => {
    if (visible !== true) return
    const sub = addBackListener(() => {
      const st = live.current
      if (st.locked) return true
      if (st.menu) { setMenu(false); return true }
      if (st.sheet) { setSheet(null); return true }
      onClose?.()
      return true
    })
    return () => sub.remove()
  }, [visible, onClose])

  function approve() {
    if (!item || busy || stuck || gone) return
    approving.run(() => approveSubmission(supabase, { id: item.id, version: item.version, kind: item.kind, title: item.title, photos }))
  }
  function tryAgain() { return approving.stuck ? approving.tryAgain() : opening.tryAgain() }
  function closeAnyway() { approving.clear(); opening.clear(); onClose?.(); onClosedAnyway?.({ live: false }) }

  if (!item) return null
  const tags = cardTags(item)
  const place = item.owner_place_name
  const price = item.is_free ? 'Free' : item.price_amount != null ? `${item.price_amount} ${item.price_currency ?? ''}`.trim() : ''
  const end = item.end_date && timeText(item.end_date) ? `–${timeText(item.end_date)}` : ''
  const resent = item.resent === true && Array.isArray(item.prev_fix_items) && item.prev_fix_items.length > 0
  const canDeleteNow = item.kind === 'edit' && !!item.event_id
  const liveTarget = { id: item.event_id, title: item.title }
  const changed = item.kind === 'edit' ? changedFields(item) : []
  const has = k => changed.includes(k)
  const ticket = /^https:\/\//i.test(String(item.ticket_url ?? '')) ? item.ticket_url : null
  const needsList = !!error && !stuck && /look again|changed|no longer/i.test(error)
  const off = busy || stuck || gone

  return (
    <Modal visible={visible === true} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => { if (locked) return; if (menu) setMenu(false); else onClose?.() }}>
      <SafeAreaView style={s.screen}>
        <View style={s.header}>
          <TouchableOpacity onPress={() => { if (!locked) onClose?.() }} disabled={locked} style={[s.iconBtn, locked && s.dim]} accessibilityRole="button" accessibilityLabel="Close" accessibilityState={{ disabled: locked }}><Ionicons name="chevron-down" size={24} color={colors.textSecondary} /></TouchableOpacity>
          <Text style={s.headerTitle}>Review</Text>
          {canDeleteNow
            ? <TouchableOpacity onPress={() => setMenu(m => !m)} disabled={locked} style={[s.iconBtn, locked && s.dim]} accessibilityRole="button" accessibilityLabel="More"><Ionicons name="ellipsis-horizontal" size={22} color={colors.textSecondary} /></TouchableOpacity>
            : <View style={s.iconBtn} />}
        </View>
        {menu && <Pressable style={s.menuBackdrop} onPress={() => setMenu(false)} testID="menu-backdrop" accessibilityElementsHidden importantForAccessibility="no" />}
        {menu && (
          <View style={s.menu}>
            <TouchableOpacity style={s.menuItem} onPress={() => { setMenu(false); setSheet('delete') }} accessibilityRole="button">
              <Ionicons name="trash-outline" size={18} color={colors.dangerInk} /><Text style={s.menuText}>Delete now</Text>
            </TouchableOpacity>
          </View>
        )}

        <ScrollView contentContainerStyle={s.body} showsVerticalScrollIndicator={false}>
          <View style={s.tags}>
            {tags.map(x => <ReviewTag key={x} text={x} />)}
            {item.banned === true && <WarnTag text="Banned account" />}
            {item.venue_linked_elsewhere === true && <WarnTag text="Venue linked to another account" />}
            {item.possible_duplicate === true && <WarnTag text="Possible duplicate" />}
          </View>
          <Text style={s.who}>{[place || item.organizer_name, place ? 'linked place' : 'not linked'].filter(Boolean).join(' · ')}</Text>

          {resent && (
            <View style={s.prev}>
              <Text style={s.prevHead}>Last time you asked for:</Text>
              {item.prev_fix_items.map((it, k) => (
                <View key={k} style={s.prevRow}>
                  <Text style={s.prevText}>{prevFixLine(it)}</Text>
                  <View style={s.prevStateRow}>
                    {it.changed !== false && <Ionicons name="checkmark-circle" size={15} color={colors.successInk} />}
                    <Text style={[s.prevState, it.changed === false && s.prevStateNo]}>{prevFixChanged(it)}</Text>
                  </View>
                </View>
              ))}
              {!!item.last_fix_at && (
                <Text style={s.prevMeta}>{`Fix asked ${shortDate(item.last_fix_at)} by ${item.last_fix_by_me === true ? 'you' : 'another admin'} · sent again ${sentAgainText(item.submitted_at)}`}</Text>
              )}
            </View>
          )}

          <Photos photos={photos} loading={loading || opening.busy} width={Math.max(width - 32, 200)} onLookAgain={load} changed={has('photos')} newPoster={posterChanged(item)} />

          <View style={s.titleRow}>
            <Text style={[s.title, s.titleText]}>{item.title}</Text>
            {has('title') && <ChangedMark />}
          </View>
          <View style={s.metaRow}>
            <Text style={[s.meta, s.titleText]}>{[categoryText(item.category), whenLine(item.start_date, '') + end].filter(Boolean).join(' · ')}</Text>
            {(has('category') || has('time')) && <ChangedMark />}
          </View>
          <Row label="Venue" value={[item.venue_name, item.place_id ? 'listed on Explore' : null].filter(Boolean).join(' · ')} changed={has('venue')} />
          <Row label="How to find it" value={item.venue_hint} changed={has('how to find it')} />
          <Row label="Price" value={price} changed={has('price')} />
          <Row label="Ticket link" value={item.ticket_url} changed={has('ticket link')} onPress={ticket ? () => Linking.openURL(ticket).catch(() => {}) : undefined} />
          <Row label="Organiser" value={item.organizer_name} />
          <Row label="Music genre" value={item.music_genre} changed={has('genre')} />
          <Row label="Performers" value={Array.isArray(item.performers) ? item.performers.join(', ') : ''} changed={has('performers')} />
          {!!item.description && (
            <View style={s.descRow}>
              <Text style={[s.desc, s.titleText]}>{item.description}</Text>
              {has('description') && <ChangedMark />}
            </View>
          )}
          <Text style={s.exact}>This is the exact version you approve. If it changes while you look, Approve asks you to look again.</Text>
        </ScrollView>

        <View style={s.bar}>
          <StuckBar error={error} stuck={stuck} busy={busy} onTryAgain={tryAgain} onCloseAnyway={closeAnyway} />
          {needsList && (
            <TouchableOpacity onPress={() => onChanged?.(null)} style={s.linkBtn} accessibilityRole="button"><Text style={s.linkText}>Back to the list</Text></TouchableOpacity>
          )}
          {!stuck && <Button title="Approve" onPress={approve} loading={approving.busy} disabled={loading || off} />}
          {!stuck && (
            <View style={s.barRow}>
              <Button title="Ask for a fix" variant="secondary" wrap onPress={() => setSheet('fix')} disabled={off} style={s.half} />
              <Button title="Remove" variant="secondary" wrap onPress={() => setSheet('remove')} disabled={off} style={s.half} />
            </View>
          )}
        </View>

        <OrganiserFixSheet visible={sheet === 'fix'} item={item} onClose={() => setSheet(null)} onBusy={setSheetBusy} onDone={(m, o) => { setSheet(null); onChanged?.(m, o) }} onClosedAnyway={onClosedAnyway} />
        <OrganiserRemoveSheet visible={sheet === 'remove'} target={{ live: false, id: item.id, version: item.version, title: item.title }}
          onClose={() => setSheet(null)} onBusy={setSheetBusy} onDone={(m, o) => { setSheet(null); onChanged?.(m, o) }} onClosedAnyway={onClosedAnyway} />
        {canDeleteNow && (
          <OrganiserDeleteSheet visible={sheet === 'delete'} target={liveTarget} onClose={() => setSheet(null)} onBusy={setSheetBusy} onDone={(m, o) => { setSheet(null); onChanged?.(m, o) }} onClosedAnyway={onClosedAnyway} />
        )}
      </SafeAreaView>
    </Modal>
  )
}

const s = StyleSheet.create({
  screen:    { flex: 1, backgroundColor: colors.bg },
  header:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 8, minHeight: 52 },
  headerTitle:{ ...type.sheetTitle, color: colors.textPrimary },
  iconBtn:   { width: TAP, height: TAP, alignItems: 'center', justifyContent: 'center' },
  menuBackdrop:{ ...StyleSheet.absoluteFillObject, zIndex: 4 },
  menu:      { position: 'absolute', right: 12, top: 56, zIndex: 5, backgroundColor: colors.card, borderRadius: radii.md, ...elevation.floating },
  menuItem:  { minHeight: TAP, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16 },
  menuText:  { ...type.body, fontFamily: font.semibold, color: colors.dangerInk },
  body:      { paddingHorizontal: 16, paddingBottom: 24 },
  tags:      { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  who:       { ...type.small, color: colors.textSecondary, marginTop: 8 },
  prev:      { marginTop: 14, padding: 12, borderRadius: radii.md, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  prevHead:  { ...type.small, fontFamily: font.bold, color: colors.textPrimary, marginBottom: 6 },
  prevRow:   { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, paddingVertical: 4 },
  prevText:  { flex: 1, ...type.small, color: colors.textPrimary },
  prevStateRow:{ flexDirection: 'row', alignItems: 'center', gap: 4 },
  prevState: { ...type.meta, fontFamily: font.bold, color: colors.successInk },
  posterBadge:{ position: 'absolute', top: 10, right: 10, zIndex: 2, paddingHorizontal: 10, paddingVertical: 4, borderRadius: radii.pill, backgroundColor: colors.primaryDark },
  posterBadgeText:{ ...type.meta, fontFamily: font.bold, color: colors.onPrimary },
  prevStateNo:{ color: colors.dangerInk },
  prevMeta:  { ...type.meta, color: colors.textSecondary, marginTop: 6 },
  photoWrap: { marginTop: 14 },
  photoBox:  { height: 200, borderRadius: radii.tile, overflow: 'hidden', backgroundColor: colors.soft, alignItems: 'center', justifyContent: 'center' },
  photo:     { width: '100%', height: '100%' },
  photoBad:  { alignItems: 'center', gap: 6, paddingHorizontal: 20 },
  photoBadText:{ ...type.small, color: colors.dangerInk, textAlign: 'center' },
  photoCount:{ ...type.meta, color: colors.textSecondary },
  photoMeta: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  photoBadLine:{ ...type.small, color: colors.dangerInk, marginBottom: 8 },
  linkBtn:   { minHeight: TAP, justifyContent: 'center', alignSelf: 'flex-start' },
  linkText:  { ...type.small, fontFamily: font.semibold, color: colors.primaryDark },
  title:     { ...type.sectionHeading, color: colors.textPrimary },
  meta:      { ...type.small, color: colors.textSecondary, marginTop: 4 },
  row:       { flexDirection: 'row', gap: 12, paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  rowLabel:  { width: 96, ...type.meta, fontFamily: font.semibold, color: colors.textSecondary },
  rowBody:   { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  rowValue:  { flexShrink: 1, ...type.body, color: colors.textPrimary },
  rowLink:   { color: colors.primaryDark, textDecorationLine: 'underline' },
  changed:   { ...type.caption, fontFamily: font.bold, color: colors.primaryDark, backgroundColor: colors.primaryLight, paddingHorizontal: 8, paddingVertical: 2, borderRadius: radii.pill, overflow: 'hidden' },
  titleRow:  { marginTop: 14, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  metaRow:   { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: 8 },
  descRow:   { marginTop: 10, gap: 6, alignItems: 'flex-start' },
  titleText: { flexShrink: 1 },
  dim:       { opacity: 0.4 },
  desc:      { ...type.body, color: colors.textPrimary, lineHeight: 21 },
  exact:     { ...type.meta, color: colors.textSecondary, marginTop: 16 },
  bar:       { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 12, gap: 8, backgroundColor: colors.card, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, flexShrink: 0 },
  barRow:    { flexDirection: 'row', gap: 8 },
  half:      { flex: 1 },
})
