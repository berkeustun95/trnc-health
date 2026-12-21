// A3: "Ask for a fix" (slice 4). The admin picks the fields that need fixing, a preset reason for each (Other: Turkish + English), and sends one request_event_fix.
// English only, like the rest of the admin screens. The organiser reads the reasons in their own language (evOrgReason_*).
import { useState, useEffect } from 'react'
import { View, Text, TextInput, TouchableOpacity, StyleSheet, ScrollView, Keyboard } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, font, press, TAP } from '../../constants/theme'
import BottomSheet from '../ui/BottomSheet'
import Button from '../ui/Button'
import { StuckBar } from './OrganiserNotice'
import useOrganiserDecision from './useOrganiserDecision'
import { requestFix } from '../../utils/organiserReviewActions'
import {
  FIX_FIELDS, MAX_FIX_ITEMS, emptyFixSelection, toggleFixField, setFixReason, fixSelectionReady, buildFixItems, fixField, reasonLabel, FIX_BLOCKED_LINE,
} from '../../utils/organiserReviewText'

export function Chip({ label, on, disabled, onPress }) {
  return (
    <TouchableOpacity style={[s.chip, on && s.chipOn, disabled && s.chipOff]} onPress={onPress} disabled={disabled} activeOpacity={press.small}
      accessibilityRole="button" accessibilityState={{ selected: on, disabled }} accessibilityLabel={label}>
      {on && <Ionicons name="checkmark" size={14} color={colors.primaryDark} />}
      <Text style={[s.chipText, on && s.chipTextOn]}>{label}</Text>
    </TouchableOpacity>
  )
}

export function ReviewField({ label, value, onChangeText, placeholder, multiline = true }) {
  return (
    <View style={s.fieldWrap}>
      <Text style={s.fieldLabel}>{label}</Text>
      <TextInput style={[s.input, multiline && s.inputMulti]} value={value} onChangeText={onChangeText} placeholder={placeholder}
        placeholderTextColor={colors.textSecondary} multiline={multiline} maxLength={300} accessibilityLabel={label} />
    </View>
  )
}

function ReasonChoice({ text, on, onPress }) {
  return (
    <TouchableOpacity style={[s.reason, on && s.reasonOn]} onPress={onPress} activeOpacity={press.small} accessibilityRole="radio" accessibilityState={{ selected: on }}>
      <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={20} color={on ? colors.primary : colors.textSecondary} />
      <Text style={s.reasonText}>{text}</Text>
    </TouchableOpacity>
  )
}

// item = the queue item being reviewed (id, version, title). onDone(message, { sticky }) after a sent request; onBusy(true|false) while it runs.
export default function OrganiserFixSheet({ visible, item, onClose, onDone, onBusy, onClosedAnyway }) {
  const [sel, setSel] = useState(emptyFixSelection())
  const [more, setMore] = useState(false)
  const dec = useOrganiserDecision(r => { setSel(emptyFixSelection()); setMore(false); onDone?.(r.message, { sticky: r.sticky === true }) })
  useEffect(() => { onBusy?.(dec.busy || dec.stuck) }, [dec.busy, dec.stuck])
  useEffect(() => { dec.clear(); setSel(emptyFixSelection()); setMore(false) }, [visible === true, item?.id])
  const ready = fixSelectionReady(sel)
  const full = sel.fields.length >= MAX_FIX_ITEMS

  function close() { dec.clear(); setSel(emptyFixSelection()); setMore(false); onClose?.() }
  function closeAnyway() { close(); onClosedAnyway?.({ live: false }) }

  function send() {
    if (!ready || dec.busy || dec.stuck || !item) return
    Keyboard.dismiss()
    dec.run(() => requestFix(supabase, item, buildFixItems(sel)))
  }

  // "More fields…" sits before "Other"; Other stays last, also once the rest is expanded
  const shownFields = FIX_FIELDS.filter(f => f.key !== 'other' && (more || !f.more || sel.fields.includes(f.key)))
  const otherOn = sel.fields.includes('other')
  const n = sel.fields.length
  return (
    <BottomSheet visible={visible === true} onClose={close} title="Ask for a fix" lang="English" liftForKeyboard locked={dec.busy || dec.stuck}>
      <ScrollView style={s.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <Text style={s.h}>What needs fixing?</Text>
        <View style={s.chips}>
          {shownFields.map(f => {
            const on = sel.fields.includes(f.key)
            return <Chip key={f.key} label={f.label} on={on} disabled={!on && full} onPress={() => setSel(x => toggleFixField(x, f.key))} />
          })}
          {!more && <Chip label="More fields…" on={false} onPress={() => setMore(true)} />}
          <Chip label="Other" on={otherOn} disabled={!otherOn && full} onPress={() => setSel(x => toggleFixField(x, 'other'))} />
        </View>
        {full && <Text style={s.hint}>{`You can pick up to ${MAX_FIX_ITEMS} things.`}</Text>}

        {sel.fields.map(key => {
          const f = fixField(key)
          if (key === 'other') {
            return (
              <View key={key} style={s.block}>
                <Text style={s.blockTitle}>OTHER · write it in Turkish and English</Text>
                <ReviewField label="Turkish" value={sel.other.tr} onChangeText={v => setSel(x => ({ ...x, other: { ...x.other, tr: v } }))} />
                <ReviewField label="English" value={sel.other.en} onChangeText={v => setSel(x => ({ ...x, other: { ...x.other, en: v } }))} />
              </View>
            )
          }
          return (
            <View key={key} style={s.block}>
              <Text style={s.blockTitle}>{`${f.label.toUpperCase()} · Reason`}</Text>
              {f.reasons.map(r => <ReasonChoice key={r} text={reasonLabel(r)} on={sel.reasons[key] === r} onPress={() => setSel(x => setFixReason(x, key, r))} />)}
              {f.reasons.length === 1 && <Text style={s.hint}>Only one reason fits this field. The organiser reads it in their own language.</Text>}
            </View>
          )
        })}
      </ScrollView>
      <View style={s.pinned}>
        {n > 0 && !ready && <Text style={s.error}>{FIX_BLOCKED_LINE}</Text>}
        <StuckBar error={dec.error} stuck={dec.stuck} busy={dec.busy} onTryAgain={dec.tryAgain} onCloseAnyway={closeAnyway} />
        <Button title={n > 0 ? `Send to organiser · ${n} ${n === 1 ? 'item' : 'items'}` : 'Send to organiser'} onPress={send} loading={dec.busy} disabled={!ready || dec.stuck} style={s.send} />
      </View>
    </BottomSheet>
  )
}

const s = StyleSheet.create({
  h:         { ...type.rowTitle, color: colors.textPrimary, marginBottom: 10 },
  chips:     { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip:      { minHeight: TAP, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 14, borderRadius: radii.pill, borderWidth: 1.5, borderColor: colors.border, backgroundColor: 'transparent' },
  chipOn:    { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  chipOff:   { opacity: 0.4 },
  chipText:  { ...type.small, fontFamily: font.medium, color: colors.textPrimary },
  chipTextOn:{ fontFamily: font.semibold, color: colors.primaryDark },
  block:     { marginTop: 18 },
  blockTitle:{ ...type.caption, fontFamily: font.bold, color: colors.textSecondary, letterSpacing: 0.5, marginBottom: 8 },
  reason:    { minHeight: TAP, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 8, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, marginBottom: 8, backgroundColor: 'transparent' },
  reasonOn:  { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  reasonText:{ flex: 1, ...type.small, color: colors.textPrimary },
  hint:      { ...type.meta, color: colors.textSecondary, marginTop: 6 },
  fieldWrap: { marginBottom: 10 },
  fieldLabel:{ ...type.meta, fontFamily: font.semibold, color: colors.textSecondary, marginBottom: 6 },
  input:     { minHeight: 44, borderWidth: 1, borderColor: colors.fieldBorder, borderRadius: radii.md, paddingHorizontal: 12, paddingVertical: 10, ...type.body, color: colors.textPrimary, backgroundColor: colors.card },
  inputMulti:{ minHeight: 64, textAlignVertical: 'top' },
  error:     { ...type.small, color: colors.dangerInk, marginBottom: 8 },
  send:      { marginTop: 6, marginBottom: 8 },
  scroll:    { flexShrink: 1 },
  pinned:    { flexShrink: 0, paddingTop: 8 },
})
