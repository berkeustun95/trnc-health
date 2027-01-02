// A4: "Remove" (slice 4). A live / hidden event or a pending submission. The reason key and note go to remove_event; the organiser reads the reason in their
// own language and the admin's note (Other: the Turkish and English texts). English only.
import { useState, useEffect } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, Keyboard } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, font, press, TAP } from '../../constants/theme'
import BottomSheet from '../ui/BottomSheet'
import Button from '../ui/Button'
import { ReviewField } from './OrganiserFixSheet'
import { StuckBar } from './OrganiserNotice'
import useOrganiserDecision from './useOrganiserDecision'
import { removeEvent, goingCount } from '../../utils/organiserReviewActions'
import { REMOVE_REASONS, removeFormReady, clipTitle } from '../../utils/organiserReviewText'

const BLANK = { reason: null, note: '', note_tr: '', note_en: '' }

// "n people are going" for a live event: undefined = still loading (the line's room is kept), null = it could not be read.
export function GoingLine({ going, tail, style, nStyle }) {
  const text = going === undefined ? ' ' : going === null ? 'Couldn’t read how many people are going.'
    : going === 0 ? 'Nobody is going yet.' : null
  if (text != null) return <Text style={[style, s.goingRoom]}>{going === 0 ? `${text}${tail.replace(/^ and will be told it’s cancelled\./, '')}` : text}</Text>
  return <Text style={[style, s.goingRoom]}><Text style={nStyle}>{`${going} ${going === 1 ? 'person is' : 'people are'} going`}</Text>{tail}</Text>
}

// target = { live: true, id: event id, title } | { live: false, id: submission id, version, title }. onDone(message, { sticky }) after a removal; onBusy(true|false) while it runs.
export default function OrganiserRemoveSheet({ visible, target, onClose, onDone, onBusy, onClosedAnyway }) {
  const [form, setForm] = useState(BLANK)
  const [going, setGoing] = useState(undefined)
  const dec = useOrganiserDecision(r => { setForm(BLANK); onDone?.(r.message, { sticky: r.sticky === true }) })
  useEffect(() => { onBusy?.(dec.busy || dec.stuck) }, [dec.busy, dec.stuck])
  useEffect(() => { dec.clear(); setForm(BLANK) }, [visible === true, target?.id])

  useEffect(() => {
    setGoing(undefined)
    if (visible !== true || !target?.live) return
    let alive = true
    goingCount(supabase, target.id).then(n => { if (alive) setGoing(n) })
    return () => { alive = false }
  }, [visible, target?.id, target?.live])

  function close() { dec.clear(); setForm(BLANK); onClose?.() }
  // a stuck Remove of a live event: the parent reloads, tries to put the photos back and leaves a notice from a fresh read
  function closeAnyway() { const t = target; close(); onClosedAnyway?.({ live: !!t?.live, id: t?.id }) }

  function submit() {
    if (!removeFormReady(form) || dec.busy || dec.stuck || !target) return
    Keyboard.dismiss()
    dec.run(() => removeEvent(supabase, target, form))
  }

  const other = form.reason === 'other'
  return (
    <BottomSheet visible={visible === true} onClose={close} title={`Remove “${clipTitle(target?.title)}”`} titleLabel={`Remove “${target?.title ?? ''}”`}
      lang="English" liftForKeyboard locked={dec.busy || dec.stuck}>
      <ScrollView style={s.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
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
        {target?.live && <GoingLine going={going} tail=" and will be told it’s cancelled. The organiser gets one push." style={s.going} nStyle={s.goingN} />}
      </ScrollView>
      <View style={s.pinned}>
        <StuckBar error={dec.error} stuck={dec.stuck} busy={dec.busy} onTryAgain={dec.tryAgain} onCloseAnyway={closeAnyway} />
        <View style={s.buttons}>
          <Button title="Keep it" variant="secondary" onPress={close} disabled={dec.busy || dec.stuck} style={s.half} />
          <Button title="Remove" variant="danger" onPress={submit} loading={dec.busy} disabled={!removeFormReady(form) || dec.stuck} style={s.half} />
        </View>
      </View>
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
  goingRoom: { minHeight: 40 },
  goingN:    { fontFamily: font.bold },
  scroll:    { flexShrink: 1 },
  pinned:    { flexShrink: 0, paddingTop: 8 },
  buttons:   { flexDirection: 'row', gap: 10, marginBottom: 8 },
  half:      { flex: 1 },
})
