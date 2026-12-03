import { useState, useEffect, useMemo } from 'react'
import {
  View, Text, TouchableOpacity, TextInput, ScrollView, Linking, Platform, KeyboardAvoidingView, StyleSheet,
} from 'react-native'
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker'
import { Ionicons } from '@expo/vector-icons'
import { BottomSheet, Button } from '../ui'
import { colors, type, radii, press, TAP } from '../../constants/theme'
import { t, LANG_CODES } from '../../constants/i18n'
import { addBackListener } from '../../utils/backHandler'
import { logRentalEvent } from '../../utils/rentalEvents'
import { firmText, pickupPointList, deskLanguageList } from '../../utils/rentalFirm'
import {
  isoOf, dateOf, addDays, formatRequestDate, carLabel, buildRequestMessage, requestError, requestWaUrl, telUrl,
} from '../../utils/rentalRequest'

// The rental request: pick the car, the dates and the pickup place, and ADA opens WhatsApp to the firm with the
// message already written (no booking, no payment). A firm without WhatsApp gets the Call button only. The minimum
// age and licence sit at the top: students need them before anything else. The sheet is one Modal (BottomSheet);
// the dates are one button each on both platforms; a tap opens the picker (a dialog on Android, inline under the button on iOS), never a second Modal.

const AIRPORT = '__airport__'
const OTHER = '__other__'

function Chip({ label, on, onPress }) {
  return (
    <TouchableOpacity style={[s.chip, on && s.chipOn]} onPress={onPress} activeOpacity={press.small}
      accessibilityRole="radio" accessibilityState={{ selected: on }}>
      <Text style={[s.chipText, on && s.chipTextOn]} numberOfLines={2}>{label}</Text>
    </TouchableOpacity>
  )
}

function DateField({ label, iso, min, max, lang, onPick, onToggleIos }) {
  const open = () => {
    if (Platform.OS === 'ios') { onToggleIos(); return }
    DateTimePickerAndroid.open({
      value: dateOf(iso || min), mode: 'date', minimumDate: dateOf(min), ...(max ? { maximumDate: dateOf(max) } : {}),
      onChange: (e, date) => { if (e.type === 'set' && date) onPick(isoOf(date)) },
    })
  }
  const text = iso ? formatRequestDate(iso, lang, { short: true }) : t('carsRentalReqPick', lang)
  return (
    <View style={s.dateCol}>
      <Text style={s.fieldLabel}>{label}</Text>
      <TouchableOpacity style={s.dateBtn} onPress={open} activeOpacity={press.small} accessibilityRole="button"
        accessibilityLabel={`${label}, ${text}`}>
        <Ionicons name="calendar-outline" size={16} color={colors.primaryDark} />
        <Text style={[s.dateText, !iso && { color: colors.textSecondary }]} numberOfLines={1}>{text}</Text>
      </TouchableOpacity>
    </View>
  )
}

export default function RentalRequestSheet({ visible, firm, cars, initialCarId, lang, onClose }) {
  const [carId, setCarId] = useState(null)
  const [from, setFrom] = useState(null)
  const [to, setTo] = useState(null)
  const [choice, setChoice] = useState(null)       // AIRPORT | a pickup point index (number) | OTHER
  const [other, setOther] = useState('')
  const [showErr, setShowErr] = useState(false)
  const [openIos, setOpenIos] = useState(null)     // 'from' | 'to' | null: the one inline iOS picker, full width under the buttons

  const shown = visible === true
  useEffect(() => {
    if (!shown) return
    // Both dates start empty on both platforms: nobody sends dates they never chose.
    setCarId(initialCarId || null); setFrom(null); setTo(null); setChoice(null); setOther(''); setShowErr(false); setOpenIos(null)
  }, [shown, initialCarId])

  // iOS edge swipe goes through this stack, not the Modal (Android back closes the Modal itself).
  useEffect(() => {
    if (!shown) return
    const sub = addBackListener(() => { onClose(); return true })
    return () => sub.remove()
  }, [shown, onClose])

  const points = useMemo(() => pickupPointList(firmText(firm, 'pickup_points', lang)), [firm, lang])
  const wa = firm?.whatsapp || null
  const phone = firm?.phone || null
  const car = (cars || []).find(c => c.id === carId) || null
  const today = isoOf(new Date())
  const placeText = choice === AIRPORT ? l => t('carsRentalReqPlaceAirport', l)
    : choice === OTHER ? other
    : typeof choice === 'number'
      ? l => { const own = pickupPointList(firmText(firm, 'pickup_points', l)); return own.length === points.length ? own[choice] : points[choice] }
      : ''
  const placeOf = typeof placeText === 'function' ? placeText(lang) : placeText
  const toMin = from ? addDays(from, 1) : addDays(today, 1)
  const err = requestError({ from, to, place: placeOf })

  const send = () => {
    if (err) { setShowErr(true); return }
    const message = buildRequestMessage({ car, from, to, place: placeText, lang, deskLanguages: deskLanguageList(firm) })
    logRentalEvent(firm, 'request_whatsapp', car?.id || null)
    Linking.openURL(requestWaUrl(wa, message)).catch(() => {})
  }
  const call = () => {
    logRentalEvent(firm, 'call', car?.id || null)
    Linking.openURL(telUrl(phone)).catch(() => {})
  }

  const driver = [
    firm?.min_age != null ? t('carsRentalMinAge', lang).replace('{n}', String(firm.min_age)) : null,
    firm?.min_licence_years ? t('carsRentalLicence', lang).replace('{n}', String(firm.min_licence_years)) : null,
  ].filter(Boolean).join(' · ')

  return (
    <BottomSheet visible={visible === true} onClose={onClose} title={t('carsRentalReqTitle', lang)} lang={lang} maxHeight={0.92}>
      <KeyboardAvoidingView style={s.shrink} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView style={s.scroll} contentContainerStyle={s.scrollEnd} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {!!driver && (
            <View style={s.driver}>
              <Ionicons name="id-card-outline" size={16} color={colors.primaryDark} />
              <Text style={s.driverText}>{driver}</Text>
            </View>
          )}
          {!!firm?.min_days && <Text style={s.hint}>{t('carsRentalReqMinDays', lang).replace('{n}', String(firm.min_days))}</Text>}

          {!!wa && (
            <>
              {(cars || []).length > 0 && (
                <>
                  <Text style={s.fieldLabel}>{t('carsRentalReqCar', lang)}</Text>
                  <View style={s.chips} accessibilityRole="radiogroup">
                    {cars.map(c => <Chip key={c.id} label={carLabel(c)} on={c.id === carId} onPress={() => setCarId(c.id === carId ? null : c.id)} />)}
                  </View>
                </>
              )}

              <View style={s.dates}>
                <DateField label={t('carsRentalReqFrom', lang)} iso={from} min={today} lang={lang}
                  onPick={iso => { setFrom(iso); if (to && to <= iso) setTo(null) }} onToggleIos={() => setOpenIos(o => o === 'from' ? null : 'from')} />
                <DateField label={t('carsRentalReqTo', lang)} iso={to} min={toMin} lang={lang}
                  onPick={setTo} onToggleIos={() => setOpenIos(o => o === 'to' ? null : 'to')} />
              </View>
              {Platform.OS === 'ios' && openIos && (
                <DateTimePicker value={dateOf((openIos === 'from' ? from : to) || (openIos === 'from' ? today : toMin))} mode="date"
                  display="inline" locale={LANG_CODES[lang] || 'en'} minimumDate={dateOf(openIos === 'from' ? today : toMin)}
                  onChange={(_, date) => {
                    if (!date) return
                    if (openIos === 'from') { setFrom(isoOf(date)); if (to && to <= isoOf(date)) setTo(null) } else setTo(isoOf(date))
                    setOpenIos(null)
                  }} />
              )}
              {showErr && (err === 'carsRentalReqErrDates' || err === 'carsRentalReqErrOrder') && (
                <Text style={s.error} accessibilityLiveRegion="polite">{t(err, lang)}</Text>
              )}

              <Text style={s.fieldLabel}>{t('carsRentalReqPlace', lang)}</Text>
              <View style={s.chips} accessibilityRole="radiogroup">
                {firm?.airport_delivery === true && (
                  <Chip label={t('carsRentalReqPlaceAirport', lang)} on={choice === AIRPORT} onPress={() => setChoice(AIRPORT)} />
                )}
                {points.map((p, i) => <Chip key={`${i}-${p}`} label={p} on={choice === i} onPress={() => setChoice(i)} />)}
                <Chip label={t('carsRentalReqPlaceOther', lang)} on={choice === OTHER} onPress={() => setChoice(OTHER)} />
              </View>
              {choice === OTHER && (
                <TextInput style={s.input} value={other} onChangeText={setOther} maxLength={120}
                  placeholder={t('carsRentalReqPlaceHint', lang)} placeholderTextColor={colors.textSecondary}
                  accessibilityLabel={t('carsRentalReqPlace', lang)} />
              )}

              {showErr && err === 'carsRentalReqErrPlace' && <Text style={s.error} accessibilityLiveRegion="polite">{t(err, lang)}</Text>}
              <Text style={s.note}>{t('carsRentalReqNote', lang)}</Text>
              <Button title={t('carsRentalRequestCta', lang)} icon="logo-whatsapp" onPress={send} fullWidth style={{ marginTop: 8 }} />
            </>
          )}

          {!wa && !!phone && <Text style={s.hint}>{t('carsRentalReqCallOnly', lang)}</Text>}
          {!!phone && (
            <Button title={t('call', lang)} icon="call" variant={wa ? 'secondary' : 'primary'} onPress={call} fullWidth
              style={{ marginTop: 10 }} accessibilityLabel={`${t('call', lang)} ${phone}`} />
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </BottomSheet>
  )
}

const s = StyleSheet.create({
  // The sheet caps its height; without shrinking, the scroll area keeps its full content height and its end is cut off.
  shrink:       { flexShrink: 1 },
  scroll:       { flexGrow: 0, flexShrink: 1 },
  // Room past the last button: the sheet's Modal draws under Android's navigation bar, which the inset does not report.
  scrollEnd:    { paddingBottom: 56 },
  driver:       { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: radii.md, backgroundColor: colors.soft, marginBottom: 8 },
  driverText:   { flex: 1, ...type.body, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  hint:         { ...type.small, color: colors.textSecondary, marginBottom: 6 },
  fieldLabel:   { ...type.meta, fontFamily: 'Inter_700Bold', color: colors.textSecondary, marginTop: 12, marginBottom: 6 },
  chips:        { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip:         { minHeight: TAP, maxWidth: '100%', paddingHorizontal: 14, paddingVertical: 8, justifyContent: 'center', borderRadius: radii.pill,
                  borderWidth: 1.5, borderColor: colors.fieldBorder, backgroundColor: 'transparent' },
  chipOn:       { borderColor: colors.primary, backgroundColor: colors.primary },
  chipText:     { ...type.small, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  chipTextOn:   { color: colors.onPrimary },
  dates:        { flexDirection: 'row', gap: 12 },
  dateCol:      { flex: 1 },
  dateBtn:      { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: TAP, paddingHorizontal: 12, borderRadius: radii.md,
                  borderWidth: 1.5, borderColor: colors.fieldBorder, backgroundColor: 'transparent' },
  dateText:     { flex: 1, ...type.body, color: colors.textPrimary },
  input:        { marginTop: 8, minHeight: TAP, paddingHorizontal: 12, borderRadius: radii.md, borderWidth: 1.5, borderColor: colors.fieldBorder,
                  backgroundColor: 'transparent', ...type.body, color: colors.textPrimary },
  error:        { ...type.small, fontFamily: 'Inter_600SemiBold', color: colors.dangerInk, marginTop: 10 },
  note:         { ...type.meta, color: colors.textSecondary, marginTop: 12 },
})
