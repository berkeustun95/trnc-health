#!/usr/bin/env node
// ─── Dark-launch flag guard ──────────────────────────────────────────────────
//
//   node scripts/check-module-flags.mjs        # exit 0 if flags match the baseline
//
// WHY: a module is dark-launched by leaving its MODULE_FLAGS entry false. Flipping one
// to true LOCALLY is the only practical way to look at a gated screen — the customer
// route is Home tile -> App.js gate -> screen, and admins never enter that chain at all
// (they short-circuit to AdminScreen), so the `|| isAdmin` bypass cannot be used to
// preview it.
//
// The danger is not the flip. It is forgetting to unflip:
//   • committing it   -> the module is live for everyone on the next release
//   • `eas update`    -> the module is live for everyone IMMEDIATELY, because eas update
//                        bundles the WORKING TREE, not git HEAD. An uncommitted flip
//                        ships. That is the real risk, and it is the one a git hook
//                        cannot see.
//
// THE BASELINE LIVES HERE, IN A COMMITTED FILE, ON PURPOSE. Launching a module for real
// means editing constants/flags.js AND this file in the same commit — two deliberate
// edits instead of one forgettable one. If you flip a flag and this guard fails, that is
// the guard working; do not "fix" it by loosening the baseline unless you are genuinely
// launching.

import { readFileSync, readdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FLAGS_FILE = 'constants/flags.js'

// ─── EXPECTED STATE — update this ONLY when a module genuinely launches ──────
const EXPECTED_MODULES = {
  homeServices:  true,   // live 2026-09-09 — partner-only, TadilArt Cyprus
  grooming:      false,
  garages:       false,
  transport:     false,
  insurance:     false,
  pets:          true,   // live
  events:        true,   // live
  jobs:          false,
  accommodation: true,   // live 2026-08-24 — Novest partner feed, 88 listings
  // ⚠ BEFORE YOU CHANGE THIS LINE — a decision, not a reminder.
  //   10 accounts accepted terms_version '2026-09', a privacy policy promising their
  //   data is never visible to other users. Flipping studentHub is the act that makes
  //   that false FOR THEM, not only for people who sign up afterwards; the published
  //   policy is 2026-09-20 and says the opposite. Nobody has been re-asked.
  //     SELECT id, terms_accepted_at FROM profiles
  //      WHERE terms_version IS NULL OR terms_version < '2026-09-20';   -- NOT '<> current': 2026-09-24 did not change this
  //   It sits here rather than only in the SOP because this line is the one you cannot
  //   flip the module without editing. Full note: step 6 of the go-live SOP in CLAUDE.md.
  studentHub:    true,
  explore:       true,   // live 2026-08-26 — Explore module + map tab
  towing:        true,   // live
  checkins:      true,   // live 2026-10-08 — check-ins + Google places (20261092/20261093)
  duyurular:     true,   // live 2026-10-11 — official announcements (20261102/20261104/20261105)
  ehliyet:       true,   // live 2026-10-14 — driving schools (20261108/20261109/20261110); no waitlist
  cars:          false,  // Araçlar, dark — 20261165/20261166/20261167; Coming Soon + waitlist until live
  marketplace:   false,  // Bandabuliya, dark again 2026-11-22 (was live 2026-11-12; 20261183/84/85 + 20261190); no waitlist
}
// ─── GO-LIVE WAITLIST BLAST ──────────────────────────────────────────────────
//
// notify_module_waitlist() is never called by anything — no trigger, no cron, nothing in
// the OTA path. It is a manual step, and a missed one is INVISIBLE: the people affected
// keep waiting and never complain about a notification they do not know was due.
//
// pets proved it. Four people sat un-notified for SIXTEEN DAYS after the module went
// live, and it only came to light because an unrelated towing error sent someone
// looking at the table. Nothing was going to surface that on its own.
//
// So: a module listed live in EXPECTED_MODULES must also appear here, or the guard
// fails. The day you flip a module on, you cannot push until you have answered the
// question "and did I notify the people waiting for it?".
//
// ⚠ HONEST LIMIT — this is a forced ACKNOWLEDGEMENT, not proof of delivery. This script
//   runs offline and cannot reach the database. It guarantees the question gets asked at
//   the right moment and leaves the answer in git history; it cannot guarantee the blast
//   actually sent. Pair it with supabase/audit_module_waitlist_owed.sql, which is the
//   part that checks reality.
const WAITLIST_BLAST_DONE = new Set([
  // 3 OWED, NOT YET SENT. Measured 2026-09-09 as postgres: 3 signups, all 3
  //    never_notified, the first waiting since 2026-08-12 — a month before launch.
  //    Send with notify_module_waitlist('homeServices') at step 7, AFTER the OTA is
  //    verified on device; notifying earlier sends people to a screen that has not
  //    updated yet, which is the one thing worse than not notifying them.
  //
  //    This entry being present is an ACKNOWLEDGEMENT, not proof of delivery — the guard
  //    runs offline and cannot reach the database. Update this line to "3 notified
  //    <date>" once the blast has run, the way pets and events read.
  //
  //    The figure had to come from a human: module_waitlist has no anon SELECT policy at
  //    all (mw_read_own and mw_admin_read_all are both TO authenticated), so a read with
  //    the repo's anon key returns 0 whether the table holds nothing or hundreds —
  //    structurally pinned, the same trap as the pending partner row.
  'homeServices',
  'pets',    // 4 notified 2026-08-23, 16 days late — see the note above
  'events',  // 1 signup
  'checkins', // 3 notified 2026-10-09 10:16 UTC (20261100), after Berke verified OTA 01a1201f on the
              // Play Store build — the blast asserted 0/3 before and 3/3 stamped today after.
  'towing',  // 0 signups: every entry point was flag-gated, so nobody could reach
             // its Coming Soon screen to sign up. Nothing owed, ever.

  // 7 notified 2026-08-24, same day as launch — the OTA landed, was verified on the
  // Play Store build across two full open/kill/reopen cycles, and the blast went out
  // immediately after. This entry was briefly the word OWED instead of a date, because
  // the guard blocks both `git push` and `npm run ota` while a live module's blast is
  // outstanding, and the SOP requires notifying LAST. See the log entry "The guard and
  // the SOP contradict each other" — that deadlock is unfixed and will hit the next six
  // launches.
  'accommodation',

  // 2 notified 2026-08-26, same day as launch. The OTA published (update group
  // 1dcf02a2), was verified on the Play Store build across two full open/kill/reopen
  // cycles, and the blast went out immediately after. Both had been waiting since
  // 2026-08-17.
  //
  // ⚠ THE DEADLOCK ABOVE NOW HAS A RESOLUTION — use it for the next six launches.
  //   accommodation records it as unfixed: this guard demands the entry at PUSH time,
  //   the SOP notifies at step 10 AFTER device verification, and both cannot be first.
  //   The way through is to stop treating the Set as a delivery claim. It is an
  //   ACKNOWLEDGEMENT that the question was asked. So the entry lands at push time
  //   carrying the HONEST state — "N owed as of DATE — NOT yet sent, blast after OTA
  //   verification" — and a follow-up commit replaces it with the sent date once the
  //   blast has actually run. Two commits, one truthful git record at every point, and
  //   nothing blocked. Do not go back to writing a date before sending one.
  'explore',
  // ─── studentHub ───────────────────────────────────────────────────────────
  // 6 notified 2026-09-20, on the day of launch and none late. Read BEFORE the blast,
  // which is the only order in which the number means anything:
  //
  //     select module, count(*) filter (where notified_at is not null) as notified,
  //            count(*) as total
  //     from module_waitlist where module = 'studentHub';     -- 0 of 6
  //     select notify_module_waitlist('studentHub');          -- 6
  //
  //   The pre-read is not ceremony. A BURNT list and an EMPTY list are the same number
  //   coming out of the blast: notify_module_waitlist stamps notified_at as it goes, so
  //   a list consumed by anything other than a launch returns 0 and reads as "nobody
  //   ever signed up". 0 of 6 beforehand is what makes the 6 afterwards evidence of
  //   delivery rather than of an empty table. That check is now step 10 of the SOP.
  //
  //   Sent after the OTA was verified on device across two launch cycles, and after both
  //   window-only tests — the stale-affiliation recovery path and the message deep link,
  //   warm and cold — which stop being testable once 20261027 lands.
  //
  //   Still an ACKNOWLEDGEMENT rather than proof of delivery: this guard runs offline and
  //   cannot see exp.host. supabase/audit_module_waitlist_owed.sql is the half that
  //   checks reality, and pets is why — four people sat un-notified for sixteen days
  //   with every check in this repo green.
  'studentHub',
  // ─── duyurular ────────────────────────────────────────────────────────────
  // 0 owed as of 2026-10-11: the list read 0 of 0 BEFORE go-live (readonly run 38127886568,
  // waitlist_total 0, notified 0, last stamp null), so it is an unused list, not a burnt one.
  // Normal users never had an entry to its Coming Soon screen (the Şehir tile only ever shipped
  // to ADA Preview), so nothing was sent and nothing is owed.
  'duyurular',
  'ehliyet',  // 0 signups (read 2026-10-14, supabase/readonly/ehliyet_golive.sql, run 38559171228):
              // no waitlist UI and no ComingSoon screen (NO_WAITLIST), so nothing is owed.
  'marketplace',  // Bandabuliya, live 2026-11-12, dark again 2026-11-22: never had a waitlist UI or ComingSoon screen
                  // (NO_WAITLIST, checked structurally below), so nobody could sign up and nothing is owed.
])

const EXPECTED_SCALARS = {
  FEATURED_LIVE:         false,
  // Velesbit Postası Home banner: on since the go-live PR (2026-11-23); production publish gated by its release hold.
  VELES_LIVE:            true,
  EXPLORE_FEATURED_LIVE: false,
  PRICE_COMPARE_LIVE:    false,
  // Both lived as local constants in App.js until 2026-10-11, outside this guard.
  GARAGES_LIVE:          false,
  WELCOME_VIDEO_LIVE:    false,
  // Boot splash for production users (Preview has it on via extra.appVariant). Flipped on device
  // for recordings, so baselined: a working-tree `true` must not ride out on an unrelated OTA.
  BOOT_SPLASH_LIVE:      true,   // live 2026-10-25
  // Ask Oli guided chat (20261163). A working-tree flip swaps every user's Oli sheet for the chat and starts
  // saving chat text the live privacy policy may not describe yet — the policy publish is part of its go-live.
  OLI_CHAT_LIVE:         true,   // live 2026-11-07
  PROFILE_GATE_LIVE:     true,   // live 2026-09-02
  // Heading text in the profile wizard. Neither value is a launch — false ships the
  // headingless form, true ships the headed one — but it is compared on device by
  // flipping it, and a working-tree flip is exactly what `eas update` bundles. Baselined
  // so the comparison cannot ride out on an unrelated OTA.
  SHOW_WIZARD_HEADINGS:  false,
  // Swaps the bottom-nav map tab from the health MapScreen to the Explore map. Unlike the
  // others this does not gate NEW content — it replaces a surface users already have, so
  // an accidental flip is a downgrade for every user, not merely an early reveal.
  EXPLORE_MAP_LIVE:      true,
  // Visit NCY walking routes on the Keşfet map. A working-tree flip ships a partner's
  // routes to every user — and if their stops are still pending, ships them with holes.
  EXPLORE_ROUTES_LIVE:   true,   // live 2026-09-24
  // Route medals. A working-tree flip starts tracking visits and writing account data the
  // live privacy policy does not yet describe — the policy publish is part of its go-live.
  ROUTE_MEDALS_LIVE:     true,   // live 2026-09-27
  // The Home redesign. Like EXPLORE_MAP_LIVE this replaces a surface every user already
  // has rather than revealing new content, so a working-tree flip left over from a device
  // comparison is a whole-app visual change shipped to everyone, not an early reveal.
  //
  // It is a scalar and not a MODULE_FLAGS key on purpose — see the note in flags.js.
  // Putting it in that map would fail this script's own waitlist and notify-path checks
  // against a perfectly correct app.
  HOME_V2_LIVE:          true,   // live 2026-09-08 — first OTA that reaches users
  // The app-wide redesign. Live from runtime 1.3.0 (release/redesign-1, 2026-10-02): the new
  // binaries carry the native side (expo-image, nav-bar theme); 1.2.0 never gets a 1.3.0 update.
  // Visual rollback = this AND flags.js back to false, one commit, OTA on 1.3.0.
  REDESIGN_LIVE:         true,
  // Tile-label typeface experiment (Inter vs Manrope). Neither value is a launch, but it
  // is compared ON DEVICE by flipping it, and a working-tree flip is exactly what
  // `eas update` bundles. Baselined so the comparison cannot ship by accident.
  TILE_FONT_MANROPE:     false,
  // Banner advertising. Unlike the flags above it does not by itself reveal or replace
  // anything: every slot is unsold until a row is INSERTed by hand and ad_banners.is_active
  // DEFAULTs to false, so a flip against an empty table changes nothing a user can see.
  // Baselined anyway, for the reason every scalar here is — `eas update` bundles the
  // WORKING TREE, and the day there IS a live row this becomes the one boolean between a
  // paying advertiser's banner and every user's Home screen. A flip left over from a device
  // check would ship it early, or (worse, mid-campaign) unship it.
  //
  // NOT a MODULE_FLAGS key: advertising has no waitlist and cannot be notified about, so
  // that map's WAITLIST_BLAST_DONE and notify-path checks would fail against a perfectly
  // correct app. Same resolution as HOME_V2_LIVE and PROFILE_GATE_LIVE.
  AD_BANNERS_LIVE:       false,
  AD_HOUSE_BANNER_LIVE:  false,
  DOVEC_PARTNER_LIVE:    false,
  WORK_WITH_ADA_ROW_LIVE: false,
  // Ev Hizmetleri partner preview (dev-only). It is dead-coded out of a release bundle by
  // `__DEV__ &&`, so unlike every scalar above it a flip cannot reach a user through the
  // app at all. It is baselined anyway, and the reason is worth stating: the fold happens
  // at BUILD time, and `eas update` publishes a JS bundle built from the working tree
  // without ever asking whether the flag was meant to be on. Belt and braces, and the
  // braces are the ones that hold for OTA.
  PREVIEW_PENDING_PARTNERS: false,
  // Ev Hizmetleri self-registration. Unlike the scalars above it is not a preview or a
  // look experiment — it expresses a commercial POLICY, and its database half (20261012)
  // cannot be reversed by flipping a boolean. Baselined so a flip cannot be pushed or
  // ride out on `npm run ota` without somebody deciding the directory is open again.
  HS_SELF_REGISTRATION:  false,
  // Yurtlar — the dorm-partner segment of Emlak & Konaklama. Not a MODULE_FLAGS key: it
  // gates a SEGMENT inside a module that is already live, so there is no Coming Soon
  // screen to collect a waitlist from and nothing for the notify path to send. Putting it
  // in that map would fail this script's own WAITLIST_BLAST_DONE and notify checks against
  // a perfectly correct app — the same reason HOME_V2_LIVE and AD_BANNERS_LIVE are here.
  //
  // Baselined because a flip is user-visible at once: it adds (or removes) the promoted
  // Yurtlar tab, so a working-tree flip left over from a device check would ship Yurtlar
  // early to every user, or hide it from them.
  DORMS_LIVE:            true,   // live 2026-09-13
  // Oteller (KITOB hotels). Baselined because a flip publishes a third-party
  // association's name and badge — permission first, see the precondition list on the flag.
  HOTELS_LIVE:           true,   // live at unfreeze (KITOB approved 2026-10-04)
  // Günlük Kiralık (North Houses). Hidden 2026-10-30 for want of the partner's written OK and a logo;
  // both received 2026-11-02, content re-checked and Turkish device pass the same day.
  NORTH_HOUSES_LIVE:     true,   // live 2026-11-07 on Berke's go, alone after the Base C release (Alkent name)
  // Production switch for the booking-request form (needs 20261148 applied + privacy wording published).
  // ADA Preview has its own switch (NORTH_HOUSES_FORM_PREVIEW, constants/redesign.js).
  NORTH_HOUSES_FORM_LIVE: true,  // live 2026-11-07 with NORTH_HOUSES_LIVE (20261148 applied, privacy published)
  LIVE_SCORES_LIVE:      true,   // live 2026-12-10: KTFF Süper Lig + 1. Lig (TRNC football only), Berke's Preview check of 01a25f31
  // Shiny Paw & Trail Hotel — the pet hotel partner surface inside Evcil Hayvanlar. Not a
  // MODULE_FLAGS key for the same mechanical reason DORMS_LIVE is not: it gates a PARTNER
  // inside a module that is already live, so there is no Coming Soon screen, no waitlist
  // and nothing for the notify path to send — a true entry in that map would fail this
  // script's own WAITLIST_BLAST_DONE and notify checks against a correct app.
  //
  // Baselined because a flip is user-visible the moment it ships: the partner card appears
  // on PetsHomeScreen, which every user of a LIVE module reaches. `eas update` bundles the
  // WORKING TREE, so a flag left flipped after a device pass is a partnership announced
  // early — to everyone, with no way to take it back except another OTA.
  PET_HOTEL_LIVE:        true,    // live 2026-09-24
  // The pets import timeline calculator. Baselined for the usual `eas update` reason, and
  // with a sharper one of its own: the screen was UNREACHABLE before this flag existed, so
  // flipping it does not restore something — it publishes a calculator whose waiting
  // intervals have not been verified since June 2026. It converts an unverified rule into
  // a confident date somebody books a flight against.
  PETS_TIMELINE_LIVE:    false,
  // The signup terms checkbox. Baselined for the usual reason — `eas update` bundles the
  // WORKING TREE — and it still matters now that it is TRUE, in the other direction: a
  // working-tree revert left over from a comparison would ship a signup screen that
  // silently stops recording consent, which is the failure nobody notices because the
  // screen still works. Consent is not a thing you can quietly un-collect, and it is not
  // a thing you can quietly stop collecting either.
  TERMS_CHECKBOX_LIVE:   true,   // live 2026-09-13
  // Bağlantı & eSIM (KKTCELL partner module). Not a MODULE_FLAGS key for this script's
  // OWN reasons: the notify-path loop below iterates every key in that map with no
  // live-filter, so even `connectivity: false` would demand the key in both SQL lists
  // inside notify_module_waitlist and module_notif_text — blocking every push and every
  // OTA to buy nothing, because the module never renders ComingSoonScreen and so never
  // writes a module_waitlist row. Its demand lives in `esim_waitlist`, a separate table
  // the RPC cannot see; notifying those signups on go-live is MANUAL.
  //
  // Baselined for the usual reason, with one extra edge: flipping it needs a NATIVE build,
  // not an OTA. Screen 3 handoff uses expo-web-browser, absent from every binary built
  // before 2026-09-13, and runtimeVersion.policy 'appVersion' does not fence them. A
  // working-tree flip riding out on an unrelated `npm run ota` would expose a module whose
  // primary CTA cannot work on any install that has not taken the new build.
  CONNECTIVITY_LIVE:     true,
  // Social sign-in kill-switch. Baselined TRUE: a working-tree flip to false left over from
  // testing the email-only screen would ship a sign-in screen that has silently dropped
  // Google and Apple — and locked every social-only account out with it.
  SOCIAL_AUTH_LIVE:      true,
  // Ask Oli voice input. Baselined because a flip turns the microphone on for every user of
  // a build that has the module, and the privacy policy + store Audio answers must be live first.
  VOICE_INPUT:           true,   // 1.4.0 store build (2026-10-09)

  // Yeme-İçme section. A flip opens the eateries Home tile and screens for every user; the
  // partner rows must be loaded and active first (see the precondition list on the flag).
  EATERY_LIVE:           true,
  // Crunchy Express partner. Needs EATERY_LIVE; scripts/check-eatery-partners.mjs enforces that.
  CRUNCHY_EXPRESS_LIVE:  true,
  // Duyurular share entry points. A flip puts a share icon and button on a LIVE module for every user. ON 2026-12-02
  // (Berke's step-2 go); ADA Preview and dev see it through DUYURU_SHARE (constants/redesign.js) either way.
  DUYURU_SHARE_LIVE:     true,
  // Events social (share one event, then Gidiyorum + map layer). ON 2026-12-08 (Berke's go-live prep; production ships with
  // his OTA go on the exact commit). ADA Preview and dev see it through EVENTS_SOCIAL (constants/redesign.js) either way.
  EVENTS_SOCIAL_LIVE:    true,
  // Events round 2 (search, Ücretsiz, 05:00 date rule). Merged dark: a flip changes a LIVE module for every user.
  // ADA Preview and dev see it through EVENTS_FIND (constants/redesign.js) either way.
  EVENTS_FIND_LIVE:      true,
  // Events organiser (Etkinliklerim, admin settings card). Merged dark. ADA Preview and dev see it through EVENTS_ORGANISER
  // (constants/redesign.js) either way.
  EVENTS_ORGANISER_LIVE: false,
  // Events 1B (Popüler + Yeni eklenenler). Merged dark: a flip adds a row and two reads to a LIVE module. ADA Preview and dev see it
  // through EVENTS_VIEWS (constants/redesign.js) either way.
  EVENTS_VIEWS_LIVE:     true,
  // Events 1C (Şimdi on the Keşfet map: live pins, chip, venue now/next card). Merged dark: a flip adds pins and a chip to a LIVE module.
  // ADA Preview and dev see it through MAP_NOW (constants/redesign.js) either way.
  MAP_NOW_LIVE:          true,
  // Events 2C (Gişe hide: admin RPC switch, Gizlenen, Planlarım v2 note, off-feed rule). Merged dark: false = exactly as before. NO Preview/dev
  // override: Preview hits production, where the 20261310 tables do not exist yet. Flips together with the server switch, on Berke's go.
  EVENTS_GISE_HIDE_LIVE: false,
  // Canlı Skor follow (star, bell, Takip tab, push routing). ON for the go-live release; production ships with Berke's OTA go on the exact commit. ADA Preview and dev
  // see it through KTFF_FOLLOW (constants/redesign.js) either way.
  KTFF_FOLLOW_LIVE:      true,
  // Gidiyorum asks for event reminders only (event_push_tokens). Merged dark: a flip changes what a LIVE button asks and starts saving a push address
  // the live privacy policy does not describe yet. ADA Preview and dev see it through EVENT_REMINDER_ASK (constants/redesign.js) either way.
  EVENT_REMINDER_ASK_LIVE: false,
}

const src = readFileSync(resolve(ROOT, FLAGS_FILE), 'utf8')

// Strip // and /* */ comments so a commented-out `accommodation: true` in the prose
// above the object cannot be read as a live value.
const code = src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').map(l => l.replace(/(^|\s)\/\/.*$/, '')).join('\n')

const block = code.match(/export\s+const\s+MODULE_FLAGS\s*=\s*\{([\s\S]*?)\}/)
if (!block) {
  console.error(`FLAG GUARD: could not find MODULE_FLAGS in ${FLAGS_FILE}.`)
  process.exit(1)
}

const actualModules = {}
for (const m of block[1].matchAll(/([A-Za-z0-9_]+)\s*:\s*(true|false)/g)) {
  actualModules[m[1]] = m[2] === 'true'
}
const actualScalars = {}
for (const k of Object.keys(EXPECTED_SCALARS)) {
  const m = code.match(new RegExp(`export\\s+const\\s+${k}\\s*=\\s*(true|false)`))
  if (m) actualScalars[k] = m[1] === 'true'
}

const problems = []
for (const [k, want] of Object.entries(EXPECTED_MODULES)) {
  if (!(k in actualModules)) { problems.push(`MODULE_FLAGS.${k} is missing from ${FLAGS_FILE}`); continue }
  if (actualModules[k] !== want) {
    problems.push(`MODULE_FLAGS.${k} is ${actualModules[k]}, baseline says ${want}`
      + (actualModules[k] ? '  <-- a gated module would go LIVE' : ''))
  }
}
for (const k of Object.keys(actualModules)) {
  if (!(k in EXPECTED_MODULES)) problems.push(`MODULE_FLAGS.${k} is new and not in this guard's baseline — add it`)
}
// A scalar the baseline knows about that is NOT DECLARED in flags.js is a failure, not a
// skip. The old `if (k in actualScalars && ...)` form passed silently when the export was
// missing entirely — caught for real when a `git checkout -- constants/flags.js` (reverting
// a preview flip) also discarded a newly-added declaration: the guard reported OK, while
// App.js imported EXPLORE_MAP_LIVE from a file that no longer exported it. It resolves to
// undefined, which is falsy, so the app looks correct and the flag has silently ceased to
// exist. The one state a flag guard must never report OK is "the flag is gone".
for (const [k, want] of Object.entries(EXPECTED_SCALARS)) {
  if (!(k in actualScalars)) {
    problems.push(`${k} is in this guard's baseline but is not declared in ${FLAGS_FILE} — `
      + `importers get undefined (falsy), so the gate silently defaults open-or-closed with nothing to say it went missing`)
    continue
  }
  if (actualScalars[k] !== want) {
    problems.push(`${k} is ${actualScalars[k]}, baseline says ${want}`)
  }
}

// A live module with nobody having answered for its waitlist.
for (const [k, live] of Object.entries(actualModules)) {
  if (live && !WAITLIST_BLAST_DONE.has(k)) {
    problems.push(`MODULE_FLAGS.${k} is LIVE but not listed in WAITLIST_BLAST_DONE — `
      + `run supabase/audit_module_waitlist_owed.sql, send anything owed, then add '${k}' there`)
  }
}

// ─── NOTIFY-PATH AGREEMENT ───────────────────────────────────────────────────
//
// A module can accept "Notify me" signups the moment ComingSoonScreen is given its key
// — module_waitlist's CHECK is only a shape guard (^[a-zA-Z]{2,40}$ since 20260814), so
// ANY key is accepted. But notifying those people needs the key to ALSO be in two
// hardcoded SQL lists inside notify_module_waitlist / module_notif_text.
//
// Nothing connected those three facts, and they drifted: explore, studentHub and towing
// all collected signups for months while being un-notifiable. The failure is invisible
// until the one moment it matters — the day you launch the module — and it surfaces as
// either "unknown module" or, worse, a NOT NULL violation on notifications.title that
// names nothing relevant.
//
// So the check is mechanical and runs wherever this script already runs: every push
// (.githooks/pre-push), every `npm run ota`, every `eas build`. Add a module to
// MODULE_FLAGS without adding it to the notify path and you cannot ship.
// ⚠ POINTS AT THE MIGRATION THAT MOST RECENTLY REDEFINED THESE TWO FUNCTIONS, not at a
// fixed historical file. CREATE OR REPLACE means the newest definition is the only true
// one, so a migration that adds a module to the notify path MUST repoint this constant in
// the same commit — otherwise the guard reads a superseded file and blocks every push
// complaining about a module the database already knows about.
// 20261167 carries BOTH current bodies (20261104's, plus 'cars'), and proves at apply that it
// differs from the live bodies by exactly those additions.
const NOTIFY_SQL = 'supabase/migrations/20261167_cars_waitlist_notify.sql'
try {
  const sql = readFileSync(resolve(ROOT, NOTIFY_SQL), 'utf8')

  // the RPC's guard list
  const guard = sql.slice(sql.indexOf('p_module NOT IN'))
  const whitelist = new Set([...guard.slice(0, 400).matchAll(/'([a-zA-Z]+)'/g)].map(m => m[1]))

  // the English-fallback display-name list — the one whose absence yields a NULL title
  const fbTail = sql.lastIndexOf('AS g(mod, nm)')
  const fbHead = sql.lastIndexOf('(SELECT nm FROM (VALUES', fbTail)
  const names = new Set([...sql.slice(fbHead, fbTail).matchAll(/\('([a-zA-Z]+)',/g)].map(m => m[1]))

  // Modules with no Coming Soon screen and no waitlist: nobody can sign up, so nothing is ever
  // notified and the notify path needs no entry. ehliyet (2026-10-13): dark until a flag flip.
  // Remove the entry if it ever gets a waitlist.
  // marketplace: live 2026-11-12, dark again from 2026-11-22 (tile hidden, Preview dark too; no Coming Soon).
  const NO_WAITLIST = new Set(['ehliyet', 'marketplace'])
  // The exemption must not mask a real gap: an exempt key has to be a known module, must never
  // reach ComingSoonScreen (that screen takes waitlist signups), and must not be COMING_SOON.
  const csFiles = ['App.js', ...readdirSync(resolve(ROOT, 'screens')).filter(f => f.endsWith('.js')).map(f => `screens/${f}`)]
  const homeGroupsSrc = readFileSync(resolve(ROOT, 'constants/homeGroups.js'), 'utf8')
  const comingSoon = homeGroupsSrc.match(/const\s+COMING_SOON\s*=\s*new\s+Set\(\[([^\]]*)\]/)
  if (!comingSoon) problems.push('NO_WAITLIST: could not find COMING_SOON in constants/homeGroups.js')
  for (const k of NO_WAITLIST) {
    if (!(k in EXPECTED_MODULES)) problems.push(`NO_WAITLIST exempts "${k}", which is not in EXPECTED_MODULES`)
    for (const f of csFiles) {
      const m = readFileSync(resolve(ROOT, f), 'utf8').match(new RegExp(`moduleKey=["'{]+${k}["'}]`))
      if (m) problems.push(`NO_WAITLIST exempts "${k}" but ${f} renders ComingSoonScreen with ${m[0]} — it takes waitlist signups, so drop the exemption and add the notify entries`)
    }
    const cs = comingSoon && [...comingSoon[1].matchAll(/'([A-Za-z0-9_]+)'/g)].map(x => x[1])
    if (cs && cs.includes(k)) problems.push(`NO_WAITLIST exempts "${k}" but constants/homeGroups.js COMING_SOON contains '${k}'`)
  }
  for (const k of Object.keys(actualModules)) {
    if (NO_WAITLIST.has(k)) continue
    if (!whitelist.has(k)) problems.push(`MODULE_FLAGS.${k} is missing from the notify_module_waitlist whitelist in ${NOTIFY_SQL} — signups for it could never be notified`)
    if (!names.has(k))     problems.push(`MODULE_FLAGS.${k} has no English display name in module_notif_text (${NOTIFY_SQL}) — a blast would abort on notifications.title NOT NULL`)
  }
} catch (e) {
  problems.push(`could not read ${NOTIFY_SQL} to verify the notify path: ${e.message}`)
}

if (problems.length) {
  console.error('')
  console.error('  ┌─ FLAG GUARD FAILED ────────────────────────────────────────────┐')
  for (const p of problems) console.error(`  │ ${p}`)
  console.error('  └────────────────────────────────────────────────────────────────┘')
  console.error('')
  // ⚠ THIS USED TO PRINT `git checkout -- constants/flags.js`, AND THAT WAS DANGEROUS.
  //   That file is edited in almost every feature branch — it is where new flags are
  //   declared, with their reasoning — so it routinely holds UNCOMMITTED WORK at the exact
  //   moment somebody is previewing a screen. A discard-the-file command handed to someone
  //   who is mid-preview and just wants the guard to go quiet is how a day's work
  //   disappears, and the guard would have been the thing that suggested it.
  //
  //   So it names the offending variable and asks for a one-character edit instead. The
  //   guard already knows exactly which flag is wrong; telling the user to reset the whole
  //   file was always more than the situation required.
  const flipped = problems
    .map(p => (p.match(/^((?:MODULE_FLAGS\.)?[A-Za-z0-9_]+) is (?:true|false), baseline says (true|false)/) || []).slice(1))
    .filter(m => m.length)
  console.error(`  If you flipped a flag to preview a screen, set it back BY HAND:`)
  if (flipped.length) {
    for (const [name, want] of flipped) console.error(`      ${name} = ${want}      (in ${FLAGS_FILE})`)
  } else {
    console.error(`      edit ${FLAGS_FILE} and restore the value(s) named above`)
  }
  console.error('')
  console.error(`  Do NOT run \`git checkout -- ${FLAGS_FILE}\` to fix this. That file often`)
  console.error(`  carries uncommitted work — a new flag and its reasoning — and the checkout`)
  console.error(`  would discard it silently along with your preview flip.`)
  console.error('')
  console.error(`  If a module is genuinely launching, update BOTH files in one commit:`)
  console.error(`      ${FLAGS_FILE}  and  scripts/check-module-flags.mjs`)
  console.error('')
  process.exit(1)
}

console.log(`flag guard: OK (${Object.values(EXPECTED_MODULES).filter(Boolean).length} module(s) live: `
  + Object.entries(EXPECTED_MODULES).filter(([, v]) => v).map(([k]) => k).join(', ') + ')')
