// ─── A partner's own menu page vs ADA's live menu: pure logic (no network) ───
//
// Berke, 2026-12-16: crunchyexpress.com is the source of truth for Crunchy Express's menu, and the re-check follows it on its own.
// check-eatery-partners.mjs --daily downloads the page's data file every day and compares it with what anon sees in ADA:
//   same       → the menu is verified today, so the 30-day menu_verified_on limit does not apply to this partner
//   different  → red, one line per difference. The fix is a data migration Berke approves; nothing here writes
//   unreadable → a warning, and the 30-day limit applies again, so a site that stays broken turns red by itself
//
// The downloaded file is JavaScript from someone else's server. It is NEVER executed or imported: the menuRows array literal is
// cut out of the text and read with JSON.parse; any other shape is refused.
//
// The baseline (data/eatery/<slug>/site-menu.json) is what ADA was last matched to: site id → ADA dish name + the site's wording.
// Prices are not in it: they are compared with the live rows. Accepting a site change = editing the baseline in the migration's PR.

export const SITE_MENUS = {
  'crunchy-express': { page: 'https://crunchyexpress.com/menu', base: 'https://crunchyexpress.com/js/', baseline: 'data/eatery/crunchy-express/site-menu.json' },
}
export const MAX_SITE_BYTES = 300_000
export const MAX_DIFF_LINES = 20
const MAX_DISHES = 300
const MIN_DISHES = 10 // fewer = a broken or half-published file, not a menu change
const ID_RE = /^[a-z0-9-]{1,64}$/

// The menu page runs menu.js, which imports the dishes from data.js. If that link is gone, data.js may be a file the site left behind.
export function menuUsesDataFile(menuJs) {
  return [...String(menuJs).matchAll(/^import ?\{([^}]{0,500})\} ?from ?['"]\.\/data\.js['"]/gm)].some(m => /\bproducts\b/.test(m[1]))
}
// …and shows each price as it stands in data.js: `price` is read off a product exactly once, inside money().
export function menuShowsPlainPrice(menuJs) {
  const reads = String(menuJs).match(/.{0,6}\bproduct\.price\b.?/g) || []
  return reads.length === 1 && reads[0] === 'money(product.price)'
}

// data.js from `export const products` to its end, without whitespace (read 2026-12-21).
const PRODUCTS_CODE = 'exportconstproducts=menuRows.map(([id,category,name,price,description,imageIndex,popular=false,containsPork=false])=>({' +
  'id,category,name,price,description,image:suppliedPhotos[id]||productImage(imageIndex),popular:popularProductIds.includes(id),containsPork}));'

// Returns { updatedAt, dishes: [{ id, name, price, description, pork }] } or throws with a short reason (never the site's text).
export function parseSiteMenu(text) {
  if (typeof text !== 'string' || !text || text.length > MAX_SITE_BYTES) throw new Error('the file is empty or too large')
  const open = [...text.matchAll(/^(?:export )?const menuRows ?= ?\[/gm)]
  if (open.length !== 1) throw new Error(`menuRows found ${open.length} times, expected once`)
  const from = open[0].index + open[0][0].length - 1
  const to = text.indexOf('\n];', from)
  if (to < 0) throw new Error('menuRows has no end')
  // the list must be the one the page shows, not a copy in a comment or a list nothing uses
  if (text.slice(0, from).includes('/*')) throw new Error('a comment block before menuRows')
  // Other declarations may stand between the list and products (photos, since 2026-12-21), so the link is proven by text: from products to
  // the end the file is exactly what is known to show each row as written. A sale price, a filter or an edit after it = unreadable.
  const rest = text.slice(to + 3)
  if (/\/\*|`/.test(rest)) throw new Error('a comment block or template text after menuRows')
  const at = rest.search(/^export const products\b/m)
  if (at < 0 || rest.slice(at).replace(/\s+/g, '') !== PRODUCTS_CODE) throw new Error('products is not built from menuRows the known way')
  if ((text.slice(0, open[0].index) + rest).match(/\bmenuRows\b/g).length !== 1) throw new Error('menuRows is used in more than one place')
  let rows
  try { rows = JSON.parse(text.slice(from, to + 2)) } catch { throw new Error('menuRows is not plain JSON any more') }
  if (rows.length < MIN_DISHES) throw new Error(`only ${rows.length} dishes`)
  if (rows.length > MAX_DISHES) throw new Error(`${rows.length} dishes`)
  const seen = new Set()
  const dishes = rows.map((r, i) => {
    const [id, , name, price, description, , , pork = false] = Array.isArray(r) && r.length <= 8 ? r : []
    if (typeof id !== 'string' || !ID_RE.test(id) || typeof name !== 'string' || !name.trim() || typeof description !== 'string' ||
        typeof price !== 'number' || !(price > 0) || typeof pork !== 'boolean') throw new Error(`dish #${i + 1} has an unexpected shape`)
    if (seen.has(id)) throw new Error(`dish #${i + 1} repeats an id`)
    seen.add(id)
    return { id, name, price, description, pork }
  })
  const updatedAt = (text.match(/menuUpdatedAt ?= ?['"](\d{4}-\d{2}-\d{2})['"]/) || [])[1] ?? null
  return { updatedAt, dishes }
}

// No text of the site is ever printed: the log is public, the Actions runner reads commands out of log lines (`::` and `##[`), and the
// Hermes repair agent reads a copy of it. Lines hold only ADA's own dish names, prices and the site's dish ids (ID_RE: a-z 0-9 -).
// ada = [{ name, price, is_available }] as anon reads them. Returns one line per difference; [] = the same menu.
export function compareSiteMenu(site, baseline, ada) {
  const out = []
  const shown = new Map()
  for (const r of ada.filter(x => x.is_available === true)) {
    if (shown.has(r.name)) out.push(`shown twice in ADA: "${r.name}"`)
    shown.set(r.name, r)
  }
  const onSite = new Set()
  for (const d of site.dishes) {
    const b = Object.hasOwn(baseline.dishes, d.id) ? baseline.dishes[d.id] : null
    if (!b) { out.push(`new on the site: ${d.id}, ${d.price} TL`); continue }
    onSite.add(b.ada)
    const row = shown.get(b.ada)
    if (!row) out.push(`on the site but not shown in ADA: "${b.ada}", ${d.price} TL`)
    else if (Number(row.price) !== d.price) out.push(`price of "${b.ada}": site ${d.price}, ADA ${Number(row.price)}`)
    if (d.name !== b.name) out.push(`the site changed the name of "${b.ada}"`)
    if (d.description !== b.description) out.push(`the site changed the description of "${b.ada}"`)
    if (d.pork !== b.pork) out.push(`the site's pork mark on "${b.ada}" is now ${d.pork}`)
  }
  for (const name of shown.keys()) if (!onSite.has(name)) out.push(`shown in ADA but not on the site: "${name}"`)
  return out
}
