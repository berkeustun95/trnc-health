import { View, Text, Modal, ActivityIndicator, ScrollView, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, radius, scale, radii, press, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { headingFace } from '../../utils/headingFace'
import PhotoCredit from '../PhotoCredit'

// The hero photo's attribution, behind the ℹ︎ chip.
//
// ─── A SHEET RATHER THAN A CAPTION, AND WHY THAT IS STILL COMPLIANT ─────────
// The hero already carries two pieces of overlaid text — district name and temperature —
// and a third line of small grey credit over a photograph is where all three become
// unreadable. CC BY asks for attribution "reasonable to the medium"; on a phone hero the
// reasonable form is a visible, permanent, one-tap affordance rather than a caption
// competing with the content. The chip is always present whenever a credited photo is
// shown — it is rendered from the same condition as the photo itself, so a hero can
// never appear without its route to the credit.
//
// The BODY is components/PhotoCredit.js, the same renderer ExploreProfileScreen uses.
// The creator's name, the licence link and the source link are identical on both
// surfaces because they are literally the same component.
export default function HeroCreditSheet({ visible, credit, lang, onClose, title, noteKey, action }) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      {/* accessible={false}: otherwise VoiceOver reads the whole sheet as one element and its buttons can't be reached. */}
      <TouchableOpacity style={s.backdrop} activeOpacity={1} onPress={onClose} accessible={false}>
        <View style={s.sheet} onStartShouldSetResponder={() => true}>
          <View style={s.header}>
            <Text style={[s.title, scale.heading, !title && headingFace(lang)]}>{title ?? t('heroCreditTitle', lang)}</Text>
            <TouchableOpacity onPress={onClose} hitSlop={11} accessibilityRole="button" accessibilityLabel={t('uiClose', lang)} >
              <Ionicons name="close" size={22} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>

          <ScrollView style={s.scroll} bounces={false}>
          {/* Home's landmark photo only: the place first, then the credit under its own small heading. */}
          {!!action && (
            <TouchableOpacity style={s.action} activeOpacity={press.control} onPress={action.onPress} disabled={action.busy}
              accessibilityRole="button" accessibilityState={{ busy: !!action.busy, disabled: !!action.busy }}>
              <Text style={s.actionText}>{action.label}</Text>
              {action.busy ? <ActivityIndicator size="small" color={colors.primaryDark} style={s.spinner} />
                : <Ionicons name="chevron-forward" size={16} color={colors.primaryDark} />}
            </TouchableOpacity>
          )}
          {!!action?.failed && <Text style={s.failed} accessibilityLiveRegion="polite">{t('uiLoadFailed', lang)}</Text>}
          {!!title && <Text style={s.caption}>{t('heroCreditTitle', lang)}</Text>}

          {/* textStyle bumps 11pt to 13pt. The 11pt in PhotoCredit is sized for a
              caption tucked under a gallery; in a sheet with room of its own it is
              needlessly small. Size is the caller's business — the FIELDS, their order
              and what is tappable are not, and those stay in the shared component. */}
          <PhotoCredit a={credit} lang={lang} style={s.body} textStyle={s.bodyText} />

          {/* Carries the MODIFICATION NOTICE as well as the source. Every hero image
              is cropped and resized from its original, and CC BY asks for changes to be
              indicated — naming the author and licence while presenting a crop as the
              original is an incomplete attribution. See constants/homeHero.js. */}
          <Text style={s.note}>{t(noteKey ?? (credit?.source === 'unsplash' ? 'heroCreditNoteUnsplash' : 'heroCreditNote'), lang)}</Text>
          </ScrollView>
        </View>
      </TouchableOpacity>
    </Modal>
  )
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet:    { maxHeight: '88%', backgroundColor: colors.cardBg, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, padding: 20, paddingBottom: 34 },
  scroll:   { flexGrow: 0, flexShrink: 1 },
  header:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 14 },
  title:    { flexShrink: 1, fontSize: 17, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  action:   { minHeight: TAP, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 16,
              paddingHorizontal: 14, paddingVertical: 10, borderRadius: radii.md, backgroundColor: colors.primaryLight },
  actionText: { flexShrink: 1, fontSize: 15, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },
  spinner:  { width: 16, height: 16 },
  failed:   { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.dangerInk, marginTop: -8, marginBottom: 16 },
  caption:  { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary, marginBottom: 4 },
  body:     { gap: 4 },
  bodyText: { fontSize: 13 },
  note:     { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 16, lineHeight: 18 },
})
