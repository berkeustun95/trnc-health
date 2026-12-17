// Admin → Events → Place tools → the link code screen (EVENTS_ORGANISER). English only, like the rest of the admin area.
// Opens right after a venue place is created and on "New code". Shows the code as a QR and as text, ONCE: the code lives only in this
// component's state (and its parent's), is never stored or logged, and a new code cancels this one. The QR encodes a https link with the
// code in the URL FRAGMENT (utils/placeLink.js placeLinkUrl), never a query string.
import { useMemo, useState } from 'react'
import { Modal, View, Text, ScrollView, Share, PixelRatio, StyleSheet } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import qrcode from 'qrcode-generator'
import { ScreenHeader, Button, ConfirmDialog } from '../ui'
import { colors, category, type, radii, font, elevation } from '../../constants/theme'
import { placeLinkUrl } from '../../utils/placeLink'

const QUIET = 4          // modules of white around the code (the QR standard)
const QR_SIZE = 236
const snap = v => PixelRatio.roundToNearestPixel(v)

// The dark modules as horizontal runs, one View per run (a v4 code is a few hundred Views, not a thousand). Edges are snapped to whole
// device pixels so neighbouring runs never leave a hairline gap.
function QrView({ value, label }) {
  const { n, runs } = useMemo(() => {
    const qr = qrcode(0, 'M')
    qr.addData(value)
    qr.make()
    const count = qr.getModuleCount()
    const out = []
    for (let r = 0; r < count; r++) {
      let c = 0
      while (c < count) {
        if (!qr.isDark(r, c)) { c++; continue }
        let e = c
        while (e < count && qr.isDark(r, e)) e++
        out.push({ r, c, len: e - c })
        c = e
      }
    }
    return { n: count, runs: out }
  }, [value])
  const cell = QR_SIZE / (n + 2 * QUIET)
  return (
    <View style={s.qr} accessible accessibilityRole="image" accessibilityLabel={label}>
      {runs.map(({ r, c, len }) => {
        const x0 = snap((QUIET + c) * cell), x1 = snap((QUIET + c + len) * cell)
        const y0 = snap((QUIET + r) * cell), y1 = snap((QUIET + r + 1) * cell)
        return <View key={`${r}:${c}`} style={{ position: 'absolute', left: x0, top: y0, width: x1 - x0, height: y1 - y0, backgroundColor: colors.textPrimary }} />
      })}
    </View>
  )
}

// code: the string the RPC returned. onNewCode: async () => the new code string (throws on failure). onClose: Done / back.
export default function PlaceLinkCode({ visible, name, meta, code, onNewCode, onClose }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)

  async function newCode() {
    setBusy(true); setErr(null)
    try { await onNewCode(); setConfirm(false) } catch (e) { setConfirm(false); setErr(String(e?.userLine || 'Something went wrong. Try again.')) }
    setBusy(false)
  }

  // Both open the system share sheet (there is no clipboard module in this build): "Copy code" shares ONLY the code, and both
  // platforms' share sheets offer Copy.
  async function shareLink() { try { await Share.share({ message: `Link your place on ADA: ${placeLinkUrl(code)}` }) } catch { /* dismissed */ } }
  async function shareCode() { try { await Share.share({ message: code }) } catch { /* dismissed */ } }

  return (
    <Modal visible={visible === true} animationType="slide" onRequestClose={onClose}>
      <View style={s.root}>
        <SafeAreaView style={s.safe} edges={['top', 'bottom']}>
          <ScreenHeader title="Link code" onBack={onClose} lang="English" />
          <ScrollView contentContainerStyle={s.body} showsVerticalScrollIndicator={false}>
            <View style={s.placeCard}>
              <View style={s.placeIcon}><Ionicons name="storefront-outline" size={20} color={colors.primaryDark} /></View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={s.placeName} numberOfLines={1}>{name}</Text>
                <Text style={s.placeMeta} numberOfLines={1}>{[meta, 'Created just now'].filter(Boolean).join(' · ')}</Text>
              </View>
            </View>

            <View style={s.qrCard}>
              {!!code && <QrView value={placeLinkUrl(code)} label={`QR code for the ${name} link`} />}
              <Text style={s.scan}>Scan with the phone camera, or type the code in ADA › Profile › Link your place</Text>
              <Text style={s.code} selectable adjustsFontSizeToFit numberOfLines={1} accessibilityLabel={`Code ${code}`}>{code}</Text>
              <View style={s.valid}>
                <Ionicons name="time-outline" size={13} color={colors.primaryDark} />
                <Text style={s.validText}>Valid for 7 days · works once</Text>
              </View>
            </View>

            <View style={s.warn} accessibilityRole="alert">
              <Ionicons name="alert-circle-outline" size={16} color={category.explore.ink} style={{ marginTop: 1 }} />
              <Text style={s.warnText}>Shown only once. Making a new code cancels this one.</Text>
            </View>
            {!!err && <Text style={s.err} accessibilityRole="alert">{err}</Text>}

            <View style={s.grid}>
              <Button title="Share link" icon="share-outline" onPress={shareLink} size="lg" style={s.half} fullWidth />
              <Button title="Copy code" icon="copy-outline" variant="outline" onPress={shareCode} size="lg" style={s.half} fullWidth />
            </View>
            <Button title="New code" variant="text" onPress={() => setConfirm(true)} fullWidth />
            <Button title="Done" variant="text" onPress={onClose} fullWidth />
          </ScrollView>
        </SafeAreaView>

        <ConfirmDialog visible={confirm === true} lang="English" loading={busy} title="Make a new code?"
        message="The code on this screen stops working. You can't see it again after you leave." confirmLabel="New code"
        onConfirm={newCode} onCancel={() => { if (!busy) setConfirm(false) }} />
      </View>
    </Modal>
  )
}

const s = StyleSheet.create({
  root:      { flex: 1, backgroundColor: colors.canvas },
  safe:      { flex: 1 },
  body:      { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 16, gap: 12 },
  placeCard: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderRadius: radii.widget, padding: 16, ...elevation.card },
  placeIcon: { width: 40, height: 40, borderRadius: radii.md, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  placeName: { ...type.sheetTitle, color: colors.textPrimary },
  placeMeta: { ...type.small, color: colors.textSecondary },
  qrCard:    { backgroundColor: colors.card, borderRadius: radii.widget, paddingVertical: 20, paddingHorizontal: 16, alignItems: 'center', gap: 14, ...elevation.card },
  qr:        { width: QR_SIZE, height: QR_SIZE, backgroundColor: colors.card },
  scan:      { ...type.small, color: colors.textSecondary, textAlign: 'center', maxWidth: 290 },
  code:      { fontFamily: font.bold, fontSize: 26, lineHeight: 34, letterSpacing: 2, color: colors.textPrimary, textAlign: 'center', alignSelf: 'stretch' },
  valid:     { flexDirection: 'row', alignItems: 'center', gap: 6, height: 28, paddingHorizontal: 12, borderRadius: 14, backgroundColor: colors.primaryLight },
  validText: { ...type.meta, fontFamily: font.semibold, color: colors.primaryDark },
  warn:      { flexDirection: 'row', gap: 10, alignItems: 'flex-start', backgroundColor: category.explore.bg, borderRadius: radii.tile - 2, paddingVertical: 12, paddingHorizontal: 14 },
  warnText:  { flex: 1, ...type.small, color: colors.textPrimary },
  err:       { ...type.small, color: colors.dangerInk },
  grid:      { flexDirection: 'row', gap: 10 },
  half:      { flex: 1 },
})
