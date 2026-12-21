// A2: one event to review (slice 4). Shows exactly the version that Approve sends: the photos are loaded here (signed URL -> bytes + eTag, checked against
// the recorded tag), and Approve sends the version shown. No account name, phone, email or id anywhere. English only.
import { useState, useEffect, useCallback, useRef } from 'react'
import { Modal, View, Text, ScrollView, Image, TouchableOpacity, StyleSheet, ActivityIndicator, useWindowDimensions, Linking } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, font, elevation, press, TAP } from '../../constants/theme'
import { addBackListener } from '../../utils/backHandler'
import Button from '../ui/Button'
import OrganiserFixSheet from './OrganiserFixSheet'
import OrganiserRemoveSheet from './OrganiserRemoveSheet'
import OrganiserDeleteSheet from './OrganiserDeleteSheet'
import { StuckBar } from './OrganiserNotice'
import useOrganiserDecision from './useOrganiserDecision'
import { loadReviewPhotos, recoverSubmission, readRow, COULDNT_CHECK } from '../../utils/organiserReviewPhotos'
import { approveSubmission, STUCK_TEXT, NOT_PENDING_TEXT } from '../../utils/organiserReviewActions'
import { cardTags, prevFixLine, prevFixChanged, whenLine, timeText, shortDate, sentAgainText, changedFields } from '../../utils/organiserReviewText'

const categoryText = c => String(c ?? '').replace(/_/g, ' ').replace(/^./, x => x.toUpperCase())

function Tag({ text, tone }) {
  return <View style={[s.tag, tone === 'warn' && s.tagWarn]}><Text style={[s.tagText, tone === 'warn' && s.tagTextWarn]}>{text}</Text></View>
}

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

function Photos({ photos, loading, width, onLookAgain, changed }) {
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

// What opening an item does before anything is shown: files an interrupted approve left in public go back to private, and an item that is no longer
// waiting says so. A stuck recovery comes back as a result with `resume`, like every decision.
async function checkOpen(item) {
  const rec = await recoverSubmission(supabase, item.id)
  if (rec.status === 'stuck') return { status: 'stuck', message: STUCK_TEXT, resume: () => checkOpen(item) }
  if (rec.status === 'notPending') return { status: 'error', message: NOT_PENDING_TEXT }
  const row = await readRow(supabase, 'event_submissions', item.id, 'state')
  if (row === null || (row && row.state !== 'pending')) return { status: 'error', message: NOT_PENDING_TEXT }
  return { status: 'done' }
}

// item = a queue item from admin_event_review_queue. onClose(); onChanged(message, { sticky }) after any decision (the list reloads and closes this).
export default function OrganiserReviewDetail({ item, visible, onClose, onChanged }) {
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
    opening.run(() => checkOpen(item))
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
  function closeAnyway() { approving.clear(); opening.clear(); onClose?.() }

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
        {menu && (
          <View style={s.menu}>
            <TouchableOpacity style={s.menuItem} onPress={() => { setMenu(false); setSheet('delete') }} accessibilityRole="button">
              <Ionicons name="trash-outline" size={18} color={colors.dangerInk} /><Text style={s.menuText}>Delete now</Text>
            </TouchableOpacity>
          </View>
        )}

        <ScrollView contentContainerStyle={s.body} showsVerticalScrollIndicator={false}>
          <View style={s.tags}>
            {tags.map(x => <Tag key={x} text={x} />)}
            {item.banned === true && <Tag text="Banned account" tone="warn" />}
            {item.venue_linked_elsewhere === true && <Tag text="Venue linked to another account" tone="warn" />}
            {item.possible_duplicate === true && <Tag text="Possible duplicate" tone="warn" />}
          </View>
          <Text style={s.who}>{[place || item.organizer_name, place ? 'linked place' : 'not linked'].filter(Boolean).join(' · ')}</Text>

          {resent && (
            <View style={s.prev}>
              <Text style={s.prevHead}>Last time you asked for:</Text>
              {item.prev_fix_items.map((it, k) => (
                <View key={k} style={s.prevRow}>
                  <Text style={s.prevText}>{prevFixLine(it)}</Text>
                  <Text style={[s.prevState, it.changed === false && s.prevStateNo]}>{prevFixChanged(it)}</Text>
                </View>
              ))}
              {!!item.last_fix_at && (
                <Text style={s.prevMeta}>{`Fix asked ${shortDate(item.last_fix_at)} by ${item.last_fix_by_me === true ? 'you' : 'another admin'} · sent again ${sentAgainText(item.submitted_at)}`}</Text>
              )}
            </View>
          )}

          <Photos photos={photos} loading={loading || opening.busy} width={Math.max(width - 32, 200)} onLookAgain={load} changed={has('photos')} />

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
          <Button title="Approve" onPress={approve} loading={approving.busy} disabled={loading || off} />
          <View style={s.barRow}>
            <Button title="Ask for a fix" variant="secondary" onPress={() => setSheet('fix')} disabled={off} style={s.half} />
            <Button title="Remove" variant="secondary" onPress={() => setSheet('remove')} disabled={off} style={s.half} />
          </View>
        </View>

        <OrganiserFixSheet visible={sheet === 'fix'} item={item} onClose={() => setSheet(null)} onBusy={setSheetBusy} onDone={(m, o) => { setSheet(null); onChanged?.(m, o) }} />
        <OrganiserRemoveSheet visible={sheet === 'remove'} target={{ live: false, id: item.id, version: item.version, title: item.title }}
          onClose={() => setSheet(null)} onBusy={setSheetBusy} onDone={(m, o) => { setSheet(null); onChanged?.(m, o) }} />
        {canDeleteNow && (
          <OrganiserDeleteSheet visible={sheet === 'delete'} target={liveTarget} onClose={() => setSheet(null)} onBusy={setSheetBusy} onDone={(m, o) => { setSheet(null); onChanged?.(m, o) }} />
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
  menu:      { position: 'absolute', right: 12, top: 56, zIndex: 5, backgroundColor: colors.card, borderRadius: radii.md, ...elevation.floating },
  menuItem:  { minHeight: TAP, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16 },
  menuText:  { ...type.body, fontFamily: font.semibold, color: colors.dangerInk },
  body:      { paddingHorizontal: 16, paddingBottom: 24 },
  tags:      { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tag:       { paddingHorizontal: 10, paddingVertical: 4, borderRadius: radii.pill, backgroundColor: colors.primaryLight },
  tagText:   { ...type.meta, fontFamily: font.semibold, color: colors.primaryDark },
  tagWarn:   { backgroundColor: colors.dangerLight },
  tagTextWarn:{ color: colors.dangerInk },
  who:       { ...type.small, color: colors.textSecondary, marginTop: 8 },
  prev:      { marginTop: 14, padding: 12, borderRadius: radii.md, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  prevHead:  { ...type.small, fontFamily: font.bold, color: colors.textPrimary, marginBottom: 6 },
  prevRow:   { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, paddingVertical: 4 },
  prevText:  { flex: 1, ...type.small, color: colors.textPrimary },
  prevState: { ...type.meta, fontFamily: font.bold, color: colors.successInk },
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
