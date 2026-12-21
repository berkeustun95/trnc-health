// Dark-launch feature flags. Kept out of App.js so leaf components (directory +
// owner card) can import the flag directly without prop-drilling it four levels.


// Featured tier (paid promotion for facility listings). false = the "Featured"
// badge/pinning is hidden from normal users and the owner "request featured" CTA
// is hidden; admins still see both (isAdmin override) so the tier can be previewed
// before public launch. Flip to true to release Slice 3. Mirrors GARAGES_LIVE.
export const FEATURED_LIVE = false

// Featured tier for Explore PLACES (Slice 4 piece 3). SEPARATE from FEATURED_LIVE so the
// two directories launch independently. false = the "Featured" badge/pinning is hidden
// from normal users (the owner "request featured" CTA lands in Slice 5); admins still see
// the badge/pinning (isAdmin override) to preview. Flip to true to release. Mirrors
// FEATURED_LIVE. Listing stays free forever — only placement is paid.
export const EXPLORE_FEATURED_LIVE = false

// Garage service-price comparison (Slice 4b). false = the "Compare prices" entry
// on the garages directory and the compare screen are hidden from normal users;
// admins still see them (isAdmin override) to preview while the price dataset fills
// in. Flip to true once enough garages have published prices. Mirrors FEATURED_LIVE.
export const PRICE_COMPARE_LIVE = false

// Garages / Auto Services dark-launch. Controls only the Home TILE's visibility;
// the module screen itself is gated by MODULE_FLAGS.garages (Coming Soon). false
// hides the tile from normal users so a tap can't dead-end in Coming Soon; admins
// and existing garage owners still see it (garagesTileVisible) for preview. Flip
// to true only in lockstep with MODULE_FLAGS.garages when the module launches.
// Lived in App.js until 2026-10-11, where check-module-flags.mjs could not see it.
export const GARAGES_LIVE = false

// Drawer "Welcome video" row. false = the row is not drawn; it has never launched and its
// onPress is still a no-op. Not a MODULE_FLAGS key: a drawer row has no waitlist. Lived in
// App.js until 2026-10-11, where check-module-flags.mjs could not see it.
export const WELCOME_VIDEO_LIVE = false

// Explore map on the bottom-nav "map" tab. false = the tab keeps the health-only
// MapScreen and its "Harita" label; true = it becomes ExploreMapScreen, all ADA content
// on one clustered map, labelled "Keşfet".
//
// THIS IS NOT A DARK-LAUNCH FLAG FOR NEW CONTENT — it guards a SWAP OF SOMETHING USERS
// ALREADY HAVE. The map tab is ungated and has shipped since launch. Flipping this
// exchanges a labelled health map for an 11-pin "Keşfet", because 387 of 394 facilities
// still have NULL coordinates. That trade is a downgrade until the pharmacies are
// geocoded, so the swap must be a deliberate act on a chosen day, not a dormant payload
// riding out on whatever the next unrelated OTA happens to be.
//
// Preconditions for flipping (all of them, in this order):
//   1. pharmacies geocoded properly — NOT seed_pharmacies_geocoded.sql, whose 387 rows
//      carry 142 distinct points with 28 stacked on one coordinate
//   2. Slice 6 — the seven remaining locales for any keys the map introduced
//   3. coachMapTitle/coachMapBody still say "see all facilities on a map"; a tab renamed
//      Keşfet with that tutorial copy is a polish bug nobody will assign
//
// Flipping it locally is how the map is previewed and demoed. check-module-flags.mjs
// carries the baseline, so a flip left in the working tree cannot reach `eas update`.
export const EXPLORE_MAP_LIVE = true

// Visit NCY walking routes — the "Yürüyüş Rotaları" layer on the Keşfet map (20261048).
// false = no chip, no lines, no route query. NOT `|| isAdmin`: an admin in production sees
// what users see; the only preview is dev-only review mode (utils/exploreReview.js).
// Not a MODULE_FLAGS key: a layer inside a live module has no Coming Soon screen and no
// waitlist — the DORMS_LIVE reasoning.
//
// Go-live order (the order is the point): the routes' STOPS go status='active' first —
// anon RLS hides pending places, so a route flipped on early draws with holes in it —
// then walking_routes.is_active, then this flag, then the go-live SOP's OTA steps.
export const EXPLORE_ROUTES_LIVE = true   // live 2026-09-24

// Route medals: a badge per walking route, earned by being within ~50 m of 70% of its stops
// during a walk. false = no visit tracking, no badges on either profile, no completion event.
// Went live 2026-09-27 in this order: 20261056 applied + verify_route_medals.sql OK →
// this flag in BOTH files with the 2026-09-27 policy → main (docs/) → web:deploy → OTA on
// 1.2.0 and 1.1.0, back to back.
export const ROUTE_MEDALS_LIVE = true   // live 2026-09-27

// Profile completion gate (Slice 2). false = the gate never fires and the wizard is
// unreachable; the schema, the lookup tables and the availability RPC from Slice 1 are
// all live either way and harmless on their own.
//
// NOT a MODULE_FLAGS key, deliberately: this gates a BLOCK, not a module. Every
// MODULE_FLAGS entry answers "is this content ready to show"; this one answers "does
// every customer get stopped at the door". Putting it in that map would let a future
// loop over MODULE_FLAGS switch it on as though it were a directory.
//
// ⚠ FLIPPING THIS IS NOT AN ORDINARY GO-LIVE. It hard-blocks every existing customer
//   account on next open, and it collects four new categories of personal data — so
//   docs/terms.html and screens/LegalScreen.js need their clause FIRST, and neither
//   copy may carry it alone. See the Slice 2 journal entry.
export const PROFILE_GATE_LIVE = true   // live 2026-09-02

// Wizard headings. false = the profile wizard renders NO heading text in its content
// area: no step title, no "Step n of N" label, and no intro title. Field labels, hints,
// the progress dots, the emergency button and every modal title are untouched — this
// flag is about heading text only.
//
// A FLAG RATHER THAN A DELETION, on purpose. Removing six required fields' worth of
// scaffolding is a judgement call that has to be made ON DEVICE, and the two candidate
// screens are one boolean apart. Deleting the markup would make going back an unpick;
// this way it is one line. Flip to true to see the headed version again.
//
// NOT a dark-launch flag — nothing is hidden from users that they would otherwise get,
// and either value is shippable. It lives here anyway because this file is the one the
// OTA guard reads: `eas update` bundles the WORKING TREE, so a value left flipped after
// a device comparison would ship, and check-module-flags.mjs carrying it in
// EXPECTED_SCALARS is what stops that.
export const SHOW_WIZARD_HEADINGS = false

// Branded boot splash (Oli & Maki clip, components/BootSplash.js). Always on in ADA Preview
// (SPLASH_ON there); this flag turns it on for production users, after Berke's Preview check + go.
export const BOOT_SPLASH_LIVE = true   // live: Berke's go on this commit (2026-10-25)

// Marketplace module gating. Each key is a module that is empty in prod today, so
// it renders a "Coming soon" screen (with one-tap Notify me) instead of an empty
// list that reads as broken. false = gated (Coming Soon); flip to true via OTA to
// go live. Admins bypass the gate for preview (see the gate in App.js); garages
// additionally bypasses for an owner via ownsGarage. Each key is the module's
// stable identifier, reused verbatim by the gate here, and (Slices 2-3) the
// waitlist `module` column + its CHECK and the go-live notify RPC.
export const MODULE_FLAGS = {
  // LIVE 2026-09-09 — PARTNER-ONLY. This is not the open directory the key originally
  // gated: the tile grid and the filterable list are gone, hs_select_public requires
  // is_partner, and hs_insert_self is closed. What flipping this reveals is a curated
  // list of firms ADA has agreements with.
  //
  // ⚠ IT DOES NOT MAKE A PARTNER VISIBLE. Visibility is the row: hs_select_public shows
  //   status='active' AND is_partner. TadilArt Cyprus is LIVE — active and is_partner=true
  //   (read back as anon 2026-09-14). A future partner stays invisible until its own go-live
  //   UPDATE runs, and that ordering is deliberate — see HS_SELF_REGISTRATION below for the
  //   block and why it runs LAST.
  //
  // ⚠ AND IT IS THE OFF SWITCH. Turning the module off needs no SQL and no rollback of
  //   anything: flip this back to false and OTA. That is why activation is allowed to be
  //   a paste — the emergency direction is one boolean.
  homeServices: true,
  grooming:     false,
  garages:      false,
  transport:    false,
  insurance:    false,
  pets:         true,
  events:       true,
  jobs:         false,
  accommodation: true,
  studentHub:   true,
  explore:      true,   // live 2026-08-26 — 42 places, nature + heritage tiles
  // Çekici & Yol Yardım (towing / roadside assistance). Admin-seeded directory, no
  // self-serve. Stays false until Slice 3 seeds real firms — an emergency screen with
  // an empty list is worse than no screen at all.
  towing:       true,
  // Place check-ins ("Buradayım"). LIVE 2026-10-08 (Berke). DB: 20261092 + 20261093 (check_in,
  // feeds, Google places via the google-places Edge Function); privacy policy 2026-10-08 names
  // the one-off position check and Google. No position is ever stored on a check-in row.
  // Off = the place-page button opens ComingSoonScreen and takes waitlist signups again.
  checkins:     true,
  // Duyurular — official TRNC announcements. LIVE 2026-10-11 (Berke, after the 1.4.0 Preview
  // device pass 01a12a39). Home entry = the banner under duty + emergency (no tile); rows were
  // published by 20261105 and the fetcher publishes new ones itself. Not in search_content (v1).
  // ⚠ The flag does NOT publish or unpublish rows; the data switch is announcement_sources.publish.
  //   Off = no banner, and the screen falls back to ComingSoonScreen.
  duyurular:    true,
  // Ehliyet — driving schools (first partner: Seyhun Bıkmaz Şoför Okulu). LIVE 2026-10-14
  // (20261108/20261109/20261110). No waitlist and no Coming Soon screen. Off = tile hidden again.
  ehliyet:      true,
  // Araçlar — car listings for sale and rent (dealers, private sellers, later imported sites). DARK.
  // DB: 20261165 (listings, private posting 18+, max 3, admin approval, 30-day expiry) + 20261166 (reports)
  // + 20261167 (waitlist notify). Off = Coming Soon + waitlist. Plan: vault 10-ada/2026-11-07_araclar-PLAN.md.
  cars:         false,
  // Bandabuliya — users sell their own items to each other (vault 2026-11-07_marketplace-plan.md).
  // LIVE 2026-11-12 (20261183/84/85 + 20261190; terms 2026-11-11), DARK again from 2026-11-22 (Berke: possible
  // e-commerce collaboration). App-only hide: data, the nightly cleanup and server paths are untouched; runtime
  // 1.4.2 (frozen, no OTA) keeps it live. No waitlist, no Coming Soon. On = flip this and check-module-flags.mjs.
  marketplace:  false,
}

// Tile-label typeface. false = Inter_500Medium (what ships today); true = Manrope Medium.
//
// A LOOK EXPERIMENT, NOT A LAUNCH. The grid's 11pt labels read cheap in Inter Regular, and
// Manrope is the candidate that survived measurement: identical script coverage to Inter
// (Latin, Turkish, Greek, Cyrillic — Arabic and Persian fall back to the system font in
// BOTH, so nothing is lost), and 2.1% narrower at the same weight, so no copy changes.
// Plus Jakarta Sans was rejected on measurement — no Greek and no Cyrillic, a regression.
// Rubik was rejected as a trade rather than a win: it gains Arabic and Persian but drops
// Greek, a locale we deliberately support.
//
// ⚠ THE FILE IS A STATIC INSTANCE, NOT THE VARIABLE FONT. Manrope's variable default is
//   wght=200 (ExtraLight), so shipping Manrope[wght].ttf would have rendered hairline
//   labels and produced a false comparison — the first overflow numbers I took were
//   against that 200 weight and made it look 7% narrower than it is.
//   assets/fonts/Manrope-Medium.ttf is pinned to 500 with fontTools.varLib.instancer.
//
// ⚠ NOT a MODULE_FLAGS key: it gates a TYPEFACE, not content, and has no waitlist. Same
//   reasoning as HOME_V2_LIVE and SHOW_WIZARD_HEADINGS — carried in EXPECTED_SCALARS so a
//   working-tree flip cannot ride out on an unrelated `eas update`.
//
// Reverting is this one boolean; nothing else depends on it.
export const TILE_FONT_MANROPE = false

// Home V2 (HOME_V2 redesign). false = HomeScreen renders today's hub — weather card,
// inline search bar, duty tile, three quick buttons, seventeen two-across white cards.
// true = the new anatomy: top bar, half-height district hero, Oli row, Nöbetçi row,
// bare-icon 4-across grid, footer ad slot.
//
// NOT a MODULE_FLAGS key, and that is a mechanical constraint rather than a preference.
// A true entry in that map trips two guards in scripts/check-module-flags.mjs — the
// WAITLIST_BLAST_DONE check ("LIVE but not listed in WAITLIST_BLAST_DONE") and the
// notify-path agreement, which requires the key to appear inside notify_module_waitlist
// and module_notif_text. HOME_V2 has no waitlist and cannot be notified about: it is a
// redesign of a surface every user already has, not content that becomes ready. Same
// reasoning that kept PROFILE_GATE_LIVE out of the map, and the same resolution — a
// scalar carried in EXPECTED_SCALARS, which gives identical `eas update` protection
// without the false failures.
//
// ⚠ IT SWAPS renderHub() AND NOTHING ELSE. HomeScreen's facility-list mode is
//   load-bearing for the profile gate — GATE_EXEMPT_SCREENS.health names this screen,
//   and the gate renders it with forceFacilityList / hideHeaderActions /
//   onExitFacilityList to grant a read-only directory WITHOUT the hub. If the V2 branch
//   ever reached that path, an incomplete profile would be handed the whole app. Both
//   flag states must leave that path byte-identical, and `npm run profile:check` is what
//   says so.
export const HOME_V2_LIVE = true   // live 2026-09-08

// The app-wide redesign (feat/redesign). false = today's app in EVERY release build and
// OTA, whatever this branch contains. The redesign renders when REDESIGN_LIVE is true, in a
// dev bundle (__DEV__, Expo Go), or in an ADA Preview build — see constants/redesign.js,
// which is the ONLY thing that may read this constant. An accidental production `eas update`
// from this branch would still ship the current app.
//
// Like HOME_V2_LIVE it REPLACES surfaces every user already has, so it is a scalar in
// scripts/check-module-flags.mjs's EXPECTED_SCALARS, not a MODULE_FLAGS key.
export const REDESIGN_LIVE = true   // live from 1.3.0 (release/redesign-1, 2026-10-02); runtime 1.2.0 never receives it

// Banner advertising (ad_banners). false = no banner slot renders anywhere, whatever is in
// the table — AdSlot returns null before it even reads. true = a sold, active, in-window ad
// draws in whichever slots are placed (today: home_footer only, at the foot of the V2 hub).
//
// NOT a MODULE_FLAGS key, and for the same mechanical reason HOME_V2_LIVE and
// PROFILE_GATE_LIVE are not: a true entry in that map trips the WAITLIST_BLAST_DONE check
// and the notify-path agreement in scripts/check-module-flags.mjs, both of which require
// the key to exist inside notify_module_waitlist and module_notif_text. Advertising has no
// waitlist and cannot be notified about — nobody signed up to be shown an advert. It is a
// scalar carried in EXPECTED_SCALARS, which gives identical `eas update` protection with no
// false failures.
//
// ⚠ FLIPPING THIS IS NOT BY ITSELF A GO-LIVE, AND THAT IS THE DESIGN. Every slot is unsold
//   until a row is INSERTed by hand, and ad_banners.is_active DEFAULTs to false, so a flip
//   with an empty table changes nothing a user can see. Going live is: seed the row
//   inactive, check the artwork and the destination, THEN flip is_active. Two deliberate
//   acts, neither of which is this boolean.
//
// ⚠ AND IT DOES NOT GATE THE DATA. Same lesson MODULE_FLAGS records about search: a flag
//   hides a SURFACE, never a table. ad_banners rows are publicly readable when active and
//   in-window regardless of this flag — which is harmless here (an ad row is artwork and a
//   link, not content a user could stumble into out of context) but is the reason the
//   is_active DEFAULT, and not this flag, is what keeps a draft campaign invisible.
export const AD_BANNERS_LIVE = false

// Döveç projects inside Emlak (screens/DovecProjectsScreen.js). Production shows the entry only when this is true AND
// dovec_settings.published; a dev bundle or ADA Preview skips those two checks (constants/redesign.js DOVEC_PREVIEW), but the rows still need published unless the reader is an admin (20261231).
// Go-live is its own commit (both files, check-module-flags.mjs) after Berke's go.
export const DOVEC_PARTNER_LIVE = false

// ADA's own house banner in the two unsold placements below (constants/ads.js AD_HOUSE_PLACEMENTS), once per
// app open. A working-tree true would show it to every production user; ADA Preview sees it through
// constants/redesign.js HOUSE_BANNER. Baselined in check-module-flags.mjs.
export const AD_HOUSE_BANNER_LIVE = false

// Settings → Destek → "ADA ile çalışın" (opens the Work with ADA page). Not approved for production yet (Berke
// 2026-11-23): ADA Preview and dev see it through constants/redesign.js WORK_WITH_ADA_ROW. Baselined in
// check-module-flags.mjs, so a working-tree true cannot ship in an OTA or a store build.
export const WORK_WITH_ADA_ROW_LIVE = false


// Ev Hizmetleri partner preview. false = the module shows only what the database
// returns, which is what production does and the only thing users ever see. true = the
// pinned card and the partner detail screen render from a LOCAL FIXTURE
// (constants/partnerPreview.js) that mirrors the seeded row, so the card, the district
// awareness, the list pin and dedupe, the gallery and the contact handoff can all be
// checked on device before the partner is approved.
//
// ⚠ IT IS A FIXTURE AND NOT A QUERY, AND THAT IS NOT A SHORTCUT. This flag used to swap
//   the query's status filter to 'pending'. It could never have worked: hs_select_public
//   exposes status='active' rows, the caller's own rows, and everything to admins — and
//   the seeded row is pending with owner_id NULL, so no customer and no anon session can
//   read it. Measured against the live database, even a query with NO status filter
//   returned zero rows while a control asking for any active row returned three. And the
//   one role that CAN read it, admin, never reaches this screen, because App.js is
//   role-first and renders AdminScreen instead. See constants/partnerPreview.js.
//
// ⚠ IT DOES NOT APPROVE THE ROW, and must not be "fixed" by doing so. search_content
//   gates on status='active' ALONE and has never heard of MODULE_FLAGS, so an approved
//   row is findable in global search while the module is still dark for everyone else.
//
// ⚠ UNREACHABLE IN PRODUCTION, NOT MERELY DEFAULTED OFF. HomeServicesScreen reads it as
//   `__DEV__ && PREVIEW_PENDING_PARTNERS`. Metro substitutes `__DEV__` with the literal
//   `false` in a release bundle, so the whole branch constant-folds and the shipped
//   module contains no reference to the fixture at all — verified by running Metro's own
//   inliner and constant folder over the file.
//
//   That is TWO independent guards, deliberately, because they fail differently: the
//   dead-code fold protects USERS (a flip cannot change a release bundle), and the
//   EXPECTED_SCALARS baseline in scripts/check-module-flags.mjs protects the REPO (a
//   flip cannot be pushed or ride out on `npm run ota`). Neither substitutes for the
//   other — `eas update` bundles the working tree and never runs a release fold.
//
// NOT a MODULE_FLAGS key: it gates nothing and reveals nothing. It changes where a
// developer's own build gets one row from. Same resolution as SHOW_WIZARD_HEADINGS.
export const PREVIEW_PENDING_PARTNERS = false

// Ev Hizmetleri self-registration. false = the module is PARTNER-ONLY: no "List your
// services" CTA, no onboarding form, no provider dashboard route, and no admin approval
// queue. true restores the open directory.
//
// A POLICY, EXPRESSED AS A FLAG, and the flag is only the app half. The database half
// shipped in 20261012 and is not reversed by flipping this: hs_insert_self is
// WITH CHECK (false), so the API refuses a self-registration INSERT whatever the UI
// shows, and hs_select_public requires is_partner, so a non-partner row is unreadable
// even if one existed. Flipping this back to true gives you the FORMS again and a
// database that still rejects what they submit — reverting the policy properly means
// reverting that migration too. Deliberate: a UI-only revert would otherwise look like
// it worked and fail at the moment a real tradesperson pressed Submit.
//
// ⚠ GO-LIVE IS THE ADMIN TAB, NOT SQL. AdminScreen's HomeServices tab approves a
//   home_services row, and it is no longer gated on this flag (2026-09-12). Approving
//   there works because the request carries a session — auth.uid() is non-null, so
//   hs_guard_owner_update reaches its is_admin branch instead of raising
//   'no system-context updates allowed', which is what it does for every SQL-editor
//   UPDATE regardless of who is running it.
//
//   A DISABLE TRIGGER / UPDATE / ENABLE TRIGGER block used to live here as the
//   workaround. DELETED 2026-09-12, and deliberately not replaced: ALTER TABLE ...
//   DISABLE TRIGGER takes an ACCESS EXCLUSIVE lock and turns the guard off for EVERY
//   session, not the one running it — so a procedure written for one row, pasted in a
//   hurry, is an unguarded window on the whole table. A button that works is safer than
//   a documented way to switch the guard off.
//
//   Turning a partner OFF still needs no SQL: MODULE_FLAGS.homeServices over OTA.
//
// ⚠ REVERTING THE POLICY IS TWO STEPS, AND THIS FLAG IS ONLY THE FIRST. Setting it back
//   to true restores the CTA, the onboarding form, the provider route and the admin tab
//   over a database that STILL refuses what they submit: hs_insert_self is
//   WITH CHECK (false) and hs_select_public requires is_partner. The second step is the
//   REVERT block at the bottom of
//   supabase/migrations/20261012_home_services_partner_only.sql, and it must be applied
//   in the order written there — the read policy comes back before the column is dropped,
//   because the policy depends on it. A UI-only revert looks like it worked and fails at
//   the moment a real tradesperson presses Submit.
//
// Nothing is stranded by the provider-route gate: confirmed 2026-09-09 that NO account
// anywhere holds role='home_service_provider'. If one ever does while this is false,
// they fall through to the ordinary customer hub rather than to a dashboard for a
// listing they cannot have.
//
// NOT a MODULE_FLAGS key: it does not gate a module, it gates a FLOW inside one that is
// itself still dark. Same resolution as PREVIEW_PENDING_PARTNERS.
export const HS_SELF_REGISTRATION = false

// Yurtlar (dorm partners) — a top tab of the accommodation module (a chip in the Emlak row
// until 2026-09-29). false = the tab is absent, the showcase is unreachable, and with no
// second tab the tab bar is not drawn at all. true = the Yurtlar tab with its accent dot.
// The module opens on its first visible tab (Oteller | Yurtlar | Emlak — accomLandingTab).
//
// NOT a MODULE_FLAGS key, and the reason is mechanical rather than stylistic. A true
// entry in that map trips three checks in scripts/check-module-flags.mjs — the
// WAITLIST_BLAST_DONE requirement, the notify_module_waitlist whitelist and the
// module_notif_text display name — plus the module_waitlist.module CHECK. All four exist
// to make sure a module that goes live can notify the people who asked to be told. This
// gates a SEGMENT inside a module that is already live (MODULE_FLAGS.accommodation is
// true), so there is no Coming Soon screen to collect a waitlist from and nothing to
// notify. Same resolution, and the same reasoning, as HOME_V2_LIVE, AD_BANNERS_LIVE and
// PROFILE_GATE_LIVE above; carried in EXPECTED_SCALARS so a working-tree flip still
// cannot ride out on an unrelated `eas update`.
//
// The landing tab is DERIVED (accomLandingTab in constants/dorms.js), so a dark tab can
// never be the one the module opens on.
//
// ⚠ IT DOES NOT GATE ANY DATA, because there is no data to gate. Dorm partners live in
//   constants/dorms.js, not in a table, so nothing is publicly readable and nothing is
//   findable in search whatever this is set to. That is the whole reason the config-only
//   shape was chosen — the usual "a flag hides a SURFACE, never a table" hazard has no
//   table to apply to here.
//
// ⚠ PRECONDITION — APPLY 20261014_contact_events_website_action.sql BEFORE FLIPPING THIS.
//   The showcase's website CTA calls logContactEvent(..., 'website'), and until that
//   migration is applied `contact_events_action_check` rejects the row. logContactEvent is
//   fire-and-forget and CANNOT THROW by design — it runs before Linking.openURL so a
//   hanging write never costs somebody their tap — so the rejection is swallowed. Nothing
//   errors, nothing crashes, and website taps read as a permanent ZERO that is
//   indistinguishable from nobody tapping. Verify with supabase/verify_schema.sql's
//   20261014_website_action tokens, which assert the constraint DEFINITION rather than its
//   name (the name never went away, so the E-section token cannot see this).
//
// Reverting is this one boolean, and so is the emergency direction.
export const DORMS_LIVE = true   // live 2026-09-13

// Oteller — the KITOB member-hotel tab of Emlak & Konaklama (plan:
// ~/ObsidianVault/10-ada/2026-09-29_hotels-kitob-PLAN.md). false = no Oteller tab, and the
// header subtitle does not name it. true = the third top tab, reading public.hotels.
//
// Not a MODULE_FLAGS key, for the DORMS_LIVE reason: a tab inside a live module has no
// Coming Soon screen and no waitlist. Its empty state (Oli, "coming soon") shows only
// while no hotel is published.
//
// ⚠ DO NOT FLIP until ALL of these hold, in this order:
//   1. KITOB's WRITTEN permission to show their list, their name and the "KITOB üyesi"
//      badge. The badge without it implies an endorsement.
//   2. 20261059 applied and verify_schema.sql's 1059 rows OK. Until then contact taps
//      with module='hotels' are rejected and swallowed (logContactEvent cannot throw).
//   3. The KITOB file imported (npm run hotels:import), checked while dark, THEN the rows
//      published with a reviewed UPDATE … SET is_active = true (go-live SOP steps 1-3).
//   4. Turkish device pass with this flipped LOCALLY, then this in BOTH files in one
//      commit (here and EXPECTED_SCALARS in scripts/check-module-flags.mjs), then OTA.
//   5. hotels:health green. The list on kitob.org is dated 2023.
export const HOTELS_LIVE = true   // live at unfreeze (KITOB approved 2026-10-04)

// Günlük Kiralık — the North Houses daily-rental tab of Emlak & Konaklama (constants/dailyRentals.js).
// false = no tab (the module opens exactly as before: Yurtlar | Emlak) and the apartment screen is
// unreachable. true = Yurtlar | Günlük Kiralık | Emlak; the module still opens on its first tab.
//
// Not a MODULE_FLAGS key, for the DORMS_LIVE reason: a tab inside a live module has no Coming Soon
// screen and no waitlist to collect, and a true entry in that map would trip the waitlist and
// notify-path checks in scripts/check-module-flags.mjs against a perfectly correct app.
//
// ⚠ DO NOT FLIP until ALL of these hold, in this order:
//   1. North Houses' WRITTEN OK to list them. There is no deal yet: a free listing, so no ADA code,
//      no discount, no deal band anywhere in this tab.
//   2. The content re-checked against northcyprusbnb.com (prices, check-in / check-out, the three map
//      links, the 48 photos). It was copied on 2026-10-28 and prices move with season.
//   3. ONLY IF the request form ships (NORTH_HOUSES_FORM_LIVE, below): 20261143_partner_booking_requests
//      applied and its verify_schema rows OK, plus the form's own preconditions on that flag. The listing itself writes nothing but contact_events
//      taps, which already pass their live CHECKs (module 'accommodation', actions whatsapp /
//      website / maps).
//   4. Turkish device pass with this flipped LOCALLY, then BOTH files in one commit (here and
//      EXPECTED_SCALARS in scripts/check-module-flags.mjs), then Preview, then OTA.
// HIDDEN AGAIN 2026-10-30 (Berke, urgent): went live by OTA 01a189c0 without the partner's WRITTEN OK or a logo.
// ⛔ Goes live ONLY after BOTH arrive from North Houses: their written OK to be listed, and a proper logo (never the
// WhatsApp badge). The table, 20261148 retention job and privacy 2026-10-30 stay as they are (harmless while hidden).
// LIVE AGAIN 2026-11-02: written OK + logo received 2026-11-02 (North Houses is run by Alkent Emlak & Danışmanlık;
// the logo is Alkent's mark). Content re-checked against northcyprusbnb.com the same day.
// HELD 2026-11-02 (Berke): off in the Base C release; goes live after his go, with the Alkent display name (#279).
// LIVE 2026-11-07 on Berke's go (Preview dd60b945 OK), shipped on its own after the Base C release. Content
// re-checked against northcyprusbnb.com at the flip: the 6 listed apartments' prices, fees, electricity, check-in/out, phone unchanged.
export const NORTH_HOUSES_LIVE = true

// Production switch for North Houses' booking-request form on the apartment screen (it saves a row in
// partner_booking_requests and opens WhatsApp). Also needs NORTH_HOUSES_LIVE for the tab to exist.
// ADA Preview shows the form without this, via NORTH_HOUSES_FORM_PREVIEW (constants/redesign.js).
//
// ⚠ DO NOT FLIP until BOTH hold:
//   1. 20261148 (retention of partner_booking_requests) is APPLIED.
//   2. The privacy wording covering these requests is PUBLISHED.
//   Then flip here AND in EXPECTED_SCALARS (scripts/check-module-flags.mjs) in one commit.
//
// The screen reads NORTH_HOUSES_FORM = NORTH_HOUSES && (this || (IS_PREVIEW_BUILD && NORTH_HOUSES_FORM_PREVIEW));
// IS_PREVIEW_BUILD is a runtime read of extra.appVariant, which only APP_VARIANT=preview sets. A dev build
// needs the local flip like every gated screen. NOT a MODULE_FLAGS key: it gates nothing else and reveals nothing.
// LIVE 2026-11-02: 20261143 + 20261148 APPLIED, verify_schema QUERY 1 all checks pass, purge cron OK
// (supabase-migration-status run 41424092687); privacy 2026-10-30 published at getadaapp.com/privacy.
// HELD 2026-11-02 (Berke) with NORTH_HOUSES_LIVE: preconditions still hold, flip both back on his go.
// LIVE 2026-11-07 with NORTH_HOUSES_LIVE, on Berke's go.
export const NORTH_HOUSES_FORM_LIVE = true

// Live Scores (Canlı Skor): TRNC football only, KTFF AKSA Süper Lig + 1. Lig (20261228 ktff_* tables,
// filled by supabase/functions/live-scores-ktff; the phone never calls KTFF). false = no Home tile
// and no way in, except score editors (App.js is_score_editor unlock). NOT a MODULE_FLAGS key: there
// is no waitlist to collect, the HOTELS_LIVE reasoning. Flip BOTH files in one commit (here and
// EXPECTED_SCALARS in scripts/check-module-flags.mjs).
// LIVE 2026-12-10 (KTFF): Berke's Preview check of 01a25f31 passed; tile for all users, guests included.
export const LIVE_SCORES_LIVE = true

// Canlı Skor follow (star on a team, bell on a match, Takip tab, push routing; 20261275 + ktff-follow-push are live).
// ON for the go-live release; production ships with Berke's OTA go on the exact commit. Flip BOTH files in one commit (here and EXPECTED_SCALARS in scripts/check-module-flags.mjs),
// only on Berke's go after his Preview check. ADA Preview and dev see it through KTFF_FOLLOW (constants/redesign.js).
export const KTFF_FOLLOW_LIVE = true

// Shiny Paw & Trail Hotel — the pet hotel partner surface inside Evcil Hayvanlar.
//
// ✓ LIVE 2026-09-24. Device pass done 2026-09-24 (Berke, Expo Go, guest). Pets content is
//   still verified June 2026 (constants/petsContent.js verifiedOn '2026-06'); the Vet Dept
//   has been contacted and has not replied. When it does, set verifiedOn to the real month
//   and reviewedBy to the real name and role. check-pets-staleness only WARNS on this.
//
// false = the partner card does not render on PetsHomeScreen, the cross-links on
// TravelWithPetScreen and OwningPetScreen do not render, the Explore map draws no pet hotel
// pin and no pet hotel chip, and petsSubScreen='pethotel' falls through to the module root.
// Nothing about the partner is reachable.
//
// ⚠ THIS FLAG IS THE SINGLE SWITCH FOR SCREEN, CARD, CROSS-LINKS AND MAP PIN (2026-09-23).
//   The pin comes from petPartners.js `coords` through buildMapSources()'s own source, NOT
//   through the Explore group gate. That was chosen over a `places` row: services sits far
//   below GROUP_TILE_THRESHOLD, so a places pin would have reached admins only, and a
//   pending places row sits in AdminScreen's submission queue one approval from publishing.
//   scripts/validate-map-sources.mjs asserts zero pins with this false and exactly one with
//   it true, and fails if the default stops following this value.
//
// NOT a MODULE_FLAGS key, and the reason is mechanical, not stylistic: it gates a PARTNER
// inside a module that is ALREADY LIVE (MODULE_FLAGS.pets has been true since 2026-08-23).
// There is no Coming Soon screen to collect a waitlist from and nothing for the notify
// path to send, so a true entry in that map would trip check-module-flags.mjs's own
// WAITLIST_BLAST_DONE and notify-path checks against a perfectly correct app. Exactly the
// resolution DORMS_LIVE, HOME_V2_LIVE and AD_BANNERS_LIVE reached. It is carried in
// EXPECTED_SCALARS instead, which gives identical `eas update` protection with no false
// failures.
//
// ⚠ IT DOES NOT GATE ANY DATA, because there is no data to gate. The partner lives in
//   constants/petPartners.js, not in a table, so nothing is publicly readable and nothing
//   is findable through search_content whatever this is set to. That is a large part of
//   why the config-only shape was chosen — the standing "a flag hides a SURFACE, never a
//   table" hazard has no table to apply to here, so there is no window between activating
//   content and flipping the flag, and therefore no way to end a session inside one.
//
// 20261046 ('maps' in the action CHECK) was applied and verified against the live database on 2026-09-23.
//
// ⚠ FLIPPING THIS IS NOT THE MODULE GO-LIVE SOP. That SOP exists for seeded TABLE content
//   and most of its steps have no referent here: there are no rows to seed inactive, no
//   window in which content is searchable but gated, and no waitlist to notify.
//
// ✓ DEVICE PASS: DONE AND APPROVED — Berke, 2026-09-24, Expo Go, guest account, the flag
//   flipped locally and uncommitted, feat/shinypaw-assets at ccaa55d. It covered every
//   surface listed below. The hard gate this paragraph describes is SATISFIED.
//   Still separate: the post-OTA check on the Play Store build (two open → kill → reopen
//   cycles), which Expo Go cannot stand in for.
//
//   Before the device pass, the build was verified with a font-metric overflow probe — real Inter advances,
//   all nine locales at 320dp — which caught one genuine Turkish clip: the cross-link
//   title and the partner badge shared a row, and "Seyahate mi çıkıyorsunuz?" plus
//   "ADA İş Ortağı" came to 257.8pt in a 190.0pt box.
//
//   THAT PROBE MEASURES TEXT WIDTH AND NOTHING ELSE. Four things it structurally cannot
//   see, all required before the flip:
//     • touch targets        • scroll behaviour        • safe-area insets
//     • whether PetHotelPartnerCard reads as visually DISTINCT from the three journey
//       cards above it — which is the entire reason it is not a fourth journey. A paid
//       placement that reads as ADA's own editorial guidance is the one failure this
//       surface must not have, and no metric can answer it.
//   Built since that probe, never seen on a phone (2026-09-24), all on the same pass:
//     • the Explore map pin (lime), its "Köpek pansiyonu · 1" chip, and the pin card
//     • back from a pin-opened partner screen returns to the map in ONE press
//     • the hero: logo at 63x56pt (its TRAIL HOTEL line is ~3pt), teal-outlined badge/pill
//     • about (11-17 lines), practical rows (wrapped values right-aligned; English camera
//       row measured 0.2pt from wrapping at 320dp), address under Konum
//     • the photo strip's sand flash when a far frame re-decodes after scrolling back
//
//   Turkish first, then ar and fa. Note ar/fa render RTL TEXT in an LTR LAYOUT app-wide
//   (I18nManager appears nowhere in this codebase) — the known standing state, not a bug
//   in this screen, and this screen deliberately does not start a one-off.
//
// ⚠ DIRECTIONS TAPS LOG AS 'maps', their own action, not 'website': folding them into
//   website would merge two intentions into one number. See the openMaps note in
//   screens/pets/PetHotelPartnerScreen.js.
//
//   And the clean-tree stash check before any OTA, as always.
//
// Reverting is this one boolean, and so is the emergency direction.
export const PET_HOTEL_LIVE = true   // live 2026-09-24

// The pets import TIMELINE CALCULATOR (screens/pets/TimelineCalculatorScreen.js).
// false = the entry point inside BringingPetScreen does not render and the route falls
// through to the module root.
//
// ⚠ THE SCREEN HAS BEEN UNREACHABLE SINCE IT WAS WRITTEN, not gated — nothing anywhere set
//   petsSubScreen = 'timeline'. App.js had a branch for it, PetsHomeScreen never navigated
//   to it, and neither did any other screen. So this flag does not hide something users
//   had; it gates something they never had a route to.
//
// ⚠ IT SHIPS DARK BECAUSE ITS INTERVALS ARE UNVERIFIED. The calculator derives dates from
//   the same waiting periods the import steps state — 12 weeks minimum age, 30 days after
//   vaccination, 90 days after the titer draw — and those are exactly the REGULATORY
//   strings that have not been checked with the Veterinary Department since June 2026
//   (npm run pets:health is red on precisely that). A prose rule a reader can sanity-check
//   against another source is one thing; a calculator that returns a CONFIDENT DATE is
//   another. It converts an unverified interval into an instruction with a number on it,
//   and somebody books a flight against that number.
//
//   So: this flips when verifiedOn is refreshed and reviewedBy is filled in — not before.
//   The calculation itself was not touched by the slice that wired it up.
export const PETS_TIMELINE_LIVE = false

// The signup terms checkbox. false = the signup screen keeps the passive legal NOTICE it
// has shown since 2026-08-21; true = that notice becomes a required, unticked checkbox
// and Create account is disabled until it is ticked.
//
// ⚠ IT GATES A CONSENT RECORD, NOT A SCREEN. With it false nothing writes
//   profiles.terms_version / terms_locale, so terms_accepted_at is never stamped. The
//   columns and the trigger branches ship regardless (20261016) — schema first, client
//   second, flag last — so flipping this is the only step that changes what is recorded.
//
// FLIPPED TRUE 2026-09-13, after the device pass. The precondition this comment
// used to carry — that the Turkish bodies be live before asking anyone to accept
// anything — was met and re-judged at flip time rather than inherited: constants/legal/
// carries English and Turkish, the other seven fall back to English, and
// legalAvailableInEnTr says so directly above the tick.
//
// ⚠ THE FREE-EDIT WINDOW ON constants/legal/ IS CLOSING, AND NOT ON THIS LINE. It closes
//   at THE FIRST TICK THAT LANDS — the first row to carry terms_version — which is some
//   minutes or hours after this flag ships, not at the moment it flips. Until then
//   LEGAL_VERSION 2026-09 is accepted by nobody and the four documents can be edited
//   freely. After it, the same edit is A MATERIAL CHANGE TO AN ACCEPTED DOCUMENT and
//   needs a re-acceptance round: bump LEGAL_VERSION, republish all three copies
//   (`git push` for docs/, `npm run web:deploy` for web/, `npm run ota` for in-app) and
//   decide what to do about everyone already on the old version.
//
//   The boundary is a DATA fact, not a code one, so nothing in this repo can tell you
//   which side of it you are on. Ask the database:
//     SELECT count(*) FROM profiles WHERE terms_version IS NOT NULL;
//   Zero means the window is still open. Any other number means it is not.
//
// ─── WHAT IT GATES, AND THE ONE THING IT DELIBERATELY DOES NOT ──────────────
//
// GATED — four surfaces, all of them things a user SEES:
//   screens/AuthScreen.js         the signup checkbox (false keeps the passive notice)
//   screens/ProfileSetupScreen.js the wizard's legal footer
//   screens/ProfileSetupScreen.js the wizard's marketing opt-in
//   screens/ProfileScreen.js      the marketing withdrawal switch
//
// NOT GATED — App.js's flushPendingConsent, and that asymmetry is the point. The flush
// acts on EVIDENCE THAT A TICK ALREADY HAPPENED, and a tick can only exist if this flag
// was true when it was given. Gating it would strand a real acceptance on the device the
// moment the flag went back to false — which is exactly the situation in which the record
// matters most. A flag that hides a screen must not also discard what the screen collected.
//
// ⚠ NOT GATED EITHER: the four consent columns in App.js PROFILE_COLUMNS. A select list
//   is not a feature. Against a database without 20261016 that select fails for every
//   user regardless of this flag, so the migration was a prerequisite of the OTA that
//   carried the client half, not of this flip. 20261016 applied 2026-09-13; verify_schema
//   569/569 with both 1016_profile_consent H-tokens green and the ledger row matching
//   checksum 870af4d5.
//
// NOT a MODULE_FLAGS key: it gates a flow inside the signup screen, not a module. Same
// resolution as PROFILE_GATE_LIVE and HS_SELF_REGISTRATION.
export const TERMS_CHECKBOX_LIVE = true   // live 2026-09-13

// ─── AND WHAT NO FLAG IN THIS FILE GATES: THE UNDER-13 BLOCK ────────────────
//
// screens/AgeIneligibleScreen.js is rendered by App.js from profiles.age_ineligible, and
// it is deliberately behind NO FLAG AT ALL — not PROFILE_GATE_LIVE, not a new one.
//
// ⚠ A COMPLIANCE CONTROL AND A PRODUCT KILL-SWITCH MUST NOT SHARE A LEVER. PROFILE_GATE_LIVE
//   exists to be flipped FALSE in a hurry: its own comment above says flipping it hard-blocks
//   every existing customer, so the emergency direction is off. If the age block hung off it,
//   turning the wizard off during an incident would re-admit under-13 accounts as a silent
//   side effect of an unrelated decision, on an app that declares 13-15 / 16-17 / 18+ to
//   Google Play. Nobody flipping a gate flag at speed is thinking about that.
//
// The same reasoning applies to any future control that exists because a store or a
// regulator requires it: give it no lever, or give it its own.

// Bağlantı & eSIM (KKTCELL partner module). false = the Home "esim" tile keeps opening
// EsimScreen, the waitlist/coming-soon screen it has opened since 20260725. true = that
// same tile opens ConnectivityLandingScreen and the three-screen partner module behind it.
//
// NOT a MODULE_FLAGS key, and the reason is mechanical rather than stylistic — the same
// one recorded for HOME_V2_LIVE, AD_BANNERS_LIVE and DORMS_LIVE above.
// scripts/check-module-flags.mjs loops over EVERY key in that map with no live-filter
// (the `for (const k of Object.keys(actualModules))` at the notify-path check), so even
// `connectivity: false` would demand the key appear in BOTH hardcoded SQL lists inside
// notify_module_waitlist and module_notif_text. Adding it would block every `git push`
// and every `npm run ota` until a migration added it there — and that migration would be
// buying nothing, because this module never renders ComingSoonScreen and therefore never
// writes a module_waitlist row. There is nothing for the notify path to notify.
//
// ⚠ DEMAND FOR THIS MODULE IS ALREADY CAPTURED, AND NOT WHERE THE NOTIFY PATH LOOKS.
//   The esim tile was UNGATED in the favourites rules (retired) and has been
//   since launch, so EsimScreen has been collecting real signups into `esim_waitlist` —
//   its own table, keyed by user_id, with no `module` column and unknown to
//   notify_module_waitlist. Those people CANNOT be reached by the RPC. Notifying them on
//   go-live is a MANUAL step and nothing in this repo will remind you of it; see the
//   slice-1 journal entry, where it is recorded as an open launch-day item.
//
// ⚠ FLIPPING THIS IS NOT AN OTA-ONLY CHANGE, UNLIKE EVERY OTHER FLAG IN THIS FILE.
//   Screen 3's handoff needs `expo-web-browser`, a NATIVE module added 2026-09-13. It is
//   absent from every production binary shipped before that date, and
//   expo-web-browser/build/ExpoWebBrowser.js calls requireNativeModule('ExpoWebBrowser')
//   at MODULE TOP LEVEL — so a static import would throw while the bundle evaluates, on
//   launch, for every existing install. runtimeVersion.policy is 'appVersion'
//   (app.config.js), which does NOT fence those binaries unless the version is bumped.
//   Two independent defences, and neither replaces the other:
//     1. screens/ConnectivityPackageScreen.js `require`s it INSIDE the CTA handler, never
//        at import scope, so an OTA carrying this code cannot crash an old binary at
//        launch — the worst case is one tap that fails on a screen nobody can reach.
//     2. this flag, which keeps the screen unreachable regardless.
//   The real fix is the native build + Play submission that carries the module; do not
//   flip this until that build is LIVE IN PRODUCTION, not merely uploaded.
//
// ⚠ IT DOES NOT GATE THE DATA — but here that costs nothing, and it was checked rather
//   than assumed. connectivity_operators / _packages / _stores are publicly readable and
//   all three seeded rows are is_active = true TODAY. search_content has never heard of
//   them: measured against the live database 2026-09-13, control query "Lefkoşa" returned
//   3 rows while "KKTCELL", "Turist", "esim" and "Hoş Geldin" each returned 0. So unlike
//   the towing seed, there is no pre-launch window in which a user can find this content
//   through global search and land on a screen that will not open.
//
// ─── SWAPPING THE OPERATOR IS A SQL UPDATE AND NOTHING ELSE — BY CONSTRUCTION ─
//
// This briefly was not true, and the fix is worth recording because the tempting one was
// worse. Two Turkish keys spliced a suffix onto the operator's name — "{operator}'de devam
// et" and "{operator}'e aktarılır" — which are FRONT-vowel forms. Correct for KKTCELL and
// Telsim, silently wrong for a back-vowel name, where Turkish requires "'da" / "'a"
// ("Vodafone'da", not "Vodafone'de"). Nothing could have detected it: the string renders,
// the layout fits, and only a Turkish reader sees it.
//
// The obvious fix was a per-operator suffix column. REJECTED — that is one more field that
// must be maintained and can be maintained wrongly, on a swap that may happen once. Both
// keys were reworded around "ile", which takes NO vowel harmony and is therefore correct
// for any operator name in any vowel class:
//     connCtaPrimary  "{operator} ile devam et"
//     connStep1Body   "Seçiminiz {operator} ile paylaşılır."
// (Both since reworded for the callback form, 2026-10-14, still with no suffix on {operator}.)
//
// So there is no swap-day copy caveat. This is RETIRED, not outstanding.
//
// ⚠ THE RULE IT LEAVES BEHIND: never attach a Turkish suffix to an interpolated value.
//   Reword around a particle that does not inflect. Audited across the whole connectivity
//   namespace on 2026-09-13 — "{operator} mağazasında" and "{operator} tarafından" are
//   separate words and were already safe; those two were the only offenders.
//
// Reverting is this one boolean, and so is the emergency direction.
export const CONNECTIVITY_LIVE = true

// ─── SOCIAL SIGN-IN — A KILL-SWITCH, SO IT DEFAULTS ON ──────────────────────
//
// The inverse of every other flag here: it exists to switch a LIVE feature OFF by OTA if
// a provider breaks, not to hold a dark one back. ONE flag for both buttons, never two —
// App Store 4.8 lets Google sit on iOS only beside Sign in with Apple, so hiding Apple
// alone would ship a rejection.
//
// ⚠ OFF LOCKS OUT SOCIAL-ONLY ACCOUNTS. They have no password, so with the buttons gone
//   their only way back in is "Forgot password" — and for an Apple user who hid their
//   email that is a private-relay address, which drops our reset mail unless Apple's
//   email relay is set up for the sending domain. It is not. So for them OFF is a full
//   lockout until the flag comes back. Pull it for a broken provider, never for a
//   cosmetic bug.
//
// Needs the 1.2.0 binary: the native modules behind both buttons are absent from every
// build before it, and runtimeVersion 1.2.0 is what keeps this JS off those installs.
export const SOCIAL_AUTH_LIVE = true

// ─── ASK OLI VOICE INPUT ────────────────────────────────────────────────────
// ADA's own mic in the Ask Oli field (components/OliMic.js, expo-speech-recognition). Off =
// the keyboard-mic hint, which is also the fallback when the language or permission is not
// there. NEEDS A NATIVE BUILD: the module and RECORD_AUDIO / the iOS mic + speech strings
// exist only in builds from feat/voice-input on; OliMic also checks the module is present,
// so a flip reaching an older binary shows the hint instead of crashing. Before flipping:
// privacy line on getadaapp.com/privacy + store Audio answers (vault 2026-10-08 note).
export const VOICE_INPUT = true   // on from the 1.4.0 store build (2026-10-09); runtime 1.4.0 fences older binaries

// ─── ASK OLI GUIDED CHAT ────────────────────────────────────────────────────
// Ask Oli as a guided chat (components/OliChatSheet.js): keyword match + tap-chips, answers only from ADA's own
// tables (utils/oliAnswers.js), NO AI provider. Signed-in users' chat is saved (oli_messages, 20261163, 90 days).
// Off = the search sheet (OliSearchSheet), exactly as today. ADA Preview and dev bundles get the chat through
// OLI_CHAT in constants/redesign.js. Before flipping: 20261163 applied, the privacy text live (docs/ via main,
// web/ via web:deploy, in-app via the OTA), store forms checked (vault 2026-11-07_oli-ai-chat-plan.md).
export const OLI_CHAT_LIVE = true   // live 2026-11-07 (Berke GO; device pass on Preview 7bf46297)

// Yeme-İçme (Eateries) section. false = no Home tile and no way in. NOT a MODULE_FLAGS key: no
// waitlist to collect and no notify path — the HOTELS_LIVE reasoning. Dev bundles and ADA Preview
// open it through EATERY in constants/redesign.js. Do not flip until, in order:
//   1. 20261115 (eatery_partners) AND 20261121 (adult_only) applied and verify_schema green. Home selects
//      adult_only; without the column the partner query fails and the strip silently shows no partner slides.
//   2. Crunchy Express data loaded and activated (go-live SOP steps 1-3).
//   3. Turkish device pass with this flipped LOCALLY.
//   4. Both files in ONE commit (here and EXPECTED_SCALARS in scripts/check-module-flags.mjs).
//   5. `npm run eatery:check` green.
export const EATERY_LIVE = true

// Crunchy Express — the first eatery partner inside Yeme-İçme (PET_HOTEL_LIVE precedent).
// Requires EATERY_LIVE: a live partner in a dark section is a guard failure (eatery:check).
export const CRUNCHY_EXPRESS_LIVE = true

// Velesbit Postası news banner on Home (Berke, 2026-11-22). false = production Home has no banner. NOT a MODULE_FLAGS key:
// no screen, no waitlist, no notify path (the HOTELS_LIVE reasoning); it is one Home card that opens an external site.
// Dev bundles and ADA Preview show it through VELES in constants/redesign.js.
export const VELES_LIVE = true   // true from the go-live PR; production waits on its release hold (Berke's second go)

// Duyurular sharing (the detail header icon, its "Paylaş" button and the list-card share icon). false = production shows no
// share entry point. true 2026-12-02 (Berke's step-2 go after the iPhone recording); production ships with his OTA go. NOT a MODULE_FLAGS key (the DORMS_LIVE
// reasoning: a feature inside a live module, no waitlist). Dev bundles and ADA Preview show it through DUYURU_SHARE in
// constants/redesign.js; the ada://duyuru/<id> deep link is not gated (it only opens an announcement).
export const DUYURU_SHARE_LIVE = true

// Events social, part 1: sharing one event (the detail header icon and its "Paylaş" button). false = production shows no
// share entry point and renders exactly what it did before. NOT a MODULE_FLAGS key (the DUYURU_SHARE_LIVE reasoning: a feature
// inside a live module, no waitlist). Dev bundles and ADA Preview show it through EVENTS_SOCIAL in constants/redesign.js; the
// ada://etkinlik/<uuid> and ada://etkinlikler deep links and the 'event' / 'event_directions' push routes are gated on it too
// (false = they fall through exactly as before the feature). true 2026-12-08 for the Events go-live (Berke); production ships
// only with his OTA go naming the commit (release hold until then).
export const EVENTS_SOCIAL_LIVE = true

// Events round 2, slice 1A (search, Ücretsiz, the 05:00 date rule): Etkinlikler and the Keşfet events layer. true 2026-12-18 for the
// 1A/1B/1C go-live (Berke, route A); production ships only with his OTA go naming the commit. false = production
// renders exactly what it did before. NOT a MODULE_FLAGS key (the EVENTS_SOCIAL_LIVE reasoning). Dev bundles and ADA Preview
// show it through EVENTS_FIND in constants/redesign.js.
export const EVENTS_FIND_LIVE = true

// Events organiser, slice 1: Profil "Etkinliklerim" row + screen, and the admin Organiser settings card. false = production
// renders exactly what it did before (the server switch my_event_access() is a second gate). NOT a MODULE_FLAGS key (the
// EVENTS_SOCIAL_LIVE reasoning). Dev bundles and ADA Preview show it through EVENTS_ORGANISER in constants/redesign.js.
export const EVENTS_ORGANISER_LIVE = false
// Events: "Gidiyorum" asks for EVENT REMINDERS ONLY (a separate push address, event_push_tokens 20261318; the daily pharmacy alert and the Friday
// note stay off), ask twice at most per phone, never for an event starting within 3 hours, plus the "Bildirimler kapalı" message once. false = the
// going toggle asks exactly what it did before (askPushAfterGoing). NOT a MODULE_FLAGS key (the EVENTS_SOCIAL_LIVE reasoning). Dev bundles and ADA
// Preview show it through EVENT_REMINDER_ASK in constants/redesign.js. Goes live only after 20261318 is applied, the sender function is deployed and the
// privacy line is published (release hold).
export const EVENT_REMINDER_ASK_LIVE = false
// Events slice 1B (the Popüler and Yeni eklenenler views above the filters in Etkinlikler). false = production renders exactly what
// 1A does: no extra columns, no rpc call, no row. NOT a MODULE_FLAGS key. Dev bundles and ADA Preview show it through
// EVENTS_VIEWS in constants/redesign.js, and only where EVENTS_FIND is on too.
export const EVENTS_VIEWS_LIVE = true

// Events slice 1C (Şimdi on the Keşfet map: live pins, the Şimdi chip, a venue's "now / next" card). false = production renders
// exactly what it does today: no extra columns, pins, chip or labels. NOT a MODULE_FLAGS key. Dev bundles and ADA Preview show it
// through MAP_NOW in constants/redesign.js, and only where EVENTS_FIND and EVENTS_SOCIAL are on too.
export const MAP_NOW_LIVE = true

// Events 2C (Gişe events that leave the feed): the admin hide switch on the admin_* RPCs, Gizlenen, auto hides, Planlarım
// my_event_plans_v2 with its note, and "leaving Gişe's feed hides nothing" in Tümü / Popüler / Yeni / Şimdi. false = every path
// behaves exactly as before 2C. Read DIRECTLY, with NO dev / ADA Preview override (unlike EVENTS_VIEWS): Preview runs against the
// production database, where 20261310 is not applied, so only the Preview sample switch (utils/sampleGiseHide.js) shows the new UI.
// Flip it only together with the server switch (gise_hide_settings.live), on Berke's go. NOT a MODULE_FLAGS key.
export const EVENTS_GISE_HIDE_LIVE = false
