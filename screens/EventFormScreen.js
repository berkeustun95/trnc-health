import { useState, useEffect, useRef } from 'react'
import {
  View, Text, ScrollView, TouchableOpacity, TextInput, ActivityIndicator, KeyboardAvoidingView, Platform, AppState, findNodeHandle, StyleSheet,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import AsyncStorage from '@react-native-async-storage/async-storage'
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker'
import { supabase } from '../lib/supabase'
import { PageCanvas, Button, IconButton, BottomSheet, ConfirmDialog, RemoteImage } from '../components/ui'
import { colors, type, radii, font, elevation, press, ellipsizeSlack, TAP } from '../constants/theme'
import { t, tCount, localDigits, dateLocale, hasOwnTranslation } from '../constants/i18n'
import { isAdultForOrder } from '../constants/eatery'
import { timeLabel } from '../utils/myEvents'
import { sendOutcome, fixFieldKey, fixFieldRow, fixFieldOpensPhotos, fixMarkedRows, hasMonthlyLimit, fixFieldValue, nextOpenItem, sortFixItems, fixReasonText } from '../utils/orgSend'
import { getOrgStatePreview } from '../utils/orgStatePreview'
import OrganiserSentView from '../components/events/OrganiserSentView'
import OrganiserFixView from '../components/events/OrganiserFixView'
import {
  missingFields, missingRows, toSavePayload, formatOrganiserPrice, parsePriceInput, isHttpsTicketUrl, photoPath, nextPhotoNumber,
  draftErrorKey, uploadErrorKey, fieldsFromRow, photoNumbers, localDraftsAllowed, allowLocalDrafts, ABOUT_MAX, TITLE_MAX, ORG_NAME_MIN, ORG_NAME_MAX, MAX_PHOTOS, CATEGORIES,
  visibleExtraFields, applyCategorySwitch, hideFor, hiddenValuePatch, activeGenres, genreLabel, checkPerformer, PERFORMERS_MAX, PERFORMER_MAX,
} from '../utils/eventDraft'
import PosterCropScreen from './PosterCropScreen'
import VenuePage from '../components/events/VenuePage'
import PosterRulesPage, { PosterRulesLine } from '../components/events/PosterRules'
import { pickEventPhoto, uploadEventPhoto, removeEventPhoto, signEventPhotos } from '../utils/eventPhotoUpload'

// ─── Etkinlik ekle (events organiser, slice 2): the form IS the event page ───────────────────────────
// Poster on top, a sheet with category / title, card rows (date, venue, price, organiser), "Hakkında". Everything saves itself: at once to the
// phone (AsyncStorage), debounced to the server through save_event_draft. Opening the form never creates a draft; the first real change does.
// "İncelemeye gönder" (slice 3): with details missing it marks them (screen 3, Eksikler); with none it saves, then calls submit_event. Sent → screen 4
// (OrganiserSentView), a fix request → screen 5 (OrganiserFixView), both layers over the form that open from the draft's own state. The brake and the
// no-spots-left answers are a sheet. The Preview test switches (utils/orgStatePreview.js) draw the brake / no-spots sheets WITHOUT calling the server.
//
// Seams for the next runs:
//   Venue page B (components/events/VenuePage.js: Keşfet search or a map pin), screen A ("Afişi yerleştir", screens/PosterCropScreen.js) and the poster rules page are layers the form owns: opened after the FIRST photo is picked and
//   from the crop button on the poster; the form's own back step closes them before anything else.
//   Müzik türü (genre picker F2) and Sanatçılar (performers) sit after the price row. Optional: never "Gerekli", never in Eksikler or the count. The
//   category switch rule (utils/eventDraft.js applyCategorySwitch): a value the new category hides is kept in memory (stashRef) while the form is open, and the
//   same save sends null / [] for it.

const SAVE_DEBOUNCE_MS = 1200
const CLOSE_FLUSH_MS = 3500
// A fresh form's copy is kept per opener: the personal form and each hub's form never share one.
const LOCAL_KEY = (uid, id, scope) => `@ada_event_draft_local:${uid}:${id ?? `new:${scope}`}`
const CAT_LABEL = { music: 'catMusic', nightlife: 'catNightlife', sports: 'catSports', arts: 'catArts', family: 'catFamily', other: 'catOther' }
const CAT_ICON = { music: 'musical-notes-outline', nightlife: 'moon-outline', sports: 'football-outline', arts: 'color-palette-outline', family: 'people-outline', other: 'sparkles-outline' }
const FIELD_LABEL = { title: 'evOrgFTitle', start: 'evOrgFStart', category: 'evOrgFCategory', venue: 'evOrgFVenue', price: 'evOrgFPrice', organiser: 'evOrgFOrganiser' }
// The order the marked rows sit on the page: where "scroll to the first one" goes.
const PAGE_ORDER = ['category', 'title', 'start', 'end', 'venue', 'price', 'organiser']

const sleep = ms => new Promise(r => setTimeout(r, ms))
let photoSeq = 0
const photoKey = () => `ph${Date.now()}-${photoSeq++}`

function dateLine(iso, lang) {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  let day = ''
  try { day = new Date(ms).toLocaleDateString(dateLocale(lang), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Famagusta' }) } catch { /* time only */ }
  return [day, timeLabel(iso)].filter(Boolean).join(' · ')
}

// A draft's default picker position: tomorrow, 20:00.
function defaultStart() {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(20, 0, 0, 0)
  return d
}

// ─── Pieces (defined outside the screen so a re-render never remounts them) ─────────────────────────

// One row of the card: 40 px icon well (dashed while an empty required row), label / value, "Gerekli" or the marked sentence.
function FormRow({ icon, label, value, placeholder, required, mark, markText, tag, onPress, disabled, lang, rowRef, last, trailing }) {
  const empty = !value
  const dashed = empty && required
  const tagText = (empty && required && !markText) || tag ? (tag || t('evOrgRequired', lang)) : null
  const a11y = [empty ? placeholder : `${label ? `${label}: ` : ''}${value}`, tagText, markText].filter(Boolean).join('. ')
  const body = (
    <View style={[s.row, !last && s.rowDivider, mark && s.rowMarked, disabled && s.rowDisabled]}>
      <View style={[s.well, dashed && s.wellDashed, mark && s.wellMarked]}>
        <Ionicons name={icon} size={20} color={mark ? colors.dangerInkOnPage : dashed ? colors.textSecondary : colors.primaryDark} />
      </View>
      <View style={s.rowBody}>
        <Text style={[s.rowValue, empty && s.rowPlaceholder]} numberOfLines={2}>{empty ? placeholder : value}</Text>
        {!!label && !empty && <Text style={s.rowLabel} numberOfLines={1}>{label}</Text>}
        {!!markText && <Text style={s.markText} accessibilityRole="alert">{markText}</Text>}
      </View>
      {!!tagText && <Text style={[s.requiredTag, mark && s.requiredTagMarked]}>{tagText}</Text>}
      {trailing}
      {!!onPress && !disabled && <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />}
    </View>
  )
  return (
    <View ref={rowRef} collapsable={false}>
      {onPress && !disabled
        ? <TouchableOpacity onPress={onPress} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel={a11y}>{body}</TouchableOpacity>
        : body}
    </View>
  )
}

function CategorySheet({ visible, value, lang, onClose, onPick }) {
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('evOrgFCategory', lang)} lang={lang}>
      {CATEGORIES.map(c => {
        const on = value === c
        return (
          <TouchableOpacity key={c} style={s.catRow} onPress={() => onPick(c)} activeOpacity={press.small} accessibilityRole="button" accessibilityState={{ selected: on }}>
            <View style={s.well}><Ionicons name={CAT_ICON[c]} size={20} color={colors.primaryDark} /></View>
            <Text style={[s.catText, on && s.catTextOn]}>{t(CAT_LABEL[c], lang)}</Text>
            {on && <Ionicons name="checkmark" size={20} color={colors.primaryDark} />}
          </TouchableOpacity>
        )
      })}
    </BottomSheet>
  )
}

// A row that applies on tap and closes its sheet, with a checkmark on the current value (the Kategori sheet's shape, without the icon).
function PickRow({ on, label, onPress }) {
  return (
    <TouchableOpacity style={s.catRow} onPress={onPress} activeOpacity={press.small} accessibilityRole="button" accessibilityState={{ selected: on }}>
      <Text style={[s.catText, on && s.catTextOn]} numberOfLines={2}>{label}</Text>
      {on && <Ionicons name="checkmark" size={20} color={colors.primaryDark} />}
    </TouchableOpacity>
  )
}

// Music genre picker F2: one tap picks and closes, like the Kategori sheet, so ✕ never throws a pick away (Berke, 19 Dec).
// "Boş bırak" clears; a draft that holds a switched-off genre keeps it until another is picked.
function GenreSheet({ visible, value, genres, failed, lang, onClose, onDone, onRetry }) {
  const pick = value ?? null
  const list = activeGenres(genres)
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('evOrgGenreRow', lang)} lang={lang}>
      <ScrollView showsVerticalScrollIndicator={false}>
        {genres === null && !failed && <ActivityIndicator color={colors.primary} style={{ marginVertical: 16 }} />}
        {failed && (
          <>
            <Text style={s.sheetError} accessibilityRole="alert">{t('evOrgErrNet', lang)}</Text>
            <Button title={t('evOrgPhotoRetry', lang)} variant="outline" onPress={onRetry} fullWidth style={{ marginTop: 10 }} />
          </>
        )}
        {genres !== null && (
          <>
            <Text style={s.sheetHint}>{t('evOrgGenreHint', lang)}</Text>
            <PickRow on={pick == null} label={t('evOrgGenreNone', lang)} onPress={() => onDone(null)} />
            {list.map(g => <PickRow key={g.key} on={pick === g.key} label={genreLabel(g.labels, lang) ?? g.key} onPress={() => onDone(g.key)} />)}
          </>
        )}
      </ScrollView>
    </BottomSheet>
  )
}

// One artist name per add: 2-60 characters, no link or phone number, no duplicate, at most 10 (the rules of 20261290, checked here first).
function PerformerSheet({ visible, names, lang, onClose, onAdd }) {
  const [value, setValue] = useState('')
  const [err, setErr] = useState(null)
  useEffect(() => { if (visible === true) { setValue(''); setErr(null) } }, [visible])
  function go() {
    const r = checkPerformer(value, names)
    if (!r.ok) { setErr(r.key); return }
    onAdd(r.name)
  }
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('evOrgPerfAdd', lang)} lang={lang} liftForKeyboard>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {/* Tamam sits beside the field, not under it: the field is always above the keyboard, so Tamam is too (Android keyboards covered it, 19 Dec). */}
        <View style={s.perfInputRow}>
          <TextInput style={[s.input, s.perfInput]} value={value} onChangeText={v => { setValue(v); setErr(null) }} maxLength={PERFORMER_MAX} autoCapitalize="words" autoCorrect={false}
            autoFocus returnKeyType="done" onSubmitEditing={go} placeholder={t('evOrgPerfName', lang)} placeholderTextColor={colors.textSecondary} accessibilityLabel={t('evOrgPerfName', lang)} />
          <Button title={t('done', lang)} onPress={go} style={s.perfDone} />
        </View>
        {!!err && <Text style={s.sheetError} accessibilityRole="alert">{t(err, lang)}</Text>}
      </KeyboardAvoidingView>
    </BottomSheet>
  )
}

// Sanatçılar row: chips in the order typed, each removable, then "+ Sanatçı ekle" until there are 10.
function PerformersRow({ names, lang, onAdd, onRemove, mark, markText }) {
  return (
    <View style={[s.row, s.rowDivider, s.perfRow, mark && s.rowMarked]}>
      <View style={s.well}><Ionicons name="mic-outline" size={20} color={colors.primaryDark} /></View>
      <View style={s.rowBody}>
        <Text style={names.length ? s.rowLabel : [s.rowValue, s.rowPlaceholder]} numberOfLines={1}>{t('evOrgPerfRow', lang)}</Text>
        <View style={s.perfChips}>
          {names.map((n, i) => (
            <View key={`${n}-${i}`} style={s.perfChip}>
              <Text style={s.perfChipText} numberOfLines={1}>{n}</Text>
              <TouchableOpacity onPress={() => onRemove(i)} hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }} style={s.perfX} accessibilityRole="button"
                accessibilityLabel={t('evOrgPerfRemove', lang).replace('{name}', n)}>
                <Ionicons name="close" size={16} color={colors.primaryDark} />
              </TouchableOpacity>
            </View>
          ))}
          {names.length < PERFORMERS_MAX && (
            <TouchableOpacity style={[s.perfChip, s.perfAdd]} onPress={onAdd} hitSlop={{ top: 4, bottom: 4 }} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel={t('evOrgPerfAdd', lang)}>
              <Ionicons name="add" size={16} color={colors.primaryDark} />
              <Text style={s.perfChipText} numberOfLines={1}>{t('evOrgPerfAdd', lang)}</Text>
            </TouchableOpacity>
          )}
        </View>
        {!!markText && <Text style={s.markText} accessibilityRole="alert">{markText}</Text>}
      </View>
    </View>
  )
}

function OrgNameSheet({ visible, initial, lang, busy, errKey, onClose, onSave }) {
  const [value, setValue] = useState('')
  const [local, setLocal] = useState(null)
  useEffect(() => { if (visible === true) { setValue(initial ?? ''); setLocal(null) } }, [visible])
  function go() {
    const v = value.trim()
    const n = Array.from(v).length
    if (n < ORG_NAME_MIN || n > ORG_NAME_MAX) { setLocal('evOrgNameShort'); return }
    onSave(v)
  }
  const err = local || errKey
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('evOrgNameTitle', lang)} lang={lang} liftForKeyboard>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Text style={s.sheetHint}>{t('evOrgNameHint', lang)}</Text>
        <TextInput style={s.input} value={value} onChangeText={v => { setValue(v); setLocal(null) }} maxLength={ORG_NAME_MAX} autoCapitalize="words"
          autoCorrect={false} returnKeyType="done" onSubmitEditing={go} placeholder={t('evOrgNameEmpty', lang)} placeholderTextColor={colors.textSecondary}
          accessibilityLabel={t('evOrgNameTitle', lang)} />
        {!!err && <Text style={s.sheetError} accessibilityRole="alert">{t(err, lang)}</Text>}
        <Button title={t('save', lang)} onPress={go} loading={busy} fullWidth style={{ marginTop: 14 }} />
      </KeyboardAvoidingView>
    </BottomSheet>
  )
}

function ChoiceCard({ on, title, body, onPress }) {
  return (
    <TouchableOpacity style={[s.choice, on && s.choiceOn]} onPress={onPress} activeOpacity={press.small} accessibilityRole="radio" accessibilityState={{ selected: on }}>
      <View style={[s.radio, on && s.radioOn]}>{on && <View style={s.radioDot} />}</View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={s.choiceTitle}>{title}</Text>
        <Text style={s.choiceBody}>{body}</Text>
      </View>
    </TouchableOpacity>
  )
}

const CURRENCY_CHIPS = [['TRY', 'TL'], ['GBP', '£'], ['EUR', '€']]

// Price sheet C. Nothing preselected; "Ücretsiz" clears amount, currency and ticket link; "Ücretli" opens the price fields.
function PriceSheet({ visible, initial, lang, onClose, onDone }) {
  const [mode, setMode] = useState(null)             // 'free' | 'paid' | null
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState('TRY')
  const [ticket, setTicket] = useState('')
  const [err, setErr] = useState(null)
  useEffect(() => {
    if (visible !== true) return
    setMode(initial?.is_free === true ? 'free' : initial?.is_free === false ? 'paid' : null)
    setAmount(initial?.price_amount != null ? String(initial.price_amount) : '')
    setCurrency(initial?.price_currency || 'TRY')
    setTicket(initial?.ticket_url ?? '')
    setErr(null)
  }, [visible])

  function done() {
    if (mode === 'free') { onDone({ is_free: true, price_amount: null, price_currency: null, ticket_url: null }); return }
    if (mode !== 'paid') { onClose(); return }
    const text = amount.trim()
    const n = text ? parsePriceInput(text) : null
    if (text && n == null) { setErr('evOrgPriceBad'); return }
    const link = ticket.trim()
    if (link && !isHttpsTicketUrl(link)) { setErr('evOrgTicketBad'); return }
    onDone({ is_free: false, price_amount: n, price_currency: currency, ticket_url: link || null })
  }

  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('evOrgPriceTitle', lang)} lang={lang} liftForKeyboard>
      {/* Tamam and the error sit under the ScrollView, not in it: with the keyboard up the fields scroll and Tamam stays in view. */}
      <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <Text style={s.sheetHint}>{t('evOrgPriceLine', lang)}</Text>
          <ChoiceCard on={mode === 'free'} title={t('evOrgPriceFree', lang)} body={t('evOrgPriceFreeD', lang)} onPress={() => { setMode('free'); setErr(null) }} />
          <ChoiceCard on={mode === 'paid'} title={t('evOrgPricePaidT', lang)} body={t('evOrgPricePaidD', lang)} onPress={() => { setMode('paid'); setErr(null) }} />
          {mode === 'paid' && (
            <View style={s.paidBox}>
              <Text style={s.fieldLabel}>{t('evOrgPriceAmount', lang)}</Text>
              <View style={s.amountRow}>
                <TextInput style={[s.input, { flex: 1 }]} value={amount} onChangeText={v => { setAmount(v); setErr(null) }} keyboardType="decimal-pad" maxLength={10}
                  placeholder="0" placeholderTextColor={colors.textSecondary} accessibilityLabel={t('evOrgPriceAmount', lang)} />
                <View style={s.currencies}>
                  {CURRENCY_CHIPS.map(([code, sign]) => (
                    <TouchableOpacity key={code} style={[s.curChip, currency === code && s.curChipOn]} onPress={() => setCurrency(code)} activeOpacity={press.small}
                      accessibilityRole="radio" accessibilityState={{ selected: currency === code }} accessibilityLabel={t(`evOrgCur${code}`, lang)}>
                      <Text style={[s.curText, currency === code && s.curTextOn]}>{sign}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
              <Text style={[s.fieldLabel, { marginTop: 14 }]}>{t('evOrgTicket', lang)}</Text>
              <TextInput style={s.input} value={ticket} onChangeText={v => { setTicket(v); setErr(null) }} keyboardType="url" autoCapitalize="none" autoCorrect={false}
                maxLength={500} placeholder="https://" placeholderTextColor={colors.textSecondary} accessibilityLabel={t('evOrgTicket', lang)} />
              <Text style={s.sheetHint}>{t('evOrgTicketHint', lang)}</Text>
            </View>
          )}
        </KeyboardAvoidingView>
      </ScrollView>
      {!!err && <Text style={s.sheetError} accessibilityRole="alert">{t(err, lang)}</Text>}
      <Button title={t('done', lang)} onPress={done} fullWidth style={{ marginTop: 14 }} />
    </BottomSheet>
  )
}

function PhotoRow({ item, index, uri, lang, onRetry, onRemove, onMakePoster }) {
  const failed = item.status === 'failed'
  const uploading = item.status === 'uploading'
  const num = t('evOrgPhotoNum', lang).replace('{n}', localDigits(index + 1, lang))
  return (
    <View style={s.photoRow}>
      <View style={s.photoThumb}>
        {uri ? <RemoteImage source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors /> : <Ionicons name="image-outline" size={22} color={colors.textSecondary} />}
      </View>
      <View style={s.photoBody}>
        {index === 0 && <View style={s.posterBadge}><Text style={s.posterBadgeText}>{t('evOrgPhotoPoster', lang)}</Text></View>}
        {uploading && (
          <>
            <View style={s.progressTrack}><View style={[s.progressFill, { width: `${Math.round((item.progress ?? 0) * 100)}%` }]} /></View>
            <Text style={s.photoMeta}>{t('evOrgPhotoUploading', lang).replace('{pct}', localDigits(Math.round((item.progress ?? 0) * 100), lang))}</Text>
          </>
        )}
        {failed && <Text style={s.photoError} accessibilityRole="alert">{t(item.errKey || 'evOrgUploadFailed', lang)}</Text>}
        <View style={s.photoActions}>
          {failed && <TouchableOpacity onPress={onRetry} style={s.photoAct} accessibilityRole="button" accessibilityLabel={`${t('evOrgPhotoRetry', lang)}, ${num}`}><Text style={s.photoActText}>{t('evOrgPhotoRetry', lang)}</Text></TouchableOpacity>}
          {item.status === 'done' && index > 0 && <TouchableOpacity onPress={onMakePoster} style={s.photoAct} accessibilityRole="button" accessibilityLabel={`${t('evOrgPhotoMakePoster', lang)}, ${num}`}><Text style={s.photoActText}>{t('evOrgPhotoMakePoster', lang)}</Text></TouchableOpacity>}
          <TouchableOpacity onPress={onRemove} style={s.photoAct} accessibilityRole="button" accessibilityLabel={`${t('evOrgPhotoRemove', lang)}, ${num}`}><Text style={[s.photoActText, { color: colors.dangerInkOnPage }]}>{t('evOrgPhotoRemove', lang)}</Text></TouchableOpacity>
        </View>
      </View>
    </View>
  )
}

function PhotosSheet({ visible, items, uris, msgKey, lang, onClose, onAdd, onRetry, onRemove, onMakePoster, onOpenRules }) {
  const full = items.length >= MAX_PHOTOS
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('evOrgPhotosTitle', lang)} lang={lang}>
      <ScrollView showsVerticalScrollIndicator={false}>
        <Text style={s.sheetHint}>{t('evOrgPhotosHint', lang)}</Text>
        <View style={s.rulesInSheet}><PosterRulesLine lang={lang} onOpen={onOpenRules} /></View>
        {items.map((it, i) => (
          <PhotoRow key={it.key} item={it} index={i} uri={uris[it.key]} lang={lang} onRetry={() => onRetry(it.key)} onRemove={() => onRemove(it.key)} onMakePoster={() => onMakePoster(it.key)} />
        ))}
        {!!msgKey && <Text style={s.sheetError} accessibilityRole="alert">{t(msgKey, lang)}</Text>}
        <Button title={t('evOrgPhotosAdd', lang)} icon="add" variant="outline" onPress={onAdd} disabled={full} disabledHint={full ? t('evOrgPhotosHint', lang) : undefined} fullWidth style={{ marginTop: 10 }} />
      </ScrollView>
    </BottomSheet>
  )
}

// iOS: the date and time spinner in the shared bottom sheet; the value is applied on "Tamam".
function IosDateTimeSheet({ visible, title, value, minimumDate, lang, onClose, onConfirm }) {
  const [v, setV] = useState(value)
  useEffect(() => { if (visible) setV(value) }, [visible])
  return (
    <BottomSheet visible={visible === true} onClose={onClose} title={title} lang={lang}>
      <DateTimePicker value={v} mode="datetime" display="spinner" minimumDate={minimumDate} onChange={(_, d) => { if (d) setV(d) }} style={{ alignSelf: 'stretch' }} />
      <Button title={t('done', lang)} onPress={() => onConfirm(v)} fullWidth style={{ marginTop: 8 }} />
    </BottomSheet>
  )
}

// ─── Screen ──────────────────────────────────────────────────────────────────────────────────────────

export default function EventFormScreen({ session, lang, profile, draft = null, ownerPlace = null, onBack, onChanged, onAddAnother = null, userLocation = null, backRef = null }) {
  const insets = useSafeAreaInsets()
  const uid = session?.user?.id

  // What is on the form. A draft opened from a hub carries its place; a fresh form from a hub shows the place as the venue (not saved until the first real change).
  const prefill = !draft && ownerPlace?.place_id ? { place_id: ownerPlace.place_id } : {}
  const [fields, setFields] = useState(() => ({ ...fieldsFromRow(draft), ...prefill }))
  const stashRef = useRef({ music_genre: null, performers: [] })     // what a category switch hid: in memory only, back when the category shows it again
  // A draft that holds a value its category hides (should not happen) is cleaned by its first save.
  const loadedCleanRef = useRef(draft ? hiddenValuePatch(draft.category, draft) : {})
  const [genres, setGenres] = useState(null)      // null (not loaded) | event_music_genres rows, switched-off ones too
  const [genresFail, setGenresFail] = useState(false)
  const genresBusyRef = useRef(false)
  const fieldsRef = useRef(fields)
  const dirtyRef = useRef({})                 // changes the server has not confirmed yet
  const draftIdRef = useRef(draft?.id ?? null)
  const aliveRef = useRef(true)
  const timerRef = useRef(null)
  const chainRef = useRef(Promise.resolve())
  const forceCreateRef = useRef(false)
  const closingRef = useRef(false)
  const pendingDeletesRef = useRef([])        // private objects of removed photos, deleted once the shorter list is saved
  const aborts = useRef({})                   // photo key → abort()
  const triedNumbersRef = useRef(new Set(photoNumbers(draft?.photos)))   // every file number this form used: an aborted upload may have landed
  const newScope = ownerPlace?.place_id ?? 'personal'
  const localKey = id => LOCAL_KEY(uid, id, newScope)
  const scrollRef = useRef(null)
  const rowRefs = useRef({})

  const [saveState, setSaveState] = useState(draft?.id ? 'saved' : 'idle')   // 'idle' | 'dirty' | 'saving' | 'saved' | 'error'
  const [saveErr, setSaveErr] = useState(null)
  const [tried, setTried] = useState(false)
  const [sheet, setSheet] = useState(null)        // 'category' | 'genre' | 'performer' | 'photos' | 'price' | 'name' | 'pickStart' | 'pickEnd' | null
  const [photos, setPhotos] = useState(() => (Array.isArray(draft?.photos) ? draft.photos : []).map(p => ({
    key: photoKey(), path: /^https?:/i.test(p) ? null : p, uri: /^https?:/i.test(p) ? p : null, status: 'done', progress: 1,
  })))
  const photosRef = useRef(photos)
  const [signed, setSigned] = useState({})        // private path → signed url
  const [photoMsg, setPhotoMsg] = useState(null)
  const [draftState, setDraftState] = useState(draft?.state ?? 'draft')   // 'draft' | 'pending' | 'needs_fix': where the server has this submission
  const [layer, setLayer] = useState(() => (draft?.state === 'pending' ? 'sent' : draft?.state === 'needs_fix' ? 'fix' : null))   // screen 4 / screen 5 over the form
  const [sendBusy, setSendBusy] = useState(false)
  const [sendMsg, setSendMsg] = useState(null)    // the text of the last send problem
  const [block, setBlock] = useState(null)        // { kind: 'brake' } | { kind: 'limit', limit }
  const [cancelAsk, setCancelAsk] = useState(false)
  const [otherFixed, setOtherFixed] = useState(false)
  const [serverChanged, setServerChanged] = useState([])   // fix fields the server said are changed (it named the others as unfixed)
  const fixBaseRef = useRef(null)            // the fix fields' values as the form opened: "changed" = different from these
  const [placeLimit, setPlaceLimit] = useState(undefined)   // undefined = not read yet, null = no limit, number
  const sendBusyRef = useRef(false)
  const [removeAsk, setRemoveAsk] = useState(null)   // photo key waiting for "Kaldırılsın mı?"
  const [cropFor, setCropFor] = useState(null)    // { uri, width, height }: screen A is open for this poster
  const [rulesOpen, setRulesOpen] = useState(false)
  const [venueOpen, setVenueOpen] = useState(false)   // screen B
  const [orgProfileName, setOrgProfileName] = useState(null)
  const [nameBusy, setNameBusy] = useState(false)
  const [nameErr, setNameErr] = useState(null)
  const [placeNames, setPlaceNames] = useState({})
  const saveKeyRef = useRef(null)          // the i18n key of the last save's failure, written the moment it fails (state would still be the old one after an await)

  fieldsRef.current = fields
  photosRef.current = photos

  // ── the phone copy ──
  function persistLocal() {
    const patch = dirtyRef.current
    const key = localKey(draftIdRef.current)
    if (!localDraftsAllowed(uid)) return
    if (!Object.keys(patch).length) AsyncStorage.removeItem(key).catch(() => {})
    else AsyncStorage.setItem(key, JSON.stringify({ dirty: patch, at: Date.now() })).catch(() => {})
  }

  // ── the server copy ──
  async function runSave() {
    const patch = dirtyRef.current
    const has = Object.keys(patch).length > 0
    if (!has && !(forceCreateRef.current && !draftIdRef.current)) return
    dirtyRef.current = {}
    const creating = !draftIdRef.current
    let payload = toSavePayload(patch)
    if (Object.keys(loadedCleanRef.current).length) payload = { ...loadedCleanRef.current, ...payload }
    if (creating) {
      payload = { ...toSavePayload(prefill), ...payload }
      if (ownerPlace?.place_id) payload.owner_place_id = ownerPlace.place_id
    }
    if (aliveRef.current) setSaveState('saving')
    try {
      const { data, error } = await supabase.rpc('save_event_draft', { p_id: draftIdRef.current, p_fields: payload })
      if (error) throw error
      if (creating && typeof data === 'string') {
        draftIdRef.current = data
        AsyncStorage.removeItem(localKey(null)).catch(() => {})
      }
      saveKeyRef.current = null
      forceCreateRef.current = false
      loadedCleanRef.current = {}
      const left = Object.keys(dirtyRef.current).length > 0
      persistLocal()
      if (Array.isArray(payload.photos)) sweepDeletes(payload.photos)
      if (aliveRef.current) { setSaveErr(null); setSaveState(left ? 'dirty' : 'saved') }
      onChanged?.()
    } catch (e) {
      dirtyRef.current = { ...patch, ...dirtyRef.current }
      persistLocal()
      saveKeyRef.current = draftErrorKey(e)
      if (aliveRef.current) { setSaveErr(saveKeyRef.current); setSaveState('error') }
    }
  }

  function flush({ create = false } = {}) {
    clearTimeout(timerRef.current)
    if (create) forceCreateRef.current = true
    chainRef.current = chainRef.current.then(runSave, runSave)
    return chainRef.current
  }

  function scheduleSave() {
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => { flush() }, SAVE_DEBOUNCE_MS)
  }

  function change(patch) {
    const next = { ...fieldsRef.current, ...patch }
    fieldsRef.current = next
    setFields(next)
    dirtyRef.current = { ...dirtyRef.current, ...patch }
    setSaveState('dirty')
    persistLocal()
    scheduleSave()
  }

  // Objects of removed photos go once the list without them is on the server.
  function sweepDeletes(savedList) {
    const keep = new Set(savedList)
    const gone = pendingDeletesRef.current.filter(p => !keep.has(p))
    pendingDeletesRef.current = pendingDeletesRef.current.filter(p => keep.has(p))
    gone.forEach(p => { removeEventPhoto(p).then(ok => { if (!ok) pendingDeletesRef.current.push(p) }) })
  }

  // The phone copy of an unsent change comes back (a crash, or no connection when the form was left).
  useEffect(() => {
    allowLocalDrafts(uid)
    let gone = false
    ;(async () => {
      try {
        const raw = await AsyncStorage.getItem(localKey(draftIdRef.current))
        const saved = raw ? JSON.parse(raw)?.dirty : null
        if (gone || !saved || typeof saved !== 'object' || !Object.keys(saved).length) return
        // The photo list is not restored: the screen's own list is the truth for it.
        const { photos: _list, ...restRaw } = saved
        // The phone copy never keeps a value the category hides.
        const rest = hideFor(restRaw.category ?? fieldsRef.current.category, restRaw)
        if (!Object.keys(rest).length) return
        fieldsRef.current = { ...fieldsRef.current, ...rest }
        setFields(fieldsRef.current)
        dirtyRef.current = { ...rest, ...dirtyRef.current }
        setSaveState('dirty')
        scheduleSave()
      } catch { /* nothing to restore */ }
    })()
    return () => { gone = true }
  }, [])

  // The organiser name on the profile, the names of Keşfet venues and the signed links of the saved photos: best effort, a failure leaves a placeholder.
  useEffect(() => {
    let gone = false
    ;(async () => {
      try {
        const { data } = await supabase.from('profiles').select('organizer_display_name').eq('id', uid).maybeSingle()
        if (!gone) setOrgProfileName(data?.organizer_display_name ?? null)
      } catch { /* the row then asks for a name */ }
    })()
    const paths = photosRef.current.map(p => p.path).filter(Boolean)
    if (paths.length) signEventPhotos(paths).then(m => { if (!gone) setSigned(m) })
    return () => { gone = true }
  }, [])
  const venueId = fields.place_id
  useEffect(() => {
    if (!venueId || fields.venue_name || venueId === ownerPlace?.place_id || placeNames[venueId]) return
    let gone = false
    ;(async () => {
      try {
        const { data } = await supabase.from('places').select('name').eq('id', venueId).maybeSingle()
        if (!gone && data?.name) setPlaceNames(m => ({ ...m, [venueId]: data.name }))
      } catch { /* the row says "Yer seçildi" */ }
    })()
    return () => { gone = true }
  }, [venueId])

  // The place's monthly limit (my_places), only for a place's form: "no limit" hides the limit lines. Best effort: unknown hides them.
  const placeId = ownerPlace?.place_id ?? draft?.owner_place_id ?? null
  useEffect(() => {
    if (!placeId) return
    let gone = false
    ;(async () => {
      try {
        const { data } = await supabase.rpc('my_places')
        const e = Array.isArray(data) ? data.find(p => p?.place_id === placeId) : null
        if (!gone && e) setPlaceLimit(e.limit ?? null)
      } catch { /* the lines stay hidden */ }
    })()
    return () => { gone = true }
  }, [placeId])
  const hasLimit = placeId ? placeLimit !== undefined && hasMonthlyLimit({ placeId, placeLimit }) : true

  // The genre list (public read), once, when the form shows the genre row. A failure shows a retry in the picker; the row itself keeps working.
  async function loadGenres() {
    if (genresBusyRef.current) return
    genresBusyRef.current = true
    setGenresFail(false)
    try {
      const { data, error } = await supabase.from('event_music_genres').select('key, sort_order, is_active, labels').order('sort_order')
      if (error) throw error
      if (aliveRef.current) setGenres(Array.isArray(data) ? data : [])
    } catch { if (aliveRef.current) setGenresFail(true) }
    genresBusyRef.current = false
  }
  const showGenre = visibleExtraFields(fields.category).genre
  useEffect(() => { if (showGenre && genres === null) loadGenres() }, [showGenre])

  // Leaving the app saves at once; unmounting stops the uploads that are still running.
  useEffect(() => {
    const sub = AppState.addEventListener('change', st => { if (st !== 'active') flush() })
    return () => {
      sub.remove()
      aliveRef.current = false
      Object.values(aborts.current).forEach(a => { try { a() } catch { /* done */ } })
      flush()
    }
  }, [])

  async function requestClose() {
    if (closingRef.current) return
    closingRef.current = true
    await Promise.race([flush(), sleep(CLOSE_FLUSH_MS)])
    onChanged?.()
    onBack?.()
  }

  // Android back and the iOS edge swipe arrive through App's back chain, which asks the form first: an open sheet closes, then the form.
  useEffect(() => {
    if (!backRef) return
    backRef.current = () => {
      if (rulesOpen) { setRulesOpen(false); return true }
      if (venueOpen) { setVenueOpen(false); return true }
      if (cropFor) { setCropFor(null); return true }
      if (block) { setBlock(null); return true }
      if (cancelAsk) { setCancelAsk(false); return true }
      if (layer) { requestClose(); return true }
      if (sheet) { setSheet(null); return true }
      requestClose()
      return true
    }
    return () => { backRef.current = null }
  })

  // ── photos ──
  const adultOk = () => isAdultForOrder(profile?.date_of_birth)

  function setPhotoList(updater) {
    const next = updater(photosRef.current)
    photosRef.current = next
    setPhotos(next)
  }
  const patchPhoto = (key, patch) => setPhotoList(list => list.map(p => (p.key === key ? { ...p, ...patch } : p)))
  const donePaths = () => photosRef.current.filter(p => p.status === 'done' && p.path).map(p => p.path)

  function savePhotoList() {
    dirtyRef.current = { ...dirtyRef.current, photos: donePaths() }
    persistLocal()
    return flush()
  }

  async function startUpload(key, retried = false) {
    const item = photosRef.current.find(p => p.key === key)
    if (!item) return
    // The age rule is checked again before EVERY upload; a known under-18 or a missing birth date sends nothing.
    if (!adultOk()) { patchPhoto(key, { status: 'failed', errKey: 'evOrgAdultOnly' }); return }
    patchPhoto(key, { status: 'uploading', progress: 0, errKey: null })
    if (!draftIdRef.current) await flush({ create: true })
    const id = draftIdRef.current
    if (!id) { patchPhoto(key, { status: 'failed', errKey: saveKeyRef.current || 'evOrgErrGeneric' }); return }
    const used = [...photosRef.current.map(p => p.path), ...pendingDeletesRef.current]
    const num = nextPhotoNumber(used, [...triedNumbersRef.current])
    const path = num ? photoPath(uid, id, num, item.mime) : null
    if (!path) { patchPhoto(key, { status: 'failed', errKey: 'evOrgUploadFailed' }); return }
    triedNumbersRef.current.add(num)
    patchPhoto(key, { path })
    const up = uploadEventPhoto({ path, uri: item.uri, mime: item.mime, fileSize: item.fileSize, onProgress: p => patchPhoto(key, { progress: p }) })
    aborts.current[key] = up.abort
    const res = await up.promise
    delete aborts.current[key]
    // An upload that was stopped or failed may still have landed: the object goes (best effort), and its number stays used.
    const maybeLanded = res.kind === 'aborted' || res.kind === 'net' || res.kind === 'other'
    if (res.kind === 'aborted' || !aliveRef.current) { removeEventPhoto(path); return }
    if (!photosRef.current.some(p => p.key === key)) { if (res.ok || maybeLanded) removeEventPhoto(path); return }
    if (res.ok) { patchPhoto(key, { status: 'done', progress: 1 }); savePhotoList(); return }
    if (res.kind === 'duplicate' && !retried) { startUpload(key, true); return }
    if (maybeLanded) removeEventPhoto(path)
    patchPhoto(key, { status: 'failed', errKey: uploadErrorKey(res.kind), path: null })
  }
  async function addPhoto() {
    setPhotoMsg(null)
    if (photosRef.current.length >= MAX_PHOTOS) return
    if (!adultOk()) { setPhotoMsg('evOrgAdultOnly'); return }
    let r
    try { r = await pickEventPhoto() } catch { setPhotoMsg('evOrgUploadFailed'); return }
    if (!r.ok) { if (r.reason === 'denied') setPhotoMsg('evOrgPhotoPermission'); return }
    const key = photoKey()
    const first = photosRef.current.length === 0
    setPhotoList(list => [...list, { key, path: null, ...r.asset, status: 'uploading', progress: 0 }])
    startUpload(key)
    if (first) { setSheet(null); setCropFor({ uri: r.asset.uri, width: r.asset.width ?? null, height: r.asset.height ?? null }) }
  }

  function removePhoto(key) {
    const item = photosRef.current.find(p => p.key === key)
    if (!item) return
    aborts.current[key]?.()
    setPhotoList(list => list.filter(p => p.key !== key))
    if (item.status === 'done' && item.path) {
      pendingDeletesRef.current.push(item.path)
      savePhotoList()
    }
  }

  function makePoster(key) {
    setPhotoList(list => { const it = list.find(p => p.key === key); return it ? [it, ...list.filter(p => p.key !== key)] : list })
    savePhotoList()
  }

  // A different poster (another photo made first, or the poster removed) starts again from the centred square.
  const posterKey = photos[0]?.key ?? null
  const posterSeen = useRef(posterKey)
  useEffect(() => {
    if (posterSeen.current === posterKey) return
    posterSeen.current = posterKey
    if (fieldsRef.current.poster_crop) change({ poster_crop: null })
  }, [posterKey])

  // ── date and time ──
  function openPicker(which) {
    const start = fields.start_date ? new Date(fields.start_date) : null
    const base = which === 'start' ? (start ?? defaultStart()) : (fields.end_date ? new Date(fields.end_date) : start ?? defaultStart())
    const min = which === 'end' && start ? start : new Date()
    if (Platform.OS !== 'android') { setSheet(which === 'start' ? 'pickStart' : 'pickEnd'); return }
    DateTimePickerAndroid.open({
      value: base, mode: 'date', display: 'spinner', minimumDate: min,
      onChange: (_, day) => {
        if (!day) return
        DateTimePickerAndroid.open({
          value: day, mode: 'time', display: 'spinner',
          onChange: (__, time) => {
            if (!time) return
            const d = new Date(day)
            d.setHours(time.getHours(), time.getMinutes(), 0, 0)
            change(which === 'start' ? { start_date: d.toISOString() } : { end_date: d.toISOString() })
          },
        })
      },
    })
  }

  // ── the Eksikler state ──
  const orgFallback = ownerPlace?.name ?? orgProfileName
  const now = new Date()
  const missing = missingFields(fields, now, orgFallback)
  const rows = missingRows(missing)
  const n = rows.length
  const fixItemsNow = draftState === 'needs_fix' && Array.isArray(draft?.fix_items) ? sortFixItems(draft.fix_items) : []
  const savedPaths = photos.filter(p => p.status === 'done' && p.path).map(p => p.path)
  if (fixItemsNow.length && !fixBaseRef.current) {
    fixBaseRef.current = Object.fromEntries(fixItemsNow.map(i => [i.field, fixFieldValue(i.field, fieldsFromRow(draft), draft.photos ?? [])]))
  }
  const fixChanged = fixItemsNow.filter(i => i.field !== 'other' && (serverChanged.includes(i.field)
    || (fixBaseRef.current && fixFieldValue(i.field, fields, savedPaths) !== fixBaseRef.current[i.field]))).map(i => i.field)
  const fixMarks = fixMarkedRows(fixItemsNow, fixChanged)
  const marked = tried ? [...rows, ...fixMarks] : fixMarks
  const isMarked = k => marked.includes(k)
  // The ADA reason for a fix row that has no FormRow of its own (Sanatçılar, Hakkında): colour is never the only signal.
  const fixReasonFor = row => {
    const it = fixMarks.includes(row) ? fixItemsNow.find(i => fixFieldRow(i.field) === row) : null
    return it ? (fixReasonText(it, k => hasOwnTranslation(k, lang), k => t(k, lang), lang) || t('evOrgFixGeneric', lang)) : null
  }
  const startMarked = (tried && (missing.includes('start') || missing.includes('start_past'))) || fixMarks.includes('start')
  const endMarked = tried && missing.includes('end')
  const pastMarked = tried && missing.includes('start_past')

  function onSend() {
    const cur = new Date()
    const pv = getOrgStatePreview()
    if (pv === 'brake') { setBlock({ kind: 'brake' }); return }
    if (pv === 'zero') { setBlock({ kind: 'limit', limit: 8 }); return }
    setTried(true)
    setSendMsg(null)
    flush()
    const missNow = missingFields(fieldsRef.current, cur, orgFallback)
    const rowsNow = missingRows(missNow)
    const endNow = missNow.includes('end')
    if (!rowsNow.length) { submitNow(); return }
    scrollToRow(PAGE_ORDER.find(k => rowsNow.includes(k) || (k === 'end' && endNow)))
  }
  function scrollToRow(first) {
    setTimeout(() => {
      const node = rowRefs.current[first]
      const sv = scrollRef.current
      if (!node || !sv) return
      node.measureLayout(findNodeHandle(sv), (_x, y) => sv.scrollTo({ y: Math.max(y - 90, 0), animated: true }), () => {})
    }, 80)
  }

  // Save what is waiting, then submit_event. Never a raw message: every answer is a layer, a sheet or a translated line.
  async function submitNow() {
    if (sendBusyRef.current) return
    sendBusyRef.current = true
    setSendBusy(true); setSendMsg(null)
    const stop = text => { sendBusyRef.current = false; if (aliveRef.current) { setSendBusy(false); setSendMsg(text) } }
    if (photosRef.current.some(p => p.status === 'uploading')) { stop(t('evOrgSendWaitPhoto', lang)); return }
    await flush()
    if (!draftIdRef.current || Object.keys(dirtyRef.current).length) { stop(t(saveKeyRef.current || 'evOrgErrNet', lang)); return }
    let out
    try {
      const { data, error } = await supabase.rpc('submit_event', { p_id: draftIdRef.current })
      out = sendOutcome(data, error)
    } catch { out = { kind: 'error', key: 'evOrgErrNet' } }
    sendBusyRef.current = false
    if (!aliveRef.current) return
    setSendBusy(false)
    if (out.kind === 'sent') { setDraftState('pending'); setLayer('sent'); onChanged?.(); return }
    if (out.kind === 'brake') { setBlock({ kind: 'brake' }); return }
    if (out.kind === 'limit') { setBlock({ kind: 'limit', limit: out.limit }); return }
    if (out.kind === 'fields') { setTried(true); setSendMsg(out.missing.length ? tCount('evOrgBox', out.missing.length, lang) : t('evOrgErrGeneric', lang)); return }
    if (out.kind === 'unfixed') {
      setServerChanged(fixItemsNow.map(i => i.field).filter(f => f !== 'other' && !out.fields.includes(f)))
      setSendMsg(t('evOrgFixStill', lang).replace('{field}', out.fields.map(f => t(fixFieldKey(f), lang)).join(', ')))
      return
    }
    setSendMsg(t(out.key, lang))
  }

  // Screen 4's Düzenle: a waiting submission goes back to an editable draft (withdraw; the first send stays counted).
  async function editAgain() {
    if (sendBusyRef.current) return
    sendBusyRef.current = true; setSendBusy(true); setSendMsg(null)
    try {
      const { error } = await supabase.rpc('withdraw_event_submission', { p_id: draftIdRef.current })
      if (error) throw error
      sendBusyRef.current = false; setSendBusy(false)
      setDraftState('draft'); setLayer(null); onChanged?.()
    } catch (e) { sendBusyRef.current = false; setSendBusy(false); setSendMsg(t(draftErrorKey(e), lang)) }
  }

  // "Etkinliği iptal et" after the confirm. An edit of a live event cancels the live event (cancel_my_event); a first submission still waiting for
  // review is withdrawn (nothing else exists for it): it goes back to a draft that expires after 30 days, and the form closes.
  async function cancelEvent() {
    if (sendBusyRef.current) return
    sendBusyRef.current = true; setSendBusy(true); setSendMsg(null)
    try {
      const { error } = draft?.kind === 'edit' && draft?.event_id
        ? await supabase.rpc('cancel_my_event', { p_event_id: draft.event_id })
        : await supabase.rpc('withdraw_event_submission', { p_id: draftIdRef.current })
      if (error) throw error
      sendBusyRef.current = false
      setCancelAsk(false)
      onChanged?.(); onBack?.()
    } catch (e) { sendBusyRef.current = false; setSendBusy(false); setCancelAsk(false); setSendMsg(t(draftErrorKey(e), lang)) }
  }

  // Screen 5's "Diğer" tick: the server keeps it on the submission (only accepted while a fix is open).
  async function toggleOtherFixed() {
    const next = !otherFixed
    setOtherFixed(next)
    try {
      const { error } = await supabase.rpc('save_event_draft', { p_id: draftIdRef.current, p_fields: { fixed_other: next } })
      if (error) throw error
    } catch (e) { setOtherFixed(!next); setSendMsg(t(draftErrorKey(e), lang)) }
  }

  // Screen 5's jump button: close the layer and take the person to the row (or the photo sheet) the note is about.
  function jumpToFix(item) {
    setLayer(null)
    if (!item) return
    if (fixFieldOpensPhotos(item?.field)) { setTimeout(() => setSheet('photos'), 250); return }
    const row = fixFieldRow(item?.field)
    if (row) scrollToRow(row)
  }
  const regRow = k => el => { rowRefs.current[k] = el }

  // ── category, music genre, performers ──
  function pickCategory(c) {
    setSheet(null)
    if (c === fieldsRef.current.category) return
    const r = applyCategorySwitch(fieldsRef.current, c, stashRef.current)
    stashRef.current = r.stash
    change(r.patch)
  }
  const performers = Array.isArray(fields.performers) ? fields.performers : []
  const addPerformer = name => { change({ performers: [...(fieldsRef.current.performers ?? []), name] }); setSheet(null) }
  const removePerformer = i => change({ performers: (fieldsRef.current.performers ?? []).filter((_, j) => j !== i) })

  // ── organiser name ──
  async function saveOrgName(v) {
    setNameErr(null)
    // First time on this account: the name is asked once and stays on the profile for the next events. A hub uses its place, never the profile.
    if (!ownerPlace && !orgProfileName) {
      setNameBusy(true)
      try {
        const { error } = await supabase.rpc('set_organizer_name', { p_name: v })
        if (error) { setNameBusy(false); const k = draftErrorKey(error); setNameErr(k === 'evOrgErrGeneric' ? 'evOrgNameShort' : k); return }
        setOrgProfileName(v)
      } catch { setNameBusy(false); setNameErr('evOrgErrNet'); return }
      setNameBusy(false)
    }
    change({ organizer_name: v })
    setSheet(null)
  }

  // ── what the screen shows ──
  const items = photos
  const uriOf = it => it.uri ?? (it.path ? signed[it.path] ?? null : null)
  const uris = {}
  items.forEach(it => { uris[it.key] = uriOf(it) })
  const posterItem = items.find(it => it.status !== 'failed' && uris[it.key]) ?? null
  const venueName = fields.venue_name || (fields.place_id === ownerPlace?.place_id ? ownerPlace?.name : placeNames[fields.place_id]) || (fields.place_id ? t('evOrgVenueChosen', lang) : '')
  const priceText = fields.is_free === true ? t('evOrgPriceFree', lang) : fields.is_free === false ? formatOrganiserPrice(fields.price_amount, fields.price_currency) : null
  const priceMark = isMarked('price') ? t(fields.is_free === false ? 'evOrgMarkPriceAmt' : 'evOrgMarkPriceNone', lang) : null
  const orgName = fields.organizer_name || orgFallback || ''
  const cat = fields.category
  const vis = visibleExtraFields(cat)
  const genreRow = genres?.find(g => g.key === fields.music_genre)
  const genreText = fields.music_genre ? (genreLabel(genreRow?.labels, lang) ?? String(fields.music_genre).replace(/_/g, ' ')) : ''
  const saveLine = saveState === 'saved' && draftIdRef.current

  function applyVenue(v) {
    change({
      place_id: v?.place_id ?? null, venue_name: v?.venue_name ?? null, latitude: v?.latitude ?? null, longitude: v?.longitude ?? null, venue_hint: v?.venue_hint ?? null,
    })
    setVenueOpen(false)
  }

  const barLabels = rows.map(k => t(FIELD_LABEL[k], lang)).join(' · ')

  return (
    <PageCanvas>
      <KeyboardAvoidingView style={s.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView ref={scrollRef} style={s.fill} contentContainerStyle={{ paddingBottom: 24 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          {/* Poster */}
          <TouchableOpacity style={[s.poster, { paddingTop: insets.top }]} activeOpacity={1} onPress={() => (posterItem ? setSheet('photos') : addPhoto())}
            accessibilityRole="button" accessibilityLabel={posterItem ? t('evOrgPhotosTitle', lang) : t('evOrgPosterAdd', lang)}>
            {posterItem
              ? <RemoteImage source={{ uri: uris[posterItem.key] }} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityIgnoresInvertColors />
              : (
                <View style={s.posterEmpty}>
                  <Ionicons name="image-outline" size={40} color={colors.textSecondary} />
                  <Text style={s.posterEmptyText}>{t('evOrgPosterAdd', lang)}</Text>
                </View>
              )}
          </TouchableOpacity>
          <View style={[s.posterTop, { top: insets.top + 8 }]} pointerEvents="box-none">
            {!!posterItem && (
              <IconButton icon="crop-outline" variant="frosted" onPress={() => setCropFor({ uri: uris[posterItem.key], width: posterItem.width ?? null, height: posterItem.height ?? null })}
                accessibilityLabel={t('evOrgCropTitle', lang)} style={s.round} />
            )}
          </View>
          <TouchableOpacity style={s.photosBtn} onPress={() => setSheet('photos')} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel={t('evOrgPhotosTitle', lang)}>
            <Ionicons name="images-outline" size={16} color={colors.primaryDark} />
            <Text style={s.photosBtnText} numberOfLines={1}>{t('evOrgPhotosBtn', lang).replace('{n}', localDigits(items.length, lang))}</Text>
          </TouchableOpacity>

          <View style={s.sheetBody}>
            {tried && n > 0 && (
              <View style={s.box} accessibilityRole="alert">
                <Text style={s.boxText}>{tCount('evOrgBox', n, lang)}</Text>
              </View>
            )}

            {/* Category, saved line, title */}
            <View style={s.titleCard}>
              <View style={s.chipLine}>
                <View ref={regRow('category')} collapsable={false} style={{ flexShrink: 1 }}>
                  <TouchableOpacity style={[s.catChip, isMarked('category') && s.catChipMarked]} onPress={() => setSheet('category')} hitSlop={{ top: 4, bottom: 4 }} activeOpacity={press.small}
                    accessibilityRole="button" accessibilityLabel={cat ? `${t('evOrgFCategory', lang)}: ${t(CAT_LABEL[cat], lang)}` : t('evOrgCatPick', lang)}>
                    <Text style={[s.catChipText, !cat && s.catChipEmpty, isMarked('category') && s.catChipTextMarked]} numberOfLines={1}>{cat ? t(CAT_LABEL[cat], lang) : t('evOrgCatPick', lang)}</Text>
                    <Ionicons name="chevron-down" size={14} color={isMarked('category') ? colors.dangerInkOnPage : colors.primaryDark} />
                  </TouchableOpacity>
                </View>
                {!cat && <Text style={[s.requiredTag, isMarked('category') && s.requiredTagMarked]}>{t('evOrgRequired', lang)}</Text>}
                <View style={{ flex: 1 }} />
                {!!saveLine && <Text style={s.savedText}>{t('evOrgDraftSaved', lang)}</Text>}
              </View>
              {saveState === 'error' && !!saveErr && (
                <View style={s.saveErrRow}>
                  <Text style={s.saveError} accessibilityRole="alert">{t(saveErr, lang)}</Text>
                  <Button title={t('evOrgPhotoRetry', lang)} variant="text" onPress={() => flush()} style={{ flexShrink: 0 }} />
                </View>
              )}
              <View ref={regRow('title')} collapsable={false}>
                <TextInput
                  style={[s.titleInput, isMarked('title') && s.titleInputMarked]} value={fields.title ?? ''} onChangeText={v => change({ title: v.replace(/\n/g, ' ') })}
                  maxLength={TITLE_MAX} multiline scrollEnabled={false} blurOnSubmit returnKeyType="done" placeholder={t('evOrgTitlePh', lang)} placeholderTextColor={colors.textSecondary}
                  accessibilityLabel={t('evOrgFTitle', lang)}
                />
                {isMarked('title') && <Text style={s.markTextPlain}>{t('evOrgRequired', lang)}</Text>}
              </View>
            </View>

            {/* Card rows */}
            <View style={[s.card, s.cardRows]}>
              <FormRow rowRef={regRow('start')} icon="calendar-outline" lang={lang} required
                value={fields.start_date ? dateLine(fields.start_date, lang) : ''} placeholder={t('evOrgDateRow', lang)} label={t('evOrgDateRow', lang)}
                mark={startMarked} markText={pastMarked ? t('evOrgMarkPast', lang) : null} onPress={() => openPicker('start')} />
              <FormRow rowRef={regRow('end')} icon="time-outline" lang={lang} mark={endMarked} tag={endMarked ? t('evOrgRequired', lang) : null}
                value={fields.end_date ? dateLine(fields.end_date, lang) : ''} placeholder={t('evOrgDateEnd', lang)} label={t('evOrgDateEnd', lang)}
                onPress={() => openPicker('end')}
                trailing={fields.end_date ? (
                  <IconButton icon="close-circle" iconSize={20} color={colors.textSecondary} onPress={() => change({ end_date: null })} accessibilityLabel={t('evOrgDateEndClear', lang)} />
                ) : null} />
              <FormRow rowRef={regRow('venue')} icon="location-outline" lang={lang} required
                value={venueName} placeholder={t('evOrgVenueAdd', lang)} label={t('evOrgFVenue', lang)}
                mark={isMarked('venue')} markText={isMarked('venue') ? t('evOrgMarkVenue', lang) : null}
                onPress={() => setVenueOpen(true)} />
              <FormRow rowRef={regRow('price')} icon="pricetag-outline" lang={lang} required
                value={priceText ?? ''} placeholder={t('evOrgPriceQ', lang)} label={t('evOrgFPrice', lang)}
                mark={isMarked('price')} markText={priceMark} onPress={() => setSheet('price')} />
              {vis.genre && (
                <FormRow rowRef={regRow('genre')} mark={isMarked('genre')} icon="disc-outline" lang={lang} value={genreText} placeholder={t('evOrgGenreRow', lang)} label={t('evOrgGenreRow', lang)} onPress={() => setSheet('genre')} />
              )}
              {vis.performers && <View ref={regRow('performers')} collapsable={false}><PerformersRow mark={isMarked('performers')} markText={fixReasonFor('performers')} names={performers} lang={lang} onAdd={() => setSheet('performer')} onRemove={removePerformer} /></View>}
              <FormRow rowRef={regRow('organiser')} icon="person-outline" lang={lang} required last
                value={orgName} placeholder={t('evOrgOrgRow', lang)} label={t('evOrgFOrganiser', lang)}
                mark={isMarked('organiser')} onPress={() => { setNameErr(null); setSheet('name') }} />
            </View>

            {/* Hakkında */}
            <View ref={regRow('about')} collapsable={false} style={[s.card, isMarked('about') && s.aboutMarked]}>
              <View style={s.aboutHead}>
                <Text style={s.aboutTitle}>{t('evOrgAbout', lang)}</Text>
                <Text style={s.counter}>{`${Array.from(fields.description ?? '').length} / ${ABOUT_MAX}`}</Text>
              </View>
              {!!fixReasonFor('about') && <Text style={s.markTextPlain} accessibilityRole="alert">{fixReasonFor('about')}</Text>}
              <TextInput style={s.aboutInput} value={fields.description ?? ''} onChangeText={v => change({ description: v })} maxLength={ABOUT_MAX} multiline textAlignVertical="top"
                placeholder={t('evOrgAboutPh', lang)} placeholderTextColor={colors.textSecondary} accessibilityLabel={t('evOrgAbout', lang)} />
            </View>
          </View>
        </ScrollView>

        {/* Sticky bar */}
        {!!sendMsg && <Text style={s.sendErr} accessibilityRole="alert">{sendMsg}</Text>}
        {draftState === 'needs_fix' ? (
          <View style={[s.bar, s.barStacked, { paddingBottom: Math.max(insets.bottom, 12) + 4 }]}>
            <Button title={t('evOrgFixResend', lang)} onPress={onSend} loading={sendBusy} wrap size="lg" fullWidth />
            {hasLimit && <Text style={s.barHint}>{t('evOrgFixFree', lang)}</Text>}
          </View>
        ) : (
          <View style={[s.bar, { paddingBottom: Math.max(insets.bottom, 12) + 4 }]}>
            <View style={s.barLeft}>
              {n > 0 && (
                <>
                  <Text style={s.barCount}>{tCount('evOrgLeft', n, lang)}</Text>
                  <Text style={s.barLabels} numberOfLines={2}>{barLabels}</Text>
                </>
              )}
            </View>
            <Button title={t('evOrgSendReview', lang)} onPress={onSend} loading={sendBusy} wrap size="lg" style={s.barBtn} />
          </View>
        )}
      </KeyboardAvoidingView>

      <IconButton icon="close" variant="frosted" iconSize={22} onPress={requestClose} accessibilityLabel={t('uiClose', lang)} style={[s.round, s.closeBtn, { top: insets.top + 8 }]} />
      <BottomSheet visible={block != null} onClose={() => setBlock(null)} title={t('evOrgSendReview', lang)} lang={lang}>
        <Text style={s.blockBody}>
          {block?.kind === 'brake' ? t('evOrgBrake', lang) : t('evOrgAllowanceZero', lang).replace('{limit}', block?.limit != null ? localDigits(block.limit, lang) : '')}
        </Text>
        <Button title={t('done', lang)} onPress={() => setBlock(null)} fullWidth style={{ marginTop: 16 }} />
      </BottomSheet>
      <ConfirmDialog visible={cancelAsk === true} title={t('evOrgCancelAsk', lang)} message={hasLimit ? t('evOrgCountsStill', lang) : undefined}
        confirmLabel={t('evOrgCancelEvent', lang)} destructive loading={sendBusy} lang={lang}
        onCancel={() => { if (!sendBusy) setCancelAsk(false) }} onConfirm={cancelEvent} />
      <CategorySheet visible={sheet === 'category'} value={cat} lang={lang} onClose={() => setSheet(null)} onPick={pickCategory} />
      <GenreSheet visible={sheet === 'genre'} value={fields.music_genre} genres={genres} failed={genresFail} lang={lang} onClose={() => setSheet(null)} onRetry={loadGenres}
        onDone={g => { if (g !== (fields.music_genre ?? null)) change({ music_genre: g }); setSheet(null) }} />
      <PerformerSheet visible={sheet === 'performer'} names={performers} lang={lang} onClose={() => setSheet(null)} onAdd={addPerformer} />
      <PriceSheet visible={sheet === 'price'} initial={fields} lang={lang} onClose={() => setSheet(null)} onDone={patch => { change(patch); setSheet(null) }} />
      <OrgNameSheet visible={sheet === 'name'} initial={orgName} lang={lang} busy={nameBusy} errKey={nameErr} onClose={() => setSheet(null)} onSave={saveOrgName} />
      <PhotosSheet visible={sheet === 'photos'} items={items} uris={uris} msgKey={photoMsg} lang={lang} onClose={() => setSheet(null)} onAdd={addPhoto}
        onRetry={key => { patchPhoto(key, { path: null }); startUpload(key) }} onRemove={setRemoveAsk} onMakePoster={makePoster}
        onOpenRules={() => { setSheet(null); setRulesOpen(true) }} />
      <ConfirmDialog visible={removeAsk != null} title={t('evOrgPhotoRemoveAsk', lang)} confirmLabel={t('evOrgPhotoRemove', lang)} destructive lang={lang}
        onCancel={() => setRemoveAsk(null)} onConfirm={() => { const k = removeAsk; setRemoveAsk(null); if (k) removePhoto(k) }} />
      <IosDateTimeSheet visible={Platform.OS !== 'android' && sheet === 'pickStart'} title={t('evOrgDateRow', lang)} value={fields.start_date ? new Date(fields.start_date) : defaultStart()}
        minimumDate={new Date()} lang={lang} onClose={() => setSheet(null)} onConfirm={d => { change({ start_date: d.toISOString() }); setSheet(null) }} />
      <IosDateTimeSheet visible={Platform.OS !== 'android' && sheet === 'pickEnd'} title={t('evOrgDateEnd', lang)}
        value={fields.end_date ? new Date(fields.end_date) : fields.start_date ? new Date(fields.start_date) : defaultStart()}
        minimumDate={fields.start_date ? new Date(fields.start_date) : new Date()} lang={lang} onClose={() => setSheet(null)}
        onConfirm={d => { change({ end_date: d.toISOString() }); setSheet(null) }} />
      {!!cropFor && (
        <PosterCropScreen lang={lang} uri={cropFor.uri} width={cropFor.width} height={cropFor.height} initialCrop={fields.poster_crop}
          category={cat ? t(CAT_LABEL[cat], lang) : ''} title={fields.title ?? ''} venue={venueName} dateText={fields.start_date ? dateLine(fields.start_date, lang) : ''}
          onBack={() => setCropFor(null)} onUse={c => { change({ poster_crop: c }); setCropFor(null) }} onOpenRules={() => setRulesOpen(true)} />
      )}
      {layer === 'sent' && (
        <OrganiserSentView lang={lang} title={fields.title} startIso={fields.start_date} venue={venueName} kind={draft?.kind ?? 'new'} busy={sendBusy} errText={sendMsg}
          onEdit={editAgain} onCancel={() => setCancelAsk(true)} onBack={requestClose}
          onAddAnother={onAddAnother ? () => { onChanged?.(); onAddAnother() } : null} />
      )}
      {layer === 'fix' && (
        <OrganiserFixView lang={lang} raw={{ ...(draft ?? {}), ...fields, photos: photos.filter(p => p.path).map(p => p.path) }} items={fixItemsNow} changed={fixChanged} hasLimit={hasLimit}
          canCancel={draft?.kind === 'edit' && !!draft?.event_id} busy={sendBusy} errText={sendMsg} otherFixed={otherFixed}
          onJump={jumpToFix} onToggleOther={toggleOtherFixed} onResend={submitNow} onCancel={() => setCancelAsk(true)} onBack={requestClose} />
      )}
      {rulesOpen === true && <PosterRulesPage lang={lang} onBack={() => setRulesOpen(false)} />}
      {venueOpen === true && (
        <VenuePage lang={lang} userLocation={userLocation} currentName={venueName} onApply={applyVenue} onBack={() => setVenueOpen(false)}
          current={{ place_id: fields.place_id, venue_name: fields.venue_name, latitude: fields.latitude, longitude: fields.longitude, venue_hint: fields.venue_hint }} />
      )}
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  fill:        { flex: 1 },

  poster:      { height: 300, backgroundColor: colors.soft, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  posterEmpty: { alignItems: 'center', gap: 8, paddingTop: 24 },
  posterEmptyText: { ...type.rowTitle, color: colors.textSecondary },
  posterTop:   { position: 'absolute', left: 12, right: 12, flexDirection: 'row', justifyContent: 'flex-end' },
  closeBtn:    { position: 'absolute', left: 12 },
  round:       { width: 44, height: 44, borderRadius: 22 },
  photosBtn:   { position: 'absolute', right: 12, top: 300 - TAP - 12, flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: TAP, maxWidth: '80%', paddingHorizontal: 14,
                 borderRadius: radii.pill, backgroundColor: 'rgba(255,255,255,0.94)' },
  photosBtnText: { ...ellipsizeSlack, ...type.small, fontFamily: font.semibold, color: colors.primaryDark, flexShrink: 1 },

  sheetBody:   { paddingHorizontal: 16, paddingTop: 16, gap: 12 },
  box:         { backgroundColor: colors.dangerLight, borderRadius: radii.md, padding: 12 },
  boxText:     { ...type.small, fontFamily: font.semibold, color: colors.dangerInkOnPage },

  titleCard:   { backgroundColor: colors.card, borderRadius: radii.card, padding: 14, ...elevation.card },
  chipLine:    { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: TAP },
  catChip:     { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, paddingHorizontal: 12, borderRadius: 18, backgroundColor: colors.primaryLight, maxWidth: '100%' },
  catChipMarked: { backgroundColor: colors.dangerLight },
  catChipText: { ...ellipsizeSlack, ...type.small, fontFamily: font.semibold, color: colors.primaryDark, flexShrink: 1 },
  catChipEmpty: { fontFamily: font.medium },
  catChipTextMarked: { color: colors.dangerInkOnPage },
  savedText:   { ...ellipsizeSlack, ...type.meta, color: colors.primaryDark, fontFamily: font.semibold },
  saveErrRow:  { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 },
  saveError:   { flex: 1, minWidth: 0, ...type.small, color: colors.dangerInkOnPage },
  titleInput:  { ...type.sectionHeading, color: colors.textPrimary, paddingHorizontal: 0, paddingTop: 10, paddingBottom: 6, minHeight: 48 },
  titleInputMarked: { borderBottomWidth: 1.5, borderBottomColor: colors.dangerInkOnPage },
  markTextPlain: { ...type.small, color: colors.dangerInkOnPage, marginTop: 4 },

  card:        { backgroundColor: colors.card, borderRadius: radii.card, paddingHorizontal: 14, ...elevation.card },
  cardRows:    { paddingVertical: 4 },
  row:         { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 10 },
  rowDivider:  { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  aboutMarked: { backgroundColor: colors.dangerLight },
  rowMarked:   { backgroundColor: colors.dangerLight, marginHorizontal: -8, paddingHorizontal: 8, borderRadius: radii.md },
  rowDisabled: { opacity: 0.55 },
  well:        { width: 40, height: 40, borderRadius: radii.md, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  wellDashed:  { backgroundColor: 'transparent', borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.fieldBorder },
  wellMarked:  { backgroundColor: 'transparent', borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.dangerInkOnPage },
  rowBody:     { flex: 1, minWidth: 0, gap: 2 },
  rowValue:    { ...type.rowTitle, color: colors.textPrimary },
  rowPlaceholder: { color: colors.textSecondary, fontFamily: font.medium },
  rowLabel:    { ...type.meta, color: colors.textSecondary },
  perfRow:     { alignItems: 'flex-start' },
  perfChips:   { flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, rowGap: 10, marginTop: 6 },
  perfChip:    { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, maxWidth: '100%', paddingLeft: 12, paddingRight: 0, borderRadius: 18, backgroundColor: colors.primaryLight },
  perfAdd:     { paddingRight: 12 },
  perfChipText: { ...ellipsizeSlack, ...type.small, fontFamily: font.semibold, color: colors.primaryDark, flexShrink: 1 },
  perfX:       { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  markText:    { ...type.small, color: colors.dangerInkOnPage, marginTop: 2 },
  requiredTag: { ...type.meta, color: colors.textSecondary },
  requiredTagMarked: { color: colors.dangerInkOnPage, fontFamily: font.semibold },

  aboutHead:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 14 },
  aboutTitle:  { ...type.rowTitle, color: colors.textPrimary },
  counter:     { ...type.meta, color: colors.textSecondary },
  aboutInput:  { ...type.body, color: colors.textPrimary, minHeight: 110, paddingTop: 8, paddingBottom: 14, paddingHorizontal: 0 },

  bar:         { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, paddingHorizontal: 16, paddingTop: 12,
                 borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  barStacked:  { flexDirection: 'column', alignItems: 'stretch', gap: 0 },
  barHint:     { ...type.small, color: colors.textSecondary, textAlign: 'center', marginTop: 6 },
  barLeft:     { flex: 1, minWidth: 0 },
  barCount:    { ...type.small, fontFamily: font.bold, color: colors.textPrimary },
  barLabels:   { ...type.meta, color: colors.textSecondary, marginTop: 1 },
  barBtn:      { flexShrink: 0, maxWidth: '58%' },

  rulesInSheet: { marginBottom: 10 },
  sheetHint:   { ...type.small, color: colors.textSecondary, marginBottom: 10 },
  sheetError:  { ...type.small, color: colors.dangerInkOnPage, marginTop: 8 },
  perfInputRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  perfInput:   { flex: 1 },
  perfDone:    { minHeight: 48, paddingHorizontal: 18 },
  blockBody:   { ...type.body, color: colors.textPrimary, marginTop: 4 },
  sendErr:     { flexShrink: 0, ...type.small, fontFamily: font.semibold, color: colors.dangerInkOnPage, backgroundColor: colors.card, paddingHorizontal: 16, paddingTop: 8 },
  input:       { minHeight: 48, borderWidth: 1, borderColor: colors.fieldBorder, borderRadius: radii.md, paddingHorizontal: 14, ...type.body, color: colors.textPrimary, backgroundColor: 'transparent' },
  fieldLabel:  { ...type.small, fontFamily: font.semibold, color: colors.textPrimary, marginBottom: 6 },

  catRow:      { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: TAP + 8 },
  catText:     { flex: 1, ...type.rowTitle, color: colors.textPrimary },
  catTextOn:   { color: colors.primaryDark },

  choice:      { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radii.card, borderWidth: 1.5, borderColor: colors.border, backgroundColor: 'transparent', marginBottom: 10 },
  choiceOn:    { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  radio:       { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.fieldBorder, alignItems: 'center', justifyContent: 'center', backgroundColor: 'transparent' },
  radioOn:     { borderColor: colors.primary },
  radioDot:    { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary },
  choiceTitle: { ...type.rowTitle, color: colors.textPrimary },
  choiceBody:  { ...type.small, color: colors.textSecondary, marginTop: 2 },
  paidBox:     { marginTop: 2, marginBottom: 4 },
  amountRow:   { flexDirection: 'row', alignItems: 'center', gap: 10 },
  currencies:  { flexDirection: 'row', gap: 6 },
  curChip:     { minWidth: 44, minHeight: 44, borderRadius: radii.md, borderWidth: 1, borderColor: colors.fieldBorder, alignItems: 'center', justifyContent: 'center', backgroundColor: 'transparent' },
  curChipOn:   { backgroundColor: colors.primaryLight, borderColor: colors.primary },
  curText:     { ...type.rowTitle, color: colors.textSecondary },
  curTextOn:   { color: colors.primaryDark },

  photoRow:    { flexDirection: 'row', gap: 12, paddingVertical: 8 },
  photoThumb:  { width: 64, height: 80, borderRadius: radii.md, overflow: 'hidden', backgroundColor: colors.soft, alignItems: 'center', justifyContent: 'center' },
  photoBody:   { flex: 1, minWidth: 0, justifyContent: 'center', gap: 4 },
  posterBadge: { alignSelf: 'flex-start', paddingHorizontal: 10, minHeight: 24, borderRadius: 12, backgroundColor: colors.primaryLight, justifyContent: 'center' },
  posterBadgeText: { ...type.meta, fontFamily: font.semibold, color: colors.primaryDark },
  progressTrack: { height: 6, borderRadius: 3, backgroundColor: colors.soft, overflow: 'hidden' },
  progressFill: { height: 6, backgroundColor: colors.primary },
  photoMeta:   { ...type.meta, color: colors.textSecondary },
  photoError:  { ...type.small, color: colors.dangerInkOnPage },
  photoActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  photoAct:    { minHeight: TAP, paddingRight: 14, justifyContent: 'center' },
  photoActText: { ...type.small, fontFamily: font.semibold, color: colors.primaryDark },
})
