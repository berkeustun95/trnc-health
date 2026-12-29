import { View, Text, Image, TouchableOpacity, StyleSheet, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, radii, elevation, press } from '../../constants/theme'
import { t } from '../../constants/i18n'

// White floating pill, inset 24 from each side, 64 tall. The active tab shows icon + label
// on a primaryLight pill (label in primaryDark, 6.71:1); inactive tabs are icon-only and
// carry their label as accessibilityLabel instead. Real tab semantics: role "tab" and
// selected state — the old bar exposed "button" and no state.
//
// tabs: [{ key, iconOn, iconOff, labelKey }] · refs: { [key]: ref } (App.js measures the
// Keşfet tab for the coach marks, so that ref must land on the real button).
export const TAB_BAR_H = 64
export const TAB_BAR_SIDE = 24
const GAP_BELOW = 12
// Home's new layout floats the Oli bubble beside the bar: one set of numbers for both, so the space
// the bar gives up is exactly the space the bubble takes.
export const OLI_BUBBLE_SIZE = 56
export const OLI_BUBBLE_EDGE = 16
export const OLI_BUBBLE_GAP = 8
export const BESIDE_BUBBLE_RIGHT = OLI_BUBBLE_EDGE + OLI_BUBBLE_SIZE + OLI_BUBBLE_GAP
// Below this width the narrowed bar also tightens its padding so the active label stays whole.
export const TIGHT_BAR_BELOW = 360
export const tabBarBottom = insetBottom => GAP_BELOW + Math.max(insetBottom, 8)
// Content fades out instead of cutting sharply at the bar: a solid pageBase band (Base C's flat
// ground, PageCanvas) from the screen's bottom edge (under the Android nav bar, which is
// edge-to-edge and draws its own contrast scrim over whatever is behind it — the ground, now,
// not content) up to the bar's middle, then FADE_H of pageBase → transparent. A stretched PNG,
// not stepped views (8 steps drew visible bands over dark event photos) and not
// expo-linear-gradient (a native module). Scroll content pads by the footprint + FADE_H so its
// last row clears it.
export const FADE_H = 32
const CANVAS_FADE = require('../../assets/oli-scenes/canvas-fade.png')   // pageBase, alpha 0 → 1

// The vertical space the bar occupies above the screen's bottom edge. Screens that must
// not be covered pad by this; Home scrolls under it and pads its content instead.
export function useTabBarFootprint() {
  const insets = useSafeAreaInsets()
  return TAB_BAR_H + GAP_BELOW + Math.max(insets.bottom, 8)
}

// For tab screens that must not be covered (Keşfet map, Profil): pads by the footprint, so
// their layout is exactly what it was above a docked bar. A component, not a hook call in
// App: App.js renders its own SafeAreaProvider, so App's body has no insets to read.
export function TabBarPad({ children }) {
  const pad = useTabBarFootprint() + FADE_H
  return <View style={{ flex: 1, paddingBottom: pad }}>{children}</View>
}

export default function FloatingTabBar({ tabs, activeTab, onTabPress, refs = {}, lang, besideBubble = false }) {
  const insets = useSafeAreaInsets()
  const { width } = useWindowDimensions()
  const tight = besideBubble && width < TIGHT_BAR_BELOW
  const bottom = tabBarBottom(insets.bottom)
  const solid = bottom + TAB_BAR_H / 2
  return (
    <>
    <View pointerEvents="none" style={[s.fadeWrap, { height: solid + FADE_H }]}>
      <Image source={CANVAS_FADE} resizeMode="stretch" style={{ width: '100%', height: FADE_H }} />
      <View style={{ height: solid, backgroundColor: colors.pageBase }} />
    </View>
    <View
      style={[s.bar, elevation.tabBar, { bottom }, besideBubble && s.barBeside, tight && s.barTight]}
      accessibilityRole="tablist"
    >
      {tabs.map(tab => {
        const active = tab.key === activeTab
        const label = t(tab.labelKey, lang)
        return (
          <TouchableOpacity
            key={tab.key}
            ref={refs[tab.key]}
            onPress={() => onTabPress(tab.key)}
            activeOpacity={press.small}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={label}
            style={[s.tab, active && s.tabActive, besideBubble && active && s.tabActiveBeside, tight && (active ? s.tabActiveTight : s.tabTight)]}
          >
            <Ionicons name={active ? tab.iconOn : tab.iconOff} size={22}
              color={active ? colors.primaryDark : colors.textSecondary} />
            {active && <Text style={s.label} numberOfLines={1} maxFontSizeMultiplier={besideBubble ? 1.15 : undefined}>{label}</Text>}
          </TouchableOpacity>
        )
      })}
    </View>
    </>
  )
}

const s = StyleSheet.create({
  fadeWrap:  { position: 'absolute', left: 0, right: 0, bottom: 0 },
  bar:       { position: 'absolute', left: TAB_BAR_SIDE, right: TAB_BAR_SIDE, height: TAB_BAR_H,
               borderRadius: radii.pill, backgroundColor: colors.card, flexDirection: 'row',
               alignItems: 'center', justifyContent: 'space-around', paddingHorizontal: 8 },
  tab:       { minWidth: 52, height: 48, borderRadius: radii.pill, flexDirection: 'row',
               alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 14 },
  tabActive: { backgroundColor: colors.primaryLight, paddingHorizontal: 16, flexShrink: 1 },
  barBeside: { right: BESIDE_BUBBLE_RIGHT },
  tabActiveBeside: { paddingHorizontal: 14 },
  barTight:  { paddingHorizontal: 2 },
  tabTight:  { minWidth: 44, width: 44, paddingHorizontal: 0 },
  tabActiveTight: { paddingHorizontal: 8 },
  label:     { ...type.small, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark, flexShrink: 1 },
})
