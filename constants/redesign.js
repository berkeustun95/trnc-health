import Constants from 'expo-constants'
import { REDESIGN_LIVE, DUYURU_SHARE_LIVE, EVENTS_SOCIAL_LIVE, EVENTS_FIND_LIVE, EVENTS_VIEWS_LIVE, EVENTS_ORGANISER_LIVE, MAP_NOW_LIVE, KTFF_FOLLOW_LIVE, MODULE_FLAGS, EATERY_LIVE, CRUNCHY_EXPRESS_LIVE, NORTH_HOUSES_LIVE, NORTH_HOUSES_FORM_LIVE, OLI_CHAT_LIVE, VELES_LIVE, AD_HOUSE_BANNER_LIVE, WORK_WITH_ADA_ROW_LIVE, HOME_LAYOUT_LIVE, HOME_LANDMARK_LIVE, CHECKIN_DRAW_LIVE, CHECKIN_QUESTIONS_LIVE } from './flags'

// The one switch every redesigned surface reads. On when:
//   • REDESIGN_LIVE is flipped (go-live, both files in one commit — the flag guard), or
//   • the bundle is a dev bundle (__DEV__: Expo Go on the redesign branch), or
//   • the binary is ADA Preview: app.config.js sets extra.appVariant = 'preview' ONLY when
//     APP_VARIANT=preview, so the production config carries no such key and a production
//     build or `npm run ota` can never switch this on by itself.
// Kept out of flags.js because node scripts import flags.js, and they cannot load expo-constants.
export const IS_PREVIEW_BUILD = Constants.expoConfig?.extra?.appVariant === 'preview'

// Döveç projects (Emlak): dev bundles and ADA Preview skip the DOVEC_PARTNER_LIVE / published entry check (constants/dovec.js
// dovecShown); the rows themselves are RLS-gated by published (20261231), so non-admins still see none until Döveç approves.
export const DOVEC_PREVIEW = (typeof __DEV__ !== 'undefined' && __DEV__) || IS_PREVIEW_BUILD

export const REDESIGN = REDESIGN_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || IS_PREVIEW_BUILD

// Check-ins (20261092) before go-live: dev bundles, and ADA Preview while CHECKINS_PREVIEW is
// true; the flag stays off. `npm run ota` (production, no APP_VARIANT) can never switch it on.
// CHECKINS_PREVIEW is FALSE for the Explore restyle launch (2026-10-03) so ADA Preview shows
// exactly what production will — no check-in UI. Flip it to true at check-ins go-live step 3
// (CLAUDE.md), when 20261092 is applied and preview is where check-ins get tested.
// FALSE again on feat/explore-v2 (2026-10-07): it arrived true from feat/checkins-ready, and this
// branch merges to main before go-live. Production cannot see it either way (IS_PREVIEW_BUILD is
// false without APP_VARIANT=preview, and check-ota-preflight.mjs (c) refuses a production publish
// that resolves to the Preview config), but on main it would put check-ins on ADA Preview before
// 20261092/20261093 exist. Go-live step 3 flips it, in its own commit.
// TRUE from 2026-10-07 (go-live step 3, Berke's go): 20261092 + 20261093 are applied and
// google-places is deployed; ADA Preview tests check-ins. Production cannot see it (preflight (c)).
const CHECKINS_PREVIEW = true
export const CHECKINS = MODULE_FLAGS.checkins || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && CHECKINS_PREVIEW)

// Duyurular (20261102) before go-live: dev bundles and ADA Preview open the real screens; the
// flag stays off, so production shows Coming Soon (preflight (c) keeps a production publish off
// the Preview config). The Home tile keeps its "Yakında" badge on Preview too, so a Preview pass
// shows the tile exactly as production will AND the screens behind it (Berke, 2026-10-10).
// The list is empty until rows are published (RLS: is_published AND expires_at > now()).
// Set to false when this branch merges to main if ADA Preview must stop showing it.
const DUYURULAR_PREVIEW = true
export const DUYURULAR = MODULE_FLAGS.duyurular || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && DUYURULAR_PREVIEW)

// Ehliyet before go-live: dev bundles and ADA Preview open the real screen; the flag stays off, so
// production shows no tile and no screen (no Coming Soon, no waitlist; preflight (c) keeps a
// production publish off the Preview config). The seed row is inactive and the tables are not
// applied yet, so RLS returns nothing: the screen reads a fixture there (constants/ehliyet.js).
// Set EHLIYET_PREVIEW to false if ADA Preview must stop showing it.
const EHLIYET_PREVIEW = true
export const EHLIYET = MODULE_FLAGS.ehliyet || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && EHLIYET_PREVIEW)

// Araçlar (cars) before go-live: dev bundles and ADA Preview open the list, detail and dealer pages; MODULE_FLAGS.cars
// stays off, so production shows no tile at all (not in homeGroups COMING_SOON) and no screen (preflight (c) keeps
// a production publish off the Preview config). Preview reads the inactive test dealer's cars through is_previewer().
// Set CARS_PREVIEW to false if ADA Preview must stop showing it.
const CARS_PREVIEW = true
export const CARS = MODULE_FLAGS.cars || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && CARS_PREVIEW)

// Bandabuliya (marketplace): live 2026-11-12, dark again from 2026-11-22. While the flag is off, production
// AND ADA Preview show no tile and no screen (no Coming Soon, no waitlist); only dev bundles open it.
// MARKETPLACE_PREVIEW false so Berke can check "dark" on Preview; turning the flag on reopens everything.
const MARKETPLACE_PREVIEW = false
export const MARKETPLACE = MODULE_FLAGS.marketplace || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && MARKETPLACE_PREVIEW)

// Velesbit Postası Home banner before go-live: dev bundles and ADA Preview show it; VELES_LIVE stays off, so
// production Home is unchanged (preflight (c) keeps a production publish off the Preview config).
const VELES_PREVIEW = true
export const VELES = VELES_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && VELES_PREVIEW)

// ADA house banner (unsold Home / Events-top slots) before go-live: dev bundles and ADA Preview show it; AD_HOUSE_BANNER_LIVE
// stays off, so production is unchanged (preflight (c) keeps a production publish off the Preview config).
const HOUSE_BANNER_PREVIEW = true
export const HOUSE_BANNER = AD_HOUSE_BANNER_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && HOUSE_BANNER_PREVIEW)

// Settings "ADA ile çalışın" row before go-live: same mechanism as the house banner; production does not show it.
const WORK_WITH_ADA_ROW_PREVIEW = true
export const WORK_WITH_ADA_ROW = WORK_WITH_ADA_ROW_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && WORK_WITH_ADA_ROW_PREVIEW)

// Yeme-İçme (eateries) before go-live: dev bundles and ADA Preview open the section and the
// Crunchy Express partner; the _LIVE flags stay off, so production shows nothing (preflight (c)
// keeps a production publish off the Preview config). EATERY_PREVIEW_DATA is the ONLY gate under
// which constants/eateryPreview.js placeholders may load: dev and Preview builds, never production.
// scripts/check-eatery-partners.mjs asserts all of this; it does not read these consts from flags.js.
const EATERY_PREVIEW = true
export const EATERY = EATERY_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && EATERY_PREVIEW)
const CRUNCHY_EXPRESS_PREVIEW = true
export const CRUNCHY_EXPRESS = CRUNCHY_EXPRESS_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && CRUNCHY_EXPRESS_PREVIEW)
export const EATERY_PREVIEW_DATA = (typeof __DEV__ !== 'undefined' && __DEV__) || IS_PREVIEW_BUILD

// North Houses (Günlük Kiralık). LIVE 2026-11-07: NORTH_HOUSES_LIVE / NORTH_HOUSES_FORM_LIVE are true,
// so the _PREVIEW switches below change nothing until a LIVE flag goes back to false (they are the seam
// that keeps Preview showing it if production is hidden again, as on 2026-10-30 and 2026-11-02). No
// __DEV__ on the listing. scripts/check-dorms.mjs asserts both reads.
const NORTH_HOUSES_PREVIEW = true
export const NORTH_HOUSES = NORTH_HOUSES_LIVE || (IS_PREVIEW_BUILD && NORTH_HOUSES_PREVIEW)
const NORTH_HOUSES_FORM_PREVIEW = true
export const NORTH_HOUSES_FORM = NORTH_HOUSES && (NORTH_HOUSES_FORM_LIVE || (IS_PREVIEW_BUILD && NORTH_HOUSES_FORM_PREVIEW))

// Ask Oli guided chat before go-live: dev bundles and ADA Preview open the chat sheet; OLI_CHAT_LIVE stays off, so
// production keeps the search sheet (preflight (c) keeps a production publish off the Preview config). Set
// OLI_CHAT_PREVIEW to false if ADA Preview must go back to the search sheet.
const OLI_CHAT_PREVIEW = true
export const OLI_CHAT = OLI_CHAT_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && OLI_CHAT_PREVIEW)

// Duyurular share entry points (detail header icon, "Paylaş" button, list-card icon): production waits on DUYURU_SHARE_LIVE.
export const DUYURU_SHARE = DUYURU_SHARE_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || IS_PREVIEW_BUILD

// Events social entry points (event detail share icon and button): production waits on EVENTS_SOCIAL_LIVE.
export const EVENTS_SOCIAL = EVENTS_SOCIAL_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || IS_PREVIEW_BUILD

// Canlı Skor follow (star, bell, Takip tab, follow-push routing): production waits on KTFF_FOLLOW_LIVE.
export const KTFF_FOLLOW = KTFF_FOLLOW_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || IS_PREVIEW_BUILD

// Events round 2 (1A): search, Ücretsiz, the 05:00 date rule. Production waits on EVENTS_FIND_LIVE.
export const EVENTS_FIND = EVENTS_FIND_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || IS_PREVIEW_BUILD

// Events organiser slice 1 (Etkinliklerim, admin settings card): production waits on EVENTS_ORGANISER_LIVE.
export const EVENTS_ORGANISER = EVENTS_ORGANISER_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || IS_PREVIEW_BUILD

// Events 1B: Popüler + Yeni eklenenler views. Needs the 1A find switch as well. Production waits on EVENTS_VIEWS_LIVE.
export const EVENTS_VIEWS = EVENTS_FIND && (EVENTS_VIEWS_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || IS_PREVIEW_BUILD)

// Events 1C: Şimdi on the Keşfet map. Needs the 1A find switch and the events layer's social switch. Production waits on MAP_NOW_LIVE.
export const MAP_NOW = EVENTS_FIND && EVENTS_SOCIAL && (MAP_NOW_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || IS_PREVIEW_BUILD)

// New Home layout (slim top row, short slider, city line, floating Oli beside a narrowed tab bar):
// dev bundles and ADA Preview; production stays on today's Home until HOME_LAYOUT_LIVE is flipped.
const HOME_LAYOUT_PREVIEW = true
export const HOME_LAYOUT = HOME_LAYOUT_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && HOME_LAYOUT_PREVIEW)

// Landmark photo at the top of the new Home: dev bundles and ADA Preview; production waits on HOME_LANDMARK_LIVE.
const HOME_LANDMARK_PREVIEW = true
export const HOME_LANDMARK = HOME_LAYOUT && (HOME_LANDMARK_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && HOME_LANDMARK_PREVIEW))

// Check-ins weekly draw screens: dev bundles and ADA Preview; production waits on CHECKIN_DRAW_LIVE.
const CHECKIN_DRAW_PREVIEW = true
export const CHECKIN_DRAW = CHECKIN_DRAW_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && CHECKIN_DRAW_PREVIEW)

// Check-ins history questions admin tool: dev bundles and ADA Preview; production waits on CHECKIN_QUESTIONS_LIVE.
const CHECKIN_QUESTIONS_PREVIEW = true
export const CHECKIN_QUESTIONS = CHECKIN_QUESTIONS_LIVE || (typeof __DEV__ !== 'undefined' && __DEV__) || (IS_PREVIEW_BUILD && CHECKIN_QUESTIONS_PREVIEW)
