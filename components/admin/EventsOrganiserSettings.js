// Admin → Events → "Organiser settings" (EVENTS_ORGANISER). English only, like the rest of the admin screens.
// Reads admin_event_settings() and writes through set_event_admin_settings / admin_*_event_tester / set_ada_whatsapp (20261290).
// The two go-live switches ('all' write mode, 'on' nightlife gate) are migrations: this card never offers them.
// Privacy: a tester is found by e-mail and shown by NAME only; the e-mail and the user id are never displayed, logged or kept past the call.
import { useState, useCallback } from 'react'
import { View, Text, TextInput, ScrollView, TouchableOpacity, ActivityIndicator, StyleSheet, useWindowDimensions } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, font, elevation, press, TAP } from '../../constants/theme'
import ConfirmDialog from '../ui/ConfirmDialog'
import Button from '../ui/Button'

// Mirrors event_admin_settings' CHECK constraints (20261290): daily_brake 1..50, default_monthly 0..500.
export const BRAKE_RANGE = [1, 50]
export const MONTHLY_RANGE = [0, 500]
const TIME_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/
const E164_RE = /^\+[1-9][0-9]{7,14}$/
const WRITE_OPTIONS = [{ value: 'off', label: 'Off' }, { value: 'testers', label: 'Testers only' }]

// An RPC error → a short English line. Never the raw message.
export function adminErrorLine(error) {
  const m = String(error?.message ?? '')
  if (m.includes('ADMIN_ONLY')) return 'Admin access is required.'
  if (m.includes('GO_LIVE_IS_A_MIGRATION')) return 'That switch is changed by a migration, not from here.'
  if (m.includes('BAD_FIELDS')) return 'Some values are not valid. Check the numbers, times and phone number.'
  if (m.includes('NOT_FOUND')) return 'That account was not found.'
  if (/network|fetch|timeout|timed out|offline|connection/i.test(m)) return 'No connection. Try again.'
  return 'Something went wrong. Try again.'
}

const isInt = (v, [lo, hi]) => /^\d{1,4}$/.test(v) && Number(v) >= lo && Number(v) <= hi

export function Segmented({ options, value, onChange, label }) {
  return (
    <View style={s.segTrack} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map(o => {
        const on = o.value === value
        return (
          <TouchableOpacity key={o.value} style={[s.seg, on && s.segOn]} onPress={() => onChange(o.value)} activeOpacity={press.small}
            accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${label}: ${o.label}`}>
            <Text style={[s.segText, on && s.segTextOn]}>{o.label}</Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

export function Field({ label, hint, value, onChangeText, keyboardType, placeholder, maxLength, invalid, style, autoCapitalize = 'none' }) {
  return (
    <View style={[s.field, style]}>
      <Text style={s.label}>{label}</Text>
      <TextInput style={[s.input, invalid && s.inputBad]} value={value} onChangeText={onChangeText} keyboardType={keyboardType}
        placeholder={placeholder} placeholderTextColor={colors.textSecondary} maxLength={maxLength} autoCapitalize={autoCapitalize}
        autoCorrect={false} accessibilityLabel={label} />
      {!!hint && <Text style={[s.hint, invalid && s.hintBad]}>{hint}</Text>}
    </View>
  )
}

export function Block({ title, children }) {
  return (
    <View style={s.block}>
      <Text style={s.blockTitle}>{title}</Text>
      {children}
    </View>
  )
}

export default function EventsOrganiserSettings() {
  const { height } = useWindowDimensions()
  const [open, setOpen] = useState(false)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(null)
  // settings form (strings so a half-typed number is never lost)
  const [brake, setBrake] = useState('')
  const [monthly, setMonthly] = useState('')
  const [times, setTimes] = useState([])
  const [writeMode, setWriteMode] = useState('off')
  const [gate, setGate] = useState('off')
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState(null)   // { ok, text }
  // testers
  const [email, setEmail] = useState('')
  const [found, setFound] = useState(null)       // { user_id, name } | 'none' | null
  const [finding, setFinding] = useState(false)
  const [testerMsg, setTesterMsg] = useState(null)
  const [confirm, setConfirm] = useState(null)   // { kind: 'add' | 'remove', user_id, name }
  const [confirming, setConfirming] = useState(false)
  // whatsapp
  const [wa, setWa] = useState('')
  const [waSaving, setWaSaving] = useState(false)
  const [waMsg, setWaMsg] = useState(null)

  const load = useCallback(async () => {
    setLoading(true); setLoadError(null)
    try {
      const { data: d, error } = await supabase.rpc('admin_event_settings')
      if (error) throw error
      const st = d?.settings ?? {}
      setData(d)
      setBrake(String(st.daily_brake ?? ''))
      setMonthly(String(st.default_monthly ?? ''))
      setTimes(Array.isArray(st.summary_times) ? st.summary_times.map(String) : [])
      setWriteMode(st.write_mode ?? 'off')
      setGate(st.nightlife_gate ?? 'off')
      setWa(d?.whatsapp ?? '')
    } catch (e) { setLoadError(adminErrorLine(e)) }
    setLoading(false)
  }, [])

  function toggle() {
    const next = !open
    setOpen(next)
    if (next && !data && !loading) load()
  }

  const st = data?.settings ?? {}
  const brakeOk = isInt(brake, BRAKE_RANGE)
  const monthlyOk = isInt(monthly, MONTHLY_RANGE)
  const timesOk = times.length > 0 && times.every(v => TIME_RE.test(v))
  const changed = {}
  if (data) {
    if (brakeOk && Number(brake) !== st.daily_brake) changed.p_daily_brake = Number(brake)
    if (monthlyOk && Number(monthly) !== st.default_monthly) changed.p_default_monthly = Number(monthly)
    if (timesOk && times.join(',') !== (st.summary_times ?? []).join(',')) changed.p_summary_times = times
    if (WRITE_OPTIONS.some(o => o.value === writeMode) && writeMode !== st.write_mode) changed.p_write_mode = writeMode
    if (WRITE_OPTIONS.some(o => o.value === gate) && gate !== st.nightlife_gate) changed.p_nightlife_gate = gate
  }
  const formValid = brakeOk && monthlyOk && timesOk
  const canSave = !!data && formValid && Object.keys(changed).length > 0 && !saving

  async function save() {
    setSaving(true); setSaveMsg(null)
    try {
      const { error } = await supabase.rpc('set_event_admin_settings', changed)
      if (error) throw error
      await load()
      setSaveMsg({ ok: true, text: 'Saved.' })
    } catch (e) { setSaveMsg({ ok: false, text: adminErrorLine(e) }) }
    setSaving(false)
  }

  async function findTester() {
    const q = email.trim()
    if (!q) return
    setFinding(true); setTesterMsg(null); setFound(null)
    try {
      const { data: r, error } = await supabase.rpc('admin_find_event_tester', { p_email: q })
      if (error) throw error
      setFound(r && r.user_id ? { user_id: r.user_id, name: r.name || null } : 'none')
    } catch (e) { setTesterMsg(adminErrorLine(e)) }
    setEmail('')   // the e-mail is not kept past the call
    setFinding(false)
  }

  async function confirmTester() {
    if (!confirm) return
    setConfirming(true); setTesterMsg(null)
    try {
      const { error } = confirm.kind === 'add'
        ? await supabase.rpc('admin_add_event_tester', { p_user_id: confirm.user_id })
        : await supabase.rpc('admin_remove_event_tester', { p_user_id: confirm.user_id })
      if (error) throw error
      if (confirm.kind === 'add') { setFound(null); setEmail('') }
      setConfirm(null)
      await load()
    } catch (e) { setConfirm(null); setTesterMsg(adminErrorLine(e)) }
    setConfirming(false)
  }

  const waTrim = wa.trim()
  const waOk = waTrim === '' || E164_RE.test(waTrim)
  const waChanged = waTrim !== (data?.whatsapp ?? '')

  async function saveWhatsapp() {
    setWaSaving(true); setWaMsg(null)
    try {
      const { error } = await supabase.rpc('set_ada_whatsapp', { p_number: waTrim })
      if (error) throw error
      await load()
      setWaMsg({ ok: true, text: waTrim ? 'Saved.' : 'Number cleared.' })
    } catch (e) { setWaMsg({ ok: false, text: adminErrorLine(e) }) }
    setWaSaving(false)
  }

  const testers = Array.isArray(data?.testers) ? data.testers : []
  const modeNote = v => (v === 'all' || v === 'on' ? `Currently "${v}", set by a migration.` : null)

  return (
    <View style={s.card}>
      <TouchableOpacity style={s.head} onPress={toggle} activeOpacity={press.small} accessibilityRole="button"
        accessibilityState={{ expanded: open }} accessibilityLabel="Organiser settings">
        <View style={s.headText}>
          <Text style={s.title}>Organiser settings</Text>
          <Text style={s.sub}>Add-event switch, limits, testers, ADA WhatsApp</Text>
        </View>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textSecondary} />
      </TouchableOpacity>

      {open && (
        loading && !data ? <View style={s.pad}><ActivityIndicator color={colors.primary} /></View>
        : loadError && !data ? (
          <View style={s.pad}>
            <Text style={s.error}>{loadError}</Text>
            <Button title="Try again" variant="secondary" onPress={load} style={{ marginTop: 10 }} />
          </View>
        ) : data ? (
          <ScrollView style={{ maxHeight: height * 0.6 }} nestedScrollEnabled keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator>
            <Block title="Add-event switch">
              <Text style={s.label}>Write mode</Text>
              <Segmented options={WRITE_OPTIONS} value={writeMode} onChange={setWriteMode} label="Write mode" />
              {!!modeNote(st.write_mode) && <Text style={s.hint}>{modeNote(st.write_mode)}</Text>}
              <Text style={[s.label, { marginTop: 12 }]}>Nightlife gate</Text>
              <Segmented options={WRITE_OPTIONS} value={gate} onChange={setGate} label="Nightlife gate" />
              {!!modeNote(st.nightlife_gate) && <Text style={s.hint}>{modeNote(st.nightlife_gate)}</Text>}
              <Text style={s.hint}>"Everyone" and "On" are go-live migrations and cannot be set here.</Text>
            </Block>

            <Block title="Limits">
              <View style={s.pair}>
                <Field style={s.half} label="Daily brake" value={brake} onChangeText={setBrake} keyboardType="number-pad" maxLength={3}
                  invalid={!brakeOk} hint={`${BRAKE_RANGE[0]} to ${BRAKE_RANGE[1]} sends per account per day`} />
                <Field style={s.half} label="Default monthly" value={monthly} onChangeText={setMonthly} keyboardType="number-pad" maxLength={3}
                  invalid={!monthlyOk} hint={`${MONTHLY_RANGE[0]} to ${MONTHLY_RANGE[1]} events per account`} />
              </View>
              <Text style={s.label}>Summary times (HH:MM)</Text>
              <View style={s.timesRow}>
                {times.map((v, i) => (
                  <TextInput key={i} style={[s.input, s.timeInput, !TIME_RE.test(v) && s.inputBad]} value={v} maxLength={5}
                    onChangeText={x => setTimes(ts => ts.map((o, j) => (j === i ? x : o)))} placeholder="09:00" placeholderTextColor={colors.textSecondary}
                    autoCorrect={false} accessibilityLabel={`Summary time ${i + 1}`} />
                ))}
              </View>
              <Button title="Save" onPress={save} loading={saving} disabled={!canSave} style={{ marginTop: 14 }} />
              {!!saveMsg && <Text style={[s.msg, saveMsg.ok ? s.ok : s.error]} accessibilityRole="alert">{saveMsg.text}</Text>}
            </Block>

            <Block title="Testers">
              {testers.length === 0 && <Text style={s.hint}>No testers.</Text>}
              {testers.map(tt => (
                <View key={tt.user_id} style={s.testerRow}>
                  <Text style={s.testerName} numberOfLines={1}>{tt.name || 'No name'}</Text>
                  <TouchableOpacity style={s.removeBtn} onPress={() => setConfirm({ kind: 'remove', user_id: tt.user_id, name: tt.name || null })}
                    activeOpacity={press.small} accessibilityRole="button" accessibilityLabel={`Remove ${tt.name || 'tester'}`}>
                    <Text style={s.removeText}>Remove</Text>
                  </TouchableOpacity>
                </View>
              ))}
              <Text style={s.warn}>Don't add testers until the age-check migration is applied (condition C1).</Text>

              <Field label="Find tester by email" value={email} onChangeText={setEmail} keyboardType="email-address" placeholder="name@example.com" style={{ marginTop: 14 }} />
              <Button title="Find" variant="secondary" onPress={findTester} loading={finding} disabled={!email.trim()} />
              {found === 'none' && <Text style={s.hint}>No account found for that email.</Text>}
              {!!found && found !== 'none' && (
                <View style={s.testerRow}>
                  <Text style={s.testerName} numberOfLines={1}>{found.name || 'No name'}</Text>
                  <TouchableOpacity style={s.addBtn} onPress={() => setConfirm({ kind: 'add', user_id: found.user_id, name: found.name })}
                    activeOpacity={press.small} accessibilityRole="button" accessibilityLabel={`Add ${found.name || 'this account'} as a tester`}>
                    <Text style={s.addText}>Add</Text>
                  </TouchableOpacity>
                </View>
              )}
              {!!testerMsg && <Text style={[s.msg, s.error]} accessibilityRole="alert">{testerMsg}</Text>}
            </Block>

            <Block title="ADA WhatsApp number">
              <Field label="Number (+ and country code, empty clears)" value={wa} onChangeText={setWa} keyboardType="phone-pad" placeholder="+90 5XX XXX XX XX"
                maxLength={16} invalid={!waOk} hint={waOk ? null : 'Use + and 8 to 15 digits, no spaces.'} />
              <Button title="Save number" onPress={saveWhatsapp} loading={waSaving} disabled={!waOk || !waChanged} />
              {!!waMsg && <Text style={[s.msg, waMsg.ok ? s.ok : s.error]} accessibilityRole="alert">{waMsg.text}</Text>}
            </Block>

            <Block title="Nightlife">
              <Text style={s.body}>Live nightlife events: {Number(data.live_nightlife) || 0}</Text>
            </Block>
          </ScrollView>
        ) : null
      )}

      <ConfirmDialog visible={!!confirm} lang="English" loading={confirming}
        title={confirm?.kind === 'add' ? 'Add tester?' : 'Remove tester?'}
        message={confirm?.kind === 'add'
          ? `${confirm?.name || 'This account'} will be able to add events while the switch is on Testers only.`
          : `${confirm?.name || 'This account'} will no longer be able to add events.`}
        confirmLabel={confirm?.kind === 'add' ? 'Add' : 'Remove'} destructive={confirm?.kind === 'remove'}
        onConfirm={confirmTester} onCancel={() => setConfirm(null)} />
    </View>
  )
}

const s = StyleSheet.create({
  card:      { backgroundColor: colors.card, borderRadius: radii.card, marginBottom: 12, overflow: 'hidden', ...elevation.card },
  head:      { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 60, paddingHorizontal: 16, paddingVertical: 10 },
  headText:  { flex: 1, minWidth: 0 },
  title:     { ...type.rowTitle, color: colors.textPrimary },
  sub:       { ...type.meta, color: colors.textSecondary, marginTop: 2 },
  pad:       { padding: 16, alignItems: 'center' },
  block:     { paddingHorizontal: 16, paddingVertical: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  blockTitle:{ ...type.small, fontFamily: font.bold, color: colors.textPrimary, marginBottom: 10 },
  label:     { ...type.meta, fontFamily: font.semibold, color: colors.textSecondary, marginBottom: 6 },
  hint:      { ...type.meta, color: colors.textSecondary, marginTop: 6 },
  hintBad:   { color: colors.dangerInk },
  body:      { ...type.body, color: colors.textPrimary },
  warn:      { ...type.small, color: colors.dangerInk, marginTop: 10 },
  msg:       { ...type.small, marginTop: 10 },
  ok:        { color: colors.successInk },
  error:     { color: colors.dangerInk },

  segTrack:  { flexDirection: 'row', backgroundColor: colors.soft, borderRadius: radii.md, padding: 3 },
  seg:       { flex: 1, minHeight: 40, borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center' },
  segOn:     { backgroundColor: colors.card, ...elevation.card },
  segText:   { ...type.small, fontFamily: font.medium, color: colors.textSecondary },
  segTextOn: { fontFamily: font.semibold, color: colors.primaryDark },

  field:     { marginBottom: 10 },
  pair:      { flexDirection: 'row', gap: 12 },
  half:      { flex: 1 },
  input:     { minHeight: 44, borderWidth: 1, borderColor: colors.fieldBorder, borderRadius: radii.md, paddingHorizontal: 12, ...type.body, color: colors.textPrimary, backgroundColor: colors.card },
  inputBad:  { borderColor: colors.dangerInk },
  timesRow:  { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  timeInput: { width: 84, textAlign: 'center' },

  testerRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: TAP, marginTop: 4 },
  testerName:{ flex: 1, ...type.body, color: colors.textPrimary },
  removeBtn: { minHeight: TAP, minWidth: TAP, paddingHorizontal: 8, justifyContent: 'center', alignItems: 'center' },
  removeText:{ ...type.small, fontFamily: font.semibold, color: colors.dangerInk },
  addBtn:    { minHeight: TAP, minWidth: TAP, paddingHorizontal: 8, justifyContent: 'center', alignItems: 'center' },
  addText:   { ...type.small, fontFamily: font.semibold, color: colors.primaryDark },
})
