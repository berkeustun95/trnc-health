import { useState, useEffect, useRef } from 'react'
import { View, Text, Pressable, Keyboard, ScrollView, TextInput, Switch, ActivityIndicator, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, shadow, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { autoOrderErrorKey, autoOrderNumberValid, autoOrderRowView, maskAutoOrderNumber } from '../../constants/eatery'
import { Button, ConfirmDialog } from '../ui'
import KeyboardAwareForm from '../KeyboardAwareForm'

// Admin "Automatic orders" (20261321): which restaurants get WhatsApp orders sent by ADA. Only the owner account switches
// on or sets a number; any admin switches off. A stored number is only ever known here masked (wa_masked).

async function loadRows() {
  const { data, error } = await supabase.rpc('admin_eatery_auto_orders')
  if (error || !Array.isArray(data)) throw error || new Error('admin_eatery_auto_orders returned no list')
  return data
}

const fill = (key, lang, values) => Object.entries(values).reduce((text, [k, v]) => text.replace(`{${k}}`, () => String(v ?? '')), t(key, lang))

function AutoOrderRow({ row, lang, typed, onType, onToggle, onSave, busy, saving, feedback }) {
  const view = autoOrderRowView(row, autoOrderNumberValid(typed))
  const on = row.enabled === true
  const switchDisabled = busy || !(on ? view.canOff : view.canOn)
  return (
    <View style={s.card}>
      {/* The whole header is the switch's larger target; the Switch stays the one screen readers reach. */}
      <Pressable style={s.head} onPress={() => onToggle(!on)} disabled={switchDisabled} accessible={false}>
        <View style={{ flex: 1 }}>
          <Text style={s.name}>{row.name}</Text>
          {row.is_active !== true && <Text style={s.marker}>{t('adminAutoOrderInactive', lang)}</Text>}
          {row.order_method !== 'whatsapp' && <Text style={s.marker}>{t('adminAutoOrderNotWhatsApp', lang)}</Text>}
        </View>
        {saving && <ActivityIndicator size="small" color={colors.primary} />}
        <Text style={s.state}>{t(on ? 'adminAutoOrderOn' : 'adminAutoOrderOff', lang)}</Text>
        <Switch value={on} onValueChange={onToggle} disabled={switchDisabled} trackColor={{ true: colors.primary }}
          accessibilityLabel={fill('adminAutoOrderSwitchLabel', lang, { name: row.name })} />
      </Pressable>
      {!!view.reasonKey && <Text style={s.reason}>{t(view.reasonKey, lang)}</Text>}

      <Text style={s.sub}>{row.wa_masked ? fill('adminAutoOrderNumber', lang, { number: row.wa_masked }) : t('adminAutoOrderNoNumber', lang)}</Text>
      {row.fail_streak > 0 && (
        <Text style={[s.sub, { color: colors.dangerInk }]}>{fill('adminAutoOrderFails', lang, { count: row.fail_streak })}</Text>
      )}

      <Text style={s.fieldLabel}>{t('adminAutoOrderNewNumber', lang)}</Text>
      <TextInput
        style={[s.input, !view.canEditNumber && s.inputOff]}
        value={typed} onChangeText={onType} editable={view.canEditNumber && !busy}
        keyboardType="phone-pad" autoCorrect={false} maxLength={24} placeholder="+90…" placeholderTextColor={colors.textSecondary}
        accessibilityLabel={`${t('adminAutoOrderNewNumber', lang)}: ${row.name}`}
        accessibilityHint={t('adminAutoOrderNumberHint', lang)} />
      {view.canEditNumber && <Text style={s.hint}>{t('adminAutoOrderNumberHint', lang)}</Text>}
      {view.canEditNumber && (
        <Button variant="secondary" title={t('adminAutoOrderSave', lang)} onPress={onSave} disabled={busy || !typed.trim()} fullWidth style={{ marginTop: 10 }} />
      )}

      {!!feedback && (
        <View style={[s.feedback, { backgroundColor: feedback.ok ? colors.primaryLight : colors.dangerLight }]}
          accessibilityLiveRegion="polite" accessibilityRole="alert">
          <Ionicons name={feedback.ok ? 'checkmark-circle' : 'alert-circle'} size={18} color={feedback.ok ? colors.primaryDark : colors.dangerInk} />
          <Text style={[s.feedbackText, { color: feedback.ok ? colors.primaryDark : colors.dangerInk }]}>{feedback.text}</Text>
        </View>
      )}
    </View>
  )
}

export default function RestaurantAutoOrdersTab({ lang, onBusyChange }) {
  const [rows, setRows] = useState(null)
  const [loadError, setLoadError] = useState(false)
  const [typed, setTyped] = useState({})
  const [busy, setBusy] = useState(null)       // partner_id while its call runs
  const [feedback, setFeedback] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const inFlight = useRef(false)
  const alive = useRef(true)

  const load = async () => {
    try {
      const list = await loadRows()
      if (alive.current) { setRows(list); setLoadError(false) }
    } catch {
      if (alive.current) setLoadError(true)
    }
  }
  useEffect(() => {
    alive.current = true
    load()
    return () => { alive.current = false }
  }, [])

  // While a call runs the admin tab bar and the way back are locked, so its answer is never lost.
  useEffect(() => { onBusyChange?.(!!busy) }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange?.(false), [onBusyChange])

  const retry = () => { setRows(null); setLoadError(false); load() }
  const setNumber = (id, value) => setTyped(prev => ({ ...prev, [id]: value }))

  // kind: 'on' | 'off' | 'number'. wa = the typed text to store, or null to leave the stored number alone.
  async function run(kind, row, wa) {
    if (inFlight.current) return
    inFlight.current = true
    const id = row.partner_id
    setBusy(id); setFeedback(null)
    try {
      // Saving a number keeps the switch as it is NOW: a restaurant that switched itself off since this list was read
      // (3 failed sends) must not be switched back on without the confirm.
      let enabled = kind === 'on'
      if (kind === 'number') enabled = (await loadRows()).find(r => r.partner_id === id)?.enabled === true
      const { data, error } = await supabase.rpc('admin_set_eatery_auto_order', { p_partner: id, p_enabled: enabled, p_wa: wa })
      if (error) setFeedback({ id, ok: false, text: t(autoOrderErrorKey(error), lang) })
      else {
        if (wa !== null) setNumber(id, '')
        setRows(list => list.map(r => (r.partner_id === id
          ? { ...r, enabled: data?.enabled === true, wa_masked: data?.wa_masked ?? null, has_recipient: !!data?.wa_masked }
          : r)))
        const key = kind === 'on' ? 'adminAutoOrderTurnedOn' : kind === 'off' ? 'adminAutoOrderTurnedOff' : 'adminAutoOrderSaved'
        setFeedback({ id, ok: true, text: fill(key, lang, { name: row.name, number: data?.wa_masked }) })
      }
    } catch {
      setFeedback({ id, ok: false, text: t('adminAutoOrderErrGeneric', lang) })
    } finally {
      await load()
      inFlight.current = false
      if (alive.current) setBusy(null)
    }
  }

  const toggle = (row, next) => {
    if (inFlight.current) return
    if (!next) { run('off', row, null); return }
    const text = typed[row.partner_id] ?? ''
    const wa = autoOrderNumberValid(text) ? text : null
    if (!autoOrderRowView(row, wa !== null).canOn) return
    setConfirm({ kind: 'on', row, wa, shown: wa === null ? row.wa_masked : maskAutoOrderNumber(wa) })
  }
  // A new number on a restaurant that is ON redirects live orders, so it asks first. A number the server would refuse
  // goes straight to it: nothing changes and the row says why.
  const save = row => {
    if (inFlight.current) return
    Keyboard.dismiss()   // the answer shows under the field
    const text = typed[row.partner_id] ?? ''
    if (row.enabled !== true || !autoOrderNumberValid(text)) { run('number', row, text); return }
    setConfirm({ kind: 'number', row, wa: text, shown: maskAutoOrderNumber(text) })
  }
  const onConfirm = () => { const c = confirm; setConfirm(null); if (c) run(c.kind, c.row, c.wa) }

  return (
    <KeyboardAwareForm>
      <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <Text style={s.intro}>{t('adminAutoOrderIntro', lang)}</Text>
        {loadError && (
          <View style={s.loadFail}>
            <Text style={s.errorText} accessibilityRole="alert">{t('adminAutoOrderLoadError', lang)}</Text>
            <Button variant="secondary" title={t('adminAutoOrderRetry', lang)} onPress={retry} disabled={!!busy} />
          </View>
        )}
        {rows === null
          ? !loadError && <ActivityIndicator color={colors.primary} style={{ paddingVertical: 24 }} />
          : rows.length === 0
            ? <Text style={s.sub}>{t('adminAutoOrderEmpty', lang)}</Text>
            : rows.map(row => (
              <AutoOrderRow key={row.partner_id} row={row} lang={lang} typed={typed[row.partner_id] ?? ''}
                onType={v => setNumber(row.partner_id, v)} onToggle={next => toggle(row, next)}
                onSave={() => save(row)}
                busy={!!busy} saving={busy === row.partner_id}
                feedback={feedback?.id === row.partner_id ? feedback : null} />
            ))}
      </ScrollView>
      <ConfirmDialog visible={!!confirm} lang={lang}
        title={t(confirm?.kind === 'number' ? 'adminAutoOrderNumberConfirmTitle' : 'adminAutoOrderConfirmTitle', lang)}
        message={confirm ? fill(confirm.kind === 'number' ? 'adminAutoOrderNumberConfirmBody' : 'adminAutoOrderConfirmBody', lang, { name: confirm.row.name, number: confirm.shown }) : ''}
        confirmLabel={t(confirm?.kind === 'number' ? 'adminAutoOrderChange' : 'adminAutoOrderConfirmBtn', lang)}
        onConfirm={onConfirm} onCancel={() => setConfirm(null)} />
    </KeyboardAwareForm>
  )
}

const s = StyleSheet.create({
  content:      { paddingBottom: 40 },
  intro:        { fontSize: 12, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginBottom: 16 },
  loadFail:     { gap: 10, marginBottom: 12, alignItems: 'flex-start' },
  errorText:    { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.dangerInk },
  card:         { backgroundColor: colors.cardBg, borderRadius: 16, padding: 14, marginBottom: 10, ...shadow },
  head:         { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: TAP, marginBottom: 6 },
  name:         { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  marker:       { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary, marginTop: 2 },
  state:        { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  sub:          { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  fieldLabel:   { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textSecondary, marginTop: 12, marginBottom: 6 },
  input:        { borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, padding: 13, fontSize: 15, fontFamily: 'Inter_400Regular', backgroundColor: colors.surface, color: colors.textPrimary, writingDirection: 'ltr' },
  inputOff:     { opacity: 0.45 },
  hint:         { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 4 },
  reason:       { fontSize: 12, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textSecondary, textAlign: 'right', marginBottom: 6 },
  feedback:     { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 10, padding: 12, marginTop: 12 },
  feedbackText: { flex: 1, fontSize: 13, fontFamily: 'Inter_700Bold' },
})
