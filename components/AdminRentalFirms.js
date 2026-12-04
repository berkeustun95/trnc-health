import { useState, useEffect, useCallback } from 'react'
import { View, Text, ScrollView, TextInput, TouchableOpacity, Switch, ActivityIndicator, RefreshControl, Linking, Share, StyleSheet } from 'react-native'
import { supabase } from '../lib/supabase'
import { colors, shadow } from '../constants/theme'
import { Button, ConfirmDialog } from './ui'
import AdminRentalMonthly from './AdminRentalMonthly'
import { REGIONS } from '../constants/regions'
import { FUELS, GEARBOXES } from '../constants/cars'
import {
  FIRM_TEXT_FIELDS, APPROVAL_STATES, PAYMENT_METHODS, CURRENCY_CODES, rentalErrorText, missingTranslations, mergeTurkish,
  parseNum, normaliseDeskLanguage, parseSeasons, seasonsText, firmSummary,
} from '../utils/adminRental'

// Admin "Rental" tab (English only, ADMIN_LANG): the rental firms, their business side (partner number, approval, live)
// and their cars. Everything goes through the admin_rental_* RPCs (20261255); the firm's business fields live in
// private.rental_firm_ops, which no client can read directly. Photos are NOT uploaded here: Mac upload script.

async function loadFirms() {
  const { data, error } = await supabase.rpc('admin_rental_firms')
  if (error || !Array.isArray(data)) throw error || new Error('admin_rental_firms returned no list')
  return data
}

// admin_rental_billing (20261256): the launch stamp and one row per non-demo firm. Its failure never hides the firm list
// (the migration may not be applied yet), so it resolves to null.
async function loadBilling() {
  const { data, error } = await supabase.rpc('admin_rental_billing')
  if (error || !data || !Array.isArray(data.firms)) throw error || new Error('admin_rental_billing returned no list')
  return data
}

function Field({ label, value, onChangeText, multiline, keyboardType, placeholder, hint }) {
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <TextInput style={[s.input, multiline && s.inputMulti]} value={value} onChangeText={onChangeText} multiline={multiline}
        keyboardType={keyboardType} placeholder={placeholder} placeholderTextColor={colors.textSecondary} autoCapitalize="none"
        accessibilityLabel={label} />
      {!!hint && <Text style={s.hint}>{hint}</Text>}
    </View>
  )
}

function Chips({ label, options, value, onPick, multi }) {
  const on = o => (multi ? value.includes(o) : value === o)
  return (
    <View style={s.field}>
      {!!label && <Text style={s.label}>{label}</Text>}
      <View style={s.chips}>
        {options.map(o => (
          <TouchableOpacity key={o} style={[s.chip, on(o) && s.chipOn]} onPress={() => onPick(o)} accessibilityRole="button" accessibilityState={{ selected: on(o) }}>
            <Text style={[s.chipText, on(o) && s.chipTextOn]}>{o}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  )
}

function Pill({ text, tone }) {
  const bg = tone === 'good' ? colors.successLight : tone === 'warn' ? colors.accentLight : colors.soft
  const fg = tone === 'good' ? colors.successInk : tone === 'warn' ? colors.tintLifestyleFg : colors.textSecondary
  return <View style={[s.pill, { backgroundColor: bg }]}><Text style={[s.pillText, { color: fg }]}>{text}</Text></View>
}

// ─── Car form ───────────────────────────────────────────────────────────────
function carToForm(c) {
  return {
    make: c?.make || '', model: c?.model || '', year: c?.year != null ? String(c.year) : '', gearbox: c?.gearbox || null, fuel: c?.fuel || null,
    seats: c?.seats != null ? String(c.seats) : '', price: c?.price_per_day != null ? String(c.price_per_day) : '',
    currency: c?.currency || null, seasons: seasonsText(c?.season_rates),
  }
}

function CarForm({ firm, car, onDone, onCancel }) {
  const [f, setF] = useState(() => carToForm(car))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const set = k => v => setF(x => ({ ...x, [k]: v }))
  const toggle = k => v => setF(x => ({ ...x, [k]: x[k] === v ? null : v }))

  async function save() {
    const year = parseNum(f.year), seats = parseNum(f.seats), price = parseNum(f.price), seasons = parseSeasons(f.seasons)
    if (!f.make.trim() || !f.model.trim()) return setErr('Make and model are required.')
    if ([year, seats, price].includes(undefined)) return setErr('Year, seats and price must be plain numbers (or empty).')
    if (seasons === false) return setErr('Seasonal prices: one per line, "06-15 09-15 60" (from MM-DD, to MM-DD, price per day), at most 6.')
    const p = { make: f.make.trim(), model: f.model.trim(), year, gearbox: f.gearbox, fuel: f.fuel, seats, price_per_day: price, season_rates: seasons }
    // Currency only when chosen: absent = the firm's currency on a new car, unchanged on an edit.
    if (f.currency) p.currency = f.currency
    if (car) p.id = car.id; else p.dealer_id = firm.id
    setBusy(true); setErr(null)
    const { error } = await supabase.rpc('admin_rental_upsert_car', { p })
    setBusy(false)
    if (error) return setErr(rentalErrorText(error))
    onDone()
  }

  return (
    <View style={s.card}>
      <Text style={s.h2}>{car ? `Edit car ${car.external_id || ''}` : 'New car'}</Text>
      <Field label="Make" value={f.make} onChangeText={set('make')} />
      <Field label="Model" value={f.model} onChangeText={set('model')} />
      <Field label="Year" value={f.year} onChangeText={set('year')} keyboardType="number-pad" />
      <Chips label="Gearbox" options={GEARBOXES} value={f.gearbox} onPick={toggle('gearbox')} />
      <Chips label="Fuel" options={FUELS} value={f.fuel} onPick={toggle('fuel')} />
      <Field label="Seats" value={f.seats} onChangeText={set('seats')} keyboardType="number-pad" />
      <Field label="Price per day (empty = the app shows 'call for price')" value={f.price} onChangeText={set('price')} keyboardType="decimal-pad" />
      <Chips label={`Currency (empty = ${car ? 'unchanged' : "the firm's"})`} options={CURRENCY_CODES} value={f.currency} onPick={toggle('currency')} />
      <Field label="Seasonal prices" value={f.seasons} onChangeText={set('seasons')} multiline placeholder="06-15 09-15 60" />
      {!!err && <Text style={s.error}>{err}</Text>}
      <View style={s.row}>
        <Button title="Cancel" variant="secondary" onPress={onCancel} style={s.flex} fullWidth />
        <Button title="Save car" onPress={save} loading={busy} style={s.flex} fullWidth />
      </View>
    </View>
  )
}

// ─── Firm form ──────────────────────────────────────────────────────────────
const str = v => (v == null ? '' : String(v))
function firmToForm(firm) {
  const tr = firm?.profile_i18n?.Turkish || {}
  const texts = {}
  for (const [k] of FIRM_TEXT_FIELDS) texts[k] = tr[k] || ''
  return {
    name: str(firm?.name), phone: str(firm?.phone), whatsapp: str(firm?.whatsapp), region: firm?.region || null, area: str(firm?.area), website: str(firm?.website),
    airport: firm?.airport_delivery === true, airportFee: str(firm?.airport_fee), minDays: str(firm?.min_days), minAge: str(firm?.min_age),
    licence: str(firm?.min_licence_years), deposit: str(firm?.deposit_amount), excess: str(firm?.excess_amount), currency: firm?.currency || null,
    payments: firm?.payment_methods || [], sortRank: str(firm?.sort_rank ?? 100), founding: firm?.is_founding === true,
    desk: firm?.desk_languages || [], deskInput: '', signedAt: str(firm?.ops?.signed_at), notes: str(firm?.ops?.notes), texts,
  }
}

function FirmForm({ firm, isDemo, onSaved, onCancel }) {
  const [f, setF] = useState(() => firmToForm(firm))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const set = k => v => setF(x => ({ ...x, [k]: v }))
  const setText = k => v => setF(x => ({ ...x, texts: { ...x.texts, [k]: v } }))
  const book = firm?.profile_i18n || {}

  function addDesk() {
    const n = normaliseDeskLanguage(f.deskInput)
    if (n === null) return
    if (n === false) return setErr('Desk language: the full English name, e.g. "Russian" (never "ru").')
    if (f.desk.includes(n)) return setF(x => ({ ...x, deskInput: '' }))
    if (f.desk.length >= 12) return setErr('At most 12 desk languages.')
    setErr(null); setF(x => ({ ...x, desk: [...x.desk, n], deskInput: '' }))
  }

  async function save() {
    const num = { airport_fee: parseNum(f.airportFee), min_days: parseNum(f.minDays), min_age: parseNum(f.minAge), min_licence_years: parseNum(f.licence),
      deposit_amount: parseNum(f.deposit), excess_amount: parseNum(f.excess), sort_rank: parseNum(f.sortRank) }
    if (!f.name.trim()) return setErr('The firm name is required.')
    if (Object.values(num).includes(undefined)) return setErr('Numbers only (digits, a comma or dot for decimals) in the amount, days, age and rank fields.')
    if (f.signedAt.trim() && !/^\d{4}-\d{2}-\d{2}$/.test(f.signedAt.trim())) return setErr('Signing date: YYYY-MM-DD.')
    const nz = v => (String(v).trim() === '' ? null : String(v).trim())
    const p = {
      name: f.name.trim(), phone: nz(f.phone), whatsapp: nz(f.whatsapp), region: f.region, area: nz(f.area), website: nz(f.website),
      profile_i18n: mergeTurkish(book, f.texts),
      airport_delivery: f.airport ? true : null, airport_fee: f.airport ? num.airport_fee : null,
      desk_languages: f.desk.length ? f.desk : null, min_days: num.min_days, min_age: num.min_age, min_licence_years: num.min_licence_years,
      deposit_amount: num.deposit_amount, excess_amount: num.excess_amount, currency: f.currency,
      payment_methods: f.payments.length ? f.payments : null, sort_rank: num.sort_rank ?? 100, is_founding: f.founding,
      kind: 'c', signed_at: nz(f.signedAt), notes: nz(f.notes),
    }
    if (firm) p.id = firm.id; else p.is_demo = isDemo === true
    setBusy(true); setErr(null)
    const { data, error } = await supabase.rpc('admin_rental_upsert_firm', { p })
    setBusy(false)
    if (error) return setErr(rentalErrorText(error))
    onSaved(data)
  }

  return (
    <View style={s.card}>
      <Text style={s.h2}>{firm ? 'Edit firm' : isDemo ? 'New DEMO firm (Preview only)' : 'New firm'}</Text>
      <Field label="Firm name" value={f.name} onChangeText={set('name')} />
      <Field label="Phone (call button)" value={f.phone} onChangeText={set('phone')} keyboardType="phone-pad" />
      <Field label="WhatsApp (receives requests; empty = call only)" value={f.whatsapp} onChangeText={set('whatsapp')} keyboardType="phone-pad" />
      <Chips label="Region" options={REGIONS} value={f.region} onPick={r => setF(x => ({ ...x, region: x.region === r ? null : r }))} />
      <Field label="Area" value={f.area} onChangeText={set('area')} />
      <Field label="Website" value={f.website} onChangeText={set('website')} keyboardType="url" />

      <Text style={s.h3}>Facts renters need first</Text>
      <View style={s.switchRow}><Text style={s.label}>Airport delivery</Text><Switch value={f.airport} onValueChange={set('airport')} /></View>
      {f.airport && <Field label="Airport fee (0 = free, empty = not given)" value={f.airportFee} onChangeText={set('airportFee')} keyboardType="decimal-pad" />}
      <Field label="Minimum driver age" value={f.minAge} onChangeText={set('minAge')} keyboardType="number-pad" />
      <Field label="Minimum licence years" value={f.licence} onChangeText={set('licence')} keyboardType="number-pad" />
      <Field label="Deposit amount" value={f.deposit} onChangeText={set('deposit')} keyboardType="decimal-pad" />
      <Field label="Excess amount" value={f.excess} onChangeText={set('excess')} keyboardType="decimal-pad" />
      <Chips label="Currency (deposit, fee, excess)" options={CURRENCY_CODES} value={f.currency} onPick={c => setF(x => ({ ...x, currency: x.currency === c ? null : c }))} />
      <Field label="Minimum rental days" value={f.minDays} onChangeText={set('minDays')} keyboardType="number-pad" />
      <Chips label="Payment methods" multi options={PAYMENT_METHODS} value={f.payments}
        onPick={m => setF(x => ({ ...x, payments: x.payments.includes(m) ? x.payments.filter(y => y !== m) : [...x.payments, m] }))} />

      <View style={s.field}>
        <Text style={s.label}>Desk languages (full English names, any language)</Text>
        <View style={s.chips}>
          {f.desk.map(l => (
            <TouchableOpacity key={l} style={[s.chip, s.chipOn]} onPress={() => setF(x => ({ ...x, desk: x.desk.filter(y => y !== l) }))} accessibilityLabel={`Remove ${l}`}>
              <Text style={[s.chipText, s.chipTextOn]}>{l}  ×</Text>
            </TouchableOpacity>
          ))}
        </View>
        <View style={[s.row, { marginTop: 6 }]}>
          <TextInput style={[s.input, s.flex]} value={f.deskInput} onChangeText={set('deskInput')} onSubmitEditing={addDesk} placeholder="e.g. Russian"
            placeholderTextColor={colors.textSecondary} autoCapitalize="words" accessibilityLabel="Add desk language" />
          <Button title="Add" variant="secondary" onPress={addDesk} />
        </View>
      </View>

      <Field label="List rank (lower = earlier; default 100)" value={f.sortRank} onChangeText={set('sortRank')} keyboardType="number-pad" />
      <View style={s.switchRow}><Text style={s.label}>Founding partner (listed first)</Text><Switch value={f.founding} onValueChange={set('founding')} /></View>

      <Text style={s.h3}>Page text (Turkish; the other 8 languages are translated later)</Text>
      {FIRM_TEXT_FIELDS.map(([k, label]) => {
        const missing = missingTranslations({ ...book, Turkish: { ...(book.Turkish || {}), [k]: f.texts[k] } }, k)
        return (
          <Field key={k} label={label} value={f.texts[k]} onChangeText={setText(k)} multiline
            hint={f.texts[k].trim() ? (missing.length ? `Missing translations: ${missing.join(', ')}` : 'Translated in all 8 other languages') : undefined} />
        )
      })}

      <Text style={s.h3}>Business (private, never shown in the app)</Text>
      <Field label="Signing date (YYYY-MM-DD)" value={f.signedAt} onChangeText={set('signedAt')} />
      <Field label="Notes" value={f.notes} onChangeText={set('notes')} multiline />
      {!!err && <Text style={s.error}>{err}</Text>}
      <View style={s.row}>
        <Button title="Cancel" variant="secondary" onPress={onCancel} style={s.flex} fullWidth />
        <Button title="Save firm" onPress={save} loading={busy} style={s.flex} fullWidth />
      </View>
    </View>
  )
}

// Same alphabet as the DB and the Worker (no 0/1/I/O).
const QR_CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}$/

// ─── Billing, promoted, QR code (tracking only: no prices anywhere) ─────────
function BillingBlock({ dealerId, entry, reload }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [qr, setQr] = useState(null)
  async function run(fn) {
    setBusy(true); setErr(null)
    const { data, error } = await fn()
    setBusy(false)
    if (error) { setErr(rentalErrorText(error)); return null }
    return data ?? true
  }
  const setPromoted = async v => { if (await run(() => supabase.rpc('admin_rental_set_promoted', { p_dealer: dealerId, p_promoted: v }))) await reload() }
  const markReminder = async () => { if (await run(() => supabase.rpc('admin_rental_mark_reminder_sent', { p_dealer: dealerId }))) await reload() }
  const issueQr = async () => {
    const d = await run(() => supabase.rpc('admin_rental_issue_qr', { p_dealer: dealerId }))
    if (d && typeof d.qr_code === 'string') setQr(d.qr_code)
  }

  const qrLink = typeof qr === 'string' && QR_CODE_RE.test(qr) ? `https://getadaapp.com/r/${qr}` : null
  const downloadQr = () => { setErr(null); Linking.openURL(`${qrLink}.png`).catch(() => setErr('Could not open the QR image.')) }
  const shareQr = () => { setErr(null); Share.share({ message: qrLink }).catch(() => setErr('Could not open the share sheet.')) }

  return (
    <View style={s.card}>
      <Text style={s.h2}>Billing and QR</Text>
      {entry == null
        ? <Text style={s.hint}>No billing row for this firm.</Text>
        : (
          <>
            <Text style={s.hint}>{entry.listing_start_date ? `Listing started ${entry.listing_start_date}. Free until ${entry.free_until}.` : 'Not started yet: the start date is stamped when the firm goes live after the section launch.'}</Text>
            {entry.warn === true && <Text style={s.warnText}>{`Free period ends ${entry.free_until}: tell the firm before then.`}</Text>}
            {entry.free_reminder_sent_at ? <Text style={s.hint}>{`Reminder sent ${String(entry.free_reminder_sent_at).slice(0, 10)}.`}</Text> : null}
            {entry.warn === true && <Button title="Mark reminder sent" variant="secondary" onPress={markReminder} loading={busy} fullWidth style={{ marginTop: 8 }} />}
            <View style={s.switchRow}>
              <Text style={s.label}>Promoted (tracking only)</Text>
              <Switch value={entry.promoted === true} onValueChange={setPromoted} disabled={busy} accessibilityLabel="Promoted" />
            </View>
          </>
        )}
      <Button title="Issue QR code" variant="secondary" onPress={issueQr} loading={busy} fullWidth style={{ marginTop: 8 }} />
      {qr != null && <Text style={s.code} selectable>{qr}</Text>}
      {qrLink != null && (
        <>
          <Text style={s.link} selectable>{qrLink}</Text>
          <Button title="Download QR (PNG)" variant="secondary" onPress={downloadQr} fullWidth style={{ marginTop: 8 }} />
          <Button title="Share link" variant="text" onPress={shareQr} fullWidth style={{ marginTop: 8 }} />
        </>
      )}
      <Text style={[s.hint, { marginTop: 8 }]}>The code is fixed once issued; pressing again shows it.</Text>
      {!!err && <Text style={s.error}>{err}</Text>}
    </View>
  )
}

// ─── One firm: approval, live, cars ─────────────────────────────────────────
function FirmDetail({ firm, billing, onBack, reload }) {
  const sum = firmSummary(firm)
  const [mode, setMode] = useState('view')              // view | edit | car
  const [car, setCar] = useState(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [removing, setRemoving] = useState(null)
  const cars = (firm.cars || []).filter(c => c.status !== 'removed')
  const no = firm.ops?.partner_no
  const locked = sum.kind !== 'c'

  async function run(fn) {
    setBusy(true); setErr(null)
    const { error } = await fn()
    setBusy(false)
    if (error) { setErr(rentalErrorText(error)); return false }
    await reload()
    return true
  }
  const setApproval = st => run(() => supabase.rpc('admin_rental_set_approval', { p_dealer: firm.id, p_state: st }))
  const setLive = live => run(() => supabase.rpc('admin_rental_set_live', { p_dealer: firm.id, p_live: live }))
  const removeCar = async () => { const c = removing; setRemoving(null); await run(() => supabase.rpc('admin_rental_remove_car', { p_id: c.id })) }

  if (mode === 'edit') return <FirmForm firm={firm} onSaved={async () => { await reload(); setMode('view') }} onCancel={() => setMode('view')} />
  if (mode === 'car') return <CarForm firm={firm} car={car} onDone={async () => { await reload(); setMode('view') }} onCancel={() => setMode('view')} />

  return (
    <View>
      <TouchableOpacity onPress={onBack} accessibilityRole="button" style={s.back}><Text style={s.backText}>‹ All rental firms</Text></TouchableOpacity>
      <View style={s.card}>
        <View style={s.rowWrap}>
          <Pill text={sum.badge} tone={firm.is_demo ? 'warn' : 'neutral'} />
          <Pill text={`kind ${sum.kind}`} />
          <Pill text={sum.live ? 'LIVE' : 'not live'} tone={sum.live ? 'good' : 'neutral'} />
        </View>
        <Text style={s.title}>{firm.name}</Text>
        {locked
          ? <Text style={s.hint}>Kind {sum.kind} firms are filled by the sync (a later slice): the form is locked here.</Text>
          : <Button title="Edit firm" variant="secondary" onPress={() => setMode('edit')} fullWidth style={{ marginTop: 8 }} />}
      </View>

      <View style={s.card}>
        <Text style={s.h2}>Approval</Text>
        <View style={s.chips}>
          {APPROVAL_STATES.map(st => (
            <TouchableOpacity key={st} disabled={busy || st === sum.approval} style={[s.chip, st === sum.approval && s.chipOn]} onPress={() => setApproval(st)}
              accessibilityRole="button" accessibilityState={{ selected: st === sum.approval, disabled: busy }}>
              <Text style={[s.chipText, st === sum.approval && s.chipTextOn]}>{st}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <Text style={s.hint}>Leaving "approved" also switches the firm off.</Text>
        <View style={{ marginTop: 10 }}>
          {sum.live
            ? <Button title="Switch off" variant="danger" onPress={() => setLive(false)} loading={busy} fullWidth />
            : <Button title="Go live" onPress={() => setLive(true)} loading={busy} disabled={firm.is_demo} fullWidth
                disabledHint={firm.is_demo ? 'A demo firm can never go live.' : undefined} />}
        </View>
        {!!err && <Text style={s.error}>{err}</Text>}
      </View>

      {!firm.is_demo && billing !== null && <BillingBlock dealerId={firm.id} entry={billing.firms.find(f => f.dealer_id === firm.id)} reload={reload} />}

      <View style={s.card}>
        <Text style={s.h2}>Cars ({cars.length})</Text>
        <Text style={s.hint}>{`Photos: Mac upload script, partner ${no != null ? `#${no}` : '(demo: no number)'}, folder c<k> = the car's id below. No photo upload in the app.`}</Text>
        {cars.map(c => (
          <View key={c.id} style={s.carRow}>
            <View style={s.flex}>
              <Text style={s.carTitle}>{`${c.external_id || '?'} · ${c.make} ${c.model}${c.year ? ` (${c.year})` : ''}`}</Text>
              <Text style={s.hint}>{`${c.price_per_day != null ? `${c.price_per_day} ${c.currency || ''}/day` : 'no price (call for price)'} · ${c.photo_count ?? 0} photo(s)`}</Text>
            </View>
            {!locked && (
              <>
                <TouchableOpacity onPress={() => { setCar(c); setMode('car') }} style={s.link} accessibilityRole="button"><Text style={s.linkText}>Edit</Text></TouchableOpacity>
                <TouchableOpacity onPress={() => setRemoving(c)} style={s.link} accessibilityRole="button"><Text style={[s.linkText, { color: colors.dangerInk }]}>Remove</Text></TouchableOpacity>
              </>
            )}
          </View>
        ))}
        {!locked && <Button title="Add car" variant="secondary" onPress={() => { setCar(null); setMode('car') }} fullWidth style={{ marginTop: 10 }} />}
      </View>
      <ConfirmDialog visible={removing != null} title={`Remove ${removing?.make || ''} ${removing?.model || ''}?`} message="It disappears from the app. The row is kept (status removed)."
        confirmLabel="Remove" destructive onConfirm={removeCar} onCancel={() => setRemoving(null)} lang="English" />
    </View>
  )
}

export default function AdminRentalFirms() {
  const [firms, setFirms] = useState(undefined)         // undefined loading, null failed
  const [refreshing, setRefreshing] = useState(false)
  const [openId, setOpenId] = useState(null)            // firm id | 'new' | 'demo'
  const [billing, setBilling] = useState(null)          // null = not loaded or failed
  const [launching, setLaunching] = useState(false)
  const [confirmLaunch, setConfirmLaunch] = useState(false)
  const [launchMsg, setLaunchMsg] = useState(null)
  const load = useCallback(async () => {
    const [f, b] = await Promise.allSettled([loadFirms(), loadBilling()])
    setBilling(b.status === 'fulfilled' ? b.value : null)
    setFirms(f.status === 'fulfilled' ? f.value : null)
  }, [])
  const launchCount = billing == null ? 0 : firms?.filter(x => {
    const sm = firmSummary(x)
    return !x.is_demo && sm.live && sm.approval === 'approved' && billing.firms.some(b => b.dealer_id === x.id && !b.listing_start_date)
  }).length ?? 0
  async function launchSection() {
    setConfirmLaunch(false); setLaunching(true); setLaunchMsg(null)
    const { data, error } = await supabase.rpc('admin_rental_mark_section_launched')
    setLaunching(false)
    if (error) return setLaunchMsg(rentalErrorText(error))
    setLaunchMsg(data?.already_launched ? 'The section was already launched.' : `Section launched. ${data?.firms_stamped ?? 0} live firm(s) got today as their start date.`)
    await load()
  }
  useEffect(() => { load() }, [load])

  if (firms === undefined) return <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
  if (firms === null) {
    return (
      <View style={s.center}>
        <Text style={s.error}>Could not load the rental firms.</Text>
        <Button title="Retry" variant="secondary" onPress={() => { setFirms(undefined); load() }} />
      </View>
    )
  }
  const open = firms.find(x => x.id === openId)
  return (
    <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false) }} tintColor={colors.primary} />}>
      {openId === 'new' || openId === 'demo'
        ? <FirmForm firm={null} isDemo={openId === 'demo'} onSaved={async id => { await load(); setOpenId(id || null) }} onCancel={() => setOpenId(null)} />
        : open
          ? <FirmDetail firm={open} billing={billing} onBack={() => setOpenId(null)} reload={load} />
          : (
            <>
              <View style={s.row}>
                <Button title="Add firm" onPress={() => setOpenId('new')} style={s.flex} fullWidth />
                <Button title="Add DEMO firm" variant="secondary" onPress={() => setOpenId('demo')} style={s.flex} fullWidth />
              </View>
              {billing != null && (
                <View style={s.card}>
                  <Text style={s.h2}>Section launch</Text>
                  {billing.section_launched_on
                    ? <Text style={s.hint}>{`Launched on ${billing.section_launched_on}.`}</Text>
                    : (
                      <>
                        <Text style={s.hint}>Run this once, only after the production go-live check. It stamps today as the listing start date of every live firm and cannot be undone.</Text>
                        <Button title="Launch section" variant="danger" onPress={() => setConfirmLaunch(true)} loading={launching} disabled={launching || refreshing} fullWidth style={{ marginTop: 8 }} />
                      </>
                    )}
                  {!!launchMsg && <Text style={s.hint}>{launchMsg}</Text>}
                </View>
              )}
              {billing == null && <Text style={s.hint}>Billing could not be loaded (the launch, billing and QR controls are hidden). Pull down to retry.</Text>}
              <AdminRentalMonthly />
              <Text style={[s.h2, { marginTop: 10 }]}>Firms</Text>
              {firms.length === 0 && <Text style={s.hint}>No rental firms yet.</Text>}
              {firms.map(x => {
                const sm = firmSummary(x)
                return (
                  <TouchableOpacity key={x.id} style={s.card} onPress={() => setOpenId(x.id)} accessibilityRole="button" accessibilityLabel={`${sm.badge} ${x.name}`}>
                    <View style={s.rowWrap}>
                      <Pill text={sm.badge} tone={x.is_demo ? 'warn' : 'neutral'} />
                      <Pill text={`kind ${sm.kind}`} />
                      <Pill text={sm.approval} tone={sm.approval === 'approved' ? 'good' : 'neutral'} />
                      <Pill text={sm.live ? 'LIVE' : 'not live'} tone={sm.live ? 'good' : 'neutral'} />
                    </View>
                    <Text style={s.title}>{x.name}</Text>
                    <Text style={s.hint}>{`${sm.carCount} car(s)${sm.photos ? ` · photos ${sm.photos}` : ''}`}</Text>
                  </TouchableOpacity>
                )
              })}
            </>
          )}
      <ConfirmDialog visible={confirmLaunch === true} title="Launch the rental section?"
        message={`This cannot be undone. Do it only after the production go-live check. ${launchCount} live firm(s) get today as their listing start date, and their free period starts.`}
        confirmLabel="Launch" destructive onConfirm={launchSection} onCancel={() => setConfirmLaunch(false)} lang="English" />
    </ScrollView>
  )
}

const s = StyleSheet.create({
  center:    { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 10, padding: 20 },
  content:   { paddingBottom: 60, gap: 10 },
  card:      { backgroundColor: colors.cardBg, borderRadius: 14, padding: 14, marginBottom: 8, ...shadow },
  row:       { flexDirection: 'row', gap: 10, alignItems: 'center' },
  rowWrap:   { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 6 },
  flex:      { flex: 1 },
  title:     { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  h2:        { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 6 },
  h3:        { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginTop: 14, marginBottom: 4 },
  link:      { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textPrimary, marginTop: 6, lineHeight: 17 },
  hint:      { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 2, lineHeight: 17 },
  warnText:  { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.tintLifestyleFg, marginTop: 6, lineHeight: 18 },
  code:      { fontSize: 18, fontFamily: 'Inter_700Bold', color: colors.textPrimary, letterSpacing: 2, marginTop: 8 },
  error:     { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.dangerInk, marginTop: 8, lineHeight: 18 },
  field:     { marginTop: 10 },
  label:     { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 4 },
  input:     { minHeight: 44, borderWidth: 1, borderColor: colors.fieldBorder, borderRadius: 12, paddingHorizontal: 12, fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textPrimary, backgroundColor: 'transparent' },
  inputMulti:{ minHeight: 72, maxHeight: 160, paddingTop: 10, textAlignVertical: 'top' },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, marginTop: 6 },
  chips:     { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip:      { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 18, borderWidth: 1, borderColor: colors.fieldBorder, backgroundColor: 'transparent' },
  chipOn:    { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText:  { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  chipTextOn:{ color: colors.onPrimary },
  pill:      { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 20 },
  pillText:  { fontSize: 11, fontFamily: 'Inter_700Bold' },
  back:      { minHeight: 44, justifyContent: 'center' },
  backText:  { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
  carRow:    { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  carTitle:  { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  link:      { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' },
  linkText:  { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
})
