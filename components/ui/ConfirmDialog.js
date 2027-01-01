import { useEffect, useRef } from 'react'
import { Modal, View, Text, Pressable, ScrollView, StyleSheet, AccessibilityInfo, Platform } from 'react-native'
import { colors, type, radii, elevation } from '../../constants/theme'
import { t } from '../../constants/i18n'
import Button from './Button'

// Centred, and ONLY for blocking or destructive decisions (sign out, delete, clear all).
// Everything else is a BottomSheet. Cancel is always offered, and the backdrop / Android back
// both mean cancel.
//
// Two shapes:
//   • confirm/cancel — `confirmLabel` + `onConfirm` (`destructive` paints it dangerInk)
//   • stacked actions — `actions: [{ label, onPress, variant }]`, cancel added last. Used by
//     the guest sign-out: "Hesap oluştur" · "Yine de çıkış yap" · "Vazgeç".
// Opt-in: `name` (whose thing this is about, above the message), `lockWhileLoading` (no way out until the
// answer; the caller must bound the wait), `stacked` (confirm over cancel, the box scrolls; for large text),
// `maxScale` (cap on text growth, for a language whose longest word would split).
export default function ConfirmDialog({
  visible, title, message, confirmLabel, cancelLabel, onConfirm, onCancel,
  destructive = false, loading = false, error, actions, lang, name, lockWhileLoading = false, stacked = false, maxScale,
}) {
  const cancel = cancelLabel || t('cancel', lang)
  const locked = lockWhileLoading && loading
  // Android reads the live region below; iOS has none.
  useEffect(() => {
    if (visible === true && error && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility?.(error)
  }, [visible, error])
  // An error that lands pushes the buttons down; large text would leave Cancel out of sight.
  const scroller = useRef(null)
  const showButtons = () => { if (error) scroller.current?.scrollToEnd({ animated: false }) }
  const dismiss = locked ? () => {} : onCancel
  const content = (
    <>
      <Text style={s.title} accessibilityRole="header" maxFontSizeMultiplier={maxScale}>{title}</Text>
      {!!name && <Text testID="confirm-name" style={s.name} maxFontSizeMultiplier={maxScale}>{name}</Text>}
      {!!message && <Text testID="confirm-message" style={s.msg} maxFontSizeMultiplier={maxScale}>{message}</Text>}
      {!!error && <Text style={s.error} accessibilityRole="alert" accessibilityLiveRegion="polite" maxFontSizeMultiplier={maxScale}>{error}</Text>}
      {actions ? (
        <View style={s.stack}>
          {actions.map(a => (
            <Button key={a.label} variant={a.variant || 'secondary'} title={a.label} onPress={a.onPress}
              loading={a.loading} fullWidth />
          ))}
          <Button variant="text" title={cancel} onPress={onCancel} fullWidth />
        </View>
      ) : stacked ? (
        <View style={s.stack}>
          <Button variant={destructive ? 'danger' : 'primary'} title={confirmLabel} onPress={onConfirm}
            loading={loading} fullWidth wrap maxScale={maxScale} />
          <Button variant="secondary" title={cancel} onPress={dismiss} disabled={locked} fullWidth wrap maxScale={maxScale} />
        </View>
      ) : (
        <View style={s.actions}>
          <Button variant="secondary" title={cancel} onPress={dismiss} disabled={locked} style={s.flex} fullWidth maxScale={maxScale} />
          <Button variant={destructive ? 'danger' : 'primary'} title={confirmLabel} onPress={onConfirm}
            loading={loading} style={s.flex} fullWidth maxScale={maxScale} />
        </View>
      )}
    </>
  )
  return (
    <Modal testID="confirm-dialog" visible={visible === true} transparent animationType="fade" onRequestClose={dismiss}>
      <View style={s.center}>
        <Pressable style={[StyleSheet.absoluteFill, s.backdrop]} onPress={dismiss}
          accessibilityRole="button" accessibilityLabel={cancel} />
        <View style={[s.box, stacked && s.tall, elevation.floating]} accessibilityViewIsModal>
          {stacked ? <ScrollView testID="confirm-scroll" ref={scroller} bounces={false} onContentSizeChange={showButtons}>{content}</ScrollView> : content}
        </View>
      </View>
    </Modal>
  )
}

const s = StyleSheet.create({
  center:   { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  backdrop: { backgroundColor: 'rgba(0,0,0,0.45)' },
  box:      { width: '100%', maxWidth: 360, backgroundColor: colors.card, borderRadius: radii.widget, padding: 20 },
  title:    { ...type.sheetTitle, color: colors.textPrimary },
  msg:      { ...type.body, color: colors.textSecondary, marginTop: 8 },
  name:     { ...type.body, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary, marginTop: 8 },
  tall:     { maxHeight: '100%' },
  error:    { ...type.small, color: colors.dangerInk, marginTop: 8 },
  actions:  { flexDirection: 'row', gap: 10, marginTop: 20 },
  stack:    { gap: 8, marginTop: 20 },
  flex:     { flex: 1 },
})
