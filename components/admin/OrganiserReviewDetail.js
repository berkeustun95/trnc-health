// A2: one event to review (slice 4). Shows exactly the version that Approve sends: the photos are loaded here (signed URL -> bytes + eTag, checked against
// the recorded tag), and Approve sends the version shown. No account name, phone, email or id anywhere. English only.
import { useState, useEffect, useCallback, useRef } from 'react'
import { Modal, View, Text, ScrollView, Image, TouchableOpacity, StyleSheet, ActivityIndicator, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, font, elevation, press, TAP } from '../../constants/theme'
import { addBackListener } from '../../utils/backHandler'
import Button from '../ui/Button'
import OrganiserFixSheet from './OrganiserFixSheet'
import OrganiserRemoveSheet from './OrganiserRemoveSheet'
import OrganiserDeleteSheet from './OrganiserDeleteSheet'
import { loadReviewPhotos, COULDNT_CHECK } from '../../utils/organiserReviewPhotos'
import { approveSubmission } from '../../utils/organiserReviewActions'
import { cardTags, prevFixLine, prevFixChanged, whenLine, timeText, shortDate, sentAgainText } from '../../utils/organiserReviewText'

const categoryText = c => String(c ?? '').replace(/_/g, ' ').replace(/^./, x => x.toUpperCase())

function Tag({ text, tone }) {
  return <View style={[s.tag, tone === 'warn' && s.tagWarn]}><Text style={[s.tagText, tone === 'warn' && s.tagTextWarn]}>{text}</Text></View>
}

function Row({ label, value }) {
  if (!value) return null
  return (
    <View style={s.row}>
      <Text style={s.rowLabel}>{label}</Text>
      <Text style={s.rowValue}>{value}</Text>
    </View>
  )
}

function Photos({ photos, loading, width, onLookAgain }) {
  const [i, setI] = useState(0)
  if (loading) return <View style={[s.photoBox, { width }]}><ActivityIndicator color={colors.primary} /></View>
  if (!photos.length) return null
  return (
    <View style={s.photoWrap}>
      <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false} style={{ width }}
        onMomentumScrollEnd={e => setI(Math.round(e.nativeEvent.contentOffset.x / width))}>
        {photos.map((p, k) => (
          <View key={k} style={[s.photoBox, { width }]}>
            {p.uri && p.status !== 'unchecked' ? <Image source={{ uri: p.uri }} style={s.photo} resizeMode="cover" accessibilityLabel={`Photo ${k + 1}`} />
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
      <Text style={s.photoCount}>{`${Math.min(i + 1, photos.length)} / ${photos.length} ${photos.length === 1 ? 'photo' : 'photos'}`}</Text>
    </View>
  )
}

// item = a queue item from admin_event_review_queue. onClose(); onChanged(message) after any decision (the list reloads and closes this).
export default function OrganiserReviewDetail({ item, visible, onClose, onChanged }) {
  const { width } = useWindowDimensions()
  const [photos, setPhotos] = useState([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [retry, setRetry] = useState(null)
  const [menu, setMenu] = useState(false)
  const [sheet, setSheet] = useState(null)   // 'fix' | 'remove' | 'delete'
  const seq = useRef(0)

  const load = useCallback(async () => {
    if (!item) return
    const mine = ++seq.current
    setLoading(true)
    const r = await loadReviewPhotos(supabase, item)
    if (mine === seq.current) { setPhotos(r); setLoading(false) }
  }, [item])

  useEffect(() => {
    if (visible !== true || !item) return
    setError(null); setRetry(null); setMenu(false); setSheet(null)
    load()
  }, [visible, item, load])

  useEffect(() => {
    if (visible !== true) return
    const sub = addBackListener(() => {
      if (menu) { setMenu(false); return true }
      if (sheet) { setSheet(null); return true }
      onClose?.()
      return true
    })
    return () => sub.remove()
  }, [visible, menu, sheet, onClose])

  async function approve() {
    if (busy || !item) return
    setBusy(true); setError(null); setRetry(null)
    const r = await approveSubmission(supabase, { id: item.id, version: item.version, kind: item.kind, title: item.title, photos })
    setBusy(false)
    if (r.status === 'done') { onChanged?.(r.message); return }
    setError(r.message)
    if (r.status === 'stuck') setRetry(() => r.retry)
  }

  async function retryMove() {
    setBusy(true)
    const ok = await retry?.()
    setBusy(false)
    if (ok) { setError(null); setRetry(null) }
  }

  if (!item) return null
  const tags = cardTags(item)
  const place = item.owner_place_name
  const price = item.is_free ? 'Free' : item.price_amount != null ? `${item.price_amount} ${item.price_currency ?? ''}`.trim() : ''
  const end = item.end_date && timeText(item.end_date) ? `–${timeText(item.end_date)}` : ''
  const resent = item.resent === true && Array.isArray(item.prev_fix_items) && item.prev_fix_items.length > 0
  const canDeleteNow = item.kind === 'edit' && !!item.event_id
  const liveTarget = { id: item.event_id, title: item.title }

  return (
    <Modal visible={visible === true} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => { if (menu) setMenu(false); else onClose?.() }}>
      <SafeAreaView style={s.screen}>
        <View style={s.header}>
          <TouchableOpacity onPress={onClose} style={s.iconBtn} accessibilityRole="button" accessibilityLabel="Close"><Ionicons name="chevron-down" size={24} color={colors.textSecondary} /></TouchableOpacity>
          <Text style={s.headerTitle}>Review</Text>
          {canDeleteNow
            ? <TouchableOpacity onPress={() => setMenu(m => !m)} style={s.iconBtn} accessibilityRole="button" accessibilityLabel="More"><Ionicons name="ellipsis-horizontal" size={22} color={colors.textSecondary} /></TouchableOpacity>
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

          <Photos photos={photos} loading={loading} width={Math.max(width - 32, 200)} onLookAgain={load} />

          <Text style={s.title}>{item.title}</Text>
          <Text style={s.meta}>{[categoryText(item.category), whenLine(item.start_date, '') + end].filter(Boolean).join(' · ')}</Text>
          <Row label="Venue" value={[item.venue_name, item.place_id ? 'listed on Explore' : null].filter(Boolean).join(' · ')} />
          <Row label="How to find it" value={item.venue_hint} />
          <Row label="Price" value={price} />
          <Row label="Ticket link" value={item.ticket_url} />
          <Row label="Organiser" value={item.organizer_name} />
          <Row label="Music genre" value={item.music_genre} />
          <Row label="Performers" value={Array.isArray(item.performers) ? item.performers.join(', ') : ''} />
          {!!item.description && <Text style={s.desc}>{item.description}</Text>}
          <Text style={s.exact}>This is the exact version you approve. If it changes while you look, Approve asks you to look again.</Text>
          {!!error && (
            <TouchableOpacity disabled={!retry} onPress={retryMove} accessibilityRole={retry ? 'button' : 'alert'}>
              <Text style={s.error}>{error}</Text>
            </TouchableOpacity>
          )}
          {!!error && !retry && /look again|changed|no longer/i.test(error) && (
            <TouchableOpacity onPress={() => onChanged?.(null)} style={s.linkBtn} accessibilityRole="button"><Text style={s.linkText}>Back to the list</Text></TouchableOpacity>
          )}
        </ScrollView>

        <View style={s.bar}>
          <Button title="Approve" onPress={approve} loading={busy} disabled={loading} />
          <View style={s.barRow}>
            <Button title="Ask for a fix" variant="secondary" onPress={() => setSheet('fix')} style={s.half} />
            <Button title="Remove" variant="secondary" onPress={() => setSheet('remove')} style={s.half} />
          </View>
        </View>

        <OrganiserFixSheet visible={sheet === 'fix'} item={item} onClose={() => setSheet(null)} onDone={m => { setSheet(null); onChanged?.(m) }} />
        <OrganiserRemoveSheet visible={sheet === 'remove'} target={{ live: false, id: item.id, version: item.version, title: item.title }}
          onClose={() => setSheet(null)} onDone={m => { setSheet(null); onChanged?.(m) }} />
        {canDeleteNow && (
          <OrganiserDeleteSheet visible={sheet === 'delete'} target={liveTarget} onClose={() => setSheet(null)} onDone={m => { setSheet(null); onChanged?.(m) }} />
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
  photoCount:{ ...type.meta, color: colors.textSecondary, marginTop: 6 },
  linkBtn:   { minHeight: TAP, justifyContent: 'center', alignSelf: 'flex-start' },
  linkText:  { ...type.small, fontFamily: font.semibold, color: colors.primaryDark },
  title:     { ...type.sectionHeading, color: colors.textPrimary, marginTop: 14 },
  meta:      { ...type.small, color: colors.textSecondary, marginTop: 4, marginBottom: 8 },
  row:       { flexDirection: 'row', gap: 12, paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  rowLabel:  { width: 96, ...type.meta, fontFamily: font.semibold, color: colors.textSecondary },
  rowValue:  { flex: 1, ...type.body, color: colors.textPrimary },
  desc:      { ...type.body, color: colors.textPrimary, marginTop: 10, lineHeight: 21 },
  exact:     { ...type.meta, color: colors.textSecondary, marginTop: 16 },
  error:     { ...type.small, color: colors.dangerInk, marginTop: 12 },
  bar:       { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 12, gap: 8, backgroundColor: colors.card, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, flexShrink: 0 },
  barRow:    { flexDirection: 'row', gap: 8 },
  half:      { flex: 1 },
})
