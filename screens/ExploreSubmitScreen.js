import { useState, useEffect } from 'react'
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet, ScrollView,
  ActivityIndicator, Image, Switch,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import KeyboardAwareForm from '../components/KeyboardAwareForm'
import { Ionicons } from '@expo/vector-icons'
import * as ImagePicker from 'expo-image-picker'
import { supabase } from '../lib/supabase'
import { colors, shadow, radius } from '../constants/theme'
import { t } from '../constants/i18n'
import FilterDropdown from '../components/FilterDropdown'
import { REGIONS, REGION_LABEL_KEY } from '../constants/regions'
import { SUBMITTABLE_CATEGORIES, CATEGORY_LABEL_KEY } from '../constants/exploreCategories'
import MapPinPicker from '../components/MapPinPicker'
import { ScreenHeader, PageCanvas } from '../components/ui'
import SplashStatusBar from '../components/SplashStatusBar'
import { resolveRegion } from '../utils/resolveRegion'
import { signedSubmissionUrls } from '../utils/submissionPhotos'

function decode(base64) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const lookup = new Uint8Array(256)
  for (let i = 0; i < chars.length; i++) lookup[chars.charCodeAt(i)] = i
  lookup['='.charCodeAt(0)] = 0
  const len = base64.length
  let bufLen = (len * 3) >> 2
  if (base64[len - 1] === '=') bufLen--
  if (base64[len - 2] === '=') bufLen--
  const buf = new ArrayBuffer(bufLen)
  const out = new Uint8Array(buf)
  let p = 0
  for (let i = 0; i < len; i += 4) {
    const a = lookup[base64.charCodeAt(i)],   b = lookup[base64.charCodeAt(i + 1)]
    const c = lookup[base64.charCodeAt(i + 2)], d = lookup[base64.charCodeAt(i + 3)]
    out[p++] = (a << 2) | (b >> 4)
    if (p < bufLen) out[p++] = ((b & 15) << 4) | (c >> 2)
    if (p < bufLen) out[p++] = ((c & 3) << 6) | d
  }
  return buf
}

function regionLabel(r, lang) {
  return REGION_LABEL_KEY[r] ? t(REGION_LABEL_KEY[r], lang) : r
}
function categoryLabel(c, lang) {
  const key = CATEGORY_LABEL_KEY[c]
  return key ? t(key, lang) : c
}

// Map known server-error prefixes to i18n — raw Postgres text must never reach the form.
function mapSubmitError(err, lang) {
  const m = err?.message || ''
  if (m.includes('resubmit_place: limit reached')) return t('exploreResubmitLimit', lang)
  if (m.includes('request_place_photo_change: a photo change is already waiting for review')) return t('explorePhotosPending', lang)
  if (m.includes('request_place_photo_change: at least one photo')) return t('explorePhotosNeedOne', lang)
  if (m.includes('request_place_photo_change: nothing changes')) return t('explorePhotosUnchanged', lang)
  if (m.includes('BLOCKED_TERM') || m.includes('BLOCKED_PAYMENT')) return t('exploreBlockedContent', lang)
  return t('exploreSubmitFailed', lang)
}

function SectionLabel({ text }) {
  return <Text style={s.sectionLabel}>{text}</Text>
}

// ─── Success state ────────────────────────────────────────────────────────────

function SuccessState({ lang, onBack, note, photosOnly }) {
  return (
    <View style={s.stateWrap}>
      <Text style={s.stateEmoji}>✅</Text>
      <Text style={s.stateTitle}>{t(photosOnly ? 'explorePhotosDone' : 'blSubmitSuccess', lang)}</Text>
      <Text style={s.stateSub}>{t(photosOnly ? 'explorePhotosDoneSub' : 'blSubmitSuccessSub', lang)}</Text>
      {!!note && <Text style={s.stateSub}>{note}</Text>}
      <TouchableOpacity style={s.doneBtn} onPress={onBack} activeOpacity={0.85}>
        <Text style={s.doneBtnText}>{t('back', lang)}</Text>
      </TouchableOpacity>
    </View>
  )
}

// ─── Main screen ──────────────────────────────────────────────────────────────

// initialFix: { latitude, longitude } from check-in's "Not here? Add this place" — the pin and
// the region start where the phone is (both still editable).
// photosOnly: a LIVE place's owner changes only the photos; the change goes to admin review
// (request_place_photo_change) and the place keeps its current photos until then.
export default function ExploreSubmitScreen({ session, lang, place: editPlace, initialFix = null, photosOnly = false, onBack, onSubmitted }) {
  const isEdit = !!editPlace   // edit mode = resubmit a rejected place (calls resubmit_place)
  const [category, setCategory] = useState(editPlace?.category || 'beach')
  const [name,     setName]     = useState(editPlace?.name || '')
  const [region,   setRegion]   = useState(editPlace?.region || (initialFix ? resolveRegion(initialFix.latitude, initialFix.longitude) : null))
  const [desc,     setDesc]     = useState(() => {
    const d = editPlace?.description_i18n
    return d ? (d[lang] ?? Object.values(d)[0] ?? '') : ''
  })
  const [lat,      setLat]      = useState(editPlace?.latitude ?? initialFix?.latitude ?? null)
  const [lng,      setLng]      = useState(editPlace?.longitude ?? initialFix?.longitude ?? null)
  const [photos,   setPhotos]   = useState([])                              // NEW photos { uri, base64 }
  const [existingPhotos, setExistingPhotos] = useState(editPlace?.photos || [])  // kept existing URLs (edit)

  // Beach-only fields
  const [blueFlag, setBlueFlag] = useState(editPlace?.blue_flag || false)
  const [access,   setAccess]   = useState(editPlace?.access_type || 'public')

  const [showMap, setShowMap]   = useState(false)
  const [saving,  setSaving]    = useState(false)
  const [error,   setError]     = useState(null)
  const [done,    setDone]      = useState(false)

  const isBeach    = category === 'beach'
  const photoCount = existingPhotos.length + photos.length
  const [signed, setSigned] = useState({})   // original url -> signed url (display only; the stored URL stays the original)
  useEffect(() => {
    let active = true
    signedSubmissionUrls(editPlace?.photos).then(m => { if (active) setSigned(m) })
    return () => { active = false }
  }, [editPlace])

  async function addPhoto() {
    if (photoCount >= 5) return
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: true, aspect: [4, 3], quality: 0.8, base64: true,
    })
    if (result.canceled) return
    const asset = result.assets[0]
    setPhotos(prev => [...prev, { uri: asset.uri, base64: asset.base64 }])
  }

  function removePhoto(i) {
    setPhotos(prev => prev.filter((_, j) => j !== i))
  }

  function removeExisting(i) {
    setExistingPhotos(prev => prev.filter((_, j) => j !== i))
  }

  async function handleSubmit() {
    setError(null)
    if (photosOnly) {
      if (photoCount === 0) { setError(t('explorePhotosNeedOne', lang)); return }
      await handlePhotoChange(); return
    }
    if (!name.trim())        { setError(t('blSubmitErrName',     lang)); return }
    if (!region)             { setError(t('blSubmitErrDistrict', lang)); return }
    if (lat == null || lng == null) { setError(t('blSubmitErrLocation', lang)); return }

    setSaving(true)
    try {
      // PHOTO-FIRST (atomic): upload photos BEFORE inserting the row, so a failed upload
      // aborts before any `places` row exists — no half-saved, photo-less place, and no
      // rowId-in-path dependency. Path = {uid}/{timestamp}/i.ext: uid so the uid-owner
      // place-photos DELETE policy lets the submitter clean up their own uploads; a
      // timestamp (NOT crypto.randomUUID — unreliable on Hermes) for a client-unique
      // folder, matching the events / estate-doc path convention.
      //
      // ORPHAN TRADE-OFF (accepted, vs orphan ROWS): a failure AFTER upload but BEFORE
      // the insert commits leaves files under {uid}/{ts}/ with no row pointing at them.
      // Two sources: (1) a later photo's upload throwing; (2) once Slice 3's content
      // filter lands, the INSERT being rejected (BLOCKED_TERM) after photos are up.
      // A backlog orphan-sweep reclaims them (see backlog.md).
      // Bucket: private place-submissions (admin approval moves each object to place-photos at the same
      // path); the row keeps the deterministic place-photos public URL.
      const uid   = session.user.id
      const stamp = Date.now()
      const newUrls = []
      for (let i = 0; i < photos.length; i++) {
        const ph  = photos[i]
        const ext = (ph.uri.split('.').pop() || 'jpg').toLowerCase().split('?')[0]
        const path = `${uid}/${stamp}/${i}.${ext}`
        const ct   = ext === 'jpeg' || ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
        const { error: upErr } = await supabase.storage
          .from('place-submissions')
          .upload(path, decode(ph.base64), { contentType: ct })
        if (upErr) throw upErr
        const { data: { publicUrl } } = supabase.storage
          .from('place-photos').getPublicUrl(path)   // 404s until approval moves the object
        newUrls.push(publicUrl)
      }
      const finalPhotos = [...existingPhotos, ...newUrls]   // kept existing URLs + freshly uploaded

      // name = plain proper noun. name_i18n stays NULL on user submit (translations are a
      // curation step). description is locale-specific → description_i18n.
      if (isEdit) {
        // Resubmit a REJECTED place → pending. resubmit_place re-runs the content filter and
        // flips status via its own scoped GUC; beach fields coerce off-beach server-side.
        const { error: rsErr } = await supabase.rpc('resubmit_place', {
          p_place_id:         editPlace.id,
          p_category:         category,
          p_name:             name.trim(),
          p_description_i18n: desc.trim() ? { [lang]: desc.trim() } : null,
          p_region:           region,
          p_latitude:         lat,
          p_longitude:        lng,
          p_photos:           finalPhotos,
          p_blue_flag:        isBeach ? blueFlag : null,
          p_access_type:      isBeach ? access   : null,
        })
        if (rsErr) throw rsErr
      } else {
        const { error: insErr } = await supabase.from('places').insert({
          submitted_by:    uid,
          category,
          name:            name.trim(),
          description_i18n: desc.trim() ? { [lang]: desc.trim() } : null,
          region,
          latitude:        lat,
          longitude:       lng,
          status:          'pending',
          photos:          finalPhotos,
          cover_image_url: finalPhotos[0] || null,
          ...(isBeach ? { blue_flag: blueFlag, access_type: access } : {}),
        })
        if (insErr) throw insErr
      }

      setDone(true)
      onSubmitted?.()
    } catch (err) {
      setError(mapSubmitError(err, lang))   // known prefixes → i18n; never raw Postgres text
    } finally {
      setSaving(false)
    }
  }

  // Photos-only: upload new ones to the private place-submissions bucket (same path rule as a
  // submission), then ask the server for a review. The server rebuilds the URLs from the paths.
  async function handlePhotoChange() {
    const unchanged = photos.length === 0 && existingPhotos.length === (editPlace?.photos?.length || 0)
    if (unchanged) { setError(t('explorePhotosUnchanged', lang)); return }
    setSaving(true)
    try {
      const uid   = session.user.id
      const stamp = Date.now()
      const newPaths = []
      for (let i = 0; i < photos.length; i++) {
        const ph  = photos[i]
        const ext = (ph.uri.split('.').pop() || 'jpg').toLowerCase().split('?')[0]
        const path = `${uid}/${stamp}/${i}.${ext}`
        const ct   = ext === 'jpeg' || ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
        const { error: upErr } = await supabase.storage
          .from('place-submissions')
          .upload(path, decode(ph.base64), { contentType: ct })
        if (upErr) throw upErr
        newPaths.push(path)
      }
      const { error: rpcErr } = await supabase.rpc('request_place_photo_change', {
        p_place_id:   editPlace.id,
        p_keep:       existingPhotos,
        p_new_paths:  newPaths,
      })
      if (rpcErr) throw rpcErr
      setDone(true)
      onSubmitted?.()
    } catch (err) {
      setError(mapSubmitError(err, lang))
    } finally {
      setSaving(false)
    }
  }

  if (done) {
    return (
      <PageCanvas>
      <SafeAreaView style={[s.safe, s.safeCenter]} edges={['top', 'bottom']}>
        <SplashStatusBar style="dark" />
        <SuccessState lang={lang} onBack={onBack} photosOnly={photosOnly} note={initialFix ? t('checkinAddedNote', lang) : null} />
      </SafeAreaView>
      </PageCanvas>
    )
  }

  return (
    <PageCanvas>
    <SafeAreaView style={s.safe} edges={['top']}>
      <KeyboardAwareForm>

        <ScreenHeader title={t(photosOnly ? 'explorePhotosChange' : isEdit ? 'exploreEditTitle' : 'blSubmitTitle', lang)} onBack={onBack} lang={lang} />

        <ScrollView
          contentContainerStyle={s.scroll}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {!photosOnly && (<>
          {/* Category */}
          <SectionLabel text={t('blSubmitType', lang)} />
          <FilterDropdown variant="field" allowAll={false} lang={lang}
            label={t('blSubmitType', lang)}
            options={SUBMITTABLE_CATEGORIES.map(c => ({ value: c, label: categoryLabel(c, lang) }))}
            value={category} onChange={setCategory} />

          {/* Name */}
          <SectionLabel text={t('blSubmitName', lang)} />
          <TextInput
            style={s.input}
            value={name}
            onChangeText={setName}
            placeholder={t('blSubmitNamePlaceholder', lang)}
            placeholderTextColor={colors.textSecondary}
          />

          {/* Region */}
          <SectionLabel text={t('blSubmitDistrict', lang)} />
          <FilterDropdown variant="field" allowAll={false} lang={lang}
            label={t('blSubmitDistrict', lang)}
            options={REGIONS.map(r => ({ value: r, label: regionLabel(r, lang) }))}
            value={region} onChange={setRegion} />

          {/* Description */}
          <SectionLabel text={t('blSubmitDesc', lang)} />
          <TextInput
            style={[s.input, s.textArea]}
            value={desc}
            onChangeText={setDesc}
            placeholder={t('blSubmitDescPlaceholder', lang)}
            placeholderTextColor={colors.textSecondary}
            multiline
            numberOfLines={4}
            textAlignVertical="top"
          />

          {/* Location */}
          <SectionLabel text={t('blSubmitLocation', lang)} />
          <TouchableOpacity
            style={[s.pinBtn, lat != null && s.pinBtnDone]}
            onPress={() => setShowMap(true)}
            activeOpacity={0.85}
          >
            <Ionicons name="map-outline" size={18} color={lat != null ? colors.success : colors.primary} />
            <View style={{ flex: 1 }}>
              <Text style={[s.pinBtnText, lat != null && s.pinBtnTextDone]}>
                {lat != null ? t('blSubmitPinned', lang) : t('blSubmitPinBtn', lang)}
              </Text>
              {lat != null && (
                <Text style={s.coordText}>{lat.toFixed(5)}, {lng.toFixed(5)}</Text>
              )}
            </View>
            <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
          </TouchableOpacity>

          </>)}

          {/* Photos */}
          <SectionLabel text={t('blSubmitPhotos', lang)} />
          {photosOnly && <Text style={s.photosNote}>{t('explorePhotosDoneSub', lang)}</Text>}
          <View style={s.photosRow}>
            {existingPhotos.map((url, i) => (
              <View key={`ex-${i}`} style={s.thumbWrap}>
                <Image source={{ uri: signed[url] || url }} style={s.thumb} resizeMode="cover" />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('uiRemove', lang)} style={s.thumbRemove} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }} onPress={() => removeExisting(i)}>
                  <Ionicons name="close-circle" size={22} color="#fff" />
                </TouchableOpacity>
              </View>
            ))}
            {photos.map((ph, i) => (
              <View key={`new-${i}`} style={s.thumbWrap}>
                <Image source={{ uri: ph.uri }} style={s.thumb} resizeMode="cover" />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('uiRemove', lang)} style={s.thumbRemove} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }} onPress={() => removePhoto(i)}>
                  <Ionicons name="close-circle" size={22} color="#fff" />
                </TouchableOpacity>
              </View>
            ))}
            {photoCount < 5 && (
              <TouchableOpacity style={s.addPhotoBtn} onPress={addPhoto} activeOpacity={0.8}>
                <Ionicons name="add" size={28} color={colors.primary} />
                <Text style={s.addPhotoText}>{t('blSubmitAddPhoto', lang)}</Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Beach-only fields */}
          {isBeach && !photosOnly && (
            <>
              <View style={s.switchRow}>
                <Text style={s.switchLabel}>{t('blSubmitBlueFlag', lang)}</Text>
                <Switch
                  value={blueFlag}
                  onValueChange={setBlueFlag}
                  trackColor={{ false: colors.border, true: colors.primaryLight }}
                  thumbColor={blueFlag ? colors.primary : '#ccc'}
                />
              </View>

              <SectionLabel text={t('blSubmitAccess', lang)} />
              <View style={s.chipRow}>
                {['public', 'private'].map(a => (
                  <TouchableOpacity
                    key={a}
                    style={[s.chip, access === a && s.chipActive]}
                    onPress={() => setAccess(a)}
                    activeOpacity={0.8}
                  >
                    <Text style={[s.chipText, access === a && s.chipTextActive]}>
                      {t(a === 'public' ? 'blAccessPublic' : 'blAccessPrivate', lang)}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </>
          )}

          {error && <Text style={s.error}>{error}</Text>}

          <TouchableOpacity
            style={[s.submitBtn, saving && { opacity: 0.6 }]}
            onPress={handleSubmit}
            disabled={saving}
            activeOpacity={0.85}
          >
            {saving
              ? <ActivityIndicator color="#fff" />
              : <Text style={s.submitBtnText}>{t(photosOnly ? 'explorePhotosSendBtn' : isEdit ? 'exploreResubmitBtn' : 'blSubmitBtn', lang)}</Text>
            }
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAwareForm>

      <MapPinPicker
        visible={showMap}
        lang={lang}
        initialLat={lat}
        initialLng={lng}
        onConfirm={(latitude, longitude) => {   // MapPinPicker passes positional (lat, lng), not an object
          setLat(latitude)
          setLng(longitude)
          setShowMap(false)
        }}
        onCancel={() => setShowMap(false)}
      />
    </SafeAreaView>
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  safe:       { flex: 1 },
  safeCenter: { justifyContent: 'center' },

  scroll:       { padding: 20, gap: 0, paddingBottom: 48 },
  sectionLabel: { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.textSecondaryOnPage, letterSpacing: 0.2, marginBottom: 8, marginTop: 20 },

  // Chips
  chipRow:    { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  chip:       { paddingHorizontal: 16, paddingVertical: 9, borderRadius: 20,
                backgroundColor: colors.cardBg, borderWidth: 1.5, borderColor: colors.border },
  chipActive: { backgroundColor: colors.primaryLight, borderColor: colors.primary },
  chipText:       { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  chipTextActive: { fontFamily: 'Inter_700Bold', color: colors.primary },

  // Inputs
  input:    { backgroundColor: colors.cardBg, borderWidth: 1.5, borderColor: colors.border,
              borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 12,
              fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  textArea: { height: 100, paddingTop: 12 },

  // Location pin button
  pinBtn:      { flexDirection: 'row', alignItems: 'center', gap: 10,
                 backgroundColor: colors.cardBg, borderWidth: 1.5, borderColor: colors.primary,
                 borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 12 },
  pinBtnDone:  { borderColor: colors.success, backgroundColor: colors.successLight },
  pinBtnText:     { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.primary },
  pinBtnTextDone: { color: colors.success },
  coordText:      { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 2 },

  // Photos
  photosRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  thumbWrap: { position: 'relative' },
  thumb:     { width: 80, height: 80, borderRadius: radius.sm, backgroundColor: colors.soft },
  photosNote: { fontSize: 13, color: colors.textSecondary, lineHeight: 18, marginBottom: 10 },
  thumbRemove: { position: 'absolute', top: -8, right: -8 },
  addPhotoBtn: { width: 80, height: 80, borderRadius: radius.sm,
                 backgroundColor: colors.cardBg, borderWidth: 1.5, borderColor: colors.border,
                 borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center', gap: 2 },
  addPhotoText: { fontSize: 10, fontFamily: 'Inter_400Regular', color: colors.primary, textAlign: 'center' },

  // Blue Flag switch
  switchRow:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                backgroundColor: colors.cardBg, borderWidth: 1.5, borderColor: colors.border,
                borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 12, marginTop: 8 },
  switchLabel:{ fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textPrimary },

  // Error
  error: { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.dangerInkOnPage,
           marginTop: 16, textAlign: 'center' },

  // Submit button
  submitBtn:     { marginTop: 28, backgroundColor: colors.primary, borderRadius: radius.md,
                   paddingVertical: 16, alignItems: 'center', justifyContent: 'center' },
  submitBtnText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: '#fff' },

  // Success state
  stateWrap:  { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
  stateEmoji: { fontSize: 56 },
  stateTitle: { fontSize: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary, textAlign: 'center' },
  stateSub:   { fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage,
                textAlign: 'center', lineHeight: 22 },
  doneBtn:    { marginTop: 12, backgroundColor: colors.primary, borderRadius: radius.md,
                paddingHorizontal: 40, paddingVertical: 14 },
  doneBtnText:{ fontSize: 15, fontFamily: 'Inter_700Bold', color: '#fff' },
})
