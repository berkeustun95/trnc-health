// The actions sheet of an Etkinliklerim / İşletmem row (events organiser slice 3): Düzenle (start_event_edit), Kopyala (copy_event + the photos),
// Etkinliği iptal et (cancel_my_event, behind a confirm). Which actions a row has: utils/myEvents.js rowActions.
// `row` = the row (or null: closed). onOpenDraft(raw) opens a submission in the form; onChanged() reloads the caller's list.
import { useState, useEffect } from 'react'
import { View, Text, TouchableOpacity, ActivityIndicator, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { BottomSheet, ConfirmDialog } from '../ui'
import { colors, type, press, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { draftErrorKey } from '../../utils/eventDraft'
import { rowActions } from '../../utils/myEvents'
import { copyPhotosToDraft } from '../../utils/copyEventPhotos'

const ICON = { edit: 'create-outline', copy: 'copy-outline', cancel: 'close-circle-outline' }
const LABEL = { edit: 'uiEdit', copy: 'evOrgCopy', cancel: 'evOrgCancelEvent' }

// The submission row an RPC just made (start_event_edit / copy_event answer with an id only).
async function submissionById(id) {
  const { data, error } = await supabase.rpc('my_event_submissions')
  if (error || !Array.isArray(data)) return null
  return data.find(r => r?.type === 'submission' && r.id === id) ?? null
}

export default function OrganiserRowActions({ row, uid, lang, onClose, onOpenDraft, onChanged }) {
  const [busy, setBusy] = useState(null)        // 'edit' | 'copy' | 'cancel' | null
  const [errKey, setErrKey] = useState(null)
  const [confirm, setConfirm] = useState(false)
  useEffect(() => { setBusy(null); setErrKey(null); setConfirm(false) }, [row?.key])
  const actions = row ? rowActions(row) : []
  const eventId = row?.raw?.id

  async function run(kind) {
    if (busy) return
    setBusy(kind); setErrKey(null)
    try {
      if (kind === 'edit') {
        const { data, error } = await supabase.rpc('start_event_edit', { p_event_id: eventId })
        if (error) throw error
        const raw = await submissionById(data)
        if (!raw) throw new Error('NOT_FOUND')
        setBusy(null); onClose(); onOpenDraft?.(raw)
        return
      }
      if (kind === 'copy') {
        const { data, error } = await supabase.rpc('copy_event', { p_source: eventId })
        if (error) throw error
        const id = data?.submission_id
        if (!id) throw new Error('NOT_FOUND')
        await copyPhotosToDraft({ uid, submissionId: id, sources: data.source_photos })
        const raw = await submissionById(id)
        if (!raw) throw new Error('NOT_FOUND')
        setBusy(null); onClose(); onChanged?.(); onOpenDraft?.(raw)
        return
      }
      const { error } = await supabase.rpc('cancel_my_event', { p_event_id: eventId })
      if (error) throw error
      setBusy(null); setConfirm(false); onClose(); onChanged?.()
    } catch (e) {
      setBusy(null); setConfirm(false)
      setErrKey(draftErrorKey(e))
    }
  }

  const title = String(row?.raw?.title ?? '').trim() || t('evOrgUntitled', lang)
  return (
    <>
      <BottomSheet visible={!!row && actions.length > 0 && !confirm} onClose={() => { if (!busy) onClose() }} title={title} lang={lang}>
        {actions.map(a => {
          const danger = a === 'cancel'
          const color = danger ? colors.dangerInk : colors.primaryDark
          return (
            <TouchableOpacity key={a} style={[s.row, danger && s.rowDanger]} disabled={!!busy} activeOpacity={press.small} accessibilityRole="button"
              onPress={() => (a === 'cancel' ? setConfirm(true) : run(a))}>
              {busy === a ? <ActivityIndicator color={color} /> : <Ionicons name={ICON[a]} size={22} color={color} />}
              <Text style={[s.text, danger && { color }]}>{t(LABEL[a], lang)}</Text>
            </TouchableOpacity>
          )
        })}
        {!!errKey && <Text style={s.err} accessibilityRole="alert">{t(errKey, lang)}</Text>}
      </BottomSheet>
      {/* Stacked, full width: the long cancel label does not fit the side-by-side pair in every language. Dismiss = uiNevermind ("Vazgeç"), not "İptal". */}
      <ConfirmDialog visible={confirm === true} title={t('evOrgCancelAsk', lang)} lang={lang} cancelLabel={t('uiNevermind', lang)}
        actions={[{ label: t('evOrgCancelEvent', lang), variant: 'danger', loading: busy === 'cancel', onPress: () => run('cancel') }]}
        onCancel={() => { if (!busy) setConfirm(false) }} />
    </>
  )
}

const s = StyleSheet.create({
  rowDanger: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  row:  { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: TAP + 8 },
  text: { ...type.rowTitle, color: colors.textPrimary, flexShrink: 1 },
  err:  { ...type.small, color: colors.dangerInk, marginTop: 8 },
})
