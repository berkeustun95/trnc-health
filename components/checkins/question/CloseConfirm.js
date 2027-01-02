// "Close the question?" drawn inside the sheet's own Modal (ConfirmDialog is a Modal, and two Modals never stack).
import { useEffect, useRef } from 'react'
import { View, Text, ScrollView, StyleSheet } from 'react-native'
import { Button } from '../../ui'
import { colors, type, radii, space } from '../../../constants/theme'
import { t } from '../../../constants/i18n'
import { headingFace } from '../../../utils/headingFace'
import { focusOn } from './focus'

export default function CloseConfirm({ lang, onKeep, onClose }) {
  const title = useRef(null)
  useEffect(() => focusOn(title), [])
  return (
    <View style={s.cover} accessibilityViewIsModal onAccessibilityEscape={onKeep}>
      <View style={s.card}>
        <ScrollView style={s.scroll} contentContainerStyle={s.body}>
          <Text ref={title} style={[s.title, headingFace(lang)]} accessibilityRole="header">{t('checkinQCloseAsk', lang)}</Text>
          <Text style={s.text}>{t('checkinQCloseBody', lang)}</Text>
        </ScrollView>
        <View style={s.buttons}>
          <Button title={t('checkinQKeep', lang)} onPress={onKeep} fullWidth wrap />
          <Button variant="text" title={t('checkinQCloseYes', lang)} onPress={onClose} fullWidth wrap />
        </View>
      </View>
    </View>
  )
}

const s = StyleSheet.create({
  cover:   { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card:    { width: '100%', maxWidth: 360, maxHeight: '100%', backgroundColor: colors.card, borderRadius: radii.card, padding: 20 },
  scroll:  { flexGrow: 0, flexShrink: 1 },
  body:    { gap: space[8] },
  title:   { ...type.sheetTitle, color: colors.textPrimary, textAlign: 'center' },
  text:    { ...type.body, color: colors.textSecondary, textAlign: 'center' },
  buttons: { flexShrink: 0, gap: space[8], marginTop: 16 },
})
