// A6: "Delete now" (slice 4). Erases a live organiser event and its photos at once; it can't be undone. Only behind "•••". English only.
import { useState, useEffect } from 'react'
import { View, Text, StyleSheet, ScrollView, Keyboard } from 'react-native'
import { supabase } from '../../lib/supabase'
import { colors, type, font } from '../../constants/theme'
import BottomSheet from '../ui/BottomSheet'
import Button from '../ui/Button'
import { ReviewField } from './OrganiserFixSheet'
import { GoingLine } from './OrganiserRemoveSheet'
import { StuckBar } from './OrganiserNotice'
import useOrganiserDecision from './useOrganiserDecision'
import { deleteEventNow, goingCount } from '../../utils/organiserReviewActions'
import { clipTitle } from '../../utils/organiserReviewText'

// target = { id: event id, title }. onDone(message, { sticky }) after the deletion; onBusy(true|false) while it runs.
export default function OrganiserDeleteSheet({ visible, target, onClose, onDone, onBusy, onClosedAnyway }) {
  const [reason, setReason] = useState('')
  const [going, setGoing] = useState(undefined)
  const dec = useOrganiserDecision(r => { setReason(''); onDone?.(r.message, { sticky: r.sticky === true }) })
  useEffect(() => { onBusy?.(dec.busy || dec.stuck) }, [dec.busy, dec.stuck])
  useEffect(() => { dec.clear(); setReason('') }, [visible === true, target?.id])
  const text = reason.trim()
  const ready = text.length >= 3 && text.length <= 300

  useEffect(() => {
    setGoing(undefined)
    if (visible !== true || !target?.id) return
    let alive = true
    goingCount(supabase, target.id).then(n => { if (alive) setGoing(n) })
    return () => { alive = false }
  }, [visible, target?.id])

  function close() { dec.clear(); setReason(''); onClose?.() }
  // a Delete never says "nothing was removed": its public photos may be gone already
  function closeAnyway() { const t = target; close(); onClosedAnyway?.({ live: true, id: t?.id, noPublish: true }) }

  function submit() {
    if (!ready || dec.busy || dec.stuck || !target) return
    Keyboard.dismiss()
    dec.run(() => deleteEventNow(supabase, target, text))
  }

  return (
    <BottomSheet visible={visible === true} onClose={close} title={`Delete “${clipTitle(target?.title)}” now?`} titleLabel={`Delete “${target?.title ?? ''}” now?`}
      lang="English" liftForKeyboard locked={dec.busy || dec.stuck}>
      <ScrollView style={s.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <Text style={s.body}>This erases the event and all its photos, public and private, at once. It can’t be undone.</Text>
        <GoingLine going={going} tail=" and will be told it’s cancelled. The organiser gets “Your event was deleted”, with no event details kept." style={s.body} nStyle={s.n} />
        <ReviewField label="Reason (admin only)" value={reason} onChangeText={setReason} />
      </ScrollView>
      <View style={s.pinned}>
        <StuckBar error={dec.error} stuck={dec.stuck} busy={dec.busy} onTryAgain={dec.tryAgain} onCloseAnyway={closeAnyway} />
        <View style={s.buttons}>
          <Button title="Keep it" variant="secondary" onPress={close} disabled={dec.busy || dec.stuck} style={s.half} />
          <Button title="Delete now" variant="danger" onPress={submit} loading={dec.busy} disabled={!ready || dec.stuck} style={s.half} />
        </View>
      </View>
    </BottomSheet>
  )
}

const s = StyleSheet.create({
  body:    { ...type.body, color: colors.textPrimary, marginBottom: 12 },
  n:       { fontFamily: font.bold },
  scroll:  { flexShrink: 1 },
  pinned:  { flexShrink: 0, paddingTop: 8 },
  buttons: { flexDirection: 'row', gap: 10, marginBottom: 8 },
  half:    { flex: 1 },
})
