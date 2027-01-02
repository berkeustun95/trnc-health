import SplashStatusBar from '../components/SplashStatusBar'
import { REDESIGN, CHECKINS, EVENTS_SOCIAL } from '../constants/redesign'
import { useState, useEffect, useRef, useCallback } from 'react'
import { useScrollMemory } from '../utils/scrollMemory'
import {
  View, Text, Image, TextInput, TouchableOpacity, StyleSheet,
  ScrollView, FlatList, ActivityIndicator, findNodeHandle,
  Modal, Switch, Alert,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import KeyboardAwareForm from '../components/KeyboardAwareForm'
import { Feather, Ionicons } from '@expo/vector-icons'
import * as ImagePicker from 'expo-image-picker'
import { supabase, isGuest } from '../lib/supabase'
import { clearLocalEventDrafts } from '../utils/eventDraft'
import { signOutThisDevice, signOutEverywhere } from '../utils/signOut'
import { revokeGoogle, hasGoogleIdentity, revokeApple, revokeAppleWithPrompt, hasAppleIdentity } from '../utils/socialAuth'
import { colors, shadow, radius, elevation, type, scale, font, TAP, press } from '../constants/theme'
import { headingFace } from '../utils/headingFace'
import { Button, ConfirmDialog, useTabBarFootprint, PageCanvas } from '../components/ui'
import { FADE_H } from '../components/ui/FloatingTabBar'
import { t, tCount, localDigits, dateLocale } from '../constants/i18n'
import { getNatLabel, NATIONALITIES, NATIONALITY_CODES } from '../constants/nationalityTranslations'
import { COUNTRY_CODES, countryCodeOptions } from '../constants/countryCodes'
import { monthNames } from '../constants/months'
import { REGIONS, REGION_LABEL_KEY } from '../constants/regions'
import SearchModal from '../components/SearchModal'
import { pad, ageOn, daysInMonth } from '../utils/profileFields'
import { useDisplayNameCheck, displayNameSaveError, NameFeedback } from '../components/DisplayNameCheck'
import {
  MIN_SIGNUP_AGE, MAX_SIGNUP_AGE, RESIDENT_STATUSES, STUDENT_LEVELS,
  RESIDENT_STATUS_LABEL_KEY, STUDENT_LEVEL_LABEL_KEY,
  DISPLAY_NAME_MAX, STUDY_YEAR_MIN, STUDY_END_YEAR_IN_FUTURE, TRNC_NATIONALITY_CODE,
} from '../constants/profileGate'
// affiliationPatch is deliberately NOT imported any more. It writes the five profiles
// columns 20261027 drops, and this screen is the last thing that was still calling it.
import {
  EDUCATION_SELECT, LEVELS, splitEnrolments, findSameEnrolment, enrolmentError,
  enrolmentRow, isInstitutionCouplingBlock, profilesAffiliationClear,
} from '../utils/education'
import { subjectOptions, studyYearOptions, studyYearCeiling } from '../utils/studyFields'
import {
  useCountryInstitutions, countryOptions, countryLabel, institutionLabel, OTHER_INSTITUTION_ID,
} from '../utils/institutions'
import LegalScreen from './LegalScreen'
import { TERMS_CHECKBOX_LIVE, MODULE_FLAGS, ROUTE_MEDALS_LIVE } from '../constants/flags'
import { OwnRouteBadges } from '../components/RouteBadges'
import MyCheckins from '../components/checkins/MyCheckins'
import DrawProfileRow from '../components/checkins/DrawProfileRow'
import MyPlans from '../components/MyPlans'
import ProfileSection, { DropRow, DropEnd, animateSection, useSectionOpen } from '../components/ProfileSection'
import EventsOrganiserRow from '../components/events/EventsOrganiserRow'
import MuseumPassport from '../components/MuseumPassport'
import { PRESET_AVATARS } from '../constants/avatars'
import Avatar, { prefetchAvatars, invalidateAvatar } from '../components/Avatar'
import BackButton from '../components/BackButton'
import { clearBook } from '../utils/eateryAddress'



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
    const a = lookup[base64.charCodeAt(i)]
    const b = lookup[base64.charCodeAt(i + 1)]
    const c = lookup[base64.charCodeAt(i + 2)]
    const d = lookup[base64.charCodeAt(i + 3)]
    out[p++] = (a << 2) | (b >> 4)
    if (p < bufLen) out[p++] = ((b & 15) << 4) | (c >> 2)
    if (p < bufLen) out[p++] = ((c & 3) << 6) | d
  }
  return buf
}



// ─── Slice 3a: the wizard's ten fields become reviewable and editable ───────
//
// Before this, the completion gate collected first name, last name, display name, date
// of birth, nationality, phone, region, resident status, student level and institution —
// and this screen showed NONE of it. A mandatory form you cannot afterwards read back is
// not a profile, it is an interrogation.
//
// ⚠ full_name IS NO LONGER WRITTEN HERE, AND MUST NOT BE. Since 20261001 the
//   check_profile_name_content() trigger DERIVES it from first_name + last_name on any
//   update that moves either. That migration's own comment names this screen as the one
//   remaining direct writer and this slice as the moment it stops — two writers on one
//   column with disagreeing semantics was the drift Slice 1 deferred to here. Grepped at
//   build time: this was the only client write to profiles.full_name in the app (every
//   AdminScreen hit is a read; EstateAgentOnboardingScreen writes estate_agents.full_name,
//   a different table), so the column now has exactly one writer — the trigger.
//
// Every field below is bounded by a CHECK constraint in 20261001, and
// `npm run profile:check` fails if the vocabularies here and in the database disagree.
// The requiredness rule mirrors profiles_completion_requires_fields_check exactly: it
// bites only on a row whose profile_completed_at is set, which is why it is derived from
// that column rather than from the role or from this screen's own opinion.
const TYPE_ICONS = { pharmacy: '💊', clinic: '🩺', hospital: '🏥', dentist: '🦷' }
// ─── One enrolment ──────────────────────────────────────────────────────────
//
// Defined at module scope, not inside ProfileScreen: a component declared in its parent is
// a NEW type on every render, so React unmounts and remounts the whole subtree — the
// remount bug this repo's conventions call out by name.
//
// Renders the same for a current and a past enrolment; the only difference is the years
// line, and "still studying" is what study_end_year IS NULL means to a reader.
function EnrolmentRow({ row, lang, subjects, onEdit, onRemove, disabled }) {
  // From the row's own embed (EDUCATION_SELECT), not the picker's list: the picker holds one
  // country at a time, and a past university may be in another.
  const instLabel = institutionLabel(row.institutions) || '—'
  const subject = subjectOptions(subjects, lang).find(o => o.value === row.subject_id)
  const years = row.study_start_year == null
    ? (row.study_end_year == null ? '' : String(row.study_end_year))
    : `${row.study_start_year} – ${row.study_end_year ?? t('pgStillStudying', lang)}`
  return (
    <View style={s.eduRow}>
      <View style={s.eduRowBody}>
        <Text style={s.eduRowTitle} numberOfLines={2}>{instLabel}</Text>
        <Text style={s.eduRowMeta} numberOfLines={2}>
          {[t(STUDENT_LEVEL_LABEL_KEY[row.level], lang), subject?.label, years].filter(Boolean).join(' · ')}
        </Text>
      </View>
      <TouchableOpacity onPress={onEdit} disabled={disabled} style={s.eduRowAction} accessibilityRole="button"
        accessibilityLabel={`${t('uiEdit', lang)}: ${instLabel}`}>
        <Feather name="edit-2" size={16} color={disabled ? colors.textSecondary : colors.primary} />
      </TouchableOpacity>
      <TouchableOpacity onPress={onRemove} disabled={disabled} style={s.eduRowAction} accessibilityRole="button"
        accessibilityLabel={`${t('uiRemove', lang)}: ${instLabel}`}>
        <Feather name="trash-2" size={16} color={disabled ? colors.textSecondary : colors.danger} />
      </TouchableOpacity>
    </View>
  )
}

// A stored row → the shape the draft editor edits. Kept next to the row that produces it
// so the two cannot drift; `id` is what makes saveEnrolment update rather than insert.
function draftFromRow(row) {
  return {
    id: row.id,
    institutionId: row.institution_id,
    level: row.level,
    startYear: row.study_start_year,
    endYear: row.study_end_year,
    subjectId: row.subject_id,
    // Other has no country; it is offered under every one, so it opens on the TRNC.
    country: row.institutions?.country ?? TRNC_NATIONALITY_CODE,
  }
}

export default function ProfileScreen({ session, lang, onBack, onLangChange, onAvatarChange, guardRef = null, settingsSlot = null, underTabBar = false, onOpenMyListings = null, onOpenEvent = null, onOpenMyEvents = null, onOpenOrgHub = null, onOpenOrgLink = null, dobFocusAt = null, onDobFocusDone = null, onDobSaved = null, onOpenDraw = null }) {
  const tabFoot = useTabBarFootprint()
  const [profile, setProfile]               = useState(null)
  const [form, setForm]                     = useState({
    first_name: '', last_name: '', display_name: '',
    dobY: null, dobM: null, dobD: null,
    phone: '', nationality: '', region: null, resident_status: null,
    // student_level STAYS: it is a profiles column 20261027 does not drop, it covers
    // high_school / language_course / vocational which have no institution at all, and
    // profiles_student_level_coupling_check still ties it to resident_status.
    //
    // institution_id, study_start_year, study_end_year and subject_id are GONE from the
    // form. They live in student_education now, one row per enrolment, and this screen
    // neither reads nor writes the profiles copies — see the note above the save.
    student_level: null, preferred_language: 'English',
  })
  const [picker, setPicker]                 = useState(null)  // 'day'|'month'|'year'|'nat'|'cc'|'inst'|'region'|'status'|'level'|'pastInst'|'subject'|'startYear'|'endYear'
  const [nameState, setNameState]           = useDisplayNameCheck(form.display_name)
  const [savedForm, setSavedForm]           = useState(null)
  const [savedCC, setSavedCC]               = useState('+90')
  const [loading, setLoading]               = useState(true)
  const [loadError, setLoadError]           = useState(false)
  const [saving, setSaving]                 = useState(false)
  const [saved, setSaved]                   = useState(false)
  const [error, setError]                   = useState(null)
  const [legalTab, setLegalTab]             = useState(null)
  const [blocks, setBlocks]                 = useState([])
  const [avatarUrl, setAvatarUrl]           = useState(null)
  const [showAvatarPicker, setShowAvatarPicker] = useState(false)
  const [avatarUploading, setAvatarUploading]   = useState(false)
  const [avatarError, setAvatarError]           = useState(null)
  const [deleteConfirmVisible, setDeleteConfirmVisible] = useState(false)
  const [deleting, setDeleting]                 = useState(false)
  const [deleteError, setDeleteError]           = useState(null)
  const [selectedCC, setSelectedCC]             = useState('+90')
  const [personalOpen, setPersonalOpen]         = useSectionOpen(profile?.role === 'customer' ? session?.user?.id : null, 'personal')
  // Mirrors the column, not a form field: it is written the moment it is switched, with
  // no Save button between the decision and the record. Withdrawing a consent must be at
  // least as easy as giving it, and a withdrawal that waits for a second tap is not.
  const [marketingOn, setMarketingOn]           = useState(false)
  // The "13 or older" tick, asked only when a completed customer clears the date of birth
  // and has no recorded confirmation (see needsAgeTick). Never pre-ticked.
  const [ageOk, setAgeOk]                       = useState(false)
  const [marketingBusy, setMarketingBusy]       = useState(false)
  // The Friday digest switch (20261175). Its own read: null (hidden) until the column answers, so this
  // screen works in either order with the migration.
  const [weekendOn, setWeekendOn]               = useState(null)
  const [weekendBusy, setWeekendBusy]           = useState(false)
  // Same shape as marketing, for the same reason: being LISTED is a visibility choice, and
  // switching it off must not wait for a Save tap somebody may never make.
  const [listingOn, setListingOn]               = useState(false)
  const [listingBusy, setListingBusy]           = useState(false)
  const [subjects, setSubjects]                 = useState([])
  // ─── Education (20261026) ───────────────────────────────────────────────────
  // rows: every enrolment, newest-closed first. draft: the one being added or edited,
  // or null when the editor is closed. The split into "currently studying" / "previously"
  // is DERIVED from study_end_year IS NULL and never stored — see utils/education.js.
  const [enrolments, setEnrolments]             = useState(null)   // null = still loading
  const [draft, setDraft]                       = useState(null)
  const [eduBusy, setEduBusy]                   = useState(false)
  const [eduError, setEduError]                 = useState(null)
  const [removing, setRemoving]                 = useState(null)   // the row awaiting confirmation
  // The reciprocity gate, asked of the database rather than derived here: an enrolment
  // with listing_opt_in is NOT sufficient on its own (a display name and no UGC ban are
  // also required), and only can_see_student_lists() knows the whole rule.
  const [canSee, setCanSee]                     = useState(null)

  function togglePersonal() {
    animateSection()
    setPersonalOpen(!personalOpen)
  }

  useEffect(() => {
    async function loadProfile() {
      try {
        // full_name is READ (for the legacy-row fallback below) but never written back.
        const { data, error } = await supabase.from('profiles')
          .select('first_name, last_name, display_name, date_of_birth, age_confirmed_at, region, resident_status, ' +
                  'student_level, full_name, phone, nationality, nationality_code, ' +
                  'preferred_language, role, avatar_url, profile_completed_at, ' +
                  // Hand-written list, NOT App.js's PROFILE_COLUMNS — this screen has
                  // always had its own. Both now name marketing_opt_in_at and both
                  // therefore depend on 20261016 being applied before the OTA.
                  'marketing_opt_in_at')
          // ► THE FIVE AFFILIATION COLUMNS ARE NOT SELECTED, and that is what lets this
          //   one release span 20261027. institution_id, study_start_year, study_end_year,
          //   subject_id and student_listing_opt_in are dropped AFTER this build has
          //   soaked, and this build is what is installed when that happens — naming a
          //   dropped column in a select is a 42703 through PostgREST for every profile
          //   open. The editor reads student_education instead, and the only place any of
          //   the five is named at all is the recovery path in the save, which cannot run
          //   once they are gone.)
          .eq('id', session.user.id)
          .single()
        if (error) { setLoadError(true); return }
        if (data) {
          setProfile(data)
          setAvatarUrl(data.avatar_url ?? null)
          setMarketingOn(data.marketing_opt_in_at != null)
          const stored = data.phone ?? ''
          const matched = COUNTRY_CODES.find(c => stored.startsWith(c.code))
          if (matched) setSelectedCC(matched.code)
          const initialCC = matched?.code ?? '+90'
          setSavedCC(initialCC)
          const dob = data.date_of_birth ? data.date_of_birth.split('-') : null
          // A row that predates the gate has full_name but no first/last. 20261001's
          // backfill split those, so this only catches a row written between the backfill
          // and now — but showing an empty name field to somebody who HAS a name reads as
          // data loss, and the first save then derives full_name from what is shown.
          const legacy = (data.full_name ?? '').trim()
          const spaceAt = legacy.lastIndexOf(' ')
          const initialForm = {
            first_name: data.first_name ?? (spaceAt > 0 ? legacy.slice(0, spaceAt) : legacy),
            last_name: data.last_name ?? (spaceAt > 0 ? legacy.slice(spaceAt + 1) : ''),
            display_name: data.display_name ?? '',
            dobY: dob ? Number(dob[0]) : null,
            dobM: dob ? Number(dob[1]) : null,
            dobD: dob ? Number(dob[2]) : null,
            phone: matched ? stored.slice(matched.code.length).trim() : stored,
            nationality: data.nationality ?? '',
            region: data.region ?? null,
            resident_status: data.resident_status ?? null,
            student_level: data.student_level ?? null,
            preferred_language: data.preferred_language ?? 'English',
          }
          setForm(initialForm)
          setSavedForm(initialForm)
        }
      } finally {
        setLoading(false)
      }
    }

    loadProfile()
    loadBlocks()
    loadEnrolments()
    refreshCanSee()
    if (MODULE_FLAGS.studentHub) {
      supabase.from('subjects')
        .select('id, sort_order, subject_i18n(lang, name)')
        .eq('is_active', true)
        .order('sort_order')
        .then(({ data }) => setSubjects(data ?? []))
    }
  }, [])

  // ► DELIBERATELY NO NAMES, AND SLICE 6 MADE THAT A REQUIREMENT RATHER THAN A CHOICE.
  //   It was already right for reviews: those are anonymous, so "you blocked Ahmet K."
  //   would reveal who wrote the review somebody blocked from. Now block_user() puts
  //   PERSON-blocks in this same list, and those names are no secret — the blocker was
  //   looking at the profile when they tapped it.
  //   Naming those and not the others is exactly what must not happen: the rows that
  //   stayed nameless would then be identifiable as the review ones, which is the
  //   anonymity leak the original rule exists to prevent. All rows or none, so none.
  // ─── The blocked list ──────────────────────────────────────────────────────
  //
  // Through list_my_blocks() (20261032), which is a DEFINER function for a reason that is
  // not stylistic: profiles RLS does not let one customer read another's row, so a join
  // from here returns nothing at all. It hands back a display_name ONLY for a person-block
  // — a review-block's author stays anonymous server-side, because the blocker may know
  // them only as an anonymous reviewer.
  //
  // ► THE FALLBACK IS WHAT LETS THIS SHIP BEFORE THE MIGRATION IS APPLIED. Without it the
  //   RPC 404s, the list renders empty, and an empty blocked list is not a neutral
  //   failure — it says "you have blocked nobody", which would stop somebody looking for
  //   the unblock button they came here for. Degrading to the dated rows is the old
  //   behaviour, which is merely unhelpful rather than untrue.
  async function loadBlocks() {
    const { data, error } = await supabase.rpc('list_my_blocks')
    if (!error && data) {
      // One signing round trip for the whole blocked list, not one per row.
      await prefetchAvatars(data.map(b => b.avatar_url))
      setBlocks(data); return
    }
    const { data: rows } = await supabase.from('blocks')
      .select('blocked_id, created_at')
      .order('created_at', { ascending: false })
    setBlocks((rows ?? []).map(r => ({ ...r, origin: 'content', display_name: null, avatar_url: null })))
  }

  async function unblock(blockedId) {
    const { error } = await supabase.from('blocks').delete()
      .eq('blocker_id', session.user.id)
      .eq('blocked_id', blockedId)
    if (!error) setBlocks(prev => prev.filter(b => b.blocked_id !== blockedId))
  }

  // ⚠ THE CLIENT SENDS THE INTENT, THE SERVER SUPPLIES THE TIME. A non-NULL value is read
  //   by branch (h) of check_profile_name_content as "opted in" and replaced with now();
  //   NULL is a withdrawal and is honoured exactly. The ISO string below is a placeholder
  //   that never reaches the row, which is why it does not matter that it comes from a
  //   device clock.
  //
  // ⚠ error === null IS NOT PROOF THE WRITE LANDED — an update RLS filters to zero rows
  //   returns no error. The row is read back and the switch follows what the DATABASE
  //   says, not what was sent, so a write that silently did nothing shows as unchanged
  //   rather than as success.
  useEffect(() => {
    if (!session?.user?.id) return
    supabase.from('profiles').select('weekend_digest').eq('id', session.user.id).single()
      .then(({ data, error }) => { if (!error && typeof data?.weekend_digest === 'boolean') setWeekendOn(data.weekend_digest) })
  }, [session?.user?.id])

  // Same read-back rule as the marketing switch below: the switch shows what the database holds.
  async function toggleWeekend(next) {
    if (weekendBusy) return
    setWeekendBusy(true)
    setWeekendOn(next)
    const { data, error } = await supabase.from('profiles')
      .update({ weekend_digest: next }).eq('id', session.user.id).select('weekend_digest').single()
    setWeekendOn(error ? !next : data?.weekend_digest === true)
    setWeekendBusy(false)
  }

  async function toggleMarketing(next) {
    if (marketingBusy) return
    setMarketingBusy(true)
    setMarketingOn(next)                       // optimistic; reconciled below either way
    const { data, error } = await supabase.from('profiles')
      .update({ marketing_opt_in_at: next ? new Date().toISOString() : null })
      .eq('id', session.user.id)
      .select('marketing_opt_in_at')
      .single()
    setMarketingOn(error ? !next : data?.marketing_opt_in_at != null)
    setMarketingBusy(false)
  }

  // ─── Education: load ────────────────────────────────────────────────────────
  //
  // RLS does the scoping (student_education owner read, USING user_id = auth.uid()), so
  // the .eq() here is belt-and-braces rather than the boundary. Ordered nulls-first so the
  // open enrolment leads; splitEnrolments() still derives which one that is.
  async function loadEnrolments() {
    const { data, error } = await supabase
      .from('student_education')
      .select(EDUCATION_SELECT)
      .eq('user_id', session.user.id)
      .order('study_end_year', { ascending: false, nullsFirst: true })
    if (error) { setEnrolments([]); setEduError('eduLoadError'); return }
    setEnrolments(data ?? [])
    // The switch reflects the ROWS, because that is what it writes. It is not the same
    // question as canSee — a listed enrolment with no display_name still cannot see lists.
    setListingOn((data ?? []).some(r => r.listing_opt_in))
  }

  // Asked of the database, never derived here. can_see_student_lists() requires an
  // opted-in enrolment AND a display name AND no UGC ban, and only it knows all three.
  async function refreshCanSee() {
    const { data, error } = await supabase.rpc('can_see_student_lists')
    setCanSee(error ? null : data === true)
  }

  // ─── Education: the single opt-in switch ───────────────────────────────────
  //
  // ► THE SCHEMA KEEPS OPT-IN PER ROW; THE UI IS ONE SWITCH. On writes true to every
  //   enrolment, off writes false to every enrolment. So somebody cannot yet be listed at
  //   their current university but not their old one — the schema can express that, this
  //   UI will not, and that direction is deliberate: a schema more capable than its UI
  //   gains the granularity later with no migration, the reverse needs one.
  //
  // mirror_owned goes to false in the same write, per the rule that every row this app
  // touches becomes app-owned — otherwise 20261026's transition trigger is still entitled
  // to unlist it behind the user's back.
  async function toggleListing(next) {
    if (listingBusy || !enrolments?.length) return
    setListingBusy(true)
    setListingOn(next)
    const { error } = await supabase
      .from('student_education')
      .update({ listing_opt_in: next, mirror_owned: false })
      .eq('user_id', session.user.id)
    if (error) setListingOn(!next)
    await loadEnrolments()
    await refreshCanSee()
    setListingBusy(false)
  }

  // A database refusal → an i18n key. Never a raw message: a constraint name on screen is
  // not copy, and every one of these is a rule the form already checked, reaching here only
  // because two clients raced or the form's mirror of a CHECK drifted from the CHECK.
  function eduErrorKey(error) {
    const msg = error?.message ?? ''
    if (msg.includes(STUDY_END_YEAR_IN_FUTURE)) return 'eduErrEndFuture'
    if (error?.code === '23505') return 'eduErrDuplicate'
    if (error?.code === '23514') return 'eduErrRejected'
    return 'eduSaveFailed'
  }

  // ─── Education: add or edit ────────────────────────────────────────────────
  //
  // ► THE TWO-REQUEST WRITE, AND WHY IT IS NOT ONE.
  //   student_education_one_open_per_user is a partial unique index over (user_id) WHERE
  //   study_end_year IS NULL, so a second OPEN enrolment cannot exist. Starting somewhere
  //   new therefore means closing the current one with a graduation year FIRST, then
  //   inserting — and 20261026 says so in its own header: "adding a second university
  //   forces the user to close the first one with a graduation year… in the same write".
  //
  //   It is NOT the same write. There is no write RPC for this table (slice 6 added ten
  //   functions, none of them for education), PostgREST sends these as two requests, and a
  //   bulk upsert cannot mix an UPDATE of a known id with an INSERT of a new one without
  //   the client minting a uuid. So the ordering is chosen for its failure mode rather
  //   than its elegance: close, then insert. If the insert fails the user is left with
  //   their previous university CLOSED and no current one — visible on screen, fixable by
  //   adding again, and stated in eduErrHalfClosed rather than left to be noticed.
  //   The reverse order cannot even be attempted: the index rejects the second open row.
  async function saveEnrolment() {
    if (eduBusy || !draft) return
    const ceiling = studyYearCeiling()
    const key = enrolmentError(draft, { yearCeiling: ceiling, minYear: STUDY_YEAR_MIN })
    if (key) { setEduError(key); return }
    // Routed to an edit rather than an insert: UNIQUE (user_id, institution_id, level)
    // makes the same degree at the same place impossible, and a raw insert would 23505.
    if (findSameEnrolment(enrolments ?? [], draft, draft.id)) { setEduError('eduErrDuplicate'); return }

    const { current } = splitEnrolments(enrolments ?? [])
    const mustClose = draft.endYear == null && current && current.id !== draft.id
    if (mustClose && draft.closeYear == null) { setEduError('eduErrCloseCurrent'); return }
    if (mustClose && current.study_start_year != null && draft.closeYear < current.study_start_year) {
      setEduError('eduErrYearsOrder'); return
    }
    if (mustClose && draft.closeYear > ceiling) { setEduError('eduErrEndFuture'); return }

    setEduBusy(true); setEduError(null)
    if (mustClose) {
      const { error } = await supabase.from('student_education')
        .update({ study_end_year: draft.closeYear, mirror_owned: false })
        .eq('id', current.id)
      if (error) { setEduError(eduErrorKey(error)); setEduBusy(false); return }
    }
    const row = enrolmentRow(draft, { userId: session.user.id, listingOptIn: listingOn })
    const { error } = draft.id
      ? await supabase.from('student_education').update(row).eq('id', draft.id)
      : await supabase.from('student_education').insert(row)
    if (error) {
      // The window above landed and this did not. Say so plainly — the user's history now
      // reads differently from what they intended and no other screen will mention it.
      setEduError(mustClose ? 'eduErrHalfClosed' : eduErrorKey(error))
      await loadEnrolments()
      setEduBusy(false)
      return
    }
    setDraft(null)
    await loadEnrolments()
    await refreshCanSee()
    setEduBusy(false)
  }

  // ─── Education: remove ─────────────────────────────────────────────────────
  //
  // Confirmation copy is chosen in the RENDER, not here, because what removal costs
  // depends on whether this is the last LISTED enrolment: is_listed_student() is what
  // start_conversation and send_message consult, and losing the last opted-in row makes
  // send_message raise CONVERSATION_CLOSED for everyone already talking to this person.
  async function removeEnrolment(row) {
    if (eduBusy) return
    setEduBusy(true); setEduError(null)
    const { error } = await supabase.from('student_education').delete().eq('id', row.id)
    if (error) setEduError('eduRemoveFailed')
    setRemoving(null)
    await loadEnrolments()
    await refreshCanSee()
    setEduBusy(false)
  }

  async function savePresetAvatar(id) {
    const val = `preset:${id}`
    await supabase.from('profiles').update({ avatar_url: val }).eq('id', session.user.id)
    setAvatarUrl(val)
    onAvatarChange?.(val)
    setShowAvatarPicker(false)
  }

  async function pickAndUploadPhoto() {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.6,
      base64: true,
    })
    if (result.canceled) return
    const asset = result.assets[0]
    setAvatarUploading(true)
    setAvatarError(null)
    try {
      const ext = (asset.uri.split('.').pop() || 'jpg').toLowerCase()
      // ─── THE UID STAYS A FOLDER SEGMENT; THE FILENAME GAINS A RANDOM SUFFIX ───
      // The uid prefix is what 20261040's RLS pins on — `(storage.foldername(name))[1] =
      // auth.uid()` — so it is load-bearing, not cosmetic. The random suffix is
      // defence-in-depth for REPLACEMENT: the old object is deleted below, so any signed
      // URL still circulating for it 404s instead of resolving to a photo the user
      // believes they removed. A fixed `avatar.jpg` would be re-uploaded to the same path
      // and an old URL would keep serving the NEW image.
      //
      // Math.random is adequate BECAUSE the bucket is private — the secrecy of this
      // string is not what protects the object, the RLS policy is. expo-crypto's
      // randomUUID() is the upgrade and it is a NATIVE dep, so it waits for the eSIM
      // build rather than breaking the OTA-only rule for a defence-in-depth nicety.
      const rand = Math.random().toString(36).slice(2, 10)
      const path = `${session.user.id}/avatar-${rand}.${ext}`
      const previous = avatarUrl   // a PATH on current rows, an https URL on legacy ones
      const contentType = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`
      // upsert:false — every upload is a NEW path now, so an upsert could only ever mask
      // a collision, and a collision here would mean the random suffix repeated.
      const { error: uploadError } = await supabase.storage
        .from('avatars')
        .upload(path, decode(asset.base64), { contentType, upsert: false })
      if (uploadError) throw uploadError
      // The COLUMN HOLDS THE PATH, never a URL. A stored URL would be a credential with
      // an expiry, and it would be dead the moment the bucket went private.
      await supabase.from('profiles').update({ avatar_url: path }).eq('id', session.user.id)
      setAvatarUrl(path)
      onAvatarChange?.(path)
      // Delete the old object AFTER the row points at the new one. The other order leaves
      // a window where the row references a deleted object and the avatar is a blank.
      // Fire-and-forget: a failed cleanup is an orphaned object, not a broken profile.
      if (previous && !previous.startsWith('http') && !previous.startsWith('preset:') && previous !== path) {
        invalidateAvatar(previous)
        supabase.storage.from('avatars').remove([previous]).catch(() => {})
      }
      setShowAvatarPicker(false)
    } catch {
      setAvatarError('Upload failed. Try again.')
    } finally {
      setAvatarUploading(false)
    }
  }

  async function save() {
    setError(null)
    if (form.phone.trim() && !/^\d{4,15}$/.test(form.phone.trim())) {
      setError(t('pgPhoneInvalid', lang))
      return
    }
    // A partially-entered date is never a valid date, complete profile or not.
    const dobParts = [form.dobY, form.dobM, form.dobD].filter(Boolean).length
    if (dobParts > 0 && dobParts < 3) { setError(t('pgDobInvalid', lang)); return }
    // The age rule is the TRIGGER's, and it raises UNDERAGE on any date it rejects. This
    // client check exists so the user gets a field-level message instead of a server
    // error — it NEVER writes age_ineligible. That flag belongs to the wizard's one-way
    // age screen; setting it from here would sign a legitimate user out of their own
    // account over a typo they were still editing.
    if (dobParts === 3 && ageOn(form.dobY, form.dobM, form.dobD) < MIN_SIGNUP_AGE) {
      setError(t('pgDobInvalid', lang)); return
    }
    // Mirrors profiles_completion_requires_fields_check. Blanking any of these on a
    // COMPLETED row is rejected by the database, and a raw constraint error names the
    // constraint and nothing a user can act on — so it is caught here, by name.
    if (isComplete && missingRequired) { setError(t('pgRequired', lang)); return }
    if (needsAgeTick && !ageOk) { setError(t('pgRequired', lang)); return }
    // ⚠ ONLY WHEN THE NAME ACTUALLY CHANGED, and that condition is the whole point.
    // useDisplayNameCheck runs on mount against the STORED name, and containsBlockedTerm
    // reads blocked_terms live — a table admins edit at runtime. Gate this unconditionally
    // and an admin adding a term that matches an existing user's stored display name locks
    // that user out of editing ANYTHING on this screen, including their language, with the
    // only explanation inside a collapsed accordion. It would present as a dead Save
    // button and point nowhere near here.
    //
    // The database would have accepted that write: check_profile_name_content() checks
    // display_name only when NEW IS DISTINCT FROM OLD, and 20261001's header explains at
    // length why that guard exists. This mirrors it rather than re-inventing the trap it
    // was written to close.
    const nameChanged = form.display_name.trim() !== (savedForm?.display_name ?? '').trim()
    if (nameChanged && form.display_name.trim() && nameState &&
        !['available', 'checking'].includes(nameState.status)) return

    setSaving(true)
    // ─── THE FIVE AFFILIATION COLUMNS ARE NOT IN THIS PATCH ───────────────────
    //
    // affiliationPatch() used to spread institution_id, study_start_year, study_end_year,
    // subject_id and student_listing_opt_in into every save. It is gone from this screen.
    // The affiliation lives in student_education, and naming a column 20261027 drops would
    // 42703 every profile save the moment it runs.
    //
    // student_level STAYS — it is not one of the five, it covers high_school /
    // language_course / vocational which have no institution, and
    // profiles_student_level_coupling_check still requires it to be NULL for anyone whose
    // resident_status is not 'student'. That single rule is the whole reason the recovery
    // path below has to exist.
    // ► THE PAYLOAD STAYS INLINE IN .update({ … }) ON PURPOSE.
    //   scripts/check-profile-gate.mjs parses .update() payload LITERALS and asserts
    //   full_name is never among them — full_name is derived by check_profile_name_content()
    //   and writing it would fight the trigger. Its control is that first_name and
    //   display_name ARE present, so that an absence check cannot pass on a parse that
    //   found nothing. Hoisting this into `const patch = {…}` defeated that parse and the
    //   guard said so, correctly: the columns were still written, but nothing could verify
    //   it any more. A thunk keeps the literal where the guard can see it AND lets the
    //   recovery path below re-send it without a second copy to drift.
    const writeProfile = () => supabase
      .from('profiles')
      .update({
        first_name: form.first_name.trim() || null,
        last_name: form.last_name.trim() || null,
        display_name: form.display_name.trim() || null,
        date_of_birth: dobParts === 3 ? `${form.dobY}-${pad(form.dobM)}-${pad(form.dobD)}` : null,
        // Any non-null value means "ticked"; the server stamps now(). Never send null.
        ...(needsAgeTick && ageOk ? { age_confirmed_at: new Date().toISOString() } : {}),
        phone: form.phone.trim() ? (selectedCC + form.phone.trim()) : null,
        nationality: form.nationality.trim() || null,
        nationality_code: NATIONALITY_CODES[form.nationality] ?? null,
        region: form.region,
        resident_status: form.resident_status,
        // profiles_student_level_coupling_check: a level without student status is a 23514,
        // so this must go NULL in the same write that moves resident_status away.
        student_level: form.resident_status === 'student' ? form.student_level : null,
        preferred_language: form.preferred_language,
        // full_name is DERIVED by check_profile_name_content() from the two fields above.
        // resident_status_updated_at is stamped by the same trigger. Neither is sent.
      })
      .eq('id', session.user.id)

    let { error: err } = await writeProfile()

    // ─── CLAIM, CLEAR, THEN RETRY. The only path that names the five, and it ─────
    // ─── cannot run once they are gone. ─────────────────────────────────────────
    //
    // Two CHECKs pull against each other for exactly one person: someone whose profiles row
    // still carries a stale institution with NO end year, moving their status away from
    // 'student'. The write above must null student_level (profiles_student_level_coupling_check),
    // and profiles_institution_coupling_check then rejects the stale institution, because
    // its third arm — a graduation year — is the only thing that would have saved it and a
    // CURRENT student has none. Graduates and already-clear rows never reach here.
    //
    // ► THE ORDER IS THE SAFETY PROPERTY, NOT A PREFERENCE.
    //   1. CLAIM every enrolment row. 20261026's unlist branch is
    //      `UPDATE student_education SET listing_opt_in = false WHERE user_id = NEW.id AND
    //      mirror_owned`, so nulling institution_id silently de-lists every row the
    //      transition trigger still owns — the person drops off the student list and is
    //      told nothing. Claiming first makes that branch a no-op. One statement, so it
    //      lands for all of the user's rows or none.
    //   2. CLEAR the five ALONE. Legal on its own: institution_id IS NULL satisfies the
    //      coupling check outright, the study fields go with it, and student_level is
    //      untouched at this point so its own coupling still holds.
    //   3. RETRY the same write, which now passes because the stale institution is gone.
    //
    // Detected from the REFUSAL, never predicted from a read: reading those columns to
    // decide in advance would 42703 after 20261027, and this build is what is installed
    // then. Once they are dropped the CHECK goes with them, step 1 never runs, and the
    // only statement that names them is unreachable.
    if (isInstitutionCouplingBlock(err)) {
      await supabase.from('student_education')
        .update({ mirror_owned: false }).eq('user_id', session.user.id)
      await supabase.from('profiles')
        .update(profilesAffiliationClear()).eq('id', session.user.id)
      ;({ error: err } = await writeProfile())
      await loadEnrolments()
    }
    if (err) {
      const nameErr = await displayNameSaveError(err, form.display_name.trim())
      if (nameErr) setNameState(nameErr)
      else if (err.message?.includes('UNDERAGE')) setError(t('pgDobInvalid', lang))
      else if (err.message?.includes(STUDY_END_YEAR_IN_FUTURE)) setError(t('pgStudyEndFuture', lang))
      else setError(err.message)
    } else {
      // The form is brought to what was WRITTEN. Only student_level can differ from what
      // the user typed, and only in the one direction the coupling CHECK forces.
      const written = { ...form, student_level: form.resident_status === 'student' ? form.student_level : null }
      setForm(written)
      if (needsAgeTick && ageOk) setProfile(p => ({ ...p, age_confirmed_at: new Date().toISOString() }))
      setSaved(true)
      if (dobParts === 3 && !(savedForm?.dobY && savedForm?.dobM && savedForm?.dobD)) onDobSaved?.()
      setSavedForm(written)
      refreshCanSee()   // a new display name can put the person on the student list
      setSavedCC(selectedCC)
      setTimeout(() => setSaved(false), 2000)
    }
    setSaving(false)
  }

  async function deleteAccount() {
    setDeleting(true)
    setDeleteError(null)
    // Revoked FIRST, before the RPC and long before signOut: SIGNED_OUT clears the device's
    // Google user, after which revokeAccess() is a silent no-op. Best effort — it never
    // blocks the deletion, and if the RPC then fails the account is intact and the next
    // Google sign-in simply asks for consent again.
    if (hasGoogleIdentity(session)) await revokeGoogle()
    // Apple: same order, same reason — the token row cascades with the account.
    if (hasAppleIdentity(session)) {
      const apple = await revokeApple()
      if (apple?.reason === 'no_token') await revokeAppleWithPrompt()
    }
    const userId = session?.user?.id
    const { error } = await supabase.rpc('delete_own_account')
    if (error) {
      setDeleteError(error.message)
      setDeleting(false)
      return
    }
    await clearLocalEventDrafts(session?.user?.id)   // this phone's copies of the account's event drafts
    await clearBook(userId)   // delivery addresses live on this phone only; gone with the account (not on sign-out)
    // Safety sign-out: the account was just deleted, so end it on every device.
    await signOutEverywhere({ clearToken: false })
  }

  const set = key => val => setForm(f => ({ ...f, [key]: val }))

  // Derived from the form's own keys rather than a hand-written list — a field added
  // above and forgotten here would silently never enable Save, which reads as the button
  // being broken rather than as a missing comparison.
  const hasChanges = savedForm != null && (
    Object.keys(form).some(k => form[k] !== savedForm[k]) || selectedCC !== savedCC
  )

  // ─── Leaving with unsaved edits asks first ─────────────────────────────────
  // Every way out of Profile — its back button, Android back (App's chain calls guard.back),
  // and the bottom tab bar (guard.leave) — used to unmount it silently and throw the edits
  // away. A half-added education row counts too. `back` also closes Legal first, which
  // Android back used to skip straight past to Home (2026-09-27, slice 0).
  const dirty = hasChanges || draft != null
  // Legal is an early return: the profile's scroll comes back when it closes (slice 10).
  // Profil is a TAB ROOT, so its place is kept for the app session: a module opened from here, or
  // App swapping the whole page (Legal, settings screens), unmounts it, and forgetting on unmount
  // sent every return to the top (Berke, 2026-11-08: back keeps your place). Keyed per account, so
  // another sign-in on the same phone starts at the top.
  const profileMem = useScrollMemory(`profile:main:${session?.user?.id ?? 'none'}`)
  // Etkinliklerim's "Doğum tarihini ekle": opens Kişisel bilgiler and scrolls to the date-of-birth row. The ScrollView's ref is
  // shared with the scroll memory above, so one stable callback hands the node to both.
  const scrollRef = useRef(null)
  const dobRowRef = useRef(null)
  const setScrollRef = useCallback(n => { scrollRef.current = n; profileMem.ref?.(n) }, [profileMem.ref])
  function showDobField(delay = 350) {
    setPersonalOpen(true)
    setTimeout(() => {
      const node = scrollRef.current
      if (!node || !dobRowRef.current) return
      dobRowRef.current.measureLayout(findNodeHandle(node), (_x, y) => node.scrollTo({ y: Math.max(y - 140, 0), animated: true }), () => {})
    }, delay)
  }
  // The "Etkinlik ekle" gate (E2) sends the person here for the date of birth: App passes a timestamp, handled once the form has loaded.
  useEffect(() => {
    if (!dobFocusAt || !savedForm) return
    showDobField(600)
    onDobFocusDone?.()
  }, [dobFocusAt, !!savedForm])
  const confirmLeave = proceed => {
    if (!dirty) { proceed(); return }
    Alert.alert(t('unsavedTitle', lang), t('unsavedBody', lang), [
      { text: t('unsavedKeep', lang), style: 'cancel' },
      { text: t('unsavedDiscard', lang), style: 'destructive', onPress: proceed },
    ])
  }
  useEffect(() => {
    if (!guardRef) return
    guardRef.current = {
      back: () => {
        if (legalTab) { setLegalTab(null); return true }
        if (dirty) { confirmLeave(onBack); return true }
        return false
      },
      leave: proceed => confirmLeave(proceed),
    }
    return () => { guardRef.current = null }
  })

  const isComplete = profile?.profile_completed_at != null
  // The server's completion CHECK wants a date of birth OR age_confirmed_at. A completed
  // customer with neither stored value who clears the date must tick before Save.
  const needsAgeTick = (profile?.role ?? 'customer') === 'customer' && isComplete &&
    !profile?.age_confirmed_at && !form.dobY && !form.dobM && !form.dobD
  const studentLevel = form.resident_status === 'student' ? form.student_level : null
  // ⚠ THIS LIST IS THE CLIENT'S COPY OF profiles_completion_requires_fields_check AND
  //   MUST MATCH IT EXACTLY. Require more than the constraint and the Save button is dead
  //   with nothing on screen to say why; require less and the write returns a raw 23514.
  //   The same set is duplicated in ProfileSetupScreen.js's step1Ok/step2Ok — two screens
  //   write these columns, so both have to move together.
  //
  //   phone is NOT in it: removed from the constraint on 2026-09-12 and from both clients
  //   in the same change. Line 295 already persisted NULL for an empty phone, so rows
  //   written by this screen were ALREADY legal under the loosened constraint — it was
  //   only this check that kept the button disabled.
  //
  //   2026-11-18 (Apple 5.1.1(v)): for a CUSTOMER the date of birth and nationality are
  //   optional — the server accepts a date of birth OR the age tick. Provider roles keep
  //   the old, stricter set unchanged.
  const isCustomer = (profile?.role ?? 'customer') === 'customer'
  // The type scale is for customer accounts only. Strict on purpose: a missing role keeps today's look.
  const elegant = profile?.role === 'customer'
  const sx = elegant ? customerStyles : s
  const sectionTitle = elegant ? [sx.sectionTitle, headingFace(lang)] : sx.sectionTitle
  const drop = elegant ? { who: session?.user?.id, titleStyle: [sx.accordionTitle, headingFace(lang)] } : null   // Profil's drop-down sections: customers only
  const missingRequired =
    !form.first_name.trim() || !form.last_name.trim() || !form.display_name.trim() ||
    (!isCustomer && (!form.dobY || !form.dobM || !form.dobD || !form.nationality.trim())) ||
    !form.region || !form.resident_status ||
    (form.resident_status === 'student' && !form.student_level)
  // ► THE INSTITUTION CLAUSE IS GONE, and it had to go in the same change as the editor.
  //   It read `INSTITUTION_REQUIRED_LEVELS.includes(studentLevel) && !form.institution_id`
  //   — the client's copy of profiles_completion_requires_fields_check's last arm.
  //   20261030 removed that arm, because the fact it guarded now lives in
  //   student_education and a CHECK cannot see across tables. Keeping it here would leave
  //   Save permanently disabled for a university student, since nothing writes
  //   profiles.institution_id any more and the form no longer holds it.
  //
  //   What is given up is stated plainly in 20261030: nothing in the DATABASE now stops a
  //   completed profile claiming university-level student status with no enrolment. This
  //   screen is the only thing that ever asks, and it asks by showing the education
  //   section rather than by blocking Save — an incomplete profile is not a corrupt one.

  const initials = (form.first_name.trim() || form.last_name.trim())
    ? [form.first_name.trim()[0], form.last_name.trim()[0]].filter(Boolean).join('').toUpperCase()
    : (session.user.email?.[0] ?? t('guestLabel', lang)[0]).toUpperCase()

  const memberId = session.user.id.replace(/-/g, '').slice(0, 12).toUpperCase()

  // Every list below is derived from the constants that mirror a CHECK constraint, never
  // written out here — profile:check fails if this screen inlines one of them.
  const months = monthNames(lang)
  const natOptions = NATIONALITIES.map(v => ({ value: v, label: getNatLabel(v, lang) }))
    .sort((a, b) => a.label.localeCompare(b.label))
  const ccOptions = countryCodeOptions(lang)
  const regionOptions = REGIONS.map(v => ({ value: v, label: t(REGION_LABEL_KEY[v], lang) }))
  const statusOptions = RESIDENT_STATUSES.map(v => ({ value: v, label: t(RESIDENT_STATUS_LABEL_KEY[v], lang) }))
  const levelOptions = STUDENT_LEVELS.map(v => ({ value: v, label: t(STUDENT_LEVEL_LABEL_KEY[v], lang) }))
  // The picker lists the DRAFT's country (one country per read; see utils/institutions).
  const instList = useCountryInstitutions(draft?.country ?? TRNC_NATIONALITY_CODE)
  const instOptions = (instList.rows ?? []).map(i => ({ value: i.id, label: institutionLabel(i) }))
  // A saved enrolment's label comes from its embed, so editing one shows its name before
  // (or without) its country's list.
  const instLabelFor = id => instOptions.find(o => o.value === id)?.label
    || institutionLabel((enrolments ?? []).find(r => r.institution_id === id)?.institutions)
  const dayOptions = Array.from({ length: daysInMonth(form.dobY, form.dobM) }, (_, i) => ({ value: i + 1, label: String(i + 1) }))
  const monthOptions = months.map((m, i) => ({ value: i + 1, label: m }))
  const thisYear = new Date().getFullYear()
  const yearOptions = Array.from({ length: MAX_SIGNUP_AGE - MIN_SIGNUP_AGE + 1 },
    (_, i) => thisYear - MIN_SIGNUP_AGE - i).map(y => ({ value: y, label: String(y) }))

  // ─── Study fields (Slice 2, behind MODULE_FLAGS.studentHub) ───────────────
  // Two shapes over the same four columns:
  //   • a university-level STUDENT edits their current studies under the institution the
  //     gate already requires; the end year may be blank ("still studying").
  //   • ANYONE ELSE may add a PAST university — the alumni case. student_level stays NULL
  //     for a non-student (profiles_student_level_coupling_check), and the institution is
  //     held by the end year alone (the third arm), so all three of university, start and
  //     graduation year are required together. Not offered in the wizard: signup does not
  //     ask a non-student about university.
  // A uni student who changes status keeps their institution in the form, so it reappears
  // here as a past university to complete or remove — never silently dropped on Save.
  // ─── Education, derived ────────────────────────────────────────────────────
  //
  // "Currently studying" holds AT MOST ONE row, and that is not a UI convention:
  // student_education_one_open_per_user is a partial unique index over (user_id) WHERE
  // study_end_year IS NULL. The section mirrors the constraint rather than inventing its
  // own rule, which is why `current` is a single row and not a list.
  //
  // The old shape — one institution on `profiles`, shown as "current studies" for a
  // university student and "past university" for everyone else — is gone. An enrolment is
  // no longer a property of the person's CURRENT status: a graduate who now works keeps
  // their degrees, and a working person can add one. So this section is shown to every
  // completed profile, not only to students.
  const { current: currentEnrol, past: pastEnrol } = splitEnrolments(enrolments ?? [])
  // ─── ONE CONDITION, BOTH SURFACES, AND `isComplete` IS NOT IT ──────────────
  //
  // This read `MODULE_FLAGS.studentHub && isComplete` until 2026-09-20, while the opt-in
  // switch below read the flag alone. They disagree for exactly one value —
  // profiles.profile_completed_at — and that is reachable: App.js's gate only fires for
  // `profile.role === 'customer'` and never for a guest, so a provider, organizer or
  // estate_agent with a null profile_completed_at lands on this screen with the switch
  // live and the education section GONE. They could turn listing on and off and never
  // see, edit or remove the enrolment behind it.
  //
  // Fixed in this direction on purpose. Gating the SWITCH on isComplete instead would
  // strand anyone already listed with no way to turn it off, which is worse than the bug:
  // a consent control you cannot withdraw is not a consent control.
  //
  // isComplete was presumably here to keep education UI out of a half-finished profile —
  // but ProfileSetupScreen owns that, and the profiles that actually reach THIS screen
  // incomplete are precisely the ones that need the section.
  const showEducation = MODULE_FLAGS.studentHub

  // ─── THE LIST SHOWS YOUR DISPLAY NAME, SO IT IS A PREREQUISITE ─────────────
  //
  // is_listed_student() requires `p.display_name IS NOT NULL`. Without one, writing
  // listing_opt_in = true succeeds, changes nothing, and leaves the switch reading ON
  // for somebody who is not on any list — a consent control reporting a state that is
  // not real. Read from savedForm, never from `form`: savedForm is what is IN the
  // database (set on load, and again on a successful save), so a name typed but not yet
  // saved does not unlock a switch whose effect depends on the saved row.
  const savedDob = savedForm?.dobY && savedForm?.dobM && savedForm?.dobD ? `${savedForm.dobY}-${pad(savedForm.dobM)}-${pad(savedForm.dobD)}` : null
  const hasDisplayName = !!(savedForm?.display_name ?? '').trim()
  // Adding a new CURRENT enrolment while one is open requires closing that one in the same
  // form — the index leaves no other order. See saveEnrolment.
  const draftNeedsClose = draft != null && draft.endYear == null &&
    currentEnrol != null && currentEnrol.id !== draft.id
  const listedCount = (enrolments ?? []).filter(r => r.listing_opt_in).length
  // is_listed_student() counts only enrolments at an institution that HAS a list: active and
  // not Other (20261095). With none, the switch would read ON and list nobody.
  const hasListableEnrolment = (enrolments ?? []).some(r =>
    r.institution_id !== OTHER_INSTITUTION_ID && r.institutions?.is_active === true)
  const studyYearMax = studyYearCeiling()
  const subjectOpts = [{ value: null, label: '—' }, ...subjectOptions(subjects, lang)]
  // A student may clear either year; a past university may not, so its lists carry no blank.
  const startYearOptions = [
    ...[{ value: null, label: '—' }],
    ...studyYearOptions(studyYearMax, STUDY_YEAR_MIN),
  ]
  const endYearOptions = [
    ...[{ value: null, label: t('pgStillStudying', lang) }],
    ...studyYearOptions(studyYearMax, draft?.startYear ?? STUDY_YEAR_MIN),
  ]

  if (loading) {
    return (
      <PageCanvas>
      <SafeAreaView style={s.safe}>
        <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
      </SafeAreaView>
      </PageCanvas>
    )
  }

  if (loadError) {
    return (
      <PageCanvas>
      <SafeAreaView style={s.safe}>
        <View style={s.center}>
          <Text style={{ fontSize: 32, marginBottom: 12 }}>⚠️</Text>
          <Text style={{ fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, textAlign: 'center', paddingHorizontal: 32 }}>
            {t('profileLoadError', lang)}
          </Text>
          <Button variant="text" title={t('back', lang)} onPress={onBack} style={{ marginTop: 20 }} />
        </View>
      </SafeAreaView>
      </PageCanvas>
    )
  }

  if (legalTab) {
    return <LegalScreen onBack={() => setLegalTab(null)} lang={lang} initialTab={legalTab} />
  }

  return (
    // ► edges INCLUDES 'bottom' FOR THE FOOTER. Without it the save button renders under
    //   the Android three-button navigation bar and cannot be tapped — the same failure
    //   the message composer had. ProfileSetupScreen's footer is the pattern this copies.
    // Under the floating tab bar (redesign tab) the bottom inset is inside the bar's footprint.
    <PageCanvas>
    <SafeAreaView style={s.safe} edges={underTabBar ? ['top'] : ['top', 'bottom']}>
      {REDESIGN && <SplashStatusBar style="dark" />}
      <KeyboardAwareForm>
        <ScrollView
          {...profileMem}
          ref={setScrollRef}
          contentContainerStyle={[s.container, underTabBar && { paddingBottom: tabFoot + FADE_H + 16 }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {underTabBar ? (
            // A tab root, like the guest Profile (components/shell/Settings.js): page title, no back.
            <Text style={elegant ? [s.pageTitle, headingFace(lang)] : s.pageTitle} accessibilityRole="header">{t('tabProfile', lang)}</Text>
          ) : (
            <View style={s.header}>
              <BackButton lang={lang} onPress={() => confirmLeave(onBack)} style={s.backBtn} />
              <Text style={s.title}>{t('profile', lang)}</Text>
              {/* Counterweight for the back button so the title stays centred. Save used to
                  live here as a text link; it is a full-width footer button now. */}
              <View style={s.headerSpacer} />
            </View>
          )}

          <View style={s.avatarSection}>
            <TouchableOpacity style={s.avatarWrap} onPress={() => { setAvatarError(null); setShowAvatarPicker(true) }} activeOpacity={0.8}
              accessibilityRole="button" accessibilityLabel={t('chooseAvatar', lang)}>
              <Avatar avatarUrl={avatarUrl} initials={initials} size={80} textSize={28} />
              <View style={s.avatarEditBadge}>
                <Feather name="edit-2" size={11} color="#fff" />
              </View>
            </TouchableOpacity>
            <Text style={sx.emailText}>{session.user.email ?? t('guestLabel', lang)}</Text>
            <View style={s.rolePill}>
              {(profile?.role ?? 'customer') === 'customer'
                ? <Text style={s.rolePillText}>{t('roleCustomer', lang)}</Text>
                : <Text style={s.rolePillTextRaw}>{profile?.role}</Text>}
            </View>
          </View>

          <Modal visible={showAvatarPicker} animationType="slide" transparent onRequestClose={() => setShowAvatarPicker(false)}>
            <TouchableOpacity style={s.modalBackdrop} activeOpacity={1} onPress={() => setShowAvatarPicker(false)} />
            <View style={s.modalSheet}>
              <View style={s.modalHandle} />
              <Text style={elegant ? [s.modalTitle, scale.heading, headingFace(lang)] : s.modalTitle}>{t('chooseAvatar', lang)}</Text>

              <TouchableOpacity style={s.uploadBtn} onPress={pickAndUploadPhoto} disabled={avatarUploading}>
                {avatarUploading
                  ? <ActivityIndicator color={colors.primary} />
                  : <>
                      <Feather name="camera" size={18} color={colors.primary} />
                      <Text style={s.uploadBtnText}>{t('uploadPhoto', lang)}</Text>
                    </>
                }
              </TouchableOpacity>

              {avatarError ? <Text style={s.avatarErrText}>{avatarError}</Text> : null}

              <Text style={s.modalSub}>{t('orPickAvatar', lang)}</Text>
              <View style={s.presetGrid}>
                {PRESET_AVATARS.map(av => (
                  <TouchableOpacity key={av.id} style={[s.presetItem, avatarUrl === `preset:${av.id}` && s.presetItemActive]} onPress={() => savePresetAvatar(av.id)}
                    accessibilityRole="button" accessibilityState={{ selected: avatarUrl === `preset:${av.id}` }}>
                    <View style={[s.presetCircle, { backgroundColor: av.bg }]}>
                      <Text style={s.presetEmoji}>{av.emoji}</Text>
                    </View>
                    {avatarUrl === `preset:${av.id}` && (
                      <View style={s.presetCheck}>
                        <Ionicons name="checkmark-circle" size={18} color={colors.primary} />
                      </View>
                    )}
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          </Modal>

          <View style={[s.memberCard, drop && { marginBottom: 24 }]}>
            <View style={s.memberCardTop}>
              <View>
                <Text style={s.memberLabel}>{t('membershipId', lang)}</Text>
                <Text style={s.memberId}>{memberId}</Text>
              </View>
              <View style={s.qrPlaceholder}>
                <Text style={s.qrIcon}>▦</Text>
              </View>
            </View>
            <Text style={s.memberSub}>{t('discountQrSoon', lang)}</Text>
          </View>

          {drop ? (
            <DropRow title={t('personalInfo', lang)} titleStyle={drop.titleStyle} summary={(savedForm?.display_name ?? '').trim()}
              open={personalOpen} onPress={togglePersonal} />
          ) : (
          <TouchableOpacity style={s.accordionHeader} onPress={togglePersonal} activeOpacity={0.7}
            accessibilityRole="button" accessibilityState={{ expanded: personalOpen }} accessibilityLabel={t('personalInfo', lang)}>
            <Text style={sx.accordionTitle}>{t('personalInfo', lang)}</Text>
            <Ionicons name={personalOpen ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textSecondary} />
          </TouchableOpacity>
          )}
          {personalOpen && (
            <View style={drop && { paddingTop: 4, paddingBottom: 16 }}>
              <Text style={sx.sectionHint}>{t('profileDetailsHint', lang)}</Text>

              <View style={s.fieldGroup}>
                <Text style={s.fieldLabel}>{t('pgFirstName', lang)}</Text>
                <TextInput
                  style={s.input}
                  value={form.first_name}
                  textContentType="givenName" autoComplete="given-name"
                  onChangeText={set('first_name')}
                  autoCapitalize="words"
                  autoCorrect={false}
                  placeholderTextColor={colors.textSecondary}
                />
              </View>

              <View style={s.fieldGroup}>
                <Text style={s.fieldLabel}>{t('pgLastName', lang)}</Text>
                <TextInput
                  style={s.input}
                  value={form.last_name}
                  textContentType="familyName" autoComplete="family-name"
                  onChangeText={set('last_name')}
                  autoCapitalize="words"
                  autoCorrect={false}
                  placeholderTextColor={colors.textSecondary}
                />
              </View>

              {/* Same availability UX as the wizard, from the same module — debounced
                  check, three suggestions, the reserved message with its support link.
                  A bare rejection is worse here than in the wizard: this is not a
                  first-run screen, so the user already HAS a name and is being told it
                  cannot be what they just typed. */}
              <View style={s.fieldGroup}>
                <Text style={s.fieldLabel}>{t('pgDisplayName', lang)}</Text>
                <TextInput
                  style={s.input}
                  value={form.display_name}
                  onChangeText={set('display_name')}
                  autoCapitalize="none"
                  autoCorrect={false}
                  maxLength={DISPLAY_NAME_MAX}
                  placeholderTextColor={colors.textSecondary}
                />
                <NameFeedback state={nameState} lang={lang} onPick={n => set('display_name')(n)} />
                <Text style={sx.fieldHint}>{t('pgDisplayNameHint', lang)}</Text>
              </View>

              <View style={s.fieldGroup}>
                <Text style={s.fieldLabel}>{isCustomer ? t('pgDobOptional', lang) : t('pgDob', lang)}</Text>
                <View ref={dobRowRef} collapsable={false} style={s.dobRow}>
                  <TouchableOpacity style={[s.pickerBtn, { flex: 1 }]} onPress={() => setPicker('day')} activeOpacity={0.7}>
                    <Text style={[s.pickerBtnText, !form.dobD && s.pickerBtnPlaceholder]} numberOfLines={1}>
                      {form.dobD ? String(form.dobD) : t('pgDay', lang)}
                    </Text>
                    <Feather name="chevron-down" size={14} color={colors.textSecondary} />
                  </TouchableOpacity>
                  <TouchableOpacity style={[s.pickerBtn, { flex: 1 }]} onPress={() => setPicker('month')} activeOpacity={0.7}>
                    <Text style={[s.pickerBtnText, !form.dobM && s.pickerBtnPlaceholder]} numberOfLines={1}>
                      {form.dobM ? months[form.dobM - 1] : t('pgMonth', lang)}
                    </Text>
                    <Feather name="chevron-down" size={14} color={colors.textSecondary} />
                  </TouchableOpacity>
                  <TouchableOpacity style={[s.pickerBtn, { flex: 1 }]} onPress={() => setPicker('year')} activeOpacity={0.7}>
                    <Text style={[s.pickerBtnText, !form.dobY && s.pickerBtnPlaceholder]} numberOfLines={1}>
                      {form.dobY ? String(form.dobY) : t('pgYear', lang)}
                    </Text>
                    <Feather name="chevron-down" size={14} color={colors.textSecondary} />
                  </TouchableOpacity>
                </View>
                {needsAgeTick && (
                  <TouchableOpacity style={s.termsRow} onPress={() => setAgeOk(v => !v)} activeOpacity={0.7}
                    accessibilityRole="checkbox" accessibilityState={{ checked: ageOk }}>
                    <View style={[s.checkbox, ageOk && s.checkboxOn]}>
                      {ageOk && <Feather name="check" size={14} color="#fff" />}
                    </View>
                    <Text style={sx.termsText}>{t('pgAgeConfirm', lang).replace('{age}', MIN_SIGNUP_AGE)}</Text>
                  </TouchableOpacity>
                )}
              </View>

              <View style={s.fieldGroup}>
                <Text style={s.fieldLabel}>{isCustomer ? t('pgNationalityOptional', lang) : t('pgNationality', lang)}</Text>
                <TouchableOpacity style={s.pickerBtn} onPress={() => setPicker('nat')} activeOpacity={0.7}>
                  <Text style={[s.pickerBtnText, !form.nationality && s.pickerBtnPlaceholder]}>
                    {form.nationality ? getNatLabel(form.nationality, lang) : t('selectNationality', lang)}
                  </Text>
                  <Feather name="chevron-down" size={16} color={colors.textSecondary} />
                </TouchableOpacity>
              </View>

              <View style={s.fieldGroup}>
                <Text style={s.fieldLabel}>{t('pgPhone', lang)}</Text>
                <View style={s.phoneRow}>
                  <TouchableOpacity style={s.ccBtn} onPress={() => setPicker('cc')}>
                    <Text style={s.ccBtnText}>{selectedCC}</Text>
                    <Feather name="chevron-down" size={13} color={colors.textSecondary} />
                  </TouchableOpacity>
                  <TextInput
                    style={s.phoneInput}
                    value={form.phone}
                    textContentType="telephoneNumber" autoComplete="tel"
                    onChangeText={set('phone')}
                    placeholder="555 000 00 00"
                    placeholderTextColor={colors.textSecondary}
                    keyboardType="phone-pad"
                    maxLength={15}
                  />
                </View>
              </View>

              <View style={s.fieldGroup}>
                <Text style={s.fieldLabel}>{t('pgRegion', lang)}</Text>
                <TouchableOpacity style={s.pickerBtn} onPress={() => setPicker('region')} activeOpacity={0.7}>
                  <Text style={[s.pickerBtnText, !form.region && s.pickerBtnPlaceholder]}>
                    {form.region ? t(REGION_LABEL_KEY[form.region], lang) : '—'}
                  </Text>
                  <Feather name="chevron-down" size={16} color={colors.textSecondary} />
                </TouchableOpacity>
              </View>

              <View style={s.fieldGroup}>
                <Text style={s.fieldLabel}>{t('pgResidentStatus', lang)}</Text>
                <TouchableOpacity style={s.pickerBtn} onPress={() => setPicker('status')} activeOpacity={0.7}>
                  <Text style={[s.pickerBtnText, !form.resident_status && s.pickerBtnPlaceholder]}>
                    {form.resident_status ? t(RESIDENT_STATUS_LABEL_KEY[form.resident_status], lang) : '—'}
                  </Text>
                  <Feather name="chevron-down" size={16} color={colors.textSecondary} />
                </TouchableOpacity>
              </View>

              {form.resident_status === 'student' && (
                <View style={s.fieldGroup}>
                  <Text style={s.fieldLabel}>{t('pgStudentLevel', lang)}</Text>
                  <TouchableOpacity style={s.pickerBtn} onPress={() => setPicker('level')} activeOpacity={0.7}>
                    <Text style={[s.pickerBtnText, !form.student_level && s.pickerBtnPlaceholder]}>
                      {form.student_level ? t(STUDENT_LEVEL_LABEL_KEY[form.student_level], lang) : '—'}
                    </Text>
                    <Feather name="chevron-down" size={16} color={colors.textSecondary} />
                  </TouchableOpacity>
                </View>
              )}

              {showEducation && (
                <View style={s.eduSection}>
                  {/* ─── CURRENTLY STUDYING — at most one, and the DATABASE says so ───
                      student_education_one_open_per_user is a partial unique index over
                      (user_id) WHERE study_end_year IS NULL. This renders one row or none
                      because a second is impossible, not because the design prefers it. */}
                  <Text style={s.eduGroupLabel}>{t('eduCurrentTitle', lang)}</Text>
                  {enrolments === null ? (
                    <ActivityIndicator color={colors.primary} style={s.eduLoading} />
                  ) : currentEnrol ? (
                    <EnrolmentRow
                      row={currentEnrol} lang={lang} subjects={subjects}
                      onEdit={() => { setEduError(null); setDraft(draftFromRow(currentEnrol)) }}
                      onRemove={() => { setEduError(null); setRemoving(currentEnrol) }}
                      disabled={eduBusy || draft != null}
                    />
                  ) : (
                    <Text style={s.eduEmpty}>{t('eduNoCurrent', lang)}</Text>
                  )}

                  <Text style={[s.eduGroupLabel, s.eduGroupLabelSpaced]}>{t('eduPastTitle', lang)}</Text>
                  {enrolments !== null && pastEnrol.length === 0 && (
                    <Text style={s.eduEmpty}>{t('eduNoPast', lang)}</Text>
                  )}
                  {pastEnrol.map(row => (
                    <EnrolmentRow
                      key={row.id} row={row} lang={lang} subjects={subjects}
                      onEdit={() => { setEduError(null); setDraft(draftFromRow(row)) }}
                      onRemove={() => { setEduError(null); setRemoving(row) }}
                      disabled={eduBusy || draft != null}
                    />
                  ))}

                  {/* ─── REMOVE, WITH THE COST STATED BEFORE THE TAP ───────────────
                      Removing the last LISTED enrolment is not a tidy-up: is_listed_student()
                      is what start_conversation and send_message consult, so the threads
                      this person is already in stop accepting messages. They stay readable.
                      That has to be on screen before the confirm, not discovered after. */}
                  {removing && (
                    <View style={s.eduConfirm}>
                      <Text style={s.eduConfirmText}>
                        {removing.listing_opt_in && listedCount === 1
                          ? t('eduRemoveWarnLastListed', lang)
                          : t('eduRemoveWarn', lang)}
                      </Text>
                      <View style={s.eduConfirmRow}>
                        <TouchableOpacity style={s.eduCancelBtn} onPress={() => setRemoving(null)} disabled={eduBusy}>
                          <Text style={s.eduCancelText}>{t('cancel', lang)}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={s.eduRemoveBtn} onPress={() => removeEnrolment(removing)} disabled={eduBusy}>
                          <Text style={s.eduRemoveText}>{t('eduRemoveConfirm', lang)}</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  )}

                  {!draft && !removing && (
                    <TouchableOpacity
                      style={s.eduAddBtn}
                      onPress={() => { setEduError(null); setDraft({ level: 'university', startYear: null, endYear: null, subjectId: null, institutionId: null, country: TRNC_NATIONALITY_CODE }) }}
                      activeOpacity={0.7}
                    >
                      <Feather name="plus" size={16} color={colors.primary} />
                      <Text style={s.eduAddText}>{t('eduAdd', lang)}</Text>
                    </TouchableOpacity>
                  )}

                  {draft && (
                    <View style={s.eduDraft}>
                      <View style={s.fieldGroup}>
                        <Text style={s.fieldLabel}>{t('pgInstitutionCountry', lang)}</Text>
                        <TouchableOpacity style={s.pickerBtn} onPress={() => setPicker('instCountry')} activeOpacity={0.7}>
                          <Text style={s.pickerBtnText} numberOfLines={1}>{countryLabel(draft.country, lang)}</Text>
                          <Feather name="chevron-down" size={16} color={colors.textSecondary} />
                        </TouchableOpacity>
                      </View>
                      <View style={s.fieldGroup}>
                        <Text style={s.fieldLabel}>{t('pgInstitution', lang)}</Text>
                        <TouchableOpacity style={s.pickerBtn}
                          onPress={() => { if (instList.failed) instList.retry(); setPicker('inst') }} activeOpacity={0.7}>
                          <Text style={[s.pickerBtnText, !draft.institutionId && s.pickerBtnPlaceholder]} numberOfLines={1}>
                            {instLabelFor(draft.institutionId) || t('pgInstitutionSearch', lang)}
                          </Text>
                          <Feather name="chevron-down" size={16} color={colors.textSecondary} />
                        </TouchableOpacity>
                      </View>
                      <View style={s.fieldGroup}>
                        <Text style={s.fieldLabel}>{t('pgStudentLevel', lang)}</Text>
                        <TouchableOpacity style={s.pickerBtn} onPress={() => setPicker('eduLevel')} activeOpacity={0.7}>
                          <Text style={s.pickerBtnText}>{t(STUDENT_LEVEL_LABEL_KEY[draft.level], lang)}</Text>
                          <Feather name="chevron-down" size={16} color={colors.textSecondary} />
                        </TouchableOpacity>
                      </View>
                      <View style={s.fieldGroup}>
                        <Text style={s.fieldLabel}>{t('pgStudyStart', lang)}</Text>
                        <TouchableOpacity style={s.pickerBtn} onPress={() => setPicker('startYear')} activeOpacity={0.7}>
                          <Text style={[s.pickerBtnText, !draft.startYear && s.pickerBtnPlaceholder]}>
                            {draft.startYear ? String(draft.startYear) : '—'}
                          </Text>
                          <Feather name="chevron-down" size={16} color={colors.textSecondary} />
                        </TouchableOpacity>
                      </View>
                      {/* study_end_year IS NULL is the whole definition of "current", so this
                          one field is what decides which section the row lands in. The picker
                          is disabled without a start year because
                          student_education_years_order_check requires one under any end. */}
                      <View style={s.fieldGroup}>
                        <Text style={s.fieldLabel}>{t('pgStudyEnd', lang)}</Text>
                        <TouchableOpacity
                          style={[s.pickerBtn, !draft.startYear && { opacity: 0.45 }]}
                          onPress={() => setPicker('endYear')} disabled={!draft.startYear} activeOpacity={0.7}
                        >
                          <Text style={s.pickerBtnText}>
                            {draft.endYear ? String(draft.endYear) : t('pgStillStudying', lang)}
                          </Text>
                          <Feather name="chevron-down" size={16} color={colors.textSecondary} />
                        </TouchableOpacity>
                      </View>
                      <View style={s.fieldGroup}>
                        <Text style={s.fieldLabel}>{t('pgPastSubject', lang)}</Text>
                        <TouchableOpacity style={s.pickerBtn} onPress={() => setPicker('subject')} activeOpacity={0.7}>
                          <Text style={[s.pickerBtnText, !draft.subjectId && s.pickerBtnPlaceholder]} numberOfLines={1}>
                            {subjectOpts.find(o => o.value === draft.subjectId && o.value)?.label || t('pgSubjectSearch', lang)}
                          </Text>
                          <Feather name="chevron-down" size={16} color={colors.textSecondary} />
                        </TouchableOpacity>
                      </View>

                      {/* ► THE INDEX LEAVES NO OTHER ORDER. Starting somewhere new while an
                          enrolment is still open means closing that one first, so the year
                          is collected HERE rather than discovered as a failed write. */}
                      {draftNeedsClose && (
                        <View style={s.fieldGroup}>
                          <Text style={s.fieldLabel}>
                            {t('eduCloseCurrentLabel', lang).replace('{uni}', institutionLabel(currentEnrol.institutions))}
                          </Text>
                          <TouchableOpacity style={s.pickerBtn} onPress={() => setPicker('closeYear')} activeOpacity={0.7}>
                            <Text style={[s.pickerBtnText, !draft.closeYear && s.pickerBtnPlaceholder]}>
                              {draft.closeYear ? String(draft.closeYear) : '—'}
                            </Text>
                            <Feather name="chevron-down" size={16} color={colors.textSecondary} />
                          </TouchableOpacity>
                          <Text style={sx.fieldHint}>{t('eduCloseCurrentHint', lang)}</Text>
                        </View>
                      )}

                      <View style={s.eduConfirmRow}>
                        <TouchableOpacity style={s.eduCancelBtn} onPress={() => { setDraft(null); setEduError(null) }} disabled={eduBusy}>
                          <Text style={s.eduCancelText}>{t('cancel', lang)}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity style={s.eduSaveBtn} onPress={saveEnrolment} disabled={eduBusy}>
                          {eduBusy ? <ActivityIndicator color={colors.surface} />
                                   : <Text style={s.eduSaveText}>{t('eduSave', lang)}</Text>}
                        </TouchableOpacity>
                      </View>
                    </View>
                  )}

                  {eduError && <Text style={s.errorText}>{t(eduError, lang)}</Text>}
                </View>
              )}

              {error && <Text style={s.errorText}>{error}</Text>}
            </View>
          )}

          {ROUTE_MEDALS_LIVE && (
            <OwnRouteBadges session={session} lang={lang} drop={drop} sectionStyle={s.marketingSection}
              titleStyle={sectionTitle} rowStyle={s.marketingRow} labelStyle={sx.marketingLabel} hintStyle={sx.fieldHint} />
          )}

          {EVENTS_SOCIAL && (
            <MyPlans session={session} lang={lang} drop={drop} sectionStyle={s.marketingSection}
              titleStyle={sectionTitle} hintStyle={sx.fieldHint} onOpenEvent={onOpenEvent} />
          )}

          {/* Events organiser: Etkinliklerim. App passes the handler only while EVENTS_ORGANISER is on; customers only (provider accounts untouched). */}
          {!!onOpenMyEvents && isCustomer && (
            <EventsOrganiserRow session={session} lang={lang} drop={drop} sectionStyle={s.marketingSection} titleStyle={sectionTitle} onOpen={onOpenMyEvents} onOpenHub={onOpenOrgHub} onOpenLink={onOpenOrgLink} onAddDob={() => showDobField()}
              ready={!!savedForm} dob={savedDob} />
          )}

          {CHECKINS && (
            <MyCheckins session={session} lang={lang} drop={drop} sectionStyle={s.marketingSection}
              titleStyle={sectionTitle} rowStyle={s.marketingRow} labelStyle={sx.marketingLabel} hintStyle={sx.fieldHint} />
          )}

          {!!onOpenDraw && !!drop && <DrawProfileRow session={session} lang={lang} birthDate={savedForm ? savedDob : undefined} drop={drop} onOpen={onOpenDraw} sectionStyle={s.marketingSection} titleStyle={sectionTitle} rowStyle={s.marketingRow} labelStyle={sx.marketingLabel} />}

          {/* Müze Pasaportu: stamps come from the check-ins above, so it lives under the same gate. */}
          {CHECKINS && (
            <MuseumPassport session={session} lang={lang} drop={drop} sectionStyle={s.marketingSection}
              titleStyle={sectionTitle} hintStyle={sx.fieldHint} />
          )}

          {/* Bandabuliya: İlanlarım. App passes the handler only while MARKETPLACE is on (dev / Preview until go-live). */}
          {!!onOpenMyListings && !isGuest(session) && (
            <ProfileSection id="listings" drop={drop} title={t('menuMarketplace', lang)} sectionStyle={s.marketingSection} titleStyle={sectionTitle}>
              <Text style={sx.fieldHint}>{t('mkTagline', lang)}</Text>
              <TouchableOpacity style={[s.marketingRow, drop && { minHeight: TAP }]} onPress={onOpenMyListings} accessibilityRole="button" activeOpacity={0.7}>
                <Text style={sx.marketingLabel}>{t('mkMine', lang)}</Text>
                <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
              </TouchableOpacity>
            </ProfileSection>
          )}

          {MODULE_FLAGS.studentHub && (
            <ProfileSection id="student" drop={drop} title={t('menuStudentHub', lang)} sectionStyle={s.marketingSection} titleStyle={sectionTitle}
              summary={canSee === null ? null : t(canSee ? 'profileListed' : 'profileNotListed', lang)}>
              <View style={s.marketingRow}>
                <Text style={sx.marketingLabel}>{t('pgListingOptIn', lang)}</Text>
                <Switch
                  value={listingOn}
                  onValueChange={toggleListing}
                  // Nothing to write to until an enrolment exists — the opt-in is a column
                  // on student_education, one per row, not a property of the person.
                  disabled={listingBusy || !enrolments?.length || !hasDisplayName || (!listingOn && !hasListableEnrolment)}
                  trackColor={{ true: colors.primary }}
                  thumbColor="#fff"
                  accessibilityLabel={t('pgListingOptIn', lang)}
                />
              </View>
              {/* ► "NO ENROLMENTS" AND "OPT-IN OFF" ARE THE SAME STATE TO THE DATABASE.
                  can_see_student_lists() requires at least one row with listing_opt_in, so
                  a person with no enrolments and a person with the switch off are equally
                  locked out — and telling them apart on screen would be inventing a
                  distinction the gate does not make. The hint explains what to DO, which is
                  the only part that actually differs. */}
              {/* ► DISPLAY NAME FIRST, because it is the prerequisite the person is least
                     likely to guess and because it is the one case where the switch can
                     read ON while the answer is no: listing_opt_in may already be true on
                     the row, and is_listed_student() still returns false without a name.
                     This sentence is what makes that ON non-deceptive — it says plainly
                     that they do not appear and what to do about it. */}
              {!hasDisplayName ? (
                <Text style={sx.fieldHint}>{t('eduListingNeedsDisplayName', lang)}</Text>
              ) : !enrolments?.length ? (
                <Text style={sx.fieldHint}>{t('eduListingNeedsEnrolment', lang)}</Text>
              ) : !hasListableEnrolment ? (
                <Text style={sx.fieldHint}>{t('eduListingNeedsRealUni', lang)}</Text>
              ) : !listingOn ? (
                <Text style={sx.fieldHint}>{t('eduListingOffHint', lang)}</Text>
              ) : null}
              {/* ► WHAT TURNING IT ON ACTUALLY DOES, IN BOTH STATES.
                  Until 2026-09-20 the ON state rendered NOTHING and toggleListing writes
                  immediately with no confirmation, so the only thing a person saw at the
                  moment of becoming visible was the label — "Show me in my university's
                  student list" — which names a list and none of what is on it.
                  The privacy policy discloses it; a policy is not where consent happens.
                  This is, so it is shown BEFORE the decision as well as after: a sentence
                  that only appears once you have already flipped the switch is a receipt,
                  not a disclosure.
                  The list is the union of what get_student_list (6 columns) and
                  get_student_profile (8) return — the profile page is one tap from the
                  list and adds university and study level, which is exactly the pair the
                  policy itself got wrong before this. If either RETURNS TABLE changes,
                  this sentence is the other half of that edit. */}
              {hasDisplayName && hasListableEnrolment ? (
                <Text style={sx.fieldHint}>{ROUTE_MEDALS_LIVE ? t('eduListingDisclosureBadges', lang) : t('eduListingDisclosure', lang)}</Text>
              ) : null}
            </ProfileSection>
          )}

          {blocks.length > 0 && (
            <ProfileSection id="blocked" drop={drop} title={t('blockedPeople', lang)} summary={localDigits(blocks.length, lang)}
              sectionStyle={s.blockedSection} titleStyle={sectionTitle}>
              {/* "Blocked reviewers" until 20261029 — this list now also holds people
                  blocked from a profile page or a conversation, so the heading had to
                  stop naming one of the two ways in. */}
              {/* ► AN UNNAMED ROW SAYS WHY IT IS UNNAMED. A bare date reads as a bug —
                      three identical rows and no way to tell them apart. The reason is
                      real and the user will accept it once told: reviews carry no name,
                      so we have none to show. Saying so turns a broken-looking row into
                      an honest one, and it is the only thing that makes the remaining
                      ambiguity tolerable rather than mysterious. */}
              {blocks.map(b => {
                const named = b.origin === 'person' && !!b.display_name
                return (
                  <View key={b.blocked_id} style={s.blockedRow}>
                    {named ? (
                      <View style={s.blockedWho}>
                        <Avatar avatarUrl={b.avatar_url} initials={(b.display_name[0] ?? '?').toUpperCase()} size={32} textSize={13} />
                        <View style={s.blockedWhoBody}>
                          <Text style={s.blockedName} numberOfLines={1}>{b.display_name}</Text>
                          <Text style={s.blockedLabel}>
                            {t('blockedOn', lang).replace('{d}', new Date(b.created_at).toLocaleDateString(dateLocale(lang), { dateStyle: 'medium' }))}
                          </Text>
                        </View>
                      </View>
                    ) : (
                      <View style={s.blockedWhoBody}>
                        <Text style={s.blockedName} numberOfLines={2}>{t('blockedReviewerTitle', lang)}</Text>
                        <Text style={s.blockedLabel}>
                          {t('blockedOn', lang).replace('{d}', new Date(b.created_at).toLocaleDateString(dateLocale(lang), { dateStyle: 'medium' }))}
                        </Text>
                        <Text style={s.blockedHint}>{t('blockedReviewerHint', lang)}</Text>
                      </View>
                    )}
                    <TouchableOpacity style={s.unblockBtn} onPress={() => unblock(b.blocked_id)}>
                      <Text style={s.unblockText}>{t('unblock', lang)}</Text>
                    </TouchableOpacity>
                  </View>
                )
              })}
            </ProfileSection>
          )}

          {/* Optional and withdrawable, in the one place a user goes looking for a
              setting. It ships WITH the opt-in rather than after it: an opt-in whose
              off switch is scheduled for a later release is not a consent, and the
              wizard's hint already promises this row exists. */}
          {TERMS_CHECKBOX_LIVE && (
            <ProfileSection id="offers" drop={drop} title={t('marketingSectionTitle', lang)} sectionStyle={s.marketingSection} titleStyle={sectionTitle}
              summary={weekendOn === null ? null : tCount('profileSwitchesOn', (marketingOn ? 1 : 0) + (weekendOn ? 1 : 0), lang)}>
              <View style={s.marketingRow}>
                <Text style={sx.marketingLabel}>{t('pgMarketingOptIn', lang)}</Text>
                <Switch
                  value={marketingOn}
                  onValueChange={toggleMarketing}
                  disabled={marketingBusy}
                  trackColor={{ true: colors.primary }}
                  thumbColor="#fff"
                  accessibilityLabel={t('pgMarketingOptIn', lang)}
                />
              </View>
              {weekendOn !== null && (<>
                {/* Whole row flips it, as in Android Settings (Berke, 22 Dec: weekend picks
                    only). The consent and privacy switches stay switch-only on purpose: a
                    stray tap on their label must not change a consent. */}
                <TouchableOpacity
                  style={s.marketingRow}
                  onPress={() => toggleWeekend(!weekendOn)}
                  disabled={weekendBusy}
                  activeOpacity={press.small}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: weekendOn, disabled: weekendBusy }}
                  accessibilityLabel={t('weekendDigestOptIn', lang)}
                >
                  <Text style={sx.marketingLabel}>{t('weekendDigestOptIn', lang)}</Text>
                  <Switch
                    value={weekendOn}
                    onValueChange={toggleWeekend}
                    disabled={weekendBusy}
                    trackColor={{ true: colors.primary }}
                    thumbColor="#fff"
                    importantForAccessibility="no-hide-descendants"
                    accessibilityElementsHidden
                  />
                </TouchableOpacity>
                <Text style={sx.fieldHint}>{t('weekendDigestHint', lang)}</Text>
              </>)}
            </ProfileSection>
          )}

          {drop && <DropEnd />}

          {/* Redesign: Profil is the one settings place. App.js passes the grouped rows
              (Tercihler · Destek · Yasal · Hesap); Legal then mounts only in App.js, and
              sign-out asks first. The delete modal below is still this screen's. */}
          {settingsSlot ? settingsSlot({ onDeleteAccount: () => { setDeleteError(null); setDeleteConfirmVisible(true) } }) : (<>
          <View style={s.legalRow}>
            <TouchableOpacity onPress={() => setLegalTab('privacy')}>
              <Text style={sx.legalLink}>{t('privacyPolicy', lang)}</Text>
            </TouchableOpacity>
            <Text style={s.legalDot}>·</Text>
            <TouchableOpacity onPress={() => setLegalTab('terms')}>
              <Text style={sx.legalLink}>{t('termsOfService', lang)}</Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity style={s.signOutBtn} onPress={() => signOutThisDevice()}>
            <Text style={s.signOutText}>{t('signOut', lang)}</Text>
          </TouchableOpacity>

          <TouchableOpacity style={s.deleteAccountBtn} onPress={() => { setDeleteError(null); setDeleteConfirmVisible(true) }}>
            <Text style={s.deleteAccountText}>{t('deleteAccount', lang)}</Text>
          </TouchableOpacity>
          </>)}

          <ConfirmDialog
            visible={deleteConfirmVisible}
            title={t('deleteAccountTitle', lang)}
            message={t('deleteAccountWarning', lang)}
            actions={[{ label: t('deleteAccountConfirmBtn', lang), onPress: deleteAccount, variant: 'danger', loading: deleting }]}
            error={deleteError}
            onCancel={() => { if (!deleting) setDeleteConfirmVisible(false) }}
            lang={lang}
          />

          {/* One shared SearchModal per field, replacing the two bespoke Modal+FlatList
              pickers this screen used to carry. The wizard already renders seven of these
              over the same vocabularies; a second implementation on the screen that edits
              the same columns is the drift class this repo keeps paying for. Selecting a
              resident status other than 'student' clears the level in the SAME setForm
              call. Education has its own pickers further down, writing to the DRAFT — the
              institution is no longer a field on this form at all. */}
          <SearchModal lang={lang} visible={picker === 'day'} title={t('pgDay', lang)} options={dayOptions}
            value={form.dobD} onSelect={v => { set('dobD')(v); setPicker(null) }} onClose={() => setPicker(null)}
            onClear={isCustomer ? () => { setForm(f => ({ ...f, dobY: null, dobM: null, dobD: null })); setPicker(null) } : undefined} />
          <SearchModal lang={lang} visible={picker === 'month'} title={t('pgMonth', lang)} options={monthOptions}
            value={form.dobM} onSelect={v => { set('dobM')(v); setPicker(null) }} onClose={() => setPicker(null)}
            onClear={isCustomer ? () => { setForm(f => ({ ...f, dobY: null, dobM: null, dobD: null })); setPicker(null) } : undefined} />
          <SearchModal lang={lang} visible={picker === 'year'} title={t('pgYear', lang)} options={yearOptions}
            value={form.dobY} onSelect={v => { set('dobY')(v); setPicker(null) }} onClose={() => setPicker(null)}
            onClear={isCustomer ? () => { setForm(f => ({ ...f, dobY: null, dobM: null, dobD: null })); setPicker(null) } : undefined} />
          <SearchModal lang={lang} visible={picker === 'nat'} searchable title={t('pgNationality', lang)}
            searchPlaceholder={t('pgNationalitySearch', lang)} options={natOptions}
            value={form.nationality} onSelect={v => { set('nationality')(v); setPicker(null) }} onClose={() => setPicker(null)}
            onClear={isCustomer ? () => { set('nationality')(''); setPicker(null) } : undefined} />
          <SearchModal lang={lang} visible={picker === 'cc'} searchable title={t('pgPhoneCountry', lang)}
            searchPlaceholder={t('pgNationalitySearch', lang)} options={ccOptions}
            value={selectedCC} onSelect={v => { setSelectedCC(v); setPicker(null) }} onClose={() => setPicker(null)} />
          <SearchModal lang={lang} visible={picker === 'region'} title={t('pgRegion', lang)} options={regionOptions}
            value={form.region} onSelect={v => { set('region')(v); setPicker(null) }} onClose={() => setPicker(null)} />
          <SearchModal lang={lang} visible={picker === 'status'} title={t('pgResidentStatus', lang)} options={statusOptions}
            value={form.resident_status}
            onSelect={v => {
              setForm(f => ({
                ...f,
                resident_status: v,
                student_level: v === 'student' ? f.student_level : null,
                // The institution is not touched here: it lives on the enrolment rows, and
                // changing status no longer implies anything about where somebody studied.
                // graduate's end year keeps it through a status change.
              }))
              setPicker(null)
            }}
            onClose={() => setPicker(null)} />
          <SearchModal lang={lang} visible={picker === 'level'} title={t('pgStudentLevel', lang)} options={levelOptions}
            value={form.student_level}
            onSelect={v => {
              setForm(f => ({ ...f, student_level: v }))
              setPicker(null)
            }}
            onClose={() => setPicker(null)} />
          {/* Every education picker writes to the DRAFT, never to the profile form — the
              five columns those fields used to feed are not written by this screen any
              more. `pastInst` is gone with the past-university shape it belonged to. */}
          <SearchModal lang={lang} visible={picker === 'instCountry'} title={t('pgInstitutionCountry', lang)}
            options={countryOptions(lang)}
            value={draft?.country ?? null}
            // Other belongs to every country, so it survives a country change; a real
            // university does not.
            onSelect={v => {
              setDraft(d => ({ ...d, country: v,
                institutionId: d.country === v || d.institutionId === OTHER_INSTITUTION_ID ? d.institutionId : null }))
              setPicker(null)
            }}
            onClose={() => setPicker(null)} />
          <SearchModal lang={lang} visible={picker === 'inst'} searchable title={t('pgInstitution', lang)}
            searchPlaceholder={t('pgInstitutionSearch', lang)} options={instOptions}
            value={draft?.institutionId ?? null}
            onSelect={v => { setDraft(d => ({ ...d, institutionId: v })); setPicker(null) }}
            onClose={() => setPicker(null)} />
          <SearchModal lang={lang} visible={picker === 'eduLevel'} title={t('pgStudentLevel', lang)}
            options={levelOptions.filter(o => LEVELS.includes(o.value))}
            value={draft?.level ?? null}
            onSelect={v => { setDraft(d => ({ ...d, level: v })); setPicker(null) }}
            onClose={() => setPicker(null)} />
          <SearchModal lang={lang} visible={picker === 'subject'} searchable title={t('pgSubject', lang)}
            searchPlaceholder={t('pgSubjectSearch', lang)} options={subjectOpts}
            value={draft?.subjectId ?? null}
            onSelect={v => { setDraft(d => ({ ...d, subjectId: v })); setPicker(null) }}
            onClose={() => setPicker(null)} />
          <SearchModal lang={lang} visible={picker === 'startYear'} title={t('pgStudyStart', lang)} options={startYearOptions}
            value={draft?.startYear ?? null}
            onSelect={v => {
              // student_education_years_order_check: no end without a start, and no end
              // before it. Clearing the end year here rather than letting the write fail.
              setDraft(d => ({
                ...d,
                startYear: v,
                endYear: v == null || (d.endYear != null && d.endYear < v) ? null : d.endYear,
              }))
              setPicker(null)
            }}
            onClose={() => setPicker(null)} />
          <SearchModal lang={lang} visible={picker === 'endYear'} title={t('pgStudyEnd', lang)} options={endYearOptions}
            value={draft?.endYear ?? null}
            onSelect={v => { setDraft(d => ({ ...d, endYear: v })); setPicker(null) }}
            onClose={() => setPicker(null)} />
          <SearchModal lang={lang} visible={picker === 'closeYear'} title={t('pgStudyEnd', lang)}
            options={studyYearOptions(studyYearMax, currentEnrol?.study_start_year ?? STUDY_YEAR_MIN)}
            value={draft?.closeYear ?? null}
            onSelect={v => { setDraft(d => ({ ...d, closeYear: v })); setPicker(null) }}
            onClose={() => setPicker(null)} />
        </ScrollView>

        {/* ► THE PRIMARY ACTION IS A FULL-WIDTH BUTTON AT THE BOTTOM, as it is everywhere
            else in ADA. A text link in the top corner is easy to miss and hard to reach
            one-handed on a tall phone, and it was the only primary action in the app
            shaped that way. Style and structure copied from ProfileSetupScreen's footer —
            a flex sibling of the ScrollView inside KeyboardAwareForm, so the keyboard
            lifts it instead of covering it. */}
        {underTabBar ? (
          // Redesign tab: a normal kit button, shown only while there is something to save
          // (and for the "saved" flash), sitting just above the floating bar. A flex sibling
          // of the ScrollView inside KeyboardAwareForm, so the keyboard still lifts it; the
          // ScrollView ends above it, so nothing is ever hidden behind it.
          (hasChanges || saving || saved) && (
            <View style={[s.kitFooter, { marginBottom: tabFoot + 4 }]}>
              <Button title={saved && !hasChanges ? t('saved', lang) : t('save', lang)} onPress={save}
                loading={saving} disabled={saving || !hasChanges} fullWidth style={s.kitFooterBtn} />
            </View>
          )
        ) : (
        <View style={s.footer}>
          <TouchableOpacity
            style={[s.footerBtn, (!hasChanges || saving) && s.footerBtnOff]}
            onPress={save}
            disabled={saving || !hasChanges}
            activeOpacity={0.85}
            accessibilityRole="button"
          >
            {saving
              ? <ActivityIndicator color="#fff" />
              : <Text style={s.footerBtnText}>
                  {saved ? t('saved', lang) : t('save', lang)}
                </Text>}
          </TouchableOpacity>
        </View>
        )}
      </KeyboardAwareForm>
    </SafeAreaView>
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  safe:             { flex: 1 },
  center:           { flex: 1, justifyContent: 'center', alignItems: 'center' },
  container:        { paddingHorizontal: 16, paddingBottom: 48 },
  sectionHint:      { fontSize: 12.5, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, lineHeight: 18, marginBottom: 14 },
  fieldHint:        { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, lineHeight: 17, marginTop: 6 },
  dobRow:           { flexDirection: 'row', gap: 8 },
  termsRow:         { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 10, paddingVertical: 6, minHeight: TAP },
  checkbox:         { width: 24, height: 24, borderRadius: 7, borderWidth: 2, borderColor: colors.textSecondary,
                      backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  checkboxOn:       { backgroundColor: colors.primary, borderColor: colors.primary },
  termsText:        { flex: 1, fontSize: 13, lineHeight: 19, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage },

  header:           { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 16, paddingBottom: 20 },
  title:            { fontSize: 17, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  backBtn:          { flexDirection: 'row', alignItems: 'center', gap: 2 },
  headerSpacer:     { width: 52 },
  pageTitle:        { ...type.pageTitle, color: colors.textPrimary, paddingTop: 8, marginBottom: 16 },
  footer: {
    flexShrink: 0, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 8,
    borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.pageBase,
  },
  footerBtn: {
    backgroundColor: colors.primary, borderRadius: radius.md,
    paddingVertical: 15, alignItems: 'center', justifyContent: 'center', ...shadow,
  },
  footerBtnOff:     { backgroundColor: colors.border, shadowOpacity: 0, elevation: 0 },
  kitFooter:        { flexShrink: 0, paddingHorizontal: 16, paddingTop: 8 },
  kitFooterBtn:     { ...elevation.floating },
  footerBtnText:    { color: '#fff', fontSize: 15.5, fontFamily: 'Inter_700Bold' },

  avatarSection:    { alignItems: 'center', marginBottom: 24 },
  avatarWrap:       { marginBottom: 12, position: 'relative' },
  avatarEditBadge:  { position: 'absolute', bottom: 0, right: 0, width: 24, height: 24, borderRadius: 12, backgroundColor: colors.primary, justifyContent: 'center', alignItems: 'center', borderWidth: 2, borderColor: colors.card },
  emailText:        { fontSize: 14, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, marginBottom: 8 },
  rolePill:         { paddingHorizontal: 12, paddingVertical: 4, borderRadius: 20, backgroundColor: colors.primaryLight },
  rolePillText:     { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
  rolePillTextRaw:  { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.primary, textTransform: 'capitalize' },

  memberCard:       { backgroundColor: colors.primary, borderRadius: 20, padding: 20, marginBottom: 28, ...shadow },
  memberCardTop:    { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 },
  memberLabel:      { ...type.meta, fontFamily: font.semibold, color: colors.onPrimary, marginBottom: 6 },
  memberId:         { fontSize: 20, fontFamily: 'Inter_700Bold', color: '#fff', letterSpacing: 2 },
  memberSub:        { ...type.small, color: colors.onPrimary },
  qrPlaceholder:    { width: 48, height: 48, borderRadius: 8, backgroundColor: 'rgba(255,255,255,0.15)', justifyContent: 'center', alignItems: 'center' },
  qrIcon:           { fontSize: 24, color: '#fff' },

  sectionTitle:     { ...type.meta, fontFamily: font.semibold, color: colors.textSecondaryOnPage, marginBottom: 14, marginTop: 4 },
  accordionHeader:  { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 14, borderTopWidth: 1, borderTopColor: colors.border, marginTop: 4 },
  accordionTitle:   { ...type.rowTitle, color: colors.textPrimary },
  fieldGroup:       { marginBottom: 16 },
  fieldLabel:       { ...type.meta, fontFamily: font.semibold, color: colors.textSecondaryOnPage, marginBottom: 7 },
  input:            { borderWidth: 1.5, borderColor: colors.fieldBorder, borderRadius: 12, padding: 13, fontSize: 15, fontFamily: 'Inter_400Regular', backgroundColor: colors.surface, color: colors.textPrimary },
  pickerBtn:        { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderWidth: 1.5, borderColor: colors.fieldBorder, borderRadius: 12, padding: 13, backgroundColor: colors.surface },
  pickerBtnText:    { fontSize: 15, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  pickerBtnPlaceholder: { color: colors.textSecondary },

  blockedSection:   { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 16, marginTop: 8, marginBottom: 16 },
  blockedRow:       { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 10 },
  blockedWho:       { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 },
  blockedWhoBody:   { flex: 1, minWidth: 0 },
  blockedName:      { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  blockedHint:      { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, lineHeight: 17, marginTop: 3 },
  blockedLabel:     { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  unblockBtn:       { paddingHorizontal: 12, minHeight: TAP, justifyContent: 'center', borderRadius: 8, backgroundColor: colors.primaryLight },
  unblockText:      { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.primaryDark },
  errorText:        { fontFamily: 'Inter_400Regular', color: colors.dangerInkOnPage, fontSize: 13, marginBottom: 12 },
  marketingSection: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 16, marginTop: 8, marginBottom: 16 },
  marketingRow:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 14 },
  marketingLabel:   { flex: 1, fontSize: 13.5, fontFamily: 'Inter_400Regular', color: colors.textPrimary, lineHeight: 19 },
  legalRow:         { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, marginBottom: 16 },
  legalLink:        { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, textDecorationLine: 'underline' },
  legalDot:         { fontSize: 13, color: colors.textSecondaryOnPage },
  signOutBtn:       { borderWidth: 1.5, borderColor: colors.dangerInk, borderRadius: 12, padding: 15, alignItems: 'center' },
  signOutText:      { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.dangerInk },
  deleteAccountBtn: { alignItems: 'center', marginTop: 16, paddingVertical: 12 },
  deleteAccountText:{ fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, textDecorationLine: 'underline' },

  // Phone + country code
  phoneRow:         { flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderColor: colors.fieldBorder, borderRadius: 12, backgroundColor: colors.surface, overflow: 'hidden' },
  ccBtn:            { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 14, borderRightWidth: 1.5, borderRightColor: colors.fieldBorder },
  ccBtnText:        { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  phoneInput:       { flex: 1, padding: 14, fontSize: 16, fontFamily: 'Inter_400Regular', color: colors.textPrimary },

  // Avatar picker modal
  modalBackdrop:    { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  modalSheet:       { backgroundColor: colors.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, paddingBottom: 40 },
  modalHandle:      { width: 36, height: 4, borderRadius: 2, backgroundColor: colors.border, alignSelf: 'center', marginBottom: 20 },
  modalTitle:       { fontSize: 18, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 16, textAlign: 'center' },
  modalSub:         { ...type.meta, fontFamily: font.semibold, color: colors.textSecondary, marginTop: 20, marginBottom: 14, textAlign: 'center' },
  uploadBtn:        { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, borderWidth: 1.5, borderColor: colors.primary, borderRadius: 14, padding: 14 },
  uploadBtnText:    { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.primary },
  avatarErrText:    { fontSize: 12, fontFamily: 'Inter_400Regular', color: colors.dangerInk, textAlign: 'center', marginTop: 8 },
  presetGrid:       { flexDirection: 'row', flexWrap: 'wrap', gap: 12, justifyContent: 'center' },
  presetItem:       { position: 'relative' },
  presetItemActive: {},
  presetCircle:     { width: 64, height: 64, borderRadius: 32, justifyContent: 'center', alignItems: 'center' },
  presetEmoji:      { fontSize: 30 },
  presetCheck:      { position: 'absolute', bottom: -2, right: -2, backgroundColor: colors.bg, borderRadius: 10 },

  // Past university

  // ─── Education ─────────────────────────────────────────────────────────────
  eduSection:        { marginTop: 4 },
  eduGroupLabel:     { ...type.meta, fontFamily: font.semibold, color: colors.textSecondaryOnPage, marginBottom: 8 },
  eduGroupLabelSpaced: { marginTop: 20 },
  eduLoading:        { alignSelf: 'flex-start', marginBottom: 8 },
  eduEmpty:          { fontSize: 13, color: colors.textSecondaryOnPage, lineHeight: 19, marginBottom: 4 },
  eduRow:            { flexDirection: 'row', alignItems: 'center', gap: 0, paddingVertical: 10,
                       borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  eduRowBody:        { flex: 1, gap: 2 },
  eduRowTitle:       { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  eduRowMeta:        { fontSize: 12, color: colors.textSecondaryOnPage, lineHeight: 17 },
  eduRowAction:      { width: TAP, height: TAP, alignItems: 'center', justifyContent: 'center' },
  eduAddBtn:         { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12,
                       borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.primary,
                       minHeight: TAP, justifyContent: 'center' },
  eduAddText:        { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.primaryDark },   // on the ground: primary is 3.79 on pageTop
  eduDraft:          { marginTop: 12, paddingTop: 12,
                       borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  eduConfirm:        { marginTop: 12, padding: 12, borderRadius: radius.md, backgroundColor: colors.cardBg,
                       borderWidth: 1, borderColor: colors.border },
  eduConfirmText:    { fontSize: 13, color: colors.textPrimary, lineHeight: 19, marginBottom: 12 },
  eduConfirmRow:     { flexDirection: 'row', gap: 10, marginTop: 4 },
  eduCancelBtn:      { flex: 1, borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.fieldBorder,
                       minHeight: TAP, justifyContent: 'center', alignItems: 'center' },
  eduCancelText:     { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.textSecondaryOnPage },
  eduRemoveBtn:      { flex: 1, borderRadius: radius.md, backgroundColor: colors.dangerInk,
                       minHeight: TAP, justifyContent: 'center', alignItems: 'center' },
  eduRemoveText:     { fontSize: 14, fontFamily: 'Inter_700Bold', color: '#fff' },
  eduSaveBtn:        { flex: 1, borderRadius: radius.md, backgroundColor: colors.primary,
                       minHeight: TAP, justifyContent: 'center', alignItems: 'center' },
  eduSaveText:       { fontSize: 14, fontFamily: 'Inter_700Bold', color: colors.surface },

})

// Customer accounts: the same styles on the type scale (colour, margins and flex kept).
const customerStyles = {
  ...s,
  sectionTitle:   { ...s.sectionTitle, ...scale.name, color: colors.textPrimary },
  accordionTitle: { ...s.accordionTitle, ...scale.name, flexShrink: 1, marginRight: 8 },
  sectionHint:    { ...s.sectionHint, ...scale.meta },
  fieldHint:      { ...s.fieldHint, ...scale.meta },
  termsText:      { ...s.termsText, ...scale.small },
  emailText:      { ...s.emailText, ...scale.body },
  marketingLabel: { ...s.marketingLabel, ...scale.small },
  legalLink:      { ...s.legalLink, ...scale.small },
}
