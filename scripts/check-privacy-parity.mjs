#!/usr/bin/env node
// ─── Privacy parity guard — THREE copies of one document ────────────────────
//
//   npm run privacy:check              # fail on drift  (web:deploy, ota)
//   npm run privacy:check -- --warn    # report, exit 0 (pre-push)
//   npm run privacy:check -- --self    # prove every failure path is reachable
//   npm run privacy:check -- --release # also fail while a public copy waits in legal-pending/ (ota)
//
// ─── READ THIS BEFORE TRUSTING A GREEN RUN ──────────────────────────────────
//
// THIS GUARD ANSWERS: "do the three privacy FILES in this repo say the same thing?"
// IT DOES NOT ANSWER: "do the three published URLs say the same thing?"
//
// Those are different questions and the gap between them is the whole hazard. Each
// copy publishes by a DIFFERENT action:
//
//   docs/privacy.html        → GitHub Pages, on `git push`
//   web/privacy.html         → `npm run web:deploy` (Cloudflare Worker `getadaapp`)
//   constants/legal/privacy.en.js → `npm run ota`   (EAS Update)
//
// so all three files can be identical in the repo while three different versions are
// live. That is exactly how they reached June 2026 / July 2026 / July 11 2026
// simultaneously — nobody edited them apart, they were PUBLISHED apart.
//
// This is the same "committed is not applied" gap check-terms-commitment.mjs names for
// migrations, in a second setting. The output says so on every run, because a guard
// that lets a reader confuse those two questions is worse than no guard at all.
//
// ─── WHY IT WARNS IN pre-push AND FAILS IN THE PUBLISH WRAPPERS ─────────────
//
// `git push` publishes docs/ ONLY. Blocking a push because the in-app copy has not
// shipped yet would fire on a state that is normal and correct — LegalScreen's copy is
// routinely committed and waiting for the next OTA. A guard that goes red on a correct
// state gets disabled, and then it is not a guard.
//
// So: warn on push, FAIL at each publish action, where drift becomes visible to a user.

import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GOLIVE_STALE, publicCopy, waitingCopies, pendingProblem, pendingProblems, baseProblem, sha256, releaseProblems } from './lib/legal-claims.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const PUB = publicCopy(ROOT, 'docs/privacy.html')
const WEB = publicCopy(ROOT, 'web/privacy.html')
const WAITING = waitingCopies(ROOT)
const NOT_YET = 'nothing yet: moved into place by the release-day PR'

const COPIES = [
  { label: PUB, path: PUB, publishes: PUB.startsWith('docs/') ? 'GitHub Pages, on `git push`' : NOT_YET, extract: s => s },
  { label: WEB, path: WEB, publishes: WEB === 'web/privacy.html' ? '`npm run web:deploy`' : NOT_YET, extract: s => s },
  // MOVED 2026-09-12 out of screens/LegalScreen.js, where it was a 13KB template literal
  // inside a screen component. Repointed in the same commit as the move: this extract
  // THROWS rather than returning empty when the literal is absent, so a forgotten repoint
  // is a loud failure and not a guard quietly comparing nothing.
  { label: 'constants/legal/privacy.en.js', path: 'constants/legal/privacy.en.js', publishes: '`npm run ota`', extract: s => {
      const m = s.match(/export default `([\s\S]*)`\n$/)
      if (!m) throw new Error('could not locate the default-export template literal in constants/legal/privacy.en.js')
      return m[1]
    } },
]

// ─── ENCODING. All four bodies, not just the privacy pair. ──────────────────
//
// WHY THIS LIVES IN THE PRIVACY GUARD. It is not about privacy — it is about all four
// legal documents — but this is the only guard that already loads one of them, runs at
// both publish actions, and exists to stop a legal document going out wrong. A fifth
// script asserting one thing would be a script nobody remembers to run.
//
// WHAT IT CATCHES. The bodies reached this repo once as UTF-8 that had been read back as
// cp1252: every accented character doubled, and the company number lost a byte outright —
// MŞ29454 arrived as MÅ29454, which no decoder can repair because the 0x9E is simply
// gone. That is a legal entity identifier, and it would have shipped looking like a typo
// rather than like corruption.
//
// ⚠ IT ASSERTS BYTES, NOT CHARACTERS. `MŞ29454` compared as a STRING passes on a file
//   that is itself mojibake in a consistent way. Reading the raw bytes and looking for
//   4d c5 9e … is the only form of this check that cannot be satisfied by a corrupted
//   file, because it is asking what is actually on disk.
// ALL SEVEN published copies, not only the in-app four. The corruption this exists to
// catch happens in TRANSFER, and the HTML copies are produced by the same hand-off from
// the same source — so checking only the JS would leave the two store-registered URLs
// and the GitHub Pages copies unguarded against exactly the failure that already
// happened once.
const LEGAL_BODIES = [
  'constants/legal/privacy.en.js', 'constants/legal/privacy.tr.js',
  'constants/legal/terms.en.js',   'constants/legal/terms.tr.js',
  'docs/privacy.html',             'docs/terms.html',
  'web/privacy.html',              ...WAITING,
]
// MŞ29454 — the TRNC company number, as UTF-8 bytes.
const COMPANY_NO_BYTES = Buffer.from('4d c59e 32 39 34 35 34'.replace(/ /g, ''), 'hex')

function checkEncoding(problems, log) {
  log('\n  encoding (raw bytes, so a consistently-mojibake file cannot pass)')
  for (const rel of LEGAL_BODIES) {
    const abs = join(ROOT, rel)
    if (!existsSync(abs)) { problems.push(`${rel} is missing`); log(`    ✗ ${rel} missing`); continue }
    const raw = readFileSync(abs)
    // Strict UTF-8: Node's decoder substitutes U+FFFD rather than throwing, so the
    // round-trip is what makes this strict. A file with an invalid sequence re-encodes
    // to different bytes and fails here.
    const strict = Buffer.compare(Buffer.from(raw.toString('utf8'), 'utf8'), raw) === 0
    const hasNo  = raw.includes(COMPANY_NO_BYTES)
    // Mojibake signature: 'Ã' or 'Â' immediately before another high character is what
    // UTF-8-read-as-latin1 always produces, and never occurs in correct Turkish.
    const moji   = /[\u00c2\u00c3\u00c5][\u0080-\u00bf\u017e\u0178]/.test(raw.toString('utf8'))
    if (!strict) { problems.push(`${rel} is not valid UTF-8`); log(`    ✗ ${rel} not valid UTF-8`) }
    else if (!hasNo) { problems.push(`${rel} does not contain the company number MŞ29454 as UTF-8 bytes — the document is corrupted or the entity block was dropped`); log(`    ✗ ${rel} company number bytes absent`) }
    else if (moji) { problems.push(`${rel} carries a mojibake signature`); log(`    ✗ ${rel} mojibake signature`) }
    else log(`    ✓ ${rel.padEnd(30)} utf-8, MŞ29454 intact`)
  }
}

const flatten = s => s.replace(/<[^>]+>/g, ' ').replace(/&mdash;/g, '—').replace(/&amp;/g, '&').replace(/\s+/g, ' ')

// ── Substance every copy must carry. Each is a COMMITMENT, not a phrasing preference:
//    a copy missing one is making a different promise from its siblings.
const MARKERS = [
  { key: '30-day purge',        re: /deleted automatically after 30 days/i,
    why: 'the moderation retention rule, also promised in both Terms copies' },
  { key: 'rejection linkage',   re: /linked to your account/i,
    why: 'what makes a rejection record personal data' },
  { key: 'under-13 non-storage', re: /we do not store that date/i,
    why: 'the age rule; overclaiming or omitting it are both wrong' },
  { key: 'public/not-public',   re: /what is public and what is not/i,
    why: 'the section users actually care about' },
  // Both of these markers changed on 2026-08-31 with 20261004. They used to assert
  // "a provider you book with is shown your full name" and the garage booking-form
  // phone exception. Appointments were removed, get_customer_contacts was DROPPED,
  // and providers now see no customer data at all — so the OLD markers describe text
  // that must NOT be there any more. Updated here rather than deleted: the fact is
  // still worth asserting, it just inverted.
  { key: 'providers see nothing', re: /providers are not shown any of your personal data/i,
    why: 'inverted 20261004 — the old text promised providers your full name' },
  { key: 'question attribution',  re: /sees the question and your display name/i,
    why: 'what a provider CAN see now, and the only thing they can' },
  // Location section, 2026-09-24. Two promises that each copy must make identically: the
  // contact-tap district is anonymous, and the weather request goes to a named third party
  // at a stated precision (tied to App.js below).
  { key: 'contact taps anonymous', re: /cannot be traced back to you/i,
    why: 'contact_events stores a district with no account, device or position' },
  { key: 'weather processor',      re: /rounded to about 10 km and sent to our server, which asks MET Norway/i,
    why: 'names the provider, the proxy and the precision App.js actually sends' },
  { key: 'deleted content purge',  re: /permanently removed 30 days later/i,
    why: 'the nightly purge (20261050): soft-deleted reviews/questions/messages go after 30 days' },
  { key: 'walking-path processor', re: /sent to our server, which asks openrouteservice \(run by HeiGIT/i,
    why: 'the live walking leg: HeiGIT sees our server only' },
  { key: 'walking-path rounding and retention', re: /our server rounds your position to about 10 m\. HeiGIT only sees our server, never your phone\. It says it keeps full requests for up to 7 days, and after that only coordinates rounded to about 1 km\./i,
    why: 'walk-leg sends the start at 4 dp; HeiGIT transparency statement: full requests 7 days, then 2 dp' },
  // Automatic WhatsApp orders (Berke's approved text W1–W5 2026-12-22, W7–W8 2026-12-27).
  { key: 'order record holds no contact',  re: /The order record does not contain your name, phone number, address or note\./i,
    why: 'W1: eatery_orders never holds the contact details' },
  { key: 'order type stored',              re: /Whether you chose pick-up or delivery is saved with it, so that the restaurant can show you the right status\./i,
    why: 'F1 as reworded by W1: eatery_orders keeps pick-up/delivery' },
  { key: 'send order via Meta',            re: /ADA sends the order to the restaurant's WhatsApp for you, through Meta's WhatsApp Business service\. The message contains your order, the phone number you enter, your note and, for delivery, the name you give the address, the address itself, your directions for the courier and the map pin\./i,
    why: 'W1: what leaves the phone, and through whom' },
  { key: 'contact details 2 hours',        re: /We hold these contact details only until the message reaches the restaurant's phone, and never for more than 2 hours; then we delete them\. We also record whether and when the message was sent, delivered and confirmed by the restaurant\./i,
    why: 'W1: the contact row purge and the send times' },
  { key: 'own WhatsApp path',              re: /If you use “Send on WhatsApp” without trying “Send order” first, the order goes from your own WhatsApp and these contact details do not reach us\./i,
    why: 'W1: the path where nothing reaches ADA' },
  { key: 'delivery book on-phone',         re: /save up to 10 delivery addresses, each with its name, map pin and optional phone number, in the app on your phone\. ADA receives a saved address only when you send an order to it\./i,
    why: 'the address book (ada.eateryAddressBooks.v2) is AsyncStorage only; the Android Google backup caveat follows' },
  { key: 'address book per account',       re: /Each account has its own list on the phone: you see yours only while you are signed in, and it stays on the phone after you sign out\. If you use ADA as a guest, the addresses you save are deleted from the phone when you sign out\. If you go on to sign up or sign in instead, they move to the account that signs in within one hour\. After one hour they are deleted; if ADA is closed at that moment, they are deleted the next time it is opened\. Addresses saved before this update are not deleted when a guest signs out: they stay hidden on the phone for the next account that signs in\. On Android, like ADA's other app data, all saved addresses can be included in your phone's own Google backup and come back when you reinstall the app\./i,
    why: 'eateryAddressCore.js: one book per account; enterUser / endGuest / MOVE_MS decide what a guest leaves behind' },
  { key: 'pick-up phone on-phone',         re: /come back when you reinstall the app\. The same applies to the last phone number you enter for a pick-up order: the app keeps it on your phone so that it is filled in next time\./i,
    why: 'ada.eateryPickupPhone.v1 is AsyncStorage only, under the same Google backup caveat' },
  { key: 'delivery pin',                   re: /The pin is saved with that address on your phone\. When you tap “Send order”, it goes to the restaurant with your order as a map link; we delete it once the message reaches the restaurant's phone, and after 2 hours at the latest\./i,
    why: 'W2' },
  { key: 'Meta processes the message',     re: /Meta processes the message in order to deliver it\. We use the setting under which Meta keeps the message on its servers for no more than 1 hour\./i,
    why: 'W3: processor and its retention' },
  { key: 'contact details retention',      re: /at most 2 hours\. They are never part of the 30-day order record\./i,
    why: 'W4: the retention line' },
  { key: 'send purpose',                   re: /Send your order, phone number and delivery details to the restaurant you chose/i,
    why: 'W5: the legal-basis row' },
  { key: 'admins see the sender',          re: /ADA's administrators can see which ADA account sent each order that ADA sends for you \(the account name and a partly hidden e-mail address\).{0,400}\(30 days\)\. Your phone number and address are never shown there\./i,
    why: 'W7: what the admin summary shows and how long' },
  { key: 'admin purpose',                  re: /Let ADA's administrators see which account sent an automatic order/i,
    why: 'W8: the legal-basis row' },
  { key: 'order status stored',            re: /If the restaurant updates the order, we save its status \(received, being prepared, on its way or ready, or cancelled with the reason\) and the time of each change\./i,
    why: 'F2: the status, cancel reason and change times on the order record' },
  { key: 'order push token',               re: /If you allow notifications for an order, we use your push token to tell you when the restaurant changes its status\. If you are not signed in, the token and your app language are saved with that order only and removed when the order is finished, or 12 hours after it was created at the latest\./i,
    why: 'F3: the guest token + language live on the order and go when it finishes or at 12 hours' },
  { key: 'verify page shows type+status',  re: /It also shows whether the order is for pick-up or delivery and its current status\./i,
    why: 'F4: what the public verification link shows beyond the order itself' },
  { key: 'restaurant PIN cookie',          re: /Restaurants: when you enter your restaurant's PIN on the verification page, we store a cookie on that device so you do not have to enter it again, and we record which device changed an order's status and when\. The cookie is used for nothing else\./i,
    why: 'F5: the staff cookie and the per-device status audit' },
  { key: 'status change window',           re: /The restaurant can change an order's status for 12 hours after it was created\./i,
    why: 'F6: the 12-hour status window in the retention list' },
  // The whole paragraph, word for word: both periods and "never your name" are the promise (onboarding_events, 20261315).
  { key: 'onboarding counts',               re: /we count which steps of the welcome screens and which notification questions are shown, which buttons are tapped on them, and how people answer when ADA asks to send notifications\. We save only the step or answer, whether the phone is Android or iPhone, the app version and the time, never your name, account or a device identifier\. We use these counts to improve these screens\. They are deleted automatically after 90 days; the counts for one notification question we are testing on Android \(when it is shown and how it is answered\) are deleted after 180 days\./,
    why: 'what is counted, what is saved, and the 90 / 180 days of the nightly purge' },
  { key: 'update counts', re: /when ADA shows a pop-up about a new version of the app, we count that it was shown\. We save only whether the update was optional or required, whether the phone is Android or iPhone, the app version and the time, never your name, account or a device identifier\. We use these counts to check that the pop-ups work\. They are deleted automatically after 90 days\./,
    why: 'app_update_events: tier, platform, version, time; 90-day purge (20261051)' },
  { key: 'onboarding legal basis', re: /Count the steps and answers on the welcome and notification screens/,
    why: 'the legal-basis row beside the paragraph' },
  { key: 'update legal basis', re: /Count how often the app update pop-up is shown/,
    why: 'the legal-basis row beside the paragraph' },
]

// ── The field list is DERIVED from App.js PROFILE_COLUMNS, not typed here. A column
//    added to the app therefore fails this guard until it is either disclosed in all
//    three copies or exempted below WITH A REASON — which is the review moment a
//    hardcoded list never creates.
const DISCLOSURE = {
  first_name:        /first and last name/i,
  last_name:         /first and last name/i,
  display_name:      /display name/i,
  date_of_birth:     /date of birth/i,
  // 2026-11-18: the required "13 or over" tick (Apple 5.1.1(v)); the date of birth is optional now.
  age_confirmed_at:  /when you confirmed it/i,
  region:            /\bregion\b/i,
  resident_status:   /resident status/i,
  student_level:     /study level/i,
  institution_id:    /institution/i,
  phone:             /phone number/i,
  nationality:       /nationality/i,
  nationality_code:  /nationality/i,
  preferred_language:/preferred language/i,
  avatar_url:        /profile picture|profile photo|avatar/i,
  // 20261024. "subject" alone is useless here — every copy already says "subject to the
  // advertising restrictions" — so each rule names a phrase only the disclosure uses.
  subject_id:             /field of study/i,
  // ⚠ THESE MATCH PROSE, SO THEY MUST NOT PIN ONE PHRASING. Both read
  //   /year you .../ until 2026-09-20, which disclosed the same two facts as "the year
  //   you started and the year you graduated". The Student Hub rewrite said "the years
  //   you started and graduated" — plural, and the two facts merged into one clause —
  //   and the guard went red on copy that discloses BOTH of them perfectly well.
  //   The only way to green without touching this was to make reviewed legal copy worse,
  //   which is the trap the 0902 note in CLAUDE.md describes: when a check forbids a
  //   CORRECT system from doing something, the check is what is wrong.
  //   Still discriminating — "the years you started" alone leaves study_end_year red.
  study_start_year:       /years? you started/i,
  study_end_year:         /years? you (started and )?graduated/i,
  student_listing_opt_in: /student list/i,
  // student_education's names for facts profiles already discloses (20261026). Both
  // spellings carry a rule so the check survives 20261027 moving the column between
  // tables — `listing_opt_in` is `student_listing_opt_in`, and `level` is `student_level`
  // recorded once per enrolment instead of once per person.
  listing_opt_in:         /student list/i,
  level:                  /study level/i,
}

// Columns that are not user-supplied personal data to itemise. Each needs a REASON.
const EXEMPT = {
  // student_education's own columns. id/created_at are never in EDUCATION_COLUMNS and need
  // no entry; mirror_owned does, because leaving it out silently is exactly the "reasoned
  // off the list" move that put `level` in the wrong place once already.
  mirror_owned:            'provenance, not something the user told us: which rows the 20261026 transition trigger may touch',
  role:                    'assigned by us, always customer at signup (20260827)',
  blocked_until:           'a moderation outcome, covered by the Terms not the data list',
  profile_completed_at:    'internal flag, derived from fields already disclosed',
  profile_schema_version:  'internal versioning, no personal content',
  age_ineligible:          'the under-13 marker; disclosed as prose, not as a field',
  // ─── The four consent columns (20261016) ──────────────────────────────────
  //
  // Disclosed as ONE PROSE BULLET rather than four field entries. Section 1 of the
  // privacy body already carries it, and it is the sentence these exemptions point at:
  //
  //   "Consent records: which version of our Terms of Service and Privacy Policy you
  //    accepted, in which language, and when. If you opt in to marketing messages, we
  //    record when you did so, and when you withdrew it if you later do."
  //
  // That one sentence covers all four. Four separate field entries would describe the
  // SCHEMA rather than the event, and a reader does not have four consent facts about
  // themselves — they have one, recorded four ways.
  terms_version:           'part of the consent record, disclosed as one prose bullet in section 1',
  terms_accepted_at:       'part of the consent record; the "when" in that bullet',
  terms_locale:            'part of the consent record; the "in which language" in that bullet',
  marketing_opt_in_at:     'part of the consent record; the marketing sentence in that bullet',
}

// ─── GO-LIVE TRIPWIRE: three sentences that become FALSE the day the Student Hub ships ──
//
// This is the OPPOSITE of the flag exemption removed on 2026-09-15, and the difference is
// the direction it fires in. That exemption SUPPRESSED a failure while the flag was off,
// so it went quiet on go-live day, months later, with nobody left who remembered why the
// OTA was blocked. This SUPPRESSES NOTHING: it is silent while the flag is off and fires
// exactly once, on the publish that first makes the sentences untrue.
//
// All three are statements about the world that slice 4 changes:
//   1. "Your data is never visible to other customers" — the student list is one customer's
//      data shown to another. Present in all FOUR copies, Turkish included.
//   2. "there is no student list in the app yet, so turning it on shows you to no one" —
//      added with slice 2, honest then, false the moment the list renders.
//   3. "Not used yet — nothing in the app reads them" — same bullet, same problem.
//
// FOUR copies: privacy.tr.js is NOT in COPIES above (the parity comparison is between the
// three English ones) and would otherwise ship a Turkish promise the English copy had
// retracted — the worse half of the failure, because the Turkish reader is the one most
// likely to be a student here.
//
// It does NOT check what the replacement text SAYS. Berke writes that copy; a guard that
// demanded particular wording would be a guard with opinions about prose. It checks only
// that the retracted claims are gone, and the DERIVED disclosure rules above independently
// keep student_listing_opt_in itemised in all three English copies.
const GOLIVE_FLAG = 'studentHub'
// MOVED to scripts/lib/legal-claims.mjs 2026-09-20, imported above. check-legal-live.mjs
// asks the same question of the published URLs, and two copies of this list would drift
// into a pair that reports something neither of them means. One owner.
const GOLIVE_COPIES = [
  { label: PUB,                              path: PUB,                              lang: 'en' },
  // Still the public texts until the release-day move.
  ...['docs/privacy.html', 'web/privacy.html'].filter(p => p !== PUB && p !== WEB).map(p => ({ label: p, path: p, lang: 'en' })),
  { label: WEB,                              path: WEB,                              lang: 'en' },
  { label: 'constants/legal/privacy.en.js',  path: 'constants/legal/privacy.en.js',  lang: 'en' },
  { label: 'constants/legal/privacy.tr.js',  path: 'constants/legal/privacy.tr.js',  lang: 'tr' },
]

// Reads the RUNTIME flag file, not this script's own copy. check-module-flags.mjs already
// fails when the two disagree, so the pair is covered; what matters here is the value that
// would actually be bundled.
function readStudentHubFlag(raw) {
  const src = raw ?? readFileSync(join(ROOT, 'constants/flags.js'), 'utf8')
  const m = src.match(new RegExp(`${GOLIVE_FLAG}\\s*:\\s*(true|false)`))
  if (!m) throw new Error(`could not read MODULE_FLAGS.${GOLIVE_FLAG} from constants/flags.js`)
  return m[1] === 'true'
}

// ─── CHECK-INS TRIPWIRE (20261092) ──────────────────────────────────────────
// The opposite question to the one above: not "is a retracted claim gone" but "is the new
// disclosure THERE". Flipping MODULE_FLAGS.checkins against copy that does not describe
// check-ins would publish a feature the policy says nothing about, to a 13+ audience. The
// markers are the facts a reader most needs, one per copy language; the wording itself is
// Berke's (docs/checkins-privacy). Silent while the flag is off.
// The last two per language (2026-10-07, 20261093): Google as the recipient of the position on
// "Buradayım" in Explore → Check-ins, at the precision the google-places function sends
// (r4 ≈ 10 m), and Google as an independent controller (Maps Platform ToS §4.4).
const CHECKINS_MARKERS = {
  en: [/within 150 metres of the place/, /Hide my check-ins/, /no page that lists one person's check-ins/,
       /rounded to about 10 metres, is sent to our server, which asks Google \(Google Maps Platform\)/, /Google receives these coordinates as an independent controller/],
  tr: [/150 metre yakınında/, /Check-in'lerimi gizle/, /check-in'lerini listeleyen bir sayfa yoktur/,
       /yaklaşık 10 metreye yuvarlanmış konumunuz sunucumuza gönderilir; sunucumuz 100 metre içindeki mekanları Google'dan/, /Google bu koordinatları bağımsız bir veri sorumlusu olarak alır/],
}
function readModuleFlag(name, raw) {
  const src = raw ?? readFileSync(join(ROOT, 'constants/flags.js'), 'utf8')
  const m = src.match(new RegExp(`\\b${name}\\s*:\\s*(true|false)`))
  if (!m) throw new Error(`could not read MODULE_FLAGS.${name} from constants/flags.js`)
  return m[1] === 'true'
}
function checkCheckinsDisclosure(problems, log, flagOn, texts) {
  log(`\n  check-ins tripwire (MODULE_FLAGS.checkins = ${flagOn})`)
  if (!flagOn) { log('    · silent until the flag flips; then all four copies must describe check-ins'); return }
  for (const c of GOLIVE_COPIES) {
    const missing = CHECKINS_MARKERS[c.lang].filter(re => !re.test(texts[c.path])).map(String)
    if (missing.length) {
      problems.push(`check-ins are LIVE but ${c.label} does not describe them (missing ${missing.join(', ')}) — merge docs/checkins-privacy before publishing.`)
      log(`    ✗ ${c.label.padEnd(34)} missing ${missing.join(', ')}`)
    } else log(`    ✓ ${c.label.padEnd(34)} describes check-ins`)
  }
}

// ─── VOICE INPUT TRIPWIRE (Ask Oli mic, 1.4.0) ──────────────────────────────
// Same question as check-ins: VOICE_INPUT on turns the microphone on, so every copy must say
// what happens to speech. Added quietly, no LEGAL_VERSION bump (Berke, 2026-10-09). The
// marker is the promise a reader needs; silent while the flag is off.
const VOICE_MARKERS = {
  en: [/ADA never records or stores audio/],
  tr: [/ADA hiçbir zaman ses kaydetmez veya saklamaz/],
}
function readScalarFlag(name, raw) {
  const src = raw ?? readFileSync(join(ROOT, 'constants/flags.js'), 'utf8')
  const m = src.match(new RegExp(`export\\s+const\\s+${name}\\s*=\\s*(true|false)`))
  if (!m) throw new Error(`could not read ${name} from constants/flags.js`)
  return m[1] === 'true'
}
function checkVoiceDisclosure(problems, log, flagOn, texts) {
  log(`\n  voice input tripwire (VOICE_INPUT = ${flagOn})`)
  if (!flagOn) { log('    · silent until the flag flips; then all four copies must describe the microphone'); return }
  for (const c of GOLIVE_COPIES) {
    const missing = VOICE_MARKERS[c.lang].filter(re => !re.test(texts[c.path])).map(String)
    if (missing.length) {
      problems.push(`VOICE_INPUT is on but ${c.label} does not describe the microphone (missing ${missing.join(', ')}).`)
      log(`    ✗ ${c.label.padEnd(34)} missing ${missing.join(', ')}`)
    } else log(`    ✓ ${c.label.padEnd(34)} describes the microphone`)
  }
}

function checkGoLive(problems, log, flagOn, texts) {
  log(`\n  go-live tripwire (MODULE_FLAGS.${GOLIVE_FLAG} = ${flagOn})`)
  for (const st of GOLIVE_STALE) {
    const present = GOLIVE_COPIES
      .filter(c => st[c.lang].test(texts[c.path]))
      .map(c => c.label)
    if (!flagOn) {
      log(`    · ${st.key.padEnd(34)} ${present.length ? `in ${present.length} copy/copies — armed` : 'already removed'}`)
      continue
    }
    if (present.length) {
      problems.push(`the Student Hub is LIVE but "${st.key}" is still in: ${present.join(', ')} — ${st.why}. Rewrite all four privacy copies before publishing.`)
      log(`    ✗ ${st.key.padEnd(34)} STILL PRESENT in ${present.join(', ')}`)
    } else {
      log(`    ✓ ${st.key.padEnd(34)} removed from all four copies`)
    }
  }
  if (!flagOn) log('    · silent until the flag flips; fires on the publish that makes these untrue')
}

// TWO derived sources, not one. PROFILE_COLUMNS is what profiles holds; EDUCATION_COLUMNS
// is what student_education holds (20261026). The second exists because the first is about
// to shrink: 20261027 moves the five affiliation columns out of profiles, and a guard
// reading only PROFILE_COLUMNS would quietly stop checking that they are disclosed — going
// GREEN because the data moved, while the app still collects every one of those facts.
//
// Both are READ, never retyped here. `listing_opt_in` is the same fact PROFILE_COLUMNS
// calls `student_listing_opt_in`, so the union is de-duplicated by DISCLOSURE key below.
function readColumns() {
  const app = readFileSync(join(ROOT, 'App.js'), 'utf8')
  const m = app.match(/const PROFILE_COLUMNS\s*=\s*'([^']+)'/)
  if (!m) throw new Error('could not locate PROFILE_COLUMNS in App.js')
  const profile = m[1].split(',').map(c => c.trim()).filter(Boolean)

  const gate = readFileSync(join(ROOT, 'constants/profileGate.js'), 'utf8')
  const e = gate.match(/export const EDUCATION_COLUMNS\s*=\s*\[([\s\S]*?)\]/)
  if (!e) throw new Error('could not locate EDUCATION_COLUMNS in constants/profileGate.js')
  // Match ANY quoted entry, then validate the shape — do NOT filter by shape while
  // matching. A narrow `'([a-z_]+)'` silently SKIPS anything it cannot read (a digit, a
  // stray capital) and the column simply leaves the guard's world with no error: the
  // count drops by one and everything still reports green. That is precisely the
  // going-green-because-the-data-moved failure this list was added to prevent, rebuilt
  // inside its own parser. Caught by a red-first probe that mutated 'level' to 'levelXX'
  // and watched the check NOT go red.
  const education = [...e[1].matchAll(/'([^']*)'/g)].map(x => x[1])
  const bad = education.filter(c => !/^[a-z0-9_]+$/.test(c))
  if (bad.length) throw new Error(`EDUCATION_COLUMNS contains entries that are not column names: ${bad.join(', ')}`)
  if (!education.length) throw new Error('EDUCATION_COLUMNS parsed to zero columns — the guard would check nothing')

  // The union carries its ORIGIN, so a failure message can name the file to edit.
  // `listing_opt_in` and `student_listing_opt_in` are the same fact under two names; the
  // Set de-duplicates the rest.
  const columns = [...new Set([...profile, ...education])]
  columns.sourceOf = c => (profile.includes(c) ? 'App.js PROFILE_COLUMNS' : 'EDUCATION_COLUMNS in constants/profileGate.js')
  return columns
}

function loadCopies() {
  return COPIES.map(c => {
    const p = join(ROOT, c.path)
    if (!existsSync(p)) throw new Error(`missing copy: ${c.path}`)
    return { ...c, text: flatten(c.extract(readFileSync(p, 'utf8'))) }
  })
}

function loadGoLiveTexts() {
  const out = {}
  for (const c of GOLIVE_COPIES) {
    const p = join(ROOT, c.path)
    if (!existsSync(p)) throw new Error(`missing privacy copy: ${c.path}`)
    out[c.path] = flatten(readFileSync(p, 'utf8'))
  }
  return out
}

// ── Turkish in-app copy: the delivery / address-book / order-status sentences, VERBATIM ────
// The three copies above are English, so the regex markers cannot see constants/legal/privacy.tr.js.
// These are Berke's approved Turkish sentences (2026-10-23; order status F1–F6 2026-11-12), compared as exact text after collapsing
// whitespace: a missing sentence OR any change to one goes red. Changing the wording = changing it here
// in the same commit, which is the review moment.
const TR_PATH = 'constants/legal/privacy.tr.js'
const TR_SENTENCES = [
  { key: 'TR order opening',              text: 'Restorana gönderdiğiniz siparişler. Sipariş gönderdiğinizde,' },
  { key: 'TR W1 orders',                    text: 'Sipariş kaydında adınız, telefon numaranız, adresiniz ve notunuz bulunmaz. Gel-al mı adrese teslim mi seçtiğiniz, restoranın size doğru durumu gösterebilmesi için kayda eklenir. “Siparişi gönder”e dokunduğunuzda ADA, siparişi sizin adınıza Meta\'nın WhatsApp Business hizmeti üzerinden restoranın WhatsApp\'ına gönderir. Mesajda siparişiniz, yazdığınız telefon numarası, notunuz ve adrese teslimde adrese verdiğiniz ad, adresiniz, kurye için yazdığınız adres tarifi ve harita konumu bulunur. Bu iletişim bilgilerini yalnızca mesaj restoranın telefonuna ulaşana kadar, en fazla 2 saat tutar, sonra sileriz. Mesajın gönderilip gönderilmediğini, ulaşıp ulaşmadığını, restoranın onaylayıp onaylamadığını ve bunların saatini de kaydederiz. Mesaj restoranın WhatsApp\'ında kalır. Önce “Siparişi gönder”i denemeden “WhatsApp ile gönder”i kullanırsanız sipariş kendi WhatsApp\'ınızdan gider ve bu iletişim bilgileri bize ulaşmaz. Tekrar yazmanız gerekmesin diye, her biri adı, harita konumu ve isteğe bağlı telefon numarasıyla birlikte en fazla 10 teslimat adresini telefonunuzda uygulamanın içinde kaydedebilirsiniz. Kayıtlı bir adres ADA\'ya yalnızca o adrese sipariş gönderdiğinizde ulaşır.' },
  { key: 'TR W7 admins see sender',         text: 'ADA yöneticileri, ADA\'nın sizin adınıza gönderdiği her siparişin hangi ADA hesabından geldiğini (hesap adı ve kısmen gizlenmiş e-posta adresi), siparişle ve restorana ulaşıp ulaşmadığıyla birlikte görebilir. Bunu restoranlara ve müşterilere yardımcı olmak ve kötüye kullanımı önlemek için kullanırlar. Bu bilgi yalnızca sipariş kaydı kadar (30 gün) tutulur. Telefon numaranız ve adresiniz burada asla gösterilmez.' },
  { key: 'TR W3 Meta',                      text: 'Siparişi sizin adınıza ADA gönderdiğinde, mesajı iletmek için Meta işler. Meta\'nın mesajı kendi sunucularında en fazla 1 saat tuttuğu ayarı kullanırız. Meta mesajı bulunduğunuz ülkenin dışında işleyebilir. Siparişi kendi WhatsApp\'ınızdan gönderirseniz, o mesaj ve telefon numaranız için WhatsApp\'ın kendi gizlilik politikası geçerlidir.' },
  { key: 'TR W4 retention',                 text: 'Bir siparişin iletişim bilgileri (telefon numarası, adres, adres tarifi, harita konumu ve not) — mesaj restoranın telefonuna ulaşana kadar, en fazla 2 saat. 30 günlük sipariş kaydına hiç girmezler.' },
  { key: 'TR W5 legal basis',               text: 'Siparişinizi, telefon numaranızı ve teslimat bilgilerinizi seçtiğiniz restorana göndermek — İstediğiniz siparişi iletmek için. Hukuki dayanak: Sizinle yapılan sözleşmenin ifası' },
  { key: 'TR W8 legal basis',               text: 'ADA yöneticilerinin otomatik bir siparişi hangi hesabın gönderdiğini görmesini sağlamak — Restoranlara ve müşterilere destek olmak ve kötüye kullanımı önlemek için. Hukuki dayanak: Güvenilir ve kötüye kullanıma kapalı bir hizmetteki meşru menfaatimiz' },
  { key: 'TR order status stored',         text: 'Restoran siparişi güncellerse, siparişin durumunu (alındı, hazırlanıyor, yolda veya hazır ya da nedeniyle birlikte iptal edildi) ve her değişikliğin saatini kaydederiz.' },
  { key: 'TR order push token',            text: 'Bir sipariş için bildirimlere izin verirseniz, restoran sipariş durumunu değiştirdiğinde size haber vermek için anlık bildirim jetonunuzu kullanırız. Giriş yapmadıysanız jeton ve uygulama diliniz yalnızca o siparişle birlikte saklanır; sipariş tamamlandığında, en geç oluşturulmasından 12 saat sonra silinir.' },
  { key: 'TR verify page shows type+status', text: 'Ayrıca siparişin gel-al mı adrese teslim mi olduğunu ve güncel durumunu gösterir.' },
  { key: 'TR restaurant PIN cookie',       text: "Restoranlar: doğrulama sayfasında restoranınızın PIN'ini girdiğinizde, tekrar girmeniz gerekmesin diye o cihaza bir çerez kaydederiz ve bir siparişin durumunu hangi cihazın ne zaman değiştirdiğini kaydederiz. Çerez başka hiçbir amaçla kullanılmaz." },
  { key: 'TR status change window',        text: 'Restoran, siparişin durumunu oluşturulmasından sonraki 12 saat boyunca değiştirebilir.' },
  { key: 'TR change/delete in basket',    text: 'Her birini sepette istediğiniz zaman değiştirebilir veya silebilirsiniz.' },
  { key: 'TR address book per account',   text: "Her hesabın telefonda kendi listesi vardır: listenizi yalnızca giriş yaptığınızda görürsünüz ve çıkış yaptığınızda liste telefonda kalır. ADA'yı misafir olarak kullanıyorsanız, kaydettiğiniz adresler çıkış yaptığınızda telefondan silinir. Bunun yerine kaydolmaya veya giriş yapmaya devam ederseniz, bir saat içinde giriş yapan hesaba taşınır. Bir saat geçince silinir; ADA o sırada kapalıysa bir sonraki açılışında silinir. Bu güncellemeden önce kaydedilmiş adresler misafir çıkış yaptığında silinmez: giriş yapan bir sonraki hesap için telefonda gizli olarak bekler." },
  { key: 'TR Android backup',             text: "Android'de, ADA'nın diğer uygulama verileri gibi, kayıtlı adreslerin tümü telefonunuzun kendi Google yedeğine dahil olabilir ve uygulamayı yeniden yüklediğinizde geri gelebilir." },
  { key: 'TR pick-up phone on-phone',      text: 'Gel-al siparişinde en son yazdığınız telefon numarası için de aynısı geçerlidir: bir sonraki siparişte hazır gelmesi için uygulama onu telefonunuzda saklar.' },
  { key: 'TR delivery location bullet',   text: '• Teslimat konumu — adrese teslim için kapınızı haritada işaretlersiniz; haritayı kaydırmak konum izni gerektirmez. “Şu anki konumumu kullan”, izin verirseniz telefonunuzun konumunu yalnızca pini yerleştirmek için kullanır. Pin, o adresle birlikte telefonunuzda saklanır. “Siparişi gönder”e dokunduğunuzda siparişinizle birlikte harita bağlantısı olarak restorana gider; mesaj restoranın telefonuna ulaşınca, en geç 2 saat sonra sileriz.' },
  { key: 'TR onboarding counts',           text: "Karşılama ekranı ve bildirim sayıları: karşılama ekranlarında hangi adımların ve hangi bildirim sorularının gösterildiğini, bunlarda hangi düğmelere dokunulduğunu ve ADA bildirim izni istediğinde verilen yanıtları sayarız. Yalnızca adımı ya da yanıtı, telefonun Android mi iPhone mu olduğunu, uygulama sürümünü ve zamanı kaydederiz; adınızı, hesabınızı veya bir cihaz tanımlayıcısını asla kaydetmeyiz. Bu sayıları bu ekranları iyileştirmek için kullanırız. 90 gün sonra otomatik olarak silinirler; Android'de denediğimiz bir bildirim sorusuna ait sayılar (sorunun gösterilmesi ve verilen yanıtlar) ise 180 gün sonra silinir." },
  { key: 'TR update counts', text: "Uygulama güncelleme pencereleri: ADA, uygulamanın yeni bir sürümü hakkında bir pencere gösterdiğinde bunun gösterildiğini sayarız. Yalnızca güncellemenin isteğe bağlı mı zorunlu mu olduğunu, telefonun Android mi iPhone mu olduğunu, uygulama sürümünü ve zamanı kaydederiz; adınızı, hesabınızı veya bir cihaz tanımlayıcısını asla kaydetmeyiz. Bu sayıları pencerelerin doğru çalıştığını kontrol etmek için kullanırız. 90 gün sonra otomatik olarak silinirler." },
  { key: 'TR onboarding legal basis', text: "• Karşılama ve bildirim ekranlarındaki adımları ve yanıtları saymak — Bu ekranları iyileştirmek için. Hukuki dayanak: Hizmeti iyileştirmeye ilişkin meşru menfaatimiz" },
  { key: 'TR update legal basis', text: "• Uygulama güncelleme penceresinin kaç kez gösterildiğini saymak — Doğru çalıştığını kontrol etmek için. Hukuki dayanak: Uygulamayı güncel tutmaya ilişkin meşru menfaatimiz" },
]
const squash = t => t.replace(/\s+/g, ' ')
function loadTr() {
  const p = join(ROOT, TR_PATH)
  if (!existsSync(p)) throw new Error(`missing Turkish copy: ${TR_PATH}`)
  return squash(readFileSync(p, 'utf8'))
}
function checkTurkish(problems, log, trText) {
  log('\n  Turkish in-app copy (approved delivery sentences, verbatim)')
  for (const s of TR_SENTENCES) {
    if (trText.includes(squash(s.text))) log(`    ✓ ${s.key}`)
    else { problems.push(`"${s.key}" missing or changed in ${TR_PATH} — the approved Turkish sentence must appear word for word`); log(`    ✗ ${s.key.padEnd(30)} missing or changed in ${TR_PATH}`) }
  }
}

// `world` lets --self substitute a mutated flag/texts without touching the real files.
function check(copies, columns, log = console.log, world = null) {
  const problems = []
  const flagOn = world ? world.flagOn : readStudentHubFlag()
  const texts  = world ? world.texts  : loadGoLiveTexts()
  checkEncoding(problems, log)
  checkGoLive(problems, log, flagOn, texts)
  checkCheckinsDisclosure(problems, log, world ? !!world.checkinsOn : readModuleFlag('checkins'), texts)
  checkVoiceDisclosure(problems, log, world ? !!world.voiceOn : readScalarFlag('VOICE_INPUT'), texts)
  checkTurkish(problems, log, world?.trText ?? loadTr())

  // ── 1. same "Last updated" ──
  log('  dates')
  const dates = copies.map(c => {
    const m = c.text.match(/Last updated:\s*([A-Za-z0-9 ,]+?)\s{2,}|Last updated:\s*([A-Za-z]+ \d{1,2}, \d{4}|[A-Za-z]+ \d{4})/)
    return { label: c.label, date: (m && (m[2] || m[1]) || '').trim() }
  })
  for (const d of dates) log(`    ${d.date ? '·' : '✗'} ${d.label.padEnd(24)} ${d.date || '(no "Last updated" found)'}`)
  const distinct = [...new Set(dates.map(d => d.date))]
  if (dates.some(d => !d.date)) problems.push('a copy has no parseable "Last updated" date')
  else if (distinct.length !== 1) problems.push(`the three copies carry ${distinct.length} different dates: ${distinct.join(' / ')}`)
  else log(`    ✓ all three agree: ${distinct[0]}`)

  // ── 2. substance markers ──
  log('\n  commitments (each copy must make the same promises)')
  for (const mk of MARKERS) {
    const missing = copies.filter(c => !mk.re.test(c.text)).map(c => c.label)
    if (missing.length) {
      problems.push(`"${mk.key}" missing from: ${missing.join(', ')} — ${mk.why}`)
      log(`    ✗ ${mk.key.padEnd(22)} missing from ${missing.join(', ')}`)
    } else log(`    ✓ ${mk.key.padEnd(22)} in all ${copies.length}`)
  }

  // ── 3. DERIVED field coverage ──
  log('\n  profile fields (derived from App.js PROFILE_COLUMNS, not a list typed here)')
  const unknown = [], gaps = []
  for (const col of columns) {
    if (EXEMPT[col]) continue
    const re = DISCLOSURE[col]
    if (!re) { unknown.push(col); continue }
    const missing = copies.filter(c => !re.test(c.text)).map(c => c.label)
    if (missing.length) { gaps.push({ col, missing }); log(`    ✗ ${col.padEnd(20)} undisclosed in ${missing.join(', ')}`) }
  }
  const covered = columns.filter(c => !EXEMPT[c] && DISCLOSURE[c]).length
  if (!gaps.length && !unknown.length) log(`    ✓ all ${covered} disclosable column(s) appear in all three copies`)
  for (const g of gaps) problems.push(`profiles.${g.col} is collected but not disclosed in: ${g.missing.join(', ')}`)
  for (const u of unknown) {
    problems.push(`${u} is in ${columns.sourceOf?.(u) ?? 'the column union'} but this guard has no rule for it — disclose it in all three copies, or add it to EXEMPT with a reason`)
    log(`    ✗ ${u.padEnd(20)} NEW COLUMN — no disclosure rule and not exempt`)
  }
  log(`    · ${Object.keys(EXEMPT).length} column(s) exempt: ${Object.keys(EXEMPT).join(', ')}`)

  return problems
}

// ── --self: every failure path, mutation asserted to have landed first ──
function self() {
  const copies = loadCopies(), columns = readColumns(), quiet = () => {}
  // BASELINE FORCES THE FLAG OFF, and that is not cheating. --self asks "can every
  // failure path go red", and it needs a green starting point to attribute the red to the
  // mutation. Reading the live flag here makes the self-test unusable exactly when someone
  // has flipped the module on locally to preview it — which is step 4 of the go-live SOP,
  // i.e. a normal and correct working state. The tripwire's own paths are driven by
  // flipping flagOn to true as a MUTATION in the two cases below, so nothing goes unchecked.
  const realWorld = { flagOn: false, checkinsOn: false, voiceOn: false, texts: loadGoLiveTexts(), trText: loadTr() }
  if (check(copies, columns, quiet, realWorld).length) {
    console.error('  --self cannot run: the real files are already failing.')
    return 1
  }
  console.log('  baseline: the real files PASS, so any red below is caused by the mutation\n')
  const cases = [
    ['date drift in one copy', () => [copies.map((c,i) => i===0 ? {...c, text: c.text.replace(/Last updated:\s*[A-Za-z]+(?: \d{1,2},)? \d{4}/, 'Last updated: June 2026')} : c), columns],
      ([cs]) => /June 2026/.test(cs[0].text)],
    ['30-day rule dropped from web copy', () => [copies.map(c => c.label === WEB ? {...c, text: c.text.replace(/deleted automatically after 30 days/ig, 'kept')} : c), columns],
      ([cs]) => !/deleted automatically after 30 days/i.test(cs[1].text)],
    ['under-13 sentence dropped from in-app copy', () => [copies.map(c => c.label.startsWith('constants/legal') ? {...c, text: c.text.replace(/we do not store that date/ig, 'we store it')} : c), columns],
      ([cs]) => !/we do not store that date/i.test(cs[2].text)],
    ['a disclosed field vanishes from one copy', () => [copies.map((c,i) => i===0 ? {...c, text: c.text.replace(/date of birth/ig, 'REDACTED')} : c), columns],
      ([cs]) => !/date of birth/i.test(cs[0].text)],
    ['a NEW profile column appears', () => [copies, [...columns, 'passport_number']],
      ([,cols]) => cols.includes('passport_number')],
    // ── The SECOND derived source is load-bearing. If the guard ever stops reading
    //    EDUCATION_COLUMNS, 20261027 moving the affiliation columns out of profiles
    //    would silently retire four disclosure rules and this guard would go GREEN on
    //    unchanged obligations. A new education column with no rule must go red exactly
    //    the way a new profiles column does.
    ['a NEW student_education column appears', () => [copies, [...columns, 'transcript_url']],
      ([,cols]) => cols.includes('transcript_url')],
    // ── The go-live tripwire. Flipping the flag against copy that still carries a
    //    retracted sentence must turn it red.
    //
    //    ⚠ THE STALE SENTENCE IS INJECTED, NOT BORROWED FROM THE REAL FILES. Both cases
    //      below used to mutate only the flag and rely on realWorld.texts still being
    //      stale. That worked exactly until the copy was legitimately rewritten
    //      (2026-09-20), at which point neither mutation could land and BOTH paths went
    //      unreachable — reported as "MUTATION DID NOT LAND", i.e. a self-test that
    //      expires the moment the thing it guards is fixed. Injecting makes them
    //      permanently reachable, and `landed()` still runs the real GOLIVE_STALE regex
    //      over the injected text, so a sentence that drifts from its rule says so
    //      loudly instead of quietly passing.
    ['Student Hub goes live on stale privacy copy',
      () => {
        const texts = { ...realWorld.texts }
        texts['constants/legal/privacy.en.js'] += '\nYour data is never visible to other customers.\n'
        return [copies, columns, { flagOn: true, texts }]
      },
      ([,,w]) => w.flagOn === true && /never visible to other customers/i.test(w.texts['constants/legal/privacy.en.js'])],
    // ── …and the Turkish copy is checked INDEPENDENTLY: English clean, Turkish carrying
    //    the retracted sentence, must still fire — otherwise a Turkish reader keeps a
    //    promise the English reader has had retracted. That is the worse half of the
    //    failure, because the Turkish reader is the one most likely to be a student here.
    ['live, English clean, Turkish left stale',
      () => {
        const texts = { ...realWorld.texts }
        texts['constants/legal/privacy.tr.js'] += '\nVerileriniz diğer müşterilere hiçbir zaman görünmez.\n'
        return [copies, columns, { flagOn: true, texts }]
      },
      ([,,w]) => !/never visible to other customers/i.test(w.texts[WEB])
             && /diğer müşterilere hiçbir zaman görünmez/i.test(w.texts['constants/legal/privacy.tr.js'])],
    // ── Check-ins tripwire: the flag on, against copy WITHOUT the disclosure (injected by
    //    stripping the English marker, so the case stays reachable after the policy lands).
    ['check-ins go live without the disclosure',
      () => {
        const texts = { ...realWorld.texts }
        texts[WEB] = texts[WEB].replace(/within 150 metres of the place/g, 'nearby')
        return [copies, columns, { ...realWorld, checkinsOn: true, texts }]
      },
      ([,,w]) => w.checkinsOn === true && !/within 150 metres of the place/.test(w.texts[WEB])],
    ['check-ins live, Turkish copy missing the switch',
      () => {
        const texts = { ...realWorld.texts }
        texts['constants/legal/privacy.tr.js'] = texts['constants/legal/privacy.tr.js'].replace(/Check-in'lerimi gizle/g, 'ayar')
        return [copies, columns, { ...realWorld, checkinsOn: true, texts }]
      },
      ([,,w]) => w.checkinsOn === true && !/Check-in'lerimi gizle/.test(w.texts['constants/legal/privacy.tr.js'])],
    ['check-ins live, a copy not naming Google as recipient of the position',
      () => {
        const texts = { ...realWorld.texts }
        texts[PUB] = (texts[PUB] ?? '').replace(/independent controller/g, 'partner')
        return [copies, columns, { ...realWorld, checkinsOn: true, texts }]
      },
      ([,,w]) => w.checkinsOn === true && !/independent controller/.test(w.texts[PUB] ?? '')],
    ['voice input on, docs copy without the microphone line',
      () => {
        const texts = { ...realWorld.texts }
        texts[PUB] = (texts[PUB] ?? '').replace(/ADA never records or stores audio/g, 'ADA may keep audio')
        return [copies, columns, { ...realWorld, voiceOn: true, texts }]
      },
      ([,,w]) => w.voiceOn === true && !/ADA never records or stores audio/.test(w.texts[PUB] ?? '')],
    ['voice input on, Turkish copy without the microphone line',
      () => {
        const texts = { ...realWorld.texts }
        texts['constants/legal/privacy.tr.js'] = texts['constants/legal/privacy.tr.js'].replace(/ADA hiçbir zaman ses kaydetmez veya saklamaz/g, 'ADA ses saklayabilir')
        return [copies, columns, { ...realWorld, voiceOn: true, texts }]
      },
      ([,,w]) => w.voiceOn === true && !/ADA hiçbir zaman ses kaydetmez veya saklamaz/.test(w.texts['constants/legal/privacy.tr.js'])],
    ['Turkish phone phrase dropped', () => [copies, columns, { ...realWorld, trText: realWorld.trText.replace('yazdığınız telefon numarası, ', '') }],
      ([,,w]) => !w.trText.includes('yazdığınız telefon numarası, ')],
    ['onboarding counts: 90 days changed in the web copy', () => [copies.map(c => c.label === WEB ? {...c, text: c.text.replace(/automatically after 90 days; the counts/, 'automatically after 60 days; the counts')} : c), columns],
      ([cs]) => cs.some(c => /60 days; the counts/.test(c.text))],
    ['onboarding counts: 180 days changed in Turkish', () => [copies, columns, { ...realWorld, trText: realWorld.trText.replace('ise 180 gün sonra', 'ise 90 gün sonra') }],
      ([,,w]) => w.trText.includes('ise 90 gün sonra')],
    ['update pop-up counts: 90 days changed in one copy', () => [copies.map((c,i) => i===0 ? {...c, text: c.text.replace(/the pop-ups work\. They are deleted automatically after 90 days/, 'the pop-ups work. They are deleted automatically after 60 days')} : c), columns],
      ([cs]) => /the pop-ups work\. They are deleted automatically after 60 days/.test(cs[0].text)],
    ['guest addresses: one hour changed in one copy', () => [copies.map((c,i) => i===0 ? {...c, text: c.text.replace('signs in within one hour', 'signs in within one day')} : c), columns],
      ([cs]) => cs[0].text.includes('signs in within one day')],
    ['guest addresses: one hour changed in Turkish', () => [copies, columns, { ...realWorld, trText: realWorld.trText.replace('bir saat içinde giriş yapan hesaba', 'bir gün içinde giriş yapan hesaba') }],
      ([,,w]) => w.trText.includes('bir gün içinde giriş yapan hesaba')],
    ['Turkish address-book sentence reworded', () => [copies, columns, { ...realWorld, trText: realWorld.trText.replace('en fazla 10 teslimat adresini', 'en fazla 20 teslimat adresini') }],
      ([,,w]) => w.trText.includes('en fazla 20 teslimat adresini')],
  ]
  let bad = 0
  const doc = v => `<p>Version ${v}</p>`
  const pendingOk = pendingProblem('x', doc('2026-12-31'), doc('2026-12-28.2')) === null && pendingProblem('x', null, doc('2026-12-31')) === null
  const pendingRed = pendingProblem('x', doc('2026-12-31'), doc('2026-12-31')) !== null
  console.log(`    ${pendingOk && pendingRed ? '✓' : '✗'} a pending copy left behind after its release`)
  if (!(pendingOk && pendingRed)) bad++
  const releaseOk = releaseProblems([]).length === 0 && releaseProblems(['legal-pending/web/privacy.html']).length === 1
  console.log(`    ${releaseOk ? '✓' : '✗'} an app update while a public copy is still waiting`)
  if (!releaseOk) bad++
  const baseOk = baseProblem('x', 'new', 'old', sha256('old')) === null && baseProblem('x', null, 'old', undefined) === null
  const baseRed = baseProblem('x', 'new', 'edited', sha256('old')) !== null && baseProblem('x', 'new', 'old', undefined) !== null
  console.log(`    ${baseOk && baseRed ? '✓' : '✗'} a public page edited while its new text waits`)
  if (!(baseOk && baseRed)) bad++
  for (const [name, build, landed] of cases) {
    const world = build()
    if (!landed(world)) { console.error(`    ✗ ${name.padEnd(46)} MUTATION DID NOT LAND — the test is broken, not the guard`); bad++; continue }
    const found = check(world[0], world[1], quiet, world[2] ?? realWorld)
    if (!found.length) { console.error(`    ✗ ${name.padEnd(46)} mutation landed but the guard stayed GREEN`); bad++; continue }
    console.log(`    ✓ ${name.padEnd(46)} red: ${found[0].slice(0, 90)}`)
  }
  console.log(`\n  ${cases.length + 3 - bad}/${cases.length + 3} failure paths reachable`)
  return bad === 0 ? 0 : 1
}

// ── main ──
const warnOnly = process.argv.includes('--warn')
const isSelf   = process.argv.includes('--self')

console.log('privacy parity guard — THREE copies of one document')
console.log('  ANSWERS:     do the three privacy FILES in this repo say the same thing?')
console.log('  DOES *NOT*:  do the three published URLs say the same thing? Each copy publishes')
console.log('               by a different action, so identical files can still mean three')
console.log('               different live versions. Content parity is not URL parity.\n')
for (const c of COPIES) console.log(`    ${c.label.padEnd(24)} → ${c.publishes}`)
console.log('')

if (isSelf) {
  const code = self()
  console.log(code === 0 ? '\n  --self PASS — every failure path goes red.' : '\n  --self FAIL — a path is unreachable. Fix the guard.')
  process.exit(code)
}

let problems
try { problems = check(loadCopies(), readColumns()) }
catch (e) { console.error(`\n  FAIL — ${e.message}`); process.exit(warnOnly ? 0 : 1) }

// The policy's "about 10 km" is a promise about CODE: App.js rounds the weather request to
// 0.1°. If the rounding changes, the published sentence is false — so they fail together.
{
  const app = readFileSync(join(ROOT, 'App.js'), 'utf8')
  const ok = /Math\.round\(coords\.latitude \* 10\) \/ 10/.test(app)
    && /Math\.round\(coords\.longitude \* 10\) \/ 10/.test(app)
  if (!ok) problems.push('App.js no longer rounds the weather request to 0.1° — the Location section promises "about 10 km". Change the code and all copies together.')
  console.log(`\n  weather precision (App.js ↔ policy)\n    ${ok ? '✓ App.js rounds to 0.1° (~10 km), as the policy says' : '✗ App.js rounding no longer matches "about 10 km"'}`)
}

problems.push(...pendingProblems(ROOT))
if (process.argv.includes('--release')) problems.push(...releaseProblems(WAITING))

if (!problems.length) {
  console.log('\n  PASS — the three FILES agree.')
  console.log('  This says nothing about what is LIVE. To publish: `git push` (docs/),')
  console.log('  `npm run web:deploy` (web/), `npm run ota` (in-app) — three separate actions.')
  process.exit(0)
}
console.error(`\n  ${warnOnly ? 'WARNING' : 'FAIL'} — the three privacy copies do not agree.`)
for (const p of problems) console.error('    • ' + p)
if (warnOnly) {
  console.error('\n  Not blocking the push: `git push` publishes docs/ only, and the in-app copy')
  console.error('  waiting for an OTA is a NORMAL state. This blocks at `web:deploy` and `ota`.')
  process.exit(0)
}
console.error('\n  Blocking: this IS a publish action. Fix every copy, not just the one you are shipping.')
process.exit(1)
