---
name: ada-style
description: ADA's locked visual direction and exact design tokens (Mix v2 Home, light mode, tiles, floating pill tab bar, photo-backed module screens, partner-screen rule, no navy or slate). Load before designing, auditing or changing any ADA screen, component or style.
---

# ADA style: locked decisions

These are Berke's decisions. They are not up for redesign; audit AGAINST them. Where any other skill
(frontend-design included) disagrees, this file wins. Every value below is read from the code. If the
code and this file ever disagree, the code is the authority: re-read it and fix this file in the same PR.

## Sources of truth
- `constants/theme.js`: `colors`, `category`, `font`, `type`, `radii`, `space`, `elevation`, `motion`,
  `press`, `TAP`, `listBottomPad`, plus `contrastRatio` / `readableOn` / `brandInk` / `withAlpha`.
- `components/ui/`: the shared kit (Card, ListCard, ListRow, ScreenHeader, ModuleScreen, SectionHeader,
  EmptyState, ErrorState, Skeleton, Button, IconButton, BottomSheet, FloatingTabBar, CategoryIcon, haptics).
- Home: `screens/HomeScreen.js` (redesign branch of it), `components/home/redesign/`.
- Never invent a value. A value that is not a token needs its own reason in a comment, like the existing
  ones in theme.js. Legacy tokens (`colors.bg`, `spacing`, `radius`, `shadow`, `fontSize`) are for
  unmigrated screens only; new work uses the redesign roles (`PageCanvas`, `card`, `type`, `radii`, `space`, `elevation`).

## 1. Light mode only
`app.config.js` sets `userInterfaceStyle: 'light'`. No dark variants, no `useColorScheme` branches.

## 2. Mix v2 Home (HOME_V2_LIVE + REDESIGN_LIVE, both true)
- Page ground: Base C (Berke, 2026-11-01), drawn by `components/ui/PageCanvas.js`: `colors.pageBase`
  `#F8F6F1` with a fixed top gradient `pageTop` → `pageMid` (260pt) → pageBase (640pt); the same on
  every non-photo ADA page: no per-group tint (group colour lives in chips and icons). Secondary
  text sitting directly on it is `colors.textSecondaryOnPage`; inside white cards it stays
  `textSecondary`. **Partner pages** (Dorm, Novest PropertyDetail, Eatery partner incl. its banner bar and pinned tabs,
  the Eatery basket and AddressEditor, RentalFirmScreen, HomeService partner, Pet Hotel, Ehliyet, KKTCELL landing,
  North Houses) use `<PageCanvas flat>`: pageBase only, no gradient, with their original
  `textSecondary` / `primary` / `dangerInk` (Berke 2026-11-02: grey text read washed out on the
  teal). The Eatery quiz is ADA's and keeps the gradient. No photo behind the status bar → dark icons. Cards stay white
  (`colors.card`). `colors.canvas` `#F4F6F5` is the legacy ground of screens not yet migrated.
  Never add a second background surface.
- Order (`screens/HomeScreen.js` renderHubRedesign): `RedesignHero` photo band → `OliBar` → widgets
  (duty / event, `Widgets.js`) → `DuyurularBanner` → favourites → the four `ServicePanels` → bottom ad slot.
- New layout behind `HOME_LAYOUT` (dev + ADA Preview): 44pt top row → `StripSlider` → `CityLine` → three
  tiles (Nöbetçi, Acil, and the user's own `ThirdTile`: Canlı Skor by default, any other module on teal) → tour chip → Make Home yours → `DuyurularBanner` → Velesbit → favourites → all services → ad slot;
  Oli floats beside the tab bar (`OliBubble`), no `OliBar` or photo hero.
- Event banner (`EventBanner`): date line + title in ONE dark band at the TOP of the card (Berke approved
  the partner-visible change 2026-10-15): at the first scroll position the card's lower part is under the tab bar.
- Fonts: Inter, plus Literata SemiBold for ADA's own headings (see "Type" below). `TILE_FONT_MANROPE` (Manrope tile labels) and `HOME_POLISH_LIVE` (Playfair
  section headers, unmerged `02c68bd`) are OFF-FLAG EXPERIMENTS. If either ships, this file must be
  updated in the same PR.
- Ink: `colors.textPrimary` `#1A2B33`, secondary `colors.textSecondary` `#55657A`, tile labels `colors.tileInk` `#3F4E57`.

## 3. Home tiles: one neutral well, group colour in the icon, labels Medium
- Module icons are ADA's own line set (elegance pass a, Berke 2026-12-25): one SVG per module in `assets/icons/modules/` (24 grid, stroke 1.7,
  round ends, no fill), built into one small picture each by `node scripts/build-module-icons.mjs` and drawn, tinted, by `ModuleIcon` /
  `CategoryIcon mod={…}`. Pictures, not react-native-svg (store build) and not a font (a damaged font shows wrong characters). A module with
  no drawing, or a picture that does not load or is damaged, shows its Ionicon. New module = new SVG + re-run the script; never edit `png/`, `built.json`
  or `moduleIconImages.js` by hand. `__tests__/moduleIcons.test.js` guards it.
- Icon well: `CategoryIcon`, 52×52, radius `radii.tile` (16), background = `colors.soft` for every tile,
  icon = the category's ink (elegance pass d, Berke 2026-12-25; was the category's soft tint), icon size `round(size × 0.46)`.
- Category tints (`category` in theme.js), bg / ink:
  health `#FBEAEC` / `#B83246` · explore `#F1EAFB` / `#6B3FB0` · homeLife `#FBF0E0` / `#92560C` · city `#F7FEE7` / `#4D7C0F` (olive). Module screens still use the bg.
- `category.ada` (`primaryLight` / `primaryDark`) = ADA's own rows with no module group: Profil's Tercihler, Destek and Yasal, for
  guests and customers only (`SettingsGroups calm`); provider roles keep the group tints.
- `DuyurularBanner` deadline pill: solid white, `primaryDark` text (7.58), so a deadline is not missed (Berke, 2026-12-25). No peach.
- Emlak type badges on listing photos (`IntentBadge`): one look for every type, solid white pill, `primaryDark` 13pt bold text and a
  20pt filled icon, 16pt on the detail page's tags (sale `pricetag`, rent `key`, short term `calendar`). The icon tells the types apart, never a colour (Berke, 2026-12-25).
- A listing without a photo is teal (`category.ada`) on the list and on its whole detail page; with a photo the detail page keeps `homeLife`.
- Tile label: 11pt, `Inter_500Medium` (Medium, not SemiBold), `colors.tileInk`, centred, fixed
  two-line box `GRID_LABEL_HEIGHT` (`constants/homeModules.js`) so rows keep one rhythm in all 9 languages.
- Panels: white, `radii.card` (20), `paddingVertical: 12`; panel title `scale.name` (16/22) with `headingFace(lang)`, 8pt category dot.
- "Yakında" badge: `colors.primaryDark` pill, 9.5pt `Inter_600SemiBold`, white.
- Guards: `npm run home:check`, `npm run labels:check` (fontScale 1.3).

## 4. Floating pill tab bar (`components/ui/FloatingTabBar.js`)
- White (`colors.card`), `radii.pill`, `elevation.tabBar`, height 64 (`TAB_BAR_H`), inset 24 each side,
  12 above the bottom inset. Active tab: `colors.primaryLight` pill, label `type.small` SemiBold in
  `colors.primaryDark`; inactive icon `colors.textSecondary`.
- A canvas fade sits under it: one stretched PNG (`assets/oli-scenes/canvas-fade.png`), never stepped
  views (they band over dark photos). Content scrolling under it pads with `useTabBarFootprint()` / `TabBarPad`.
- It is drawn on Home's tabs only, not on module screens.
- `besideBubble` (Home hub under `HOME_LAYOUT` only): right inset 16 + 56 + 8 for the Oli bubble; under 360pt
  also bar padding 2, side tabs 44 wide, active pill padding 8 (14 at 360 and up), and the active label's text
  growth capped at 1.15. Explore and Profile keep the full bar.

## 5. Module screens: full-screen photo behind see-through cards (`components/ui/ModuleScreen.js`)
- The module's photo fills the screen under a black tint `MODULE_TINT` 0.25; a header band under the
  status bar at `HEADER_SCRIM` 0.5.
- Cards on the photo are white at `CARD_ALPHA` 0.93 (`CARD_BG`), radius `radii.card` (20). `Card` and
  `ListCard` do this automatically through `useOnPhoto()`; never hand-roll it.
- Fewer boxes (Berke, 2026-12-25; Nöbetçi, Etkinlik detail, Profil): cards are for things you tap. No shadow or border
  where spacing or a hairline does the job. Nöbetçi is one SOLID white panel per region (`colors.card`, radius 20, no
  shadow), rows split by hairlines; Etkinlik detail uses `InfoRow bare` and no description box ("Bilet al" stays put,
  §8); Profil rows sit on the page (`SettingsGroups flat`) for guests and customers ONLY, other roles keep the cards.
- Text straight on the photo is white and must sit on the header scrim or a dark pill (`PILL_ALPHA` 0.55,
  `OnPhotoLabel`, `SectionHeader`). `npm run hero:check` bounds all of these over a pure white pixel.
- Exception, Araç Kiralama ONLY (Berke, 2026-12-04): its screens (RentalCarCard, RentalFirmScreen, RentalRequestSheet and the Araç Kiralama list in CarsScreen only) may use dark-teal
  `SHOWROOM_TEAL` (#0B4544) cards instead of white ones. Does not extend to any other module or partner screen.
- Exception, the "Ne yesem?" card on Yeme & İçme ONLY (Berke, 2026-12-30, #907): ADA's own quiz card is Oli's dark teal
  (`BG_DARK` #084B4A, from `OliBar`) with white text, a Literata title at `scale.name` (16, never as big as the page title)
  and Oli on the left. Partner cards in the same list stay white.

## 6. No navy and no dark grey-blue/slate
- No navy and no dark grey-blue/slate anywhere in ADA's own frame: no surface, header, bar, button, chip,
  sheet, icon or gradient. Use existing theme colours only.
- ADA's TEAL IS ALLOWED IN ANY SHADE, dark teal included (`DuyurularBanner` `#0B4544`, `OliBar` `#084B4A`,
  `colors.primary` `#0E7C7B`, `primaryDark` `#0A5E5D`, `primaryLight`). Accent `#FF8552`. Do not flag dark teal.
- Black-alpha scrims and dark pills over photos (`MODULE_TINT`, `HEADER_SCRIM`, `PILL_ALPHA`) are photo
  treatment, not a colour, and stay.
- `textPrimary` `#1A2B33` is ink, not a surface: allowed as text, never as a fill for large areas.
- DONE: `ModuleScreen` ground → `colors.primaryDark` and `category.city` → olive shipped in PR #50 (2026-10-18); the remaining raw dark literals (Yakında badge, AdSlot caption bar, 2048 high tile, Newcomer Essentials driving/borders/water icons, ErrorBoundary text) moved to theme tokens in this branch (2026-10-26).
- Partner brand colours (e.g. KKTCELL navy, kept via `brandInk`) are partner content, see §7.

## 7. Partner screens: restyle ADA's frame only
ADA may restyle its own frame around a partner: header, back button, spacing, page ground, fonts of
ADA-owned text. ADA NEVER changes partner content: logos, brand colours, photos, copy, the order of items
or partners, or partner buttons (labels, colours, targets). Partner surfaces include
`constants/partners.js` (order), `constants/partnerAssets.js` (logos), `constants/partnerPreview.js`,
`constants/petPartners.js`, `constants/dorms.js`, `HomeServicePartnerCard.js`, `HomeServicePartnerScreen.js`,
`screens/Connectivity*Screen.js` (KKTCELL etc.), `DormPartnerScreen.js` and pet-hotel partner cards (`screens/pets/`).
Anything that changes how a partner LOOKS (even a frame change that crops, recolours or reorders their
content) → stop and flag it for Berke's approval. A paid placement must still read as distinct from ADA's
editorial guidance.
Exception, Araç Kiralama ONLY (Berke, 2026-12-04): the rental screens (RentalCarCard, RentalFirmScreen, RentalRequestSheet and the Araç Kiralama list in CarsScreen only) may crop partner car photos into covers (Storage
transform + `cover`) and show them on dark-teal cards. Does not extend to any other module or partner screen.

## 8. Event page "Bilet al": pending partner decision
The position of the "Bilet al" (buy ticket) button on the event detail page (`EventDetailScreen` in
`screens/EventsScreen.js`, today after the description) is a PENDING PARTNER DECISION. Never move,
pin, restyle its placement or reorder around it without Berke's explicit go. Audits may mention it
once as "pending Berke", never as a fix.

## Type, radii, spacing, elevation, motion (theme.js)
- Fonts: Inter (`font.regular/medium/semibold/bold`); `check-font-family.mjs` guards it.
- Literata 600 is for ADA's OWN headings only (page, section, panel and sheet titles): at render
  `style={[s.title, headingFace(lang)]}` (`utils/headingFace.js`), or the opt-in `adaHeading` prop on
  `ScreenHeader` / `SectionHeader` / `BottomSheet` (with `lang`); without it they stay Inter. ADA's own headings on the
  eatery basket, dish-option and order sheets, and the order-status card, may use it (Berke, 2026-12-26). Never for names, event or listing titles, prices, body,
  buttons, tabs, chips, or partner, provider, admin and organiser screens. Arabic and Persian, and a
  failed load, keep Inter.
- Titles inside a page sit under its title: the group titles in Tüm hizmetler are 16 (`scale.name`) under the page title's 20.
  Literata takes the `name` size only there and on the "Ne yesem?" card title; names themselves stay Inter.
- `scale` (beside `type`): page 28/34 B · heading 20/26 B (Literata via headingFace) · name 16/22 SB ·
  body 15/22 R · small 13/18 R · chip 13/18 SB · meta 12/16 R.
- `type`: caption 11/14 M · meta 12/16 M · small 13/18 R · body 14/20 R · rowTitle 15/20 SB ·
  sheetTitle 17/22 B · sectionHeading 18/24 B · detailTitle 24/30 B · heroHeadline 26/32 B ·
  pageTitle 28/34 B · display 30/36 B.
- `radii`: xs 6 · sm 10 · md 12 · tile 16 · card 20 · widget 24 · sheet 28 · pill 999.
- `space`: 4 · 8 · 12 · 16 · 24 · 32 (Berke, 2026-12-24; 20 stays only for screens not moved yet). By role: 4 icon to its
  text · 8 inside one group · 12 between cards · 16 screen edge, card inside, between blocks · 24 before a new section ·
  32 page end. It does not govern pill/chip/button insides, 1-3pt optical nudges, inset-derived paddings, touch targets,
  guard-pinned geometry (Home tiles, hero chips) or partner surfaces. Home: its blocks stay 12
  apart, not 16 (16 pushed the event title under the tab bar on the test phone, 2026-12-24).
- `elevation`: card (y3 blur12 .07) · floating (y8 blur24 .12) · tabBar (y10 blur30 .16). Never a
  border AND a shadow on the same card.
- `motion`: fast 180 · base 250 · sheetIn 280 · sheetOut 220 · spring {bounciness 4, speed 12}.
- `press`: opacity 0.7 small controls, 0.85 cards. `TAP` = 44 (minimum touch target).
- Text on tint: `primaryDark` on `primaryLight` (6.71:1), never `primary` (4.44). Red text = `dangerInk`.
  Input borders = `fieldBorder`. Check any new pair with `contrastRatio`.
- Single-line labels that hug their width spread `ellipsizeSlack`.
