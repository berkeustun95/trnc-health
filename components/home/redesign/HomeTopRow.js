import { View, Image, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { t } from '../../../constants/i18n'
import { IconButton } from '../../ui'
import { PAGE_INSET } from './ServicePanels'

// The unkeylined mark: this row sits on the light page ground, not on a photo.
const LOGO = require('../../../assets/brand/v2/ada-logo-full.webp')
export const ROW_H = 44

export default function HomeTopRow({ lang, hasUnread, hideActions, onShowNotifs, onOpenMenu, hamburgerRef }) {
  const insets = useSafeAreaInsets()
  return (
    <View style={[s.row, { marginTop: insets.top }]}>
      <Image source={LOGO} style={s.logo} resizeMode="contain" accessible accessibilityRole="image" accessibilityLabel="ADA" />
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
  actions: { flexDirection: 'row', gap: 8 },
})
