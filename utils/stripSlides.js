// Bugün ADA'da slider — slide assembly. Pure: no network, no storage, no React, so plain Node can test it.
//   slide 1   the lead: the resolver ladder's item (utils/homeStripResolver.js), unchanged
//   slide 2.. one per active eatery partner. EDITORIAL (Berke, 2026-10-20): no "Sponsorlu" pill, shown to everyone
//             (guests, no-DOB and under-18 accounts included). A partner whose adult_only is anything but an explicit
//             false (20261121; true, or not selected) keeps the 18+ promo gate. Paid DB promos (the lead) keep the
//             Sponsorlu label and the 18+ gate in utils/homeStripResolver.js — unchanged.
// "Never twice running" (STRIP_LAST_KIND_KEY) is a rule of the lead only; partner slides ignore it.
import { t } from '../constants/i18n.js'
import { eateryPartnerVisible, eateryOpenState } from '../constants/eatery.js'

const byBase = (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || String(a.name).localeCompare(String(b.name))

// A partner slide's hero is the partner's first dish photo (menu order: section_order, sort_order, id; items without a
// photo_path skipped), null when none -> the ADA frame + logo. `heroPath` / `logoPath` are raw eatery-images storage
// paths (the component resolves the URL with eateryImageUrl); `placeholder` marks a Preview-fixture partner.
const num = v => (Number.isFinite(v) ? v : 0)
export const heroPathOf = items => {
  // Never an 18+ item (20261157): the slide is editorial, shown to everyone.
  const withPhoto = (Array.isArray(items) ? items : []).filter(i => i && i.is_available !== false && i.adult_only !== true && typeof i.photo_path === 'string' && i.photo_path)
  withPhoto.sort((a, b) => num(a.section_order) - num(b.section_order) || num(a.sort_order) - num(b.sort_order) || num(a.id) - num(b.id))
  return withPhoto[0]?.photo_path ?? null
}
export const partnerSlide = (row, lang) => ({
  kind: 'promo', id: `eatery-${row.slug}`,
  title: row.name,
  subtitle: t('eateryStripSub', lang),
  eaterySlug: row.slug,
  logoPath: row.logo_path ?? null,
  heroPath: heroPathOf(row.eatery_menu_items),
  placeholder: !!row.placeholder,
  openingHours: row.opening_hours ?? null,
  closedOn: row.closed_on ?? null,
  ...(row.is_active === false ? { unpublished: true } : null),
  action: { type: 'eatery', slug: row.slug },
})

// Fair rotation: the partner order starts at partners[rotation % n] and wraps. A missing or garbage
// rotation counts as 0.
const startIndex = (rotation, n) => {
  const r = Number.isInteger(rotation) && rotation >= 0 ? rotation : 0
  return n > 0 ? r % n : 0
}

// The rotation value to store after the slider has shown its partners: the next partner leads next time.
export const nextStripRotation = (rotation, n) => (n > 0 ? (startIndex(rotation, n) + 1) % n : 0)

// lead: the ladder's item (never null in practice: the ladder ends in the generic card). If it ever were,
// the partners alone are returned rather than throwing in the render path.
export function assembleStripSlides({ lead, partners, promosEligible, gates, rotation = 0, lang, now = new Date() }) {
  const slides = lead ? [lead] : []
  const seen = new Set()
  // Fail closed: only an explicit adult_only === false is editorial; anything else needs a promo-eligible user.
  const allowed = r => r.adult_only === false || promosEligible === true
  const rows = (Array.isArray(partners) ? partners : [])
    .filter(r => r && typeof r.slug === 'string' && r.slug && r.name && allowed(r) && eateryPartnerVisible(r, gates) && !seen.has(r.slug) && seen.add(r.slug))
    .sort(byBase)
  const k = startIndex(rotation, rows.length)
  // A partner that is closed right now goes last: a stable partition AFTER the rotation, so the open ones (and the ones with no
  // hours, no claim) keep their rotated order and every partner still leads in turn. nextStripRotation is unchanged.
  const rotated = [...rows.slice(k), ...rows.slice(0, k)]
  const closedNow = r => { const st = eateryOpenState(r, now)?.state; return st === 'opens' || st === 'closed' }
  for (const r of [...rotated.filter(r => !closedNow(r)), ...rotated.filter(closedNow)]) slides.push(partnerSlide(r, lang))
  return slides
}
