import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { colors, radii, elevation, press } from '../../constants/theme'
import { TAB_BAR_H, TAB_BAR_SIDE } from '../ui/FloatingTabBar'
import { badgeText } from '../../utils/adminHome'

// Admin is English-only (constants/adminLang.js), so the labels are plain strings.
const TABS = [
  { key: 'home',     label: 'Home',     on: 'home',               off: 'home-outline' },
  { key: 'reports',  label: 'Reports',  on: 'flag',               off: 'flag-outline' },
  { key: 'partners', label: 'Partners', on: 'storefront',         off: 'storefront-outline' },
  { key: 'users',    label: 'Users',    on: 'people',             off: 'people-outline' },
  { key: 'more',     label: 'More',     on: 'ellipsis-horizontal', off: 'ellipsis-horizontal-outline' },
]

const GAP_BELOW = 12   // same as FloatingTabBar's (not exported there)

// The space the floating bar takes above the screen's bottom edge; the shell pads its body by this (+ a little air).
export function useAdminTabBarFootprint() {
  const insets = useSafeAreaInsets()
  return TAB_BAR_H + GAP_BELOW + Math.max(insets.bottom, 8)
}

// Floating white pill (FloatingTabBar geometry). The active tab is a solid primary pill, white icon + label; inactive tabs are
// icon-only and carry their label as accessibilityLabel. reportsCount: number, null = could not be read, undefined = still
// loading (no badge). disabled (the Restaurant PIN lock): every tab dims and ignores taps. hidden: the keyboard is open.
export default function AdminTabBar({ active, onTabPress, reportsCount, disabled = false, hidden = false }) {
  const insets = useSafeAreaInsets()
  if (hidden) return null
  const badge = reportsCount === undefined ? null : badgeText(reportsCount)
  return (
    <View style={[s.bar, { bottom: GAP_BELOW + Math.max(insets.bottom, 8) }, disabled && { opacity: 0.45 }]} accessibilityRole="tablist">
      {TABS.map(tab => {
        const on = tab.key === active
        const showBadge = tab.key === 'reports' && badge !== null
        const label = showBadge
          ? `${tab.label}, ${badge === '!' ? 'Reports count could not be checked' : `${badge} waiting`}`
          : tab.label
        return (
          <TouchableOpacity
            key={tab.key}
            style={[s.tab, on && s.tabOn, on && tab.key === 'reports' && s.tabOnReports, on && badge === '99+' && s.tabOnWide]}
            onPress={() => onTabPress(tab.key)}
            disabled={disabled}
            activeOpacity={press.small}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected: on, disabled }}
          >
            <View>
              <Ionicons name={on ? tab.on : tab.off} size={22} color={on ? '#FFFFFF' : colors.textSecondary} />
              {showBadge && !on && (
                <View style={s.badge}>
                  <Text style={s.badgeText} maxFontSizeMultiplier={1.2}>{badge}</Text>
                </View>
              )}
            </View>
            {on && <Text style={s.label} numberOfLines={1} maxFontSizeMultiplier={1.2}>{tab.label}</Text>}
            {showBadge && on && (
              <View style={[s.badge, s.badgeOn]}>
                <Text style={s.badgeText} maxFontSizeMultiplier={1.2}>{badge}</Text>
              </View>
            )}
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

const s = StyleSheet.create({
  bar:       { position: 'absolute', left: TAB_BAR_SIDE, right: TAB_BAR_SIDE, height: TAB_BAR_H, borderRadius: radii.pill,
               backgroundColor: colors.card, ...elevation.tabBar, flexDirection: 'row', alignItems: 'center',
               justifyContent: 'space-around', paddingHorizontal: 8 },
  tab:       { minWidth: 48, height: 48, borderRadius: radii.pill, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  // 8 not 12: at 360 dp the inner row is 296 and four icon tabs take 192, so "Partners" must fit in 104.
  tabOn:     { backgroundColor: colors.primary, paddingHorizontal: 8, gap: 4, flexShrink: 1 },
  // The active badge sits over the pill's top-right: widen that side so it clears the label ('Reports' is the only tab with one).
  // Fixed whether or not a badge shows, so the pill does not jitter when the count appears or goes; '99+' needs more room.
  tabOnReports:{ paddingRight: 20 },
  tabOnWide: { paddingRight: 30 },
  label:     { fontSize: 12, lineHeight: 16, fontFamily: 'Inter_600SemiBold', color: '#FFFFFF', flexShrink: 1 },
  badge:     { position: 'absolute', top: -6, right: -12, minWidth: 18, minHeight: 18, borderRadius: 9, paddingHorizontal: 4,
               backgroundColor: colors.dangerInkOnPage, alignItems: 'center', justifyContent: 'center' },
  badgeOn:   { top: 2, right: 2, borderWidth: 1.5, borderColor: '#FFFFFF', backgroundColor: colors.dangerInkOnPage },
  badgeText: { fontSize: 11, lineHeight: 14, fontFamily: 'Inter_700Bold', color: '#FFFFFF' },
})
