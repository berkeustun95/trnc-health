import { View, Text, ScrollView, StyleSheet } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import SplashStatusBar from '../SplashStatusBar'
import { colors, type, scale, radii, elevation } from '../../constants/theme'
import { headingFace } from '../../utils/headingFace'
import { t } from '../../constants/i18n'
import { ListRow, Button, CategoryIcon, useTabBarFootprint, PageCanvas } from '../ui'
import { FADE_H } from '../ui/FloatingTabBar'
import { CAN_RESET_ONBOARDING } from '../../utils/previewTools'
import { WORK_WITH_ADA_ROW } from '../../constants/redesign'

// ─── Profil: the ONE settings place (redesign Slice 2) ──────────────────────
// The drawer is gone; everything it held lives here, in four groups. Every row calls an
// App.js handler, so a setting behaves the same wherever else it might be reached.
// `a` = actions: { onLanguage, onCityWelcome, onNotifications, onContact, onRate, onShare,
//                  onTutorial, onWorkWithAda, onLegal, onAbout, onSignOut, onDeleteAccount?, onResetOnboarding? }
// `elegant`: the customer and guest type scale. Provider accounts do not pass it.
function Group({ title, elegant, children }) {
  return (
    <View style={s.group}>
      <Text style={elegant ? [s.groupTitle, s.groupTitleElegant] : s.groupTitle} accessibilityRole="header">{title}</Text>
      <View style={[s.card, elevation.card]}>{children}</View>
    </View>
  )
}

export function SettingsGroups({ lang, a, isGuest = false, elegant = false }) {
  const row = (icon, category, labelKey, onPress, extra = {}) => (
    <ListRow key={labelKey} leading={{ icon, category }} title={t(labelKey, lang)} onPress={onPress} divider {...extra} />
  )
  return (
    <View>
      <Group elegant={elegant} title={t('hrSetPrefs', lang)}>
        {row('globe-outline', 'city', 'menuLanguage', a.onLanguage)}
        {row('location-outline', 'city', 'cwMenuCityWelcome', a.onCityWelcome)}
        {row('notifications-outline', 'city', 'notifications', a.onNotifications)}
      </Group>
      <Group elegant={elegant} title={t('hrSetSupport', lang)}>
        {row('mail-outline', 'homeLife', 'hrRowContact', a.onContact)}
        {row('star-outline', 'homeLife', 'hrRowRate', a.onRate)}
        {row('share-social-outline', 'homeLife', 'hrRowShare', a.onShare)}
        {row('compass-outline', 'homeLife', 'hrRowTutorial', a.onTutorial)}
        {WORK_WITH_ADA_ROW && row('briefcase-outline', 'homeLife', 'hrRowWorkWithAda', a.onWorkWithAda)}
      </Group>
      <Group elegant={elegant} title={t('hrSetLegal', lang)}>
        {row('document-text-outline', 'explore', 'hrRowLegal', a.onLegal)}
        {row('information-circle-outline', 'explore', 'menuAbout', a.onAbout)}
      </Group>
      <Group elegant={elegant} title={t('hrSetAccount', lang)}>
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
        <View style={[s.guestCard, elevation.card]}>
          <CategoryIcon icon="person-add-outline" category="city" size={48} />
          <Text style={[s.guestTitle, headingFace(lang)]}>{t('hrGuestTitle', lang)}</Text>
          <Text style={s.guestBody}>{t('hrGuestBody', lang)}</Text>
          <Button title={t('hrGuestTitle', lang)} onPress={onCreateAccount} fullWidth style={{ marginTop: 12 }} />
        </View>
        <SettingsGroups lang={lang} a={a} isGuest elegant />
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
  groupTitle: { ...type.meta, color: colors.textSecondaryOnPage, marginBottom: 8, marginLeft: 4 },   // on the ground
  groupTitleElegant: { ...scale.meta },
  card:       { backgroundColor: colors.card, borderRadius: radii.card, paddingHorizontal: 14 },
  guestCard:  { backgroundColor: colors.card, borderRadius: radii.card, padding: 16, alignItems: 'flex-start' },
  guestTitle: { ...scale.heading, color: colors.textPrimary, marginTop: 12 },
  guestBody:  { ...scale.body, color: colors.textSecondary, marginTop: 4 },
})
