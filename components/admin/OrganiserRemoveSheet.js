// A4: "Remove" (slice 4). A live / hidden event or a pending submission. The reason key and note go to remove_event; the organiser reads the reason in their
// own language and the admin's note (Other: the Turkish and English texts). English only.
import { useState, useEffect } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, ScrollView } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, font, press, TAP } from '../../constants/theme'
import BottomSheet from '../ui/BottomSheet'
import Button from '../ui/Button'
import { ReviewField } from './OrganiserFixSheet'
import { removeEvent, goingCount } from '../../utils/organiserReviewActions'
import { REMOVE_REASONS, removeFormReady } from '../../utils/organiserReviewText'

const BLANK = { reason: null, note: '', note_tr: '', note_en: '' }

// target = { live: true, id: event id, title } | { live: false, id: submission id, version, title }. onDone(message) after a removal.
export default function OrganiserRemoveSheet({ visible, target, onClose, onDone }) {
  const [form, setForm] = useState(BLANK)
  const [going, setGoing] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [retry, setRetry] = useState(null)

  useEffect(() => {
    if (visible !== true || !target?.live) { setGoing(null); return }
    let alive = true
    goingCount(supabase, target.id).then(n => { if (alive) setGoing(n) })
    return () => { alive = false }
  }, [visible, target?.id, target?.live])

  function close() { setForm(BLANK); setError(null); setRetry(null); onClose?.() }

  async function submit() {
    if (!removeFormReady(form) || busy || !target) return
    setBusy(true); setError(null); setRetry(null)
    const r = await removeEvent(supabase, target, form)
    setBusy(false)
    if (r.status === 'done') { setForm(BLANK); onDone?.(r.message); return }
    setError(r.message)
    if (r.status === 'stuck') setRetry(() => r.retry)
  }

  async function retryMove() {
    setBusy(true)
    const ok = await retry?.()
    setBusy(false)
    if (ok) { setError(null); setRetry(null) }
  }

  const other = form.reason === 'other'
  return (
    <BottomSheet visible={visible === true} onClose={close} title={`Remove “${target?.title ?? ''}”`} lang="English" liftForKeyboard>
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <Text style={s.h}>Why are you removing it?</Text>
        {REMOVE_REASONS.map(r => {
          const on = form.reason === r.key
          return (
            <TouchableOpacity key={r.key} style={[s.reason, on && s.reasonOn]} onPress={() => setForm(f => ({ ...f, reason: r.key }))} activeOpacity={press.small}
              accessibilityRole="radio" accessibilityState={{ selected: on }}>
              <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={20} color={on ? colors.primary : colors.textSecondary} />
              <Text style={s.reasonText}>{r.label}</Text>
            </TouchableOpacity>
          )
        })}
        {form.reason && !other && <ReviewField label="Note (required)" value={form.note} onChangeText={v => setForm(f => ({ ...f, note: v }))} />}
        {other && (
          <>
            <ReviewField label="Turkish" value={form.note_tr} onChangeText={v => setForm(f => ({ ...f, note_tr: v }))} />
            <ReviewField label="English" value={form.note_en} onChangeText={v => setForm(f => ({ ...f, note_en: v }))} />
          </>
        )}
        <Text style={s.hint}>The organiser sees “This event was removed by the ADA team.”, the reason in their language, and your note.</Text>
        {form.reason && !other && <Text style={s.hint}>If the organiser doesn’t read Turkish, write the note in English.</Text>}
        {target?.live && going != null && (
          <Text style={s.going}><Text style={s.goingN}>{`${going} ${going === 1 ? 'person is' : 'people are'} going`}</Text>{' and will be told it’s cancelled. The organiser gets one push.'}</Text>
        )}
        {!!error && (
          <TouchableOpacity disabled={!retry} onPress={retryMove} accessibilityRole={retry ? 'button' : 'alert'}>
            <Text style={s.error}>{error}</Text>
          </TouchableOpacity>
        )}
        <View style={s.buttons}>
          <Button title="Keep it" variant="secondary" onPress={close} style={s.half} />
          <Button title="Remove" variant="danger" onPress={submit} loading={busy} disabled={!removeFormReady(form)} style={s.half} />
        </View>
      </ScrollView>
    </BottomSheet>
  )
}

const s = StyleSheet.create({
  h:         { ...type.rowTitle, color: colors.textPrimary, marginBottom: 10 },
  reason:    { minHeight: TAP, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 8, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, marginBottom: 8, backgroundColor: 'transparent' },
  reasonOn:  { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  reasonText:{ flex: 1, ...type.small, color: colors.textPrimary },
  hint:      { ...type.meta, color: colors.textSecondary, marginTop: 6 },
  going:     { ...type.small, color: colors.textPrimary, marginTop: 12 },
  goingN:    { fontFamily: font.bold },
  error:     { ...type.small, color: colors.dangerInk, marginTop: 12 },
  buttons:   { flexDirection: 'row', gap: 10, marginTop: 16, marginBottom: 8 },
  half:      { flex: 1 },
})
