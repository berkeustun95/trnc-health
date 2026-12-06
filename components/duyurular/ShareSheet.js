import { useEffect, useRef, useState } from 'react'
import { View, Text, TouchableOpacity, ScrollView, Linking, AccessibilityInfo, Platform, StyleSheet } from 'react-native'
import { FontAwesome5, Ionicons } from '@expo/vector-icons'
import { t } from '../../constants/i18n'
import { colors, type, radii, press } from '../../constants/theme'
import { BottomSheet } from '../ui'
import { SHARE_APPS, shareAppLabel, shareUrl } from '../../constants/duyuruShare'
import { bumpAnnouncementStat } from '../../utils/duyuruStats'

// Share an announcement (or, with buildUrl/bump props, an event) through one installed app. openURL itself says whether the app exists
// (resolve = it opened, reject = nothing handles the scheme): canOpenURL would need native
// scheme declarations, and openURL + catch behaves the same on both platforms. The sheet only
// counts what happened (daily totals, no user): share_<app> or share_missing_<app>.
function ShareRow({ app, lang, missing, onPress, divider }) {
  const label = shareAppLabel(app, lang)
  return (
    <View>
      <TouchableOpacity
        style={[s.row, divider && s.divider]}
        onPress={onPress}
        activeOpacity={press.small}
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        <View style={s.iconWrap}>
          <FontAwesome5 name={app.icon} brand={app.brand} size={22} color={app.color || colors.textSecondary} />
        </View>
        <Text style={s.label} numberOfLines={1}>{label}</Text>
        <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
      </TouchableOpacity>
      {missing && (
        <Text style={s.missing} accessibilityLiveRegion="polite">
          {t('duyShareNotInstalled', lang).replace('{app}', () => label)}
        </Text>
      )}
    </View>
  )
}

export default function ShareSheet({ item, lang, onClose, buildUrl = shareUrl, bump = bumpAnnouncementStat }) {
  const last = useRef(item)
  if (item) last.current = item
  const shown = last.current
  const [missing, setMissing] = useState(null)
  useEffect(() => { setMissing(null) }, [item?.id])

  const share = app => {
    if (!shown) return
    const label = shareAppLabel(app, lang)
    Linking.openURL(buildUrl(app.key, shown, lang, Platform.OS)).then(
      () => { bump(shown.id, `share_${app.key}`); onClose() },
      () => {
        bump(shown.id, `share_missing_${app.key}`)
        setMissing(app.key)
        if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t('duyShareNotInstalled', lang).replace('{app}', () => label))
      },
    )
  }

  return (
    <BottomSheet visible={item != null} onClose={onClose} title={t('duyShare', lang)} lang={lang}>
      {!!shown && <Text style={s.itemTitle} numberOfLines={2}>{shown.title}</Text>}
      <ScrollView style={{ flexShrink: 1 }} showsVerticalScrollIndicator={false}>
        {SHARE_APPS.map((app, i) => (
          <ShareRow key={app.key} app={app} lang={lang} missing={missing === app.key} divider={i > 0}
            onPress={() => share(app)} />
        ))}
      </ScrollView>
    </BottomSheet>
  )
}

const s = StyleSheet.create({
  itemTitle: { ...type.small, color: colors.textSecondary, marginBottom: 6 },
  row:       { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 56, paddingVertical: 4 },
  divider:   { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  iconWrap:  { width: 40, height: 40, borderRadius: radii.pill, backgroundColor: colors.soft, alignItems: 'center', justifyContent: 'center' },
  label:     { ...type.body, color: colors.textPrimary, flex: 1 },
  missing:   { ...type.small, fontFamily: 'Inter_500Medium', color: colors.dangerInk, paddingLeft: 54, paddingBottom: 10 },
})
