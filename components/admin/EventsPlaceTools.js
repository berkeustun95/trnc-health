// Admin → Events → "Place tools" (EVENTS_ORGANISER). English only, like the rest of the admin area; every string here is a DRAFT.
// Venue places and their one-time link codes (QR screen), linking an account to a place, the WhatsApp link requests, and the terms per place
// (partner switch, monthly number). Reads / writes through the 20261290 RPCs.
// Privacy: an account is found by e-mail and shown by NAME only (admin_find_event_tester: it does not make anyone a tester); the e-mail,
// user ids, link codes and phone numbers are never logged, and the e-mail is cleared right after the lookup.
import { useState, useEffect, useCallback, useRef } from 'react'
import { View, Text, ScrollView, TouchableOpacity, Switch, ActivityIndicator, StyleSheet, useWindowDimensions } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, font, elevation, press, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { REGIONS, REGION_LABEL_KEY } from '../../constants/regions'
import ConfirmDialog from '../ui/ConfirmDialog'
import Button from '../ui/Button'
import { Field, Block, MONTHLY_RANGE } from './EventsOrganiserSettings'
import PlaceLinkCode from './PlaceLinkCode'

const REGION_LABELS = Object.fromEntries(REGIONS.map(r => [r, t(REGION_LABEL_KEY[r], 'English')]))
const NAME_RANGE = [2, 120]
const COORD_RE = /^-?\d{1,3}(\.\d+)?$/
const PAIR_RE = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*[,;]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/
const SEARCH_MIN = 2

// An RPC error → a short English line. Never the raw message.
export function placeErrorLine(error) {
  const m = String(error?.message ?? '')
  if (m.includes('ADMIN_ONLY')) return 'Admin access is required.'
  if (m.includes('ALREADY_LINKED')) return 'That place is already linked to an account.'
  if (m.includes('NOT_FOUND')) return 'Not found. The place, account or request may have changed.'
  if (m.includes('BAD_FIELDS')) return 'Some values are not valid. Check the name, point and numbers.'
  if (/network|fetch|timeout|timed out|offline|connection/i.test(m)) return 'No connection. Try again.'
  return 'Something went wrong. Try again.'
}

// An Error carrying the line a Q-screen retry shows.
const lineError = e => Object.assign(new Error('place tools'), { userLine: placeErrorLine(e) })

const inRange = (v, lo, hi) => COORD_RE.test(v) && Number(v) >= lo && Number(v) <= hi
// North Cyprus sits at about 35.0 to 35.7 N, 32.6 to 34.6 E: a swapped or mistyped pair shows a hint (never blocks).
const looksCypriot = (lat, lng) => lat >= 34.4 && lat <= 36 && lng >= 32.2 && lng <= 34.8

const whenLabel = iso => {
  try { return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Famagusta' }) } catch { return '' }
}

function Msg({ msg }) {
  if (!msg) return null
  return <Text style={[s.msg, msg.ok ? s.ok : s.error]} accessibilityRole="alert">{msg.text}</Text>
}

function Chips({ options, value, onChange, label }) {
  return (
    <View style={s.chips} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map(o => {
        const on = o.value === value
        return (
          <TouchableOpacity key={o.value} style={[s.chip, on && s.chipOn]} onPress={() => onChange(o.value)} activeOpacity={press.small}
            accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${label}: ${o.label}`}>
            <Text style={[s.chipText, on && s.chipTextOn]}>{o.label}</Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

// ─── (a) Create venue place ──────────────────────────────────────────────────────────────────────────

function CreateVenue({ onCreated }) {
  const [name, setName] = useState('')
  const [lat, setLat] = useState('')
  const [lng, setLng] = useState('')
  const [region, setRegion] = useState(null)
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)

  // A pasted "35.34, 33.31" pair fills both fields.
  function onLat(v) {
    const m = PAIR_RE.exec(v)
    if (m) { setLat(m[1]); setLng(m[2]) } else setLat(v.trim())
  }

  const nameLen = Array.from(name.trim()).length
  const nameOk = nameLen >= NAME_RANGE[0] && nameLen <= NAME_RANGE[1]
  const latOk = inRange(lat, -90, 90)
  const lngOk = inRange(lng, -180, 180)
  const valid = nameOk && latOk && lngOk && !!region
  const faraway = latOk && lngOk && !looksCypriot(Number(lat), Number(lng))

  async function create() {
    setBusy(true); setMsg(null)
    try {
      const { data, error } = await supabase.rpc('admin_create_venue_place', {
        p_name: name.trim(), p_lat: Number(lat), p_lng: Number(lng), p_region: region, p_phone: phone.trim() || null,
      })
      if (error) throw error
      if (!data?.code || !data?.place_id) throw new Error('empty')
      const made = { placeId: data.place_id, name: name.trim(), meta: `Venue · ${REGION_LABELS[region]}`, code: data.code }
      setName(''); setLat(''); setLng(''); setRegion(null); setPhone('')
      onCreated(made)
    } catch (e) { setMsg({ ok: false, text: placeErrorLine(e) }) }
    setBusy(false)
  }

  return (
    <Block title="Create venue place">
      <Field label="Name" value={name} onChangeText={setName} maxLength={NAME_RANGE[1]} autoCapitalize="words"
        invalid={!!name && !nameOk} hint={!!name && !nameOk ? `${NAME_RANGE[0]} to ${NAME_RANGE[1]} characters` : null} />
      <View style={s.pair}>
        <Field style={s.half} label="Latitude" value={lat} onChangeText={onLat} keyboardType="numbers-and-punctuation" placeholder="35.3412"
          maxLength={24} invalid={!!lat && !latOk} />
        <Field style={s.half} label="Longitude" value={lng} onChangeText={v => setLng(v.trim())} keyboardType="numbers-and-punctuation" placeholder="33.3190"
          maxLength={24} invalid={!!lng && !lngOk} />
      </View>
      <Text style={s.hint}>You can paste "latitude, longitude" into Latitude.</Text>
      {faraway && <Text style={s.warn}>This point is outside North Cyprus. Check that latitude and longitude are not swapped.</Text>}
      <Text style={[s.label, { marginTop: 12 }]}>Region</Text>
      <Chips options={REGIONS.map(r => ({ value: r, label: REGION_LABELS[r] }))} value={region} onChange={setRegion} label="Region" />
      <Field style={{ marginTop: 12 }} label="Public phone (optional)" value={phone} onChangeText={setPhone} keyboardType="phone-pad" maxLength={30}
        placeholder="+90 392 123 45 67" />
      <Button title="Create place and code" onPress={create} loading={busy} disabled={!valid} />
      <Msg msg={msg} />
    </Block>
  )
}

// ─── (d) Terms per place ─────────────────────────────────────────────────────────────────────────────

const FIELD_LABEL = { is_partner: 'Partner', monthly_limit: 'Monthly number' }
function logValue(field, v) {
  if (field === 'is_partner') return v === 'true' ? 'On' : 'Off'
  if (v === 'none') return 'No limit'
  if (typeof v === 'string' && v.startsWith('default:')) return `Default (${v.slice(8)})`
  return String(v ?? '')
}

function PlaceTerms({ placeId }) {
  const [data, setData] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [partner, setPartner] = useState(false)
  const [noLimit, setNoLimit] = useState(false)
  const [monthly, setMonthly] = useState('')
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState(null)

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const { data: d, error } = await supabase.rpc('admin_event_settings')
      if (error) throw error
      const entry = (Array.isArray(d?.terms) ? d.terms : []).find(x => x.place_id === placeId) ?? null
      const dflt = d?.settings?.default_monthly
      setData({ entry, dflt })
      setPartner(entry ? !!entry.is_partner : false)
      setNoLimit(entry ? entry.monthly_limit == null : false)
      setMonthly(String(entry ? (entry.monthly_limit ?? '') : (dflt ?? '')))
    } catch (e) { setLoadError(placeErrorLine(e)) }
  }, [placeId])
  useEffect(() => { setData(null); setMsg(null); load() }, [load])

  const monthlyOk = /^\d{1,3}$/.test(monthly) && Number(monthly) >= MONTHLY_RANGE[0] && Number(monthly) <= MONTHLY_RANGE[1]
  const entry = data?.entry
  const changed = !!data && (entry
    ? partner !== !!entry.is_partner || noLimit !== (entry.monthly_limit == null) || (!noLimit && Number(monthly) !== entry.monthly_limit)
    : true)
  const canSave = !!data && (noLimit || monthlyOk) && changed && !saving

  async function save() {
    setSaving(true); setMsg(null)
    try {
      const { error } = await supabase.rpc('set_place_terms', {
        p_place_id: placeId, p_is_partner: partner, p_monthly_limit: noLimit ? null : Number(monthly), p_no_limit: noLimit,
      })
      if (error) throw error
      await load()
      setMsg({ ok: true, text: 'Saved.' })
    } catch (e) { setMsg({ ok: false, text: placeErrorLine(e) }) }
    setSaving(false)
  }

  if (loadError && !data) return <View><Text style={s.error}>{loadError}</Text><Button title="Try again" variant="secondary" onPress={load} style={{ marginTop: 8 }} /></View>
  if (!data) return <ActivityIndicator color={colors.primary} />
  const log = Array.isArray(entry?.log) ? entry.log : []
  return (
    <View>
      <Text style={s.subTitle}>Terms</Text>
      {!entry && <Text style={s.hint}>No custom terms yet: this place uses the default monthly number ({data.dflt ?? '?'}).</Text>}
      <View style={s.switchRow}>
        <Text style={s.switchLabel}>Partner</Text>
        <Switch value={partner} onValueChange={setPartner} trackColor={{ true: colors.primary }} accessibilityLabel="Partner" />
      </View>
      <View style={s.switchRow}>
        <Text style={s.switchLabel}>No limit</Text>
        <Switch value={noLimit} onValueChange={setNoLimit} trackColor={{ true: colors.primary }} accessibilityLabel="No limit" />
      </View>
      {!noLimit && (
        <Field label="Monthly number" value={monthly} onChangeText={setMonthly} keyboardType="number-pad" maxLength={3}
          invalid={!monthlyOk} hint={`${MONTHLY_RANGE[0]} to ${MONTHLY_RANGE[1]} events per month`} />
      )}
      {!!entry && <Text style={s.hint}>Used this month: {Number(entry.used) || 0}</Text>}
      <Button title="Save terms" onPress={save} loading={saving} disabled={!canSave} style={{ marginTop: 10 }} />
      <Msg msg={msg} />
      {log.length > 0 && (
        <View style={{ marginTop: 12 }}>
          <Text style={s.label}>Change history</Text>
          {log.map((l, i) => (
            <Text key={i} style={s.logLine}>{`${whenLabel(l.at)} · ${FIELD_LABEL[l.field] ?? l.field}: ${logValue(l.field, l.old)} → ${logValue(l.field, l.new)}`}</Text>
          ))}
        </View>
      )}
    </View>
  )
}

// ─── (b) Place search and the selected place ─────────────────────────────────────────────────────────

function PlacePanel({ place, onCode, onChanged }) {
  const [linked, setLinked] = useState(undefined)   // true | false | null (unreadable) | undefined (loading)
  const [email, setEmail] = useState('')
  const [found, setFound] = useState(null)          // { user_id, name } | 'none' | null
  const [finding, setFinding] = useState(false)
  const [confirm, setConfirm] = useState(null)      // 'link' | 'unlink'
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const [codeBusy, setCodeBusy] = useState(false)

  const readLinked = useCallback(async () => {
    try {
      const { data, error } = await supabase.from('place_members').select('place_id').eq('place_id', place.id)
      setLinked(error ? null : Array.isArray(data) && data.length > 0)
    } catch { setLinked(null) }
  }, [place.id])
  useEffect(() => { setLinked(undefined); setFound(null); setEmail(''); setMsg(null); readLinked() }, [readLinked])

  const meta = `${place.category === 'venue' ? 'Venue' : place.category || 'Place'}${REGION_LABELS[place.region] ? ` · ${REGION_LABELS[place.region]}` : ''}`

  async function newCode() {
    setCodeBusy(true); setMsg(null)
    try {
      const { data, error } = await supabase.rpc('create_place_link_code', { p_place_id: place.id })
      if (error) throw error
      if (typeof data !== 'string' || !data) throw new Error('empty')
      onCode({ placeId: place.id, name: place.name, meta, code: data })
    } catch (e) { setMsg({ ok: false, text: placeErrorLine(e) }); readLinked() }
    setCodeBusy(false)
  }

  async function findAccount() {
    const q = email.trim()
    if (!q) return
    setFinding(true); setMsg(null); setFound(null)
    try {
      const { data, error } = await supabase.rpc('admin_find_event_tester', { p_email: q })
      if (error) throw error
      setFound(data && data.user_id ? { user_id: data.user_id, name: data.name || null } : 'none')
    } catch (e) { setMsg({ ok: false, text: placeErrorLine(e) }) }
    setEmail('')   // the e-mail is not kept past the call
    setFinding(false)
  }

  async function runConfirm() {
    setBusy(true); setMsg(null)
    try {
      let r
      if (confirm === 'unlink') r = await supabase.rpc('admin_unlink_place', { p_place_id: place.id })
      else r = await supabase.rpc(linked ? 'admin_move_place' : 'admin_link_place', { p_place_id: place.id, p_user_id: found.user_id })
      if (r.error) throw r.error
      setMsg({ ok: true, text: confirm === 'unlink' ? 'Unlinked.' : linked ? 'Moved to that account.' : 'Linked to that account.' })
      setFound(null)
      await readLinked()
      onChanged?.()
    } catch (e) { setMsg({ ok: false, text: placeErrorLine(e) }) }
    setConfirm(null)
    setBusy(false)
  }

  return (
    <View style={s.panel}>
      <Text style={s.panelName}>{place.name}</Text>
      <Text style={s.hint}>{meta}{place.status && place.status !== 'active' ? ` · ${place.status}` : ''}</Text>
      <Text style={[s.linkState, linked === true && s.linkOn]}>
        {linked === undefined ? 'Checking link…' : linked === null ? 'Link status unknown' : linked ? 'Linked to an account' : 'Not linked'}
      </Text>

      {linked === false && <Button title="New code" variant="secondary" onPress={newCode} loading={codeBusy} style={{ marginTop: 10 }} />}

      {(linked === true || linked === false) && (
        <View style={{ marginTop: 12 }}>
          <Field label={linked ? 'Move to account (e-mail)' : 'Link to account (e-mail)'} value={email} onChangeText={setEmail}
            keyboardType="email-address" placeholder="name@example.com" />
          <Button title="Find account" variant="secondary" onPress={findAccount} loading={finding} disabled={!email.trim()} />
          {found === 'none' && <Text style={s.hint}>No account found for that e-mail.</Text>}
          {!!found && found !== 'none' && (
            <View style={s.foundRow}>
              <Text style={s.foundName} numberOfLines={1}>{found.name || 'No name'}</Text>
              <TouchableOpacity style={s.actBtn} onPress={() => setConfirm('link')} activeOpacity={press.small} accessibilityRole="button"
                accessibilityLabel={`${linked ? 'Move to' : 'Link to'} ${found.name || 'this account'}`}>
                <Text style={s.actText}>{linked ? 'Move' : 'Link'}</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      )}

      {linked === true && <Button title="Unlink" variant="danger" onPress={() => setConfirm('unlink')} style={{ marginTop: 12 }} />}
      <Msg msg={msg} />

      <View style={s.termsWrap}><PlaceTerms placeId={place.id} /></View>

      <ConfirmDialog visible={!!confirm} lang="English" loading={busy} destructive={confirm === 'unlink'}
        title={confirm === 'unlink' ? 'Unlink this place?' : linked ? 'Move this place?' : 'Link this place?'}
        message={confirm === 'unlink'
          ? `${place.name} loses its account. Its events stay with the place, and nobody can reach them until it is linked again.`
          : linked
            ? `${place.name} moves from its current account to ${found?.name || 'this account'}, with its events and open submissions.`
            : `${place.name} will be linked to ${found?.name || 'this account'}.`}
        confirmLabel={confirm === 'unlink' ? 'Unlink' : linked ? 'Move' : 'Link'} onConfirm={runConfirm} onCancel={() => { if (!busy) setConfirm(null) }} />
    </View>
  )
}

function PlaceSearch({ onCode, onChanged }) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState(null)
  const [picked, setPicked] = useState(null)
  const [msg, setMsg] = useState(null)
  const seq = useRef(0)

  useEffect(() => {
    const q = query.trim().replace(/[%_\\]/g, ' ').replace(/\s+/g, ' ')
    if (Array.from(q).length < SEARCH_MIN) { setResults(null); return }
    const mine = ++seq.current
    const timer = setTimeout(async () => {
      try {
        const { data, error } = await supabase.from('places').select('id, name, region, category, status, phone').ilike('name', `%${q}%`).order('name').limit(20)
        if (mine !== seq.current) return
        if (error) throw error
        setMsg(null)
        setResults(Array.isArray(data) ? data : [])
      } catch (e) { if (mine === seq.current) { setResults(null); setMsg({ ok: false, text: placeErrorLine(e) }) } }
    }, 300)
    return () => clearTimeout(timer)
  }, [query])

  return (
    <Block title="Find a place">
      <Field label="Search by name" value={query} onChangeText={v => { setQuery(v); setPicked(null) }} autoCapitalize="none" placeholder="Place name" />
      <Msg msg={msg} />
      {results && results.length === 0 && <Text style={s.hint}>No place found with that name.</Text>}
      {results && results.map(p => (
        <TouchableOpacity key={p.id} style={[s.result, picked?.id === p.id && s.resultOn]} onPress={() => setPicked(p)} activeOpacity={press.small}
          accessibilityRole="button" accessibilityState={{ selected: picked?.id === p.id }}>
          <Text style={s.resultName} numberOfLines={1}>{p.name}</Text>
          <Text style={s.hint} numberOfLines={1}>{[p.category, REGION_LABELS[p.region], p.status !== 'active' ? p.status : null].filter(Boolean).join(' · ')}</Text>
        </TouchableOpacity>
      ))}
      {!!picked && <PlacePanel key={picked.id} place={picked} onCode={onCode} onChanged={onChanged} />}
    </Block>
  )
}

// ─── (c) WhatsApp link requests ──────────────────────────────────────────────────────────────────────

function LinkRequests({ refreshKey }) {
  const [list, setList] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [confirm, setConfirm] = useState(null)   // { id, approve, name }
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const { data, error } = await supabase.rpc('admin_place_link_requests')
      if (error) throw error
      setList(Array.isArray(data) ? data : [])
    } catch (e) { setLoadError(placeErrorLine(e)) }
  }, [])
  useEffect(() => { load() }, [load, refreshKey])

  async function decide() {
    setBusy(true); setMsg(null)
    try {
      const { error } = await supabase.rpc('decide_place_link_request', { p_id: confirm.id, p_approve: confirm.approve })
      if (error) throw error
      setMsg({ ok: true, text: confirm.approve ? 'Approved. The account is linked.' : 'Rejected.' })
    } catch (e) { setMsg({ ok: false, text: placeErrorLine(e) }) }
    setConfirm(null)
    setBusy(false)
    load()
  }

  return (
    <Block title="WhatsApp link requests">
      <Text style={s.hint}>Match the number the message came from with the place's public phone before you approve.</Text>
      {loadError && !list && <Text style={s.error}>{loadError}</Text>}
      {!list && !loadError && <ActivityIndicator color={colors.primary} style={{ marginTop: 10 }} />}
      {list && list.length === 0 && <Text style={[s.hint, { marginTop: 8 }]}>No open requests.</Text>}
      {list && list.map(r => (
        <View key={r.id} style={s.request}>
          <Text style={s.panelName}>{r.place_name}</Text>
          <Text style={s.reqLine}>Code: <Text style={s.reqCode} selectable>{r.short_code}</Text></Text>
          <Text style={s.reqLine}>Place phone: {r.place_phone || 'none on file'}</Text>
          <Text style={s.hint}>{whenLabel(r.created_at)}</Text>
          <View style={s.reqActions}>
            <Button title="Reject" variant="secondary" onPress={() => setConfirm({ id: r.id, approve: false, name: r.place_name })} style={s.half} fullWidth />
            <Button title="Approve" onPress={() => setConfirm({ id: r.id, approve: true, name: r.place_name })} style={s.half} fullWidth />
          </View>
        </View>
      ))}
      <Button title="Refresh" variant="text" onPress={load} />
      <Msg msg={msg} />
      <ConfirmDialog visible={!!confirm} lang="English" loading={busy} destructive={confirm?.approve === false}
        title={confirm?.approve ? 'Approve this request?' : 'Reject this request?'}
        message={confirm?.approve ? `The account that sent it is linked to ${confirm?.name}.` : `The request for ${confirm?.name} is closed. Nothing is linked.`}
        confirmLabel={confirm?.approve ? 'Approve' : 'Reject'} onConfirm={decide} onCancel={() => { if (!busy) setConfirm(null) }} />
    </Block>
  )
}

// ─── The card ────────────────────────────────────────────────────────────────────────────────────────

export default function EventsPlaceTools() {
  const { height } = useWindowDimensions()
  const [open, setOpen] = useState(false)
  const [qr, setQr] = useState(null)               // { placeId, name, meta, code } while the QR screen is up
  const [refreshKey, setRefreshKey] = useState(0)  // bumps the requests list after a link change

  // "New code" on the QR screen: a fresh code for the same place (the old one is cancelled by the server).
  async function newCode() {
    const { data, error } = await supabase.rpc('create_place_link_code', { p_place_id: qr.placeId })
    if (error) throw lineError(error)
    if (typeof data !== 'string' || !data) throw lineError(null)
    setQr(q => (q ? { ...q, code: data } : q))
  }

  return (
    <View style={s.card}>
      <TouchableOpacity style={s.head} onPress={() => setOpen(o => !o)} activeOpacity={press.small} accessibilityRole="button"
        accessibilityState={{ expanded: open }} accessibilityLabel="Place tools">
        <View style={s.headText}>
          <Text style={s.title}>Place tools</Text>
          <Text style={s.sub}>Venue places, link codes, WhatsApp requests, terms</Text>
        </View>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textSecondary} />
      </TouchableOpacity>

      {open && (
        <ScrollView style={{ maxHeight: height * 0.6 }} nestedScrollEnabled keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator>
          <CreateVenue onCreated={setQr} />
          <PlaceSearch onCode={setQr} onChanged={() => setRefreshKey(k => k + 1)} />
          <LinkRequests refreshKey={refreshKey} />
        </ScrollView>
      )}

      <PlaceLinkCode visible={!!qr} name={qr?.name ?? ''} meta={qr?.meta} code={qr?.code ?? ''} onNewCode={newCode} onClose={() => setQr(null)} />
    </View>
  )
}

const s = StyleSheet.create({
  card:      { backgroundColor: colors.card, borderRadius: radii.card, marginBottom: 12, overflow: 'hidden', ...elevation.card },
  head:      { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 60, paddingHorizontal: 16, paddingVertical: 10 },
  headText:  { flex: 1, minWidth: 0 },
  title:     { ...type.rowTitle, color: colors.textPrimary },
  sub:       { ...type.meta, color: colors.textSecondary, marginTop: 2 },
  label:     { ...type.meta, fontFamily: font.semibold, color: colors.textSecondary, marginBottom: 6 },
  hint:      { ...type.meta, color: colors.textSecondary, marginTop: 6 },
  warn:      { ...type.small, color: colors.dangerInk, marginTop: 6 },
  msg:       { ...type.small, marginTop: 10 },
  ok:        { color: colors.successInk },
  error:     { color: colors.dangerInk },
  pair:      { flexDirection: 'row', gap: 12 },
  half:      { flex: 1 },

  chips:     { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip:      { minHeight: 40, paddingHorizontal: 14, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.soft },
  chipOn:    { backgroundColor: colors.primaryLight, borderWidth: 1.5, borderColor: colors.primary },
  chipText:  { ...type.small, fontFamily: font.medium, color: colors.textSecondary },
  chipTextOn:{ fontFamily: font.semibold, color: colors.primaryDark },

  result:    { minHeight: TAP + 4, justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 6, borderRadius: radii.md, backgroundColor: colors.canvas, marginTop: 6,
               borderWidth: 1.5, borderColor: 'transparent' },
  resultOn:  { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  resultName:{ ...type.rowTitle, color: colors.textPrimary },

  panel:     { marginTop: 14, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  panelName: { ...type.rowTitle, color: colors.textPrimary },
  linkState: { ...type.small, fontFamily: font.semibold, color: colors.textSecondary, marginTop: 6 },
  linkOn:    { color: colors.primaryDark },
  foundRow:  { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: TAP, marginTop: 4 },
  foundName: { flex: 1, ...type.body, color: colors.textPrimary },
  actBtn:    { minHeight: TAP, minWidth: TAP, paddingHorizontal: 8, justifyContent: 'center', alignItems: 'center' },
  actText:   { ...type.small, fontFamily: font.semibold, color: colors.primaryDark },
  termsWrap: { marginTop: 16, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  subTitle:  { ...type.small, fontFamily: font.bold, color: colors.textPrimary, marginBottom: 4 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: TAP },
  switchLabel:{ ...type.body, color: colors.textPrimary },
  logLine:   { ...type.meta, color: colors.textSecondary, marginTop: 4 },

  request:   { marginTop: 12, padding: 12, borderRadius: radii.md, backgroundColor: colors.canvas, gap: 2 },
  reqLine:   { ...type.small, color: colors.textPrimary },
  reqCode:   { fontFamily: font.bold, letterSpacing: 1 },
  reqActions:{ flexDirection: 'row', gap: 10, marginTop: 10 },
})
