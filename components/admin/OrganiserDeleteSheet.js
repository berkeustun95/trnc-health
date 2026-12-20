// A6: "Delete now" (slice 4). Erases a live organiser event and its photos at once; it can't be undone. Only behind "•••". English only.
import { useState, useEffect } from 'react'
import { View, Text, StyleSheet, ScrollView } from 'react-native'
import { supabase } from '../../lib/supabase'
import { colors, type, font } from '../../constants/theme'
import BottomSheet from '../ui/BottomSheet'
import Button from '../ui/Button'
import { ReviewField } from './OrganiserFixSheet'
import { deleteEventNow, goingCount } from '../../utils/organiserReviewActions'

// target = { id: event id, title }. onDone(message) after the deletion.
export default function OrganiserDeleteSheet({ visible, target, onClose, onDone }) {
  const [reason, setReason] = useState('')
  const [going, setGoing] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const text = reason.trim()
  const ready = text.length >= 3 && text.length <= 300

  useEffect(() => {
    if (visible !== true || !target?.id) { setGoing(null); return }
    let alive = true
    goingCount(supabase, target.id).then(n => { if (alive) setGoing(n) })
    return () => { alive = false }
  }, [visible, target?.id])

  function close() { setReason(''); setError(null); onClose?.() }

  async function submit() {
    if (!ready || busy || !target) return
    setBusy(true); setError(null)
    const r = await deleteEventNow(supabase, target, text)
    setBusy(false)
    if (r.status === 'done') { setReason(''); onDone?.(r.message); return }
    setError(r.message)
  }

  return (
    <BottomSheet visible={visible === true} onClose={close} title={`Delete “${target?.title ?? ''}” now?`} lang="English" liftForKeyboard>
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <Text style={s.body}>This erases the event and all its photos, public and private, at once. It can’t be undone.</Text>
        {going != null && (
          <Text style={s.body}><Text style={s.n}>{`${going} ${going === 1 ? 'person is' : 'people are'} going`}</Text>{' and will be told it’s cancelled. The organiser gets “Your event was deleted”, with no event details kept.'}</Text>
        )}
        <ReviewField label="Reason (admin only)" value={reason} onChangeText={setReason} />
        {!!error && <Text style={s.error} accessibilityRole="alert">{error}</Text>}
        <View style={s.buttons}>
          <Button title="Keep it" variant="secondary" onPress={close} style={s.half} />
          <Button title="Delete now" variant="danger" onPress={submit} loading={busy} disabled={!ready} style={s.half} />
        </View>
      </ScrollView>
    </BottomSheet>
  )
}

const s = StyleSheet.create({
  body:    { ...type.body, color: colors.textPrimary, marginBottom: 12 },
  n:       { fontFamily: font.bold },
  error:   { ...type.small, color: colors.dangerInk, marginTop: 4 },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 12, marginBottom: 8 },
  half:    { flex: 1 },
})
