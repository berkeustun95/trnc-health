// The legal documents, and the one place that decides which one a reader gets.
//
// ─── WHY THESE ARE NOT IN constants/i18n.js ─────────────────────────────────
//
// They are ~13KB each and there are four. i18n.js is already ~10,500 lines carrying
// ~1,630 keys per locale, every screen imports it, and both its guards
// (check-i18n-duplicates, validate-i18n-coverage) treat an entry as a UI STRING — a
// 13KB template literal is pathological for both. More basically these are not UI copy:
// they are versioned documents with their own publication process, compared across three
// hosts by scripts/check-privacy-parity.mjs, and they change on a legal cadence rather
// than a product one.
//
// ─── WHY NOT IN screens/LegalScreen.js, WHERE THEY USED TO LIVE ─────────────
//
// 52KB of prose inside a screen component means every layout edit is a diff against a
// legal document and vice versa. Both guards used to extract them from that file with a
// regex over the template literal; both are repointed here, in the same commit that
// moved them, because their extract THROWS rather than silently passing when the literal
// is not found — which is the right failure and still a hard blocker.
import PRIVACY_EN from './privacy.en.js'
import PRIVACY_TR from './privacy.tr.js'
import TERMS_EN   from './terms.en.js'
import TERMS_TR   from './terms.tr.js'

// ─── THE VERSION IS A PAIR, NOT TWO NUMBERS ─────────────────────────────────
//
// One tick accepts BOTH documents, so they carry one version between them and move
// together. If they ever need to version separately, that is a product change (two
// acceptance events, two records) and not a constant to split quietly.
//
// Bumped 2026-08 -> 2026-09 when the Turkish translations, the advertising clause, the
// legal-basis table and the entity block landed.
//
// Bumped 2026-09 -> 2026-09-20 for the Student Hub privacy rewrite: the student list,
// messages, and conversation attempts. DAY PRECISION because the previous bump was the
// same month — the scheme is YYYY-MM until a month needs a second version, and '2026-10'
// would have dated the document to a month it was not written in. Lexical order still
// holds: '2026-09' < '2026-09-20' < '2026-10'.
//
// ⚠ 10 rows carry terms_version = '2026-09' and are NOT being re-asked. They accepted a
//   document that said "your data is never visible to other customers"; this version is
//   the one that does not. That distinction only survives because the string moved —
//   `terms_version IS DISTINCT FROM '2026-09-20'` is what finds them if that changes. It is the value written to
// profiles.terms_version, so a bump means every future acceptance records the new one —
// it does NOT re-ask anyone who already accepted. Re-asking is a separate decision.
// Bumped 2026-09-20 -> 2026-09-24 at the Visit NCY routes go-live: the Location section
// (on-device use, search, MET Norway weather via our server, contact-tap districts, place
// pins, openrouteservice/HeiGIT walking paths), deletion of particular data, the 30-day
// purge of deleted content, and region's real use. Terms unchanged; the pair moves together.
// This bump is what raises the in-app notice (utils/policyNoticeRules.js).
// Bumped 2026-09-24 -> 2026-09-27 at the route-medals go-live: route badges (on-phone visit
// check, route + date on the account, badges to other listed students with a switch, off
// for those listed before badges), anonymous route completions reported to the Ministry of
// Tourism as monthly totals (< 5 suppressed). Terms unchanged; the pair moves together.
// Bumped 2026-09-27 -> 2026-10-08 for check-ins (drafted 2026-10-02 on docs/checkins-privacy;
// PUBLISHED 2026-10-08: web + docs that day, the in-app copies with the next production OTA): what a check-in saves (no coordinates), who sees it
// (feeds only, signed-in users, blocks respected), under-18s hidden by default, the hide
// switch, deletion, the one-off position check. Terms unchanged; the pair moves together.
// Bumped 2026-10-08 -> 2026-10-22 for WhatsApp order records (Yeme-İçme): what the record holds
// (no name, phone or note), the abuse limit, the verification link anyone with it can open, WhatsApp
// as the carrier, and the 30-day deletion. Terms unchanged; the pair moves together. Raises the
// in-app notice once; re-asks nobody (STUDENT_HUB_TERMS_MIN is a fixed floor, not this value).
// Bumped 2026-10-22 -> 2026-10-23 (published the evening of 2026-10-22; Berke chose the next date over a suffix
// because check-legal-live reads "Version YYYY-MM-DD" strictly): delivery choice in Sepetim — address, choice and
// optional location go only into the WhatsApp message, the last address is kept in the app on the phone. Also
// replaces the policy-updated notice text, which still described the 2026-10-08 change. Terms unchanged.
// Bumped 2026-10-23 -> 2026-10-24 (shipped 2026-10-23 evening or later; strict date for check-legal-live, Berke's
// rule: next date, or the actual ship date if later): Sepetim address book — up to 10 named delivery addresses with
// a map pin and an optional phone for the delivery, kept in the app on the phone (Android backup disclosed), sent
// only inside the WhatsApp message. Terms unchanged.
// Bumped 2026-10-24 -> 2026-10-25 (published 2026-10-24; strict next date for check-legal-live): per-dish options
// (Yeme-İçme "malzeme çıkar / ekstra ekle") — the order record now includes the changes chosen for an item and their
// prices. New policy-updated notice text. Terms unchanged (version line follows).
// Bumped 2026-10-25 -> 2026-10-30 at the North Houses go-live: booking requests to partners (apartment, dates,
// guests, time; no name or phone, no account or device identifier), the on-phone limit (3/hour, 10/day; WhatsApp
// still opens), 12-month deletion (20261148), and the legal-basis row. New policy-updated notice text. Terms unchanged.
// Bumped 2026-10-30 -> 2026-11-09 for Explore stage 4: the push token also carries an optional Friday note
// (weekend events + a place to visit), switchable in Profil → Bilgilendirmeler ve fırsatlar. New policy-updated
// notice text. Terms unchanged (version line follows).
// Bumped 2026-11-09 -> 2026-11-11 for Bandabuliya: listings, photos, listing chat, the safety-notice record, retention.
// TERMS CHANGE this time — 9.2/9.3/9.4 and the new 9.7. New policy-updated notice text. Re-asks only at a user's first
// post / first message in Bandabuliya via MARKETPLACE_TERMS_MIN (not this value); if the real ship date is later, move
// both together at go-live.
// Bumped 2026-11-11 -> 2026-11-18 for Yeme-İçme order status (privacy F1–F6: status, order push token, verification link,
// restaurant PIN cookie, 12-hour window). New policy-updated notice text. Terms unchanged (version line follows).
// Bumped again 2026-11-18 -> 2026-11-19 for the age tick / optional date of birth (age_confirmed_at). Own notice text, see POLICY_NOTICE_BODY_KEY.
// Bumped 2026-11-19 -> 2026-12-06 for Events social ("Gidiyorum" / "I'm going": what is saved, Planlarım, up to three reminders,
// count shown from 3 and never names, 30-day deletion) and the share-count sentence widened to any shared content.
// Own notice text. Terms unchanged. Wording is a proposal until Berke approves.
// Bumped 2026-12-06 -> 2026-12-15 for Canlı Skor follow (teams and matches followed, the match-only push address, sending
// records, retention) and the push delivery services (Expo, Apple, Google). Own notice text. Terms unchanged.
// Bumped 2026-12-15 -> 2026-12-21 for the anonymous welcome-screen and notification counts (onboarding_events: 90 days, the Android test
// answers 180, 20261315). Own notice text. Terms unchanged.
// Bumped 2026-12-21 -> 2026-12-28 for enquiries to a real-estate partner (what is stored, what is passed on, the partner as an
// independent controller, 90-day deletion of the personal fields). Own notice text. Terms unchanged.
// Bumped 2026-12-28 -> 2026-12-28.2 (shipped the same day as Döveç's 2026-12-28; the .2 keeps the notice key distinct, so phones that
// dismissed the Döveç notice today are still told) for automatic WhatsApp orders:
// contact details sent to the restaurant via Meta, held ≤ 2 h; send/delivery/confirm times; admins see which account
// sent an automatic order (W1–W8). Own notice text. Terms unchanged. Must sort after every LEGAL_VERSION already
// shipped: 2026-12-28 is the live Döveç version.
// Bumped 2026-12-28.2 -> 2027-01-01 for the walking line: our server rounds the walker's position to about 10 m, and HeiGIT says it
// keeps full requests for up to 7 days. Own notice text. Terms unchanged. Set the real go-live day before merge.
// Also carries saved delivery addresses kept per account (and the last pick-up number kept on the phone); both are in the notice text.
export const LEGAL_VERSION = '2027-01-01'

// Which i18n key the policy-updated notice shows for each LEGAL_VERSION. A version with no entry falls back
// to 'policyUpdatedBody' in components/PolicyUpdateNotice.js.
export const POLICY_NOTICE_BODY_KEY = {
  '2026-11-18': 'policyUpdatedBody',
  '2026-11-19': 'policyUpdatedBodyV20261119',
  '2026-12-06': 'policyUpdatedBodyV20261206',
  '2026-12-15': 'policyUpdatedBodyV20261215',
  '2026-12-21': 'policyUpdatedBodyV20261221',
  '2026-12-28': 'policyUpdatedBodyV20261228',
  '2026-12-28.2': 'policyUpdatedBodyV20261229',
  '2027-01-01': 'policyUpdatedBodyV20270101',
}
// Student Hub's terms came in with 2026-09-20 (profiles, affiliation, messaging). A signed-in,
// non-guest account whose recorded terms_version is older — or NULL, i.e. never recorded — is
// shown the CURRENT terms the first time it opens Student Hub and must accept to continue
// (module go-live SOP step 6, decided 2026-10-02). Version strings compare as text ('2026-09' <
// '2026-09-20'), which is how every recorded value sorts.
export const STUDENT_HUB_TERMS_MIN = '2026-09-20'
export const needsStudentHubTerms = terms => terms == null || terms < STUDENT_HUB_TERMS_MIN

// Bandabuliya's re-acceptance floor (decision 6, 2026-11-07): asked at a user's first post or first message there, never
// on opening it. Fixed, not LEGAL_VERSION: Bandabuliya's terms 9.7 arrive with 2026-11-11. If the lawyer later changes the
// wording, publish the new terms and raise this floor to re-ask everyone. It must never exceed LEGAL_VERSION (accept writes
// LEGAL_VERSION, so a floor above it would re-ask forever) and must sit above any LEGAL_VERSION that lacks 9.7.
export const MARKETPLACE_TERMS_MIN = '2026-11-11'
export const needsMarketplaceTerms = terms => terms == null || terms < MARKETPLACE_TERMS_MIN

// Event rules for organisers (events organiser, "İşletmeni bağla"): written to profiles.organiser_terms_version by
// accept_organiser_terms() on the first successful link. Fixed, not LEGAL_VERSION. No rules page is published yet: the
// link screen shows the sentence without a link until one exists. Raise this to re-ask everyone after a wording change.
export const ORGANISER_TERMS_VERSION = '2026-12-17'
export const needsOrganiserTerms = (at, version) => at == null || version == null || version < ORGANISER_TERMS_VERSION

// Locales with a translated body. NOT a hand-kept list — derived from what is actually
// imported, so adding a body is one import and one map entry and this follows.
const DOCS = {
  privacy: { English: PRIVACY_EN, Turkish: PRIVACY_TR },
  terms:   { English: TERMS_EN,   Turkish: TERMS_TR },
}

// ⚠ EVERY CONSUMER MUST GO THROUGH THIS, and it must never be replaced by a list of the
//   seven locales that lack a translation. The day a Greek body is added, the fallback
//   notice has to stop rendering for Greek BY ITSELF — a hardcoded list would keep
//   telling Greek readers their document is only in English while they are reading it in
//   Greek. Same reason the render condition below is derived rather than enumerated.
export function legalDoc(kind, lang) {
  const byLang = DOCS[kind]
  if (!byLang) return null
  return byLang[lang] ?? byLang.English
}

// True when the reader is getting English because their own language has no body yet.
// This is the ONLY thing that should gate the "available in English and Turkish" line,
// on the signup checkbox and inside LegalScreen alike.
export const isLegalFallback = (kind, lang) => !DOCS[kind]?.[lang]

// The language of the body a reader was actually shown. Written to
// profiles.terms_locale at acceptance — see the column comment: it records the document
// that was in front of them, which for seven locales is NOT their UI language.
export const legalLocaleFor = (kind, lang) => (DOCS[kind]?.[lang] ? lang : 'English')

// i18n keys for the two documents. Both already existed for the signup notice links, so
// the tab label, the link text and the header title cannot drift apart.
export const LEGAL_TITLE_KEY = { privacy: 'privacyPolicy', terms: 'termsOfService' }
