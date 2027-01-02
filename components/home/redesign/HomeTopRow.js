import { View, Image, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { t } from '../../../constants/i18n'
import { IconButton } from '../../ui'
import { PAGE_INSET } from './ServicePanels'
import { LandmarkChip } from './HomeLandmark'
import { colors } from '../../../constants/theme'

// The unkeylined mark: on the light page ground, or on its white disc over the landmark photo.
const LOGO = require('../../../assets/brand/v2/ada-logo-full.webp')
export const ROW_H = 44
export const DISC = 44
export const ROW_GAP = 8

export default function HomeTopRow({ lang, hasUnread, hideActions, onShowNotifs, onOpenMenu, hamburgerRef, landmark = null, onOpenPlace }) {
  const insets = useSafeAreaInsets()
  return (
    <View style={[s.row, !!landmark && s.rowPhoto, { marginTop: insets.top }]}>
      {landmark ? (
        <View style={s.disc}>
          <Image source={LOGO} style={s.logoOnDisc} resizeMode="contain" accessible accessibilityRole="image" accessibilityLabel="ADA" />
        </View>
      ) : (
        <Image source={LOGO} style={s.logo} resizeMode="contain" accessible accessibilityRole="image" accessibilityLabel="ADA" />
      )}
      {!!landmark && <LandmarkChip landmark={landmark} lang={lang} onOpenPlace={onOpenPlace} />}
      {!hideActions && (
        <View style={s.actions}>
          <IconButton icon="notifications-outline" variant="soft" onPress={onShowNotifs}
            badge={hasUnread} accessibilityLabel={t('notifications', lang)} />
          {!!onOpenMenu && (
            <IconButton ref={hamburgerRef} icon="menu" variant="soft" onPress={onOpenMenu}
              accessibilityLabel={t('uiMenu', lang)} />
          )}
        </View>
      )}
    </View>
  )
}

const s = StyleSheet.create({
  row:     { height: ROW_H, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: PAGE_INSET },
  logo:    { height: ROW_H, width: ROW_H * 587 / 720 },
  rowPhoto: { gap: ROW_GAP },
  disc:    { width: DISC, height: DISC, borderRadius: DISC / 2, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' },
  logoOnDisc: { height: 33, width: 33 * 587 / 720 },
  actions: { flexDirection: 'row', gap: 8 },
})
