import { View, Text, ScrollView, StyleSheet } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import SplashStatusBar from '../SplashStatusBar'
import { colors, type, scale, font, radii, elevation } from '../../constants/theme'
import { headingFace } from '../../utils/headingFace'
import { t } from '../../constants/i18n'
import { ListRow, Button, useTabBarFootprint, PageCanvas } from '../ui'
import { FADE_H } from '../ui/FloatingTabBar'
import { CAN_RESET_ONBOARDING } from '../../utils/previewTools'
import { WORK_WITH_ADA_ROW } from '../../constants/redesign'

// ─── Profil: the ONE settings place (redesign Slice 2) ──────────────────────
// The drawer is gone; everything it held lives here, in four groups. Every row calls an
// App.js handler, so a setting behaves the same wherever else it might be reached.
// `a` = actions: { onLanguage, onCityWelcome, onNotifications, onContact, onRate, onShare,
//                  onTutorial, onWorkWithAda, onLegal, onAbout, onSignOut, onDeleteAccount?, onResetOnboarding? }
// `flat` (guests and customers only): rows straight on the page. Every other role that reaches Profil keeps the white
// cards, so provider accounts look exactly as before (Berke, 2026-12-25).
function Group({ title, flat, children }) {
  return (
    <View style={[s.group, flat && s.groupFlat]}>
      <Text style={[s.groupTitle, flat && s.groupTitleFlat]} accessibilityRole="header">{title}</Text>
      <View style={!flat && [s.card, elevation.card]}>{children}</View>
    </View>
  )
}

// `calm` (guests and customers): Tercihler, Destek and Yasal take ADA's teal instead of three group tints. Off by default, so
// every provider role that reaches Profil keeps its colours.
export function SettingsGroups({ lang, a, isGuest = false, flat = false, calm = false }) {
  const prefs = calm ? 'ada' : 'city'
  const support = calm ? 'ada' : 'homeLife'
  const legal = calm ? 'ada' : 'explore'
  const row = (icon, category, labelKey, onPress, extra = {}) => (
    <ListRow key={labelKey} leading={{ icon, category }} title={t(labelKey, lang)} onPress={onPress} divider onPage={flat} {...extra} />
  )
  return (
    <View>
      <Group flat={flat} title={t('hrSetPrefs', lang)}>
        {row('globe-outline', prefs, 'menuLanguage', a.onLanguage)}
        {row('location-outline', prefs, 'cwMenuCityWelcome', a.onCityWelcome)}
        {row('notifications-outline', prefs, 'notifications', a.onNotifications)}
      </Group>
      <Group flat={flat} title={t('hrSetSupport', lang)}>
        {row('mail-outline', support, 'hrRowContact', a.onContact)}
        {row('star-outline', support, 'hrRowRate', a.onRate)}
        {row('share-social-outline', support, 'hrRowShare', a.onShare)}
        {row('compass-outline', support, 'hrRowTutorial', a.onTutorial)}
        {WORK_WITH_ADA_ROW && row('briefcase-outline', support, 'hrRowWorkWithAda', a.onWorkWithAda)}
      </Group>
      <Group flat={flat} title={t('hrSetLegal', lang)}>
        {row('document-text-outline', legal, 'hrRowLegal', a.onLegal)}
        {row('information-circle-outline', legal, 'menuAbout', a.onAbout)}
      </Group>
      <Group flat={flat} title={t('hrSetAccount', lang)}>
        {row('log-out-outline', 'health', 'signOut', a.onSignOut, { destructive: true, chevron: false })}
        {/* A guest has no account to delete — signing out IS the end of a guest account. */}
        {!isGuest && !!a.onDeleteAccount &&
          row('trash-outline', 'health', 'hrRowDelete', a.onDeleteAccount, { destructive: true, chevron: false })}
        {/* ADA Preview installs only (utils/previewTools.js); the handler checks again. */}
        {CAN_RESET_ONBOARDING && !!a.onResetOnboarding &&
          row('refresh-outline', 'health', 'devResetOnboarding', a.onResetOnboarding, { destructive: true, chevron: false })}
      </Group>
    </View>
  )
}

// ─── Guest Profil ───────────────────────────────────────────────────────────
// Guests could not open this tab before (the tab bar showed the account sheet instead), so
// language and sign-out lived only in the drawer. Now: a "Hesap oluştur" card where the
// name and email would be, then every Tercihler / Destek / Yasal row, working as for anyone.
export function GuestProfile({ lang, a, onCreateAccount }) {
  const pad = useTabBarFootprint()
  return (
    <PageCanvas>
    <SafeAreaView style={s.safe} edges={['top']}>
      <SplashStatusBar style="dark" />
      <ScrollView contentContainerStyle={[s.content, { paddingBottom: pad + FADE_H + 8 }]} showsVerticalScrollIndicator={false}>
        <Text style={[s.page, headingFace(lang)]} accessibilityRole="header">{t('tabProfile', lang)}</Text>
        <View style={s.guestCard}>
          <Text style={[s.guestTitle, headingFace(lang)]}>{t('hrGuestTitle', lang)}</Text>
          <Text style={s.guestBody}>{t('hrGuestBody', lang)}</Text>
          <Button title={t('hrGuestTitle', lang)} onPress={onCreateAccount} fullWidth style={{ marginTop: 12 }} />
        </View>
        <SettingsGroups lang={lang} a={a} isGuest flat calm />
      </ScrollView>
    </SafeAreaView>
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  safe:       { flex: 1 },
  content:    { paddingHorizontal: 16, paddingTop: 8 },
  page:       { ...scale.page, color: colors.textPrimary, marginBottom: 16 },
  group:      { marginTop: 20 },
  groupFlat:  { marginTop: 24 },
  groupTitleFlat: { fontFamily: font.semibold, marginBottom: 0, marginLeft: 0 },
  groupTitle: { ...type.meta, color: colors.textSecondaryOnPage, marginBottom: 8, marginLeft: 4 },   // on the ground
  card:       { backgroundColor: colors.card, borderRadius: radii.card, paddingHorizontal: 14 },
  guestCard:  { backgroundColor: colors.card, borderRadius: radii.card, padding: 16, alignItems: 'flex-start' },
  guestTitle: { ...scale.heading, color: colors.textPrimary },
  guestBody:  { ...scale.body, color: colors.textSecondary, marginTop: 4 },
})
