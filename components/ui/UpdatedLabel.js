import { View, Text, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, radii, elevation } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { updatedTime } from '../../utils/updatedTime'
import Button from './Button'
import { CARD_BG, OnPhotoLabel } from './ModuleScreen'

// How fresh a list is. state: 'updating' | 'updated' | 'failed'. A failed refresh keeps the saved rows on screen, so it
// has to be said plainly and offer a retry.
// Mount it during the first load too ('updating'), so the cards do not move when it changes to 'updated'. For lists over a module photo (ModuleScreen).
export default function UpdatedLabel({ state, at, lang, onRetry, style }) {
  if (state === 'failed') {
    return (
      <View style={[s.failed, style]} accessibilityRole="alert" accessibilityLiveRegion="polite">
        <Ionicons name="alert-circle" size={18} color={colors.dangerInk} />
        <Text style={s.failedText}>{t('listUpdateFailed', lang).replace('{time}', updatedTime(at, lang))}</Text>
        <Button variant="text" title={t('uiRetry', lang)} onPress={onRetry} style={s.retry} />
      </View>
    )
  }
  if (state !== 'updating' && at == null) return null
  // `at` is null only while placeholders show; rows on screen always carry their time.
  const key = state === 'updated' ? 'listUpdated' : at == null ? 'listUpdating' : 'listUpdatingSaved'
  return (
    <OnPhotoLabel style={[s.pill, style]} numberOfLines={2}>
      {at == null ? t(key, lang) : t(key, lang).replace('{time}', updatedTime(at, lang))}
    </OnPhotoLabel>
  )
}

const s = StyleSheet.create({
  pill:       { flexShrink: 0 },
  retry:      { flexShrink: 0 },
  failed:     { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 14, paddingRight: 4, minHeight: 48,
                borderRadius: radii.md, backgroundColor: CARD_BG, flexShrink: 0, ...elevation.card },
  failedText: { ...type.small, color: colors.textPrimary, flex: 1, paddingVertical: 8 },
})
