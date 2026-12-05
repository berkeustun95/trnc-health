import { useState, useEffect, useCallback } from 'react'
import { View, Text, TouchableOpacity, ActivityIndicator, Linking, Share, StyleSheet } from 'react-native'
import { supabase } from '../lib/supabase'
import { colors, shadow } from '../constants/theme'
import { Button, ConfirmDialog } from './ui'
import { rentalErrorText } from '../utils/adminRental'
import { turkishMonth, rentalMonthlyMessage, rentalWhatsAppLink } from '../utils/rentalMonthlySummary'

// Monthly numbers of the admin "Rental" tab (English only, ADMIN_LANG). admin_rental_monthly (20261257) returns the closed
// months and one frozen row per firm; the admin sends each firm its message (Turkish, utils/rentalMonthlySummary.js) by
// WhatsApp or Share, then marks it sent. Nothing exists before the first monthly close.

async function loadMonthly(month) {
  const { data, error } = await supabase.rpc('admin_rental_monthly', { p_month: month })
  if (error || !data || !Array.isArray(data.months) || !Array.isArray(data.rows)) throw error || new Error('admin_rental_monthly returned no list')
  return data
}

function Count({ label, value }) {
  return (
    <View style={s.count}>
      <Text style={s.countValue}>{value ?? 0}</Text>
      <Text style={s.countLabel} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{label}</Text>
    </View>
  )
}

function MonthRow({ row, busy, onMarkSent }) {
  const text = rentalMonthlyMessage(row)
  const link = rentalWhatsAppLink(row, text)
  const [err, setErr] = useState(null)
  async function openWhatsApp() {
    try { await Linking.openURL(link) } catch { setErr('Could not open WhatsApp. Use Share instead.') }
  }
  async function share() {
    try { await Share.share({ message: text }) } catch { setErr('Could not open the share sheet.') }
  }
  return (
    <View style={[s.card, row.unsent && s.cardUnsent]}>
      <View style={s.head}>
        <Text style={[s.title, s.flex]}>{row.name}</Text>
        <View style={[s.pill, { backgroundColor: row.unsent ? colors.accentLight : colors.successLight }]}>
          <Text style={[s.pillText, { color: row.unsent ? colors.tintLifestyleFg : colors.successInk }]}>{row.unsent ? 'NOT SENT' : 'Sent'}</Text>
        </View>
      </View>
      <View style={s.counts}>
        <Count label="Views" value={row.page_views} />
        <Count label="Calls" value={row.calls} />
        <Count label="WhatsApp" value={row.whatsapp_requests} />
        <Count label="QR scans" value={row.qr_scans} />
      </View>
      <Text style={s.message} selectable>{text}</Text>
      <View style={s.row}>
        {link != null && <Button title="WhatsApp" variant="secondary" onPress={openWhatsApp} style={s.flex} fullWidth />}
        <Button title="Share" variant="secondary" onPress={share} style={s.flex} fullWidth />
      </View>
      {link == null && <Text style={s.hint}>This firm has no phone or WhatsApp number. Press and hold the text to copy it, or use Share.</Text>}
      {row.unsent
        ? <Button title="Mark sent" onPress={() => onMarkSent(row)} loading={busy} fullWidth style={{ marginTop: 8 }} />
        : <Text style={s.hint}>{`Marked sent ${String(row.sent_at || '').slice(0, 10)}`}</Text>}
      {!!err && <Text style={s.error}>{err}</Text>}
    </View>
  )
}

export default function AdminRentalMonthly() {
  const [data, setData] = useState(undefined)             // undefined loading, null failed
  const [month, setMonth] = useState(null)                // null = the newest closed month
  const [busyId, setBusyId] = useState(null)
  const [err, setErr] = useState(null)
  const [confirmRow, setConfirmRow] = useState(null)

  const load = useCallback(async m => {
    try {
      const d = await loadMonthly(m)
      setData(d)
    } catch { setData(null) }
  }, [])
  useEffect(() => { load(month) }, [load, month])

  async function markSent(row) {
    setBusyId(row.dealer_id); setErr(null)
    const { error } = await supabase.rpc('admin_rental_mark_month_sent', { p_dealer: row.dealer_id, p_month: row.month })
    setBusyId(null)
    if (error) return setErr(rentalErrorText(error))
    await load(month)
  }

  let body
  if (data === undefined) body = <ActivityIndicator color={colors.primary} style={{ marginVertical: 12 }} />
  else if (data === null) {
    body = (
      <View style={s.card}>
        <Text style={s.error}>Could not load the monthly numbers.</Text>
        <Button title="Retry" variant="secondary" onPress={() => { setData(undefined); load(month) }} style={{ marginTop: 8 }} />
      </View>
    )
  } else if (data.months.length === 0) {
    body = <View style={s.card}><Text style={s.hint}>No closed month yet. The first one is created after the section launches.</Text></View>
  } else {
    body = (
      <>
        <View style={s.months}>
          {data.months.map(m => {
            const on = m.month === data.month
            return (
              <TouchableOpacity key={m.month} style={[s.chip, on && s.chipOn]} onPress={() => setMonth(m.month)} accessibilityRole="button" accessibilityState={{ selected: on }}>
                <Text style={[s.chipText, on && s.chipTextOn]}>{`${turkishMonth(m.month)}${m.unsent > 0 ? `  ·  ${m.unsent} unsent` : ''}`}</Text>
              </TouchableOpacity>
            )
          })}
        </View>
        {!!err && <Text style={s.error}>{err}</Text>}
        {data.rows.length === 0 && <Text style={s.hint}>No firms in this month.</Text>}
        {data.rows.map(r => <MonthRow key={`${r.dealer_id}-${r.month}`} row={r} busy={busyId === r.dealer_id} onMarkSent={setConfirmRow} />)}
      </>
    )
  }
  return (
    <View>
      <Text style={s.h2}>Monthly numbers</Text>
      <Text style={s.hint}>One message per firm per closed month. Send it by WhatsApp or Share, then mark it sent.</Text>
      {body}
      <ConfirmDialog visible={confirmRow != null} title="Mark as sent?"
        message={`Mark ${confirmRow?.name || 'this firm'} as sent for ${turkishMonth(confirmRow?.month)}? This cannot be undone.`}
        confirmLabel="Mark sent" onConfirm={() => { const r = confirmRow; setConfirmRow(null); markSent(r) }} onCancel={() => setConfirmRow(null)} lang="English" />
    </View>
  )
}

const s = StyleSheet.create({
  card:       { backgroundColor: colors.cardBg, borderRadius: 14, padding: 14, marginTop: 8, ...shadow },
  cardUnsent: { borderWidth: 1, borderColor: colors.accent },
  head:       { flexDirection: 'row', alignItems: 'center', gap: 8 },
  row:        { flexDirection: 'row', gap: 10, alignItems: 'center', marginTop: 8 },
  flex:       { flex: 1 },
  title:      { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  h2:         { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 2 },
  hint:       { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 4, lineHeight: 17 },
  error:      { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.dangerInk, marginTop: 8, lineHeight: 18 },
  counts:     { flexDirection: 'row', marginTop: 10, gap: 6 },
  count:      { flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: 10, backgroundColor: colors.soft },
  countValue: { fontSize: 16, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  countLabel: { fontSize: 10, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary, marginTop: 2 },
  message:    { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textPrimary, lineHeight: 18, marginTop: 10, padding: 10, borderRadius: 10, backgroundColor: colors.soft },
  pill:       { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 20 },
  pillText:   { fontSize: 11, fontFamily: 'Inter_700Bold' },
  months:     { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  chip:       { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 18, borderWidth: 1, borderColor: colors.fieldBorder, backgroundColor: 'transparent' },
  chipOn:     { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText:   { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  chipTextOn: { color: colors.onPrimary },
})
