// Events organiser: why "Etkinlik ekle" will not open yet, for the two age cases. One component for App's gate and Profil's row.
//   'adult'  E1: known under 18 by date of birth. One line, a note that browsing stays open, "Tamam".
//   'nodob'  E2: no date of birth. The same line, "Doğum tarihini ekle" (opens the date-of-birth field in Profil) and a quiet "Şimdi değil".
import { useRef } from 'react'
import { Text, StyleSheet } from 'react-native'
import { BottomSheet, Button } from '../ui'
import { colors, type } from '../../constants/theme'
import { t } from '../../constants/i18n'

export default function OrganiserAgeSheet({ kind, lang, onClose, onAddDob }) {
  // The sheet fades out after `kind` is already null: keep the last one so the text does not change mid-fade.
  const last = useRef('adult')
  if (kind) last.current = kind
  const k = kind ?? last.current
  return (
    <BottomSheet visible={!!kind} onClose={onClose} title={t('evOrgAddEvent', lang)} lang={lang}>
      <Text style={s.body}>{t('evOrgAdultOnly', lang)}</Text>
      {k === 'adult' ? (
        <>
          <Text style={s.note}>{t('evOrgAgeBrowse', lang)}</Text>
          <Button title={t('evOrgAgeOk', lang)} onPress={onClose} fullWidth style={{ marginTop: 16 }} />
        </>
      ) : (
        <>
          <Text style={s.note}>{t('evOrgDobBody', lang)}</Text>
          <Text style={s.fine}>{t('evOrgDobNote', lang)}</Text>
          <Button title={t('evOrgAddDob', lang)} onPress={onAddDob} fullWidth style={{ marginTop: 16 }} />
          <Button title={t('gateNotNow', lang)} variant="text" onPress={onClose} fullWidth style={{ marginTop: 4 }} />
        </>
      )}
    </BottomSheet>
  )
}

const s = StyleSheet.create({
  body: { ...type.body, color: colors.textPrimary, marginTop: 4 },
  note: { ...type.small, color: colors.textSecondary, marginTop: 8 },
  fine: { ...type.small, color: colors.textSecondary, marginTop: 10 },
})
