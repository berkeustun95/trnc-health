import { useState, useEffect } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, Keyboard } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { colors, radii, press } from '../../constants/theme'
import { badgeText } from '../../utils/adminHome'

// Admin is English-only (constants/adminLang.js), so the labels are plain strings.
const TABS = [
  { key: 'home',     label: 'Home',     on: 'home',               off: 'home-outline' },
  { key: 'reports',  label: 'Reports',  on: 'flag',               off: 'flag-outline' },
  { key: 'partners', label: 'Partners', on: 'storefront',         off: 'storefront-outline' },
  { key: 'users',    label: 'Users',    on: 'people',             off: 'people-outline' },
  { key: 'more',     label: 'More',     on: 'ellipsis-horizontal', off: 'ellipsis-horizontal-outline' },
]

// Fixed bottom bar for the admin shell. reportsCount: number, null = could not be read, undefined = still loading (no badge).
// disabled (the Restaurant PIN lock): every tab dims and ignores taps. Hidden while the keyboard is open.
export default function AdminTabBar({ active, onTabPress, reportsCount, disabled = false }) {
  const insets = useSafeAreaInsets()
  const [kb, setKb] = useState(false)
  useEffect(() => {
    const a = Keyboard.addListener('keyboardDidShow', () => setKb(true))
    const b = Keyboard.addListener('keyboardDidHide', () => setKb(false))
    return () => { a.remove(); b.remove() }
  }, [])
  if (kb) return null
  const badge = reportsCount === undefined ? null : badgeText(reportsCount)
  return (
    <View style={[s.bar, { paddingBottom: Math.max(insets.bottom, 8) }, disabled && { opacity: 0.45 }]} accessibilityRole="tablist">
      {TABS.map(tab => {
        const on = tab.key === active
        const showBadge = tab.key === 'reports' && badge !== null
        const label = showBadge
          ? `${tab.label}, ${badge === '!' ? 'Reports count could not be checked' : `${badge} waiting`}`
          : tab.label
        return (
          <TouchableOpacity
            key={tab.key}
            style={s.slot}
            onPress={() => onTabPress(tab.key)}
            disabled={disabled}
            activeOpacity={press.small}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected: on, disabled }}
          >
            <View style={[s.pill, on && s.pillOn]}>
              <View>
                <Ionicons name={on ? tab.on : tab.off} size={22} color={on ? colors.primary : colors.textSecondary} />
                {showBadge && (
                  <View style={s.badge}>
                    <Text style={s.badgeText} maxFontSizeMultiplier={1.2}>{badge}</Text>
                  </View>
                )}
              </View>
              <Text style={[s.label, on && s.labelOn]} numberOfLines={1} maxFontSizeMultiplier={1.2}>{tab.label}</Text>
            </View>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

const s = StyleSheet.create({
  bar:       { flexDirection: 'row', backgroundColor: colors.card, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border,
               paddingTop: 6, paddingHorizontal: 4, minHeight: 56 },
  slot:      { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  pill:      { minWidth: 64, minHeight: 48, borderRadius: radii.pill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, gap: 2 },
  pillOn:    { backgroundColor: colors.primaryLight },
  label:     { fontSize: 11, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary },
  labelOn:   { color: colors.primaryDark },
  badge:     { position: 'absolute', top: -6, right: -12, minWidth: 18, minHeight: 18, borderRadius: 9, paddingHorizontal: 4,
               backgroundColor: colors.dangerInkOnPage, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontSize: 11, lineHeight: 14, fontFamily: 'Inter_700Bold', color: '#FFFFFF' },
})
