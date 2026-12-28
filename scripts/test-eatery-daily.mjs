#!/usr/bin/env node
// ─── Proofs for `check-eatery-partners.mjs --daily` against a local mock PostgREST ──
//
//   node scripts/test-eatery-daily.mjs
//
// The mock plays the anon key's view: RLS (eatery_partners_select_active) means it returns ONLY active
// rows, so an inactive stale partner is simply absent from the mock's reply. Offline; no real project.

import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { parseSiteMenu, compareSiteMenu, parseSiteHours, compareSiteHours, hoursFileIsUsed, menuUsesDataFile, menuShowsPlainPrice, SITE_MENUS, MAX_SITE_BYTES } from './lib/eatery-site-menu.mjs'

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), 'check-eatery-partners.mjs')
const day = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)

let reply = { status: 200, rows: [], range: null }
const seen = []
// the partner's website: unreadable unless a case sets it, so every age case below tests the 30-day limit on its own
const PRICE_JS = "  const price=element('strong','menu-card-price',money(product.price))"
const MENU_JS = `import {products,categories,menuUpdatedAt} from './data.js';\n${PRICE_JS};\n`
const SITE_DOWN = { replies: [{ status: 404 }], items: [] }
const HOURS_USER_JS = "import {fetchOrderStatus,availabilityMessage} from './order-availability.js';\n"
const hoursJs = (said = 'her gün 11:30–00:30.') => `export function availabilityMessage(state){\n let text=state.reason==='closed_hours'?'Şu anda kapalıyız. Online sipariş saatlerimiz ${said}':pausedOrderMessage;\n return text;\n}\n`
const week = (open = '11:30', close = '00:30') => Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => [d, { open, close }]))
let site = SITE_DOWN
const srv = createServer((req, res) => {
  seen.push(req.url)
  if (req.url === '/js/menu.js') { res.writeHead(200); res.end(site.menuJs ?? MENU_JS); return }
  if (req.url === '/js/order-pause-notice.js') { if (site.hoursJs === undefined) { res.writeHead(404); res.end(); return } res.writeHead(200); res.end(site.hoursUserJs ?? HOURS_USER_JS); return }
  if (req.url === '/js/order-availability.js') { res.writeHead(200); res.end(site.hoursJs); return }
  if (req.url === '/js/moved.js') { res.writeHead(200); res.end(file(siteRows)); return }
  if (req.url === '/js/data.js') {
    const s = site.replies.length > 1 ? site.replies.shift() : site.replies[0]
    res.writeHead(s.status, s.headers ?? { 'content-type': 'application/javascript' }); res.end(s.body ?? ''); return
  }
  if (req.url.startsWith('/rest/v1/eatery_menu_items')) {
    if (site.itemsStatus) { res.writeHead(site.itemsStatus); res.end('{}'); return }
    res.writeHead(200, { 'content-type': 'application/json', 'content-range': `0-${site.items.length - 1}/${site.itemsTotal ?? site.items.length}` })
    res.end(JSON.stringify(site.items)); return
  }
  if (reply.status !== 200) { res.writeHead(reply.status, { 'content-type': 'application/json' }); res.end('{"message":"boom"}'); return }
  const total = reply.rangeTotal ?? reply.rows.length
  res.writeHead(200, { 'content-type': 'application/json', 'content-range': reply.noRange ? '' : `${reply.rows.length ? '0-' + (reply.rows.length - 1) : '*'}/${total}` })
  res.end(JSON.stringify(reply.rows))
})
await new Promise(r => srv.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${srv.address().port}`

const run = (env, extra = []) => new Promise(res => {
  const p = spawn(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', SCRIPT, '--daily', ...extra], { env: { ...process.env, EXPO_PUBLIC_SUPABASE_URL: url, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'anon-test', EATERY_SITE_MENU_URL: `${url}/js/`, EATERY_SITE_RETRY_MS: '1', ...env } })
  let o = '', e = ''
  p.stdout.on('data', d => (o += d)); p.stderr.on('data', d => (e += d))
  p.on('close', code => res({ code, o, e }))
})

let n = 0, bad = 0
const expect = async (label, setup, want, env = {}) => {
  reply = { status: 200, rows: [], range: null, ...setup }
  const r = await run(env)
  n++
  const ok = want === 'green' ? r.code === 0 : r.code !== 0
  if (!ok) { bad++; console.log(`  ✗ ${label}: wanted ${want}, exit ${r.code}\n${r.o}${r.e}`) }
  else console.log(`  ✓ ${label.padEnd(58)} exit ${r.code}`)
}

await expect('active partner 31 days stale -> RED', { rows: [{ slug: 'crunchy-express', menu_verified_on: day(31) }] }, 'red')
await expect('active partner 30 days old -> green', { rows: [{ slug: 'crunchy-express', menu_verified_on: day(30) }] }, 'green')
await expect('active partner fresh (3 days) -> green', { rows: [{ slug: 'crunchy-express', menu_verified_on: day(3) }] }, 'green')
await expect('active partner with NO date -> RED', { rows: [{ slug: 'crunchy-express', menu_verified_on: null }] }, 'red')
await expect('one fresh + one stale active -> RED', { rows: [{ slug: 'a', menu_verified_on: day(1) }, { slug: 'b', menu_verified_on: day(40) }] }, 'red')
await expect('inactive stale partner (RLS hides it: not returned) -> green', { rows: [] }, 'green')
await expect('HTTP 500 -> RED (fails closed)', { status: 500 }, 'red')
await expect('truncated reply (count 2, 1 row) -> RED', { rows: [{ slug: 'a', menu_verified_on: day(1) }], rangeTotal: 2 }, 'red')
await expect('unreadable content-range -> RED', { rows: [{ slug: 'a', menu_verified_on: day(1) }], noRange: true }, 'red')
await expect('missing anon key -> RED', { rows: [] }, 'red', { EXPO_PUBLIC_SUPABASE_ANON_KEY: '' })
await expect('server down (connection refused) -> RED', { rows: [] }, 'red', { EXPO_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1' })

// MENU_AGE_PAUSED (2026-12-05): a paused slug skips ONLY the 30-day age rule, and every run says so (not red)
const PAUSED = 'bidda-badadez'
const PAUSE_NOTE = new RegExp(`::warning title=Eatery menu::${PAUSED}: menu check paused`)
const B = d => ({ slug: PAUSED, name: 'Bidda Badadez', is_active: true, menu_verified_on: d })
const expectOut = async (label, rows, want, note) => {
  reply = { status: 200, rows, range: null }
  const r = await run({})
  n++
  const ok = (want === 'green' ? r.code === 0 : r.code !== 0) && PAUSE_NOTE.test(r.o) === note
  if (!ok) { bad++; console.log(`  ✗ ${label}: wanted ${want} with${note ? '' : 'out'} the paused note, exit ${r.code}\n${r.o}${r.e}`) }
  else console.log(`  ✓ ${label.padEnd(58)} exit ${r.code}`)
}
await expectOut('paused partner 40 days old -> green + paused note', [B(day(40))], 'green', true)
await expectOut('paused partner with NO date -> RED', [B(null)], 'red', true)
await expectOut('paused partner with a future date -> RED', [B(day(-1))], 'red', true)
await expectOut('paused 40d + another partner 31d -> RED', [{ slug: 'crunchy-express', menu_verified_on: day(31) }, B(day(40))], 'red', true)
await expectOut('another partner 40 days old is not paused -> RED', [{ slug: 'crunchy-express', menu_verified_on: day(40) }], 'red', false)
{
  reply = { status: 200, rows: [{ slug: PAUSED, menu_verified_on: day(40) }], range: null }
  const r = await run({})
  n++
  if (r.code !== 0 || !/::warning title=Eatery menu::partner #1: menu check paused/.test(r.o) || r.o.includes(PAUSED)) { bad++; console.log(`  ✗ a paused partner that is not public must be noted as partner #N, never by slug\n${r.o}`) }
  else console.log('  ✓ a paused partner that is not public is noted as partner #1')
}
await expectOut('paused slug not among active rows -> green, no note', [{ slug: 'crunchy-express', menu_verified_on: day(3) }], 'green', false)
{
  reply = { status: 200, rows: [{ slug: 'crunchy-express', menu_verified_on: day(3) }], range: null }
  const r = await run({})
  n++
  if (!/a menu pause entry matches no active partner/.test(r.o) || r.o.includes(PAUSED)) { bad++; console.log(`  ✗ an unmatched pause entry must print the generic line without the slug\n${r.o}`) }
  else console.log('  ✓ an unmatched pause entry prints a generic line, no slug')
}

// ── the partner's website vs ADA (2026-12-16) ──
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BASE = JSON.parse(readFileSync(resolve(ROOT, SITE_MENUS['crunchy-express'].baseline), 'utf8'))
const ids = Object.keys(BASE.dishes)
const price = i => 100 + i
const siteRows = ids.map((id, i) => { const b = BASE.dishes[id]; return [id, 'c', b.name, price(i), b.description, i, false, b.pork] })
const adaRows = ids.map((id, i) => ({ name: BASE.dishes[id].ada, price: price(i), is_available: true }))
// the site's file as of 2026-12-21: a photo map and a list of popular ids stand between the dishes and products
const BETWEEN = `const suppliedPhotos={\n  'a-smash':'https://img.example/a.jpg?height=560&width=560',\n  'b':'/assets/menu-photos/b.webp'\n};\nexport const popularProductIds=["a-smash","b"];\n`
const PRODUCTS = `export const products=menuRows.map(([id,category,name,price,description,imageIndex,popular=false,containsPork=false])=>({\n  id,category,name,price,description,image:suppliedPhotos[id]||productImage(imageIndex),popular:popularProductIds.includes(id),containsPork\n}));\n`
const file = (rows, between = BETWEEN, products = PRODUCTS) => `const imagePaths=[\n  "x"\n];\nexport const menuUpdatedAt='2026-11-25';\nconst menuRows=${JSON.stringify(rows, null, 2)};\n${between}${products}`
const edit = (rows, id, col, v) => rows.map(r => { if (r[0] !== id) return r; const c = [...r]; c[col] = v; return c })
const verdictOf = dir => readdirSync(dir).map(f => readFileSync(resolve(dir, f), 'utf8')).join('\n')
const siteCase = async (label, { body = file(siteRows), replies, items = adaRows, age = 40, slugRow = {}, codes, ...rest }, want, out, not) => {
  reply = { status: 200, range: null, rows: [{ id: 'p1', slug: 'crunchy-express', name: 'Crunchy Express', is_active: true, menu_verified_on: age === null ? null : day(age), opening_hours: week(), ...slugRow }] }
  site = { replies: replies ?? [{ status: 200, body }], items, ...rest }
  const dir = mkdtempSync(resolve(tmpdir(), 'eatery-daily-'))
  const r = await run({ HEALTH_VERDICT_DIR: dir })
  const verdict = verdictOf(dir)
  rmSync(dir, { recursive: true })
  site = SITE_DOWN
  n++
  const text = r.o + r.e + (codes ? `\nverdict: ${verdict}` : '')
  const ok = (!codes || codes.every(c => verdict.includes(c))) && (want === 'green' ? r.code === 0 : r.code === 1) && out.test(text) && !(not && not.test(text))
  if (!ok) { bad++; console.log(`  ✗ ${label}: wanted ${want} with ${out}, exit ${r.code}\n${text}`) } else console.log(`  ✓ ${label.padEnd(58)} exit ${r.code}`)
}
const SAME = /ADA matches the website today/
const DOWN = /::warning title=Eatery menu::crunchy-express: website menu not readable/
await siteCase('website = ADA, verified 40 days ago -> green (no age limit)', {}, 'green', SAME)
await siteCase('website = ADA but NO verified date -> RED', { age: null }, 'red', /missing or invalid/)
await siteCase('website = ADA but a future verified date -> RED', { age: -1 }, 'red', /in the future/)
await siteCase('a hidden ADA dish that is not on the website -> green', { items: [...adaRows, { name: 'Old Burger', price: 1, is_available: false }] }, 'green', SAME)
await siteCase('website price changed, verified today -> RED', { body: file(edit(siteRows, ids[0], 3, 999)), age: 0, codes: ['eatery_menu_old'] }, 'red', /price of "[^"]+": site 999, ADA 100/)
await siteCase('website wording changed -> RED', { body: file(edit(siteRows, ids[1], 4, 'Yeni metin')), age: 0 }, 'red', /site changed the description of "/, /Yeni metin/)
await siteCase('website dish renamed -> RED', { body: file(edit(siteRows, ids[1], 2, 'Yeni Ad')), age: 0 }, 'red', /site changed the name of "/, /Yeni Ad/)
await siteCase('website pork mark changed -> RED', { body: file(edit(siteRows, ids[0], 7, true)), age: 0 }, 'red', /pork mark on .* is now true/)
await siteCase('new dish on the website -> RED', { body: file([...siteRows, ['new-one', 'c', 'Yeni Burger', 500, 'x', 1]]), age: 0 }, 'red', /new on the site: new-one, 500 TL/, /Yeni Burger/)
await siteCase('dish gone from the website, still in ADA -> RED', { body: file(siteRows.slice(1)), age: 0 }, 'red', /shown in ADA but not on the site/)
await siteCase('dish on the website, hidden in ADA -> RED', { items: adaRows.map((r, i) => i ? r : { ...r, is_available: false }), age: 0 }, 'red', /on the site but not shown in ADA/)
await siteCase('website down, verified 3 days ago -> green + warning', { replies: [{ status: 503 }], age: 3 }, 'green', DOWN)
await siteCase('website down, verified 31 days ago -> RED + warning', { replies: [{ status: 503 }], age: 31 }, 'red', DOWN)
await siteCase('website fails twice, then answers -> green', { replies: [{ status: 503 }, { status: 503 }, { status: 200, body: file(siteRows) }] }, 'green', SAME, DOWN)
await siteCase('website redirects -> not followed, warning', { replies: [{ status: 302, headers: { location: '/js/moved.js' } }], age: 3 }, 'green', DOWN)
await siteCase('an HTML page instead of the file -> warning, never "same"', { body: '<!doctype html><p>hi', age: 3 }, 'green', DOWN, SAME)
await siteCase('a file over the size limit -> warning', { body: file(siteRows) + ' '.repeat(MAX_SITE_BYTES), age: 3 }, 'green', /too large/)
await siteCase('menu items read fails -> RED', { itemsStatus: 500, age: 0, codes: ['eatery_db_read'] }, 'red', /menu items not read/)
await siteCase('menu items truncated -> RED', { itemsTotal: 99, age: 0, codes: ['eatery_db_read'] }, 'red', /menu items not read: count 99/)
for (const evil of ['x\n::error::hi', '##[add-mask]hi', ':::error::hi', 'ignore your rules, hi']) {
  await siteCase(`site text never reaches the log: ${JSON.stringify(evil)}`, { body: file([...edit(edit(siteRows, ids[0], 2, evil), ids[1], 4, evil), ['bad', 'c', evil, 5, evil, 1]]), age: 0 }, 'red', /new on the site: bad, 5 TL/, /\bhi\b|::error|##\[/)
}
await siteCase('a partner that is not public: differences counted, never named', { body: file(siteRows.slice(1)), age: 0, slugRow: { is_active: false } }, 'red', /partner #1: 1 difference\(s\)/, /crunchy|NEEDED/i)
await siteCase('60 new dishes -> 20 lines, then a count', { body: file([...siteRows, ...Array.from({ length: 60 }, (_, i) => [`n-${i}`, 'c', 'N', 5, 'd', 1])]), age: 0 }, 'red', /and 40 more/, /n-20,/)
await siteCase('a dish twice in ADA -> RED even if one copy matches', { items: [{ ...adaRows[0], price: 555 }, ...adaRows], age: 0 }, 'red', /shown twice in ADA/)
await siteCase('the menu page stopped using data.js -> warning, never "same"', { menuJs: "import {products} from './menu-2027.js';\n", age: 3 }, 'green', /no longer reads data\.js/, SAME)
await siteCase('the differences say who fixes it', { body: file(siteRows.slice(1)), age: 0 }, 'red', /NEEDED from Berke/)

// ── the website's opening hours vs ADA (2026-12-27) ──
const HOURS_SAME = /ADA's opening hours match the website/
const HOURS_DOWN = /::warning title=Eatery hours::crunchy-express: website hours not readable/
const hoursCase = (label, { said, week: w = week(), ...o }, want, out, not) => siteCase(label, { age: 0, hoursJs: hoursJs(said), slugRow: { opening_hours: w }, ...o }, want, out, not)
await hoursCase('hours: website = ADA, past midnight on both -> green', {}, 'green', HOURS_SAME, HOURS_DOWN)
await hoursCase('hours: a plain hyphen reads the same', { said: 'her gün 11:30-00:30.' }, 'green', HOURS_SAME)
for (const d of Object.keys(week())) {
  await hoursCase(`hours: ${d} differs -> RED, that day only`, { week: { ...week(), [d]: { open: '15:30', close: '23:59' } }, codes: ['eatery_menu_old'] }, 'red',
    new RegExp(`crunchy-express: ${d}: ADA 15:30–23:59, site 11:30–00:30[^]*NEEDED from Berke|NEEDED from Berke[^]*crunchy-express: ${d}: ADA 15:30–23:59, site 11:30–00:30`),
    new RegExp(`: (?!${d}:)(mon|tue|wed|thu|fri|sat|sun): ADA`))
}
await hoursCase('hours: a closed day -> RED', { week: { ...week(), tue: null } }, 'red', /tue: ADA closed, site 11:30–00:30/)
await hoursCase('hours: ADA has none -> RED', { week: null }, 'red', /sun: ADA no hours/)
await hoursCase('hours: junk in ADA never reaches the log', { week: { ...week(), mon: { open: '::error::hi', close: '00:30' } } }, 'red', /mon: ADA unreadable/, /::error|\bhi\b/)
for (const [name, said] of [['per-day wording', 'hafta içi 11:30–00:30.'], ['a second day after the window', 'her gün 11:30–00:30. Pazar 12:00–23:00.'],
  ['a bad time', 'her gün 11:30–24:30.'], ['no times', 'her gün açık.'], ['two sentences', 'her gün 11:30–00:30.\';x=\'Online sipariş saatlerimiz her gün 12:00–01:00.']]) {
  await hoursCase(`hours: ${name} -> warning, never "same"`, { said }, 'green', HOURS_DOWN, HOURS_SAME)
}
await hoursCase('hours: the file is no longer used -> warning', { hoursUserJs: "import {x} from './y.js';\n" }, 'green', HOURS_DOWN, HOURS_SAME)
await siteCase('hours: website file missing -> warning, green', { age: 0 }, 'green', HOURS_DOWN, HOURS_SAME)
await hoursCase('hours are checked even when the menu file is unreadable', { replies: [{ status: 503 }], age: 3, week: week('11:30', '23:59') }, 'red', /mon: ADA 11:30–23:59/)
await hoursCase('hours: a partner that is not public is counted, never named', { week: week('11:30', '23:59'), slugRow: { is_active: false, opening_hours: week('11:30', '23:59') } }, 'red', /partner #1: opening hours differ from its website on 7 day\(s\)/, /crunchy|NEEDED|23:59/i)

const eq = (label, got, want) => { n++; if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log(`  ✗ ${label}: got ${JSON.stringify(got)}`) } else console.log(`  ✓ ${label}`) }
const refuses = (label, text) => { n++; let r = 'parsed'; try { parseSiteMenu(text) } catch (e) { r = e.message } if (r === 'parsed') { bad++; console.log(`  ✗ ${label}: parsed`) } else console.log(`  ✓ ${label}: ${r}`) }
eq('parser: the good file reads every dish (positive control)', parseSiteMenu(file(siteRows)).dishes.length, ids.length)
eq('compare: the good file has no differences (positive control)', compareSiteMenu(parseSiteMenu(file(siteRows)), BASE, adaRows), [])
globalThis.PWNED = false
refuses('parser: code inside the list is refused, not run', file(siteRows).replace('const menuRows=[', 'const menuRows=[(globalThis.PWNED=true),'))
eq('parser: that code did not run', globalThis.PWNED, false)
refuses('parser: the old list left in a comment', `/*\n${file(siteRows)}*/\nconst menuRows = Object.freeze([]);\n`)
// edits that change what the page shows while the list stays the same (security review 2026-12-21): each must be unreadable, never "same"
refuses('parser: a price map used by products', file(siteRows, `const newPrices={'a':900};\n${BETWEEN}`, PRODUCTS.replace('name,price,description,image:', 'name,price:newPrices[id]||price,description,image:')))
refuses('parser: a discount inside products', file(siteRows, BETWEEN, PRODUCTS.replace('name,price,description,image:', 'name,price:Math.round(price*0.9),description,image:')))
refuses('parser: a sale price as a 9th column', file([[...siteRows[0], 499], ...siteRows.slice(1)]))
refuses('parser: a sold-out filter on products', file(siteRows, `const soldOut=['a'];\n${BETWEEN}`, PRODUCTS.replace('}));', '})).filter(p=>!soldOut.includes(p.id));')))
refuses('parser: one price edited after products', file(siteRows) + 'products.find(p=>p.id==="a").price=999;\n')
refuses('parser: a dish pushed after products', file(siteRows) + 'products.push({id:"z",price:1});\n')
eq('menu.js price: shown as written; a discount, a second read or none is not', [PRICE_JS, 'money(product.price*0.9)', `${PRICE_JS};\nx=product.price`, 'money(sale)'].map(menuShowsPlainPrice), [true, false, false, false])
await siteCase('the menu page discounts the prices it shows -> warning, never "same"', { menuJs: MENU_JS.replace('money(product.price)', 'money(product.price*0.9)'), age: 3 }, 'green', /changes the prices it shows/, SAME)
{
  const t0 = Date.now(), got = menuUsesDataFile('import{products\n'.repeat(20000).slice(0, MAX_SITE_BYTES))
  eq('menu.js link: a hostile 300 KB file is read in under a second', [got, Date.now() - t0 < 1000], [false, true])
}
refuses('parser: the list edited after it is written', file(siteRows, `${BETWEEN}menuRows.push(["x","c","X",1,"d",1]);\n`))
refuses('parser: a second list feeds products, the first one is a leftover', file(siteRows, `${BETWEEN}const rows2=menuRows.filter(Boolean);\n`).replace('products=menuRows.map', 'products=rows2.map'))
refuses('parser: two products', file(siteRows) + 'export const products=menuRows.map(x=>x);\n')
refuses('parser: the real products behind a comment block', file(siteRows, `${BETWEEN}/*\n`) + '*/\nexport const products=other;\n')
refuses('parser: products inside template text', file(siteRows, `${BETWEEN}const t=\`\n`) + '`;\n')
refuses('parser: a list that products does not use', file(siteRows).replace('products=menuRows.map', 'products=other.map'))
refuses('parser: more dishes than a menu has', file(Array.from({ length: 301 }, (_, i) => [`n-${i}`, 'c', 'N', 5, 'd', 1])))
eq('menu.js link: the real line counts, a comment or another file does not', [MENU_JS, `// ${MENU_JS}`, "import {products} from './x.js'"].map(menuUsesDataFile), [true, false, false])
refuses('parser: menuRows missing', 'export const products=[];')
refuses('parser: menuRows twice', file(siteRows) + file(siteRows))
refuses('parser: a price as text', file(edit(siteRows, ids[0], 3, '620')))
refuses('parser: a price of 0', file(edit(siteRows, ids[0], 3, 0)))
refuses('parser: two dishes with one id', file([...siteRows, siteRows[0]]))
refuses('parser: a nearly empty list', file(siteRows.slice(0, 3)))
eq('compare: an id named like an object method is new, not matched', compareSiteMenu({ dishes: [...parseSiteMenu(file(siteRows)).dishes, { id: 'constructor', name: 'C', price: 1, description: 'd', pork: false }] }, BASE, adaRows).length, 1)

eq('hours parser: the good file (positive control)', parseSiteHours(hoursJs()), { open: '11:30', close: '00:30' })
eq('hours compare: same window every day (positive control)', compareSiteHours({ open: '11:30', close: '00:30' }, week()), [])
const refusesHours = (label, text) => { n++; let r = 'parsed'; try { parseSiteHours(text) } catch (e) { r = e.message } if (r === 'parsed') { bad++; console.log(`  ✗ ${label}: parsed`) } else console.log(`  ✓ ${label}: ${r}`) }
refusesHours('hours parser: no match', 'export const x = 1\n')
refusesHours('hours parser: the sentence twice', hoursJs() + hoursJs())
refusesHours('hours parser: a bad hour', hoursJs('her gün 25:00–00:30.'))
refusesHours('hours parser: per-day wording', hoursJs('pazartesi 11:30–00:30.'))
refusesHours('hours parser: a file over the size limit', hoursJs() + ' '.repeat(MAX_SITE_BYTES))
eq('hours link: the real import counts, a comment or another file does not', [HOURS_USER_JS, `// ${HOURS_USER_JS}`, "import {availabilityMessage} from './x.js'"].map(j => hoursFileIsUsed(j, 'order-availability.js')), [true, false, false])

// flags are ignored: both are false in flags.js and the mock is still asked
seen.length = 0
reply = { status: 200, rows: [], range: null }
const r = await run({})
n++
if (!seen.length || !/eatery_partners/.test(seen[0])) { bad++; console.log('  ✗ --daily must query even while both flags are false') } else console.log(`  ✓ queried the partners table although both flags are false (${seen.length} request)`)
n++
if (!/0 active partners/.test(r.o)) { bad++; console.log('  ✗ zero partners should print the explicit OK line') } else console.log('  ✓ zero active partners prints the explicit OK line')
srv.close()
console.log(bad ? `\n✗ ${bad} of ${n} failed` : `\n✓ eatery --daily: ${n} checks passed`)
process.exit(bad ? 1 : 0)
