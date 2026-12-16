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
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseSiteMenu, compareSiteMenu, SITE_MENUS, MAX_SITE_BYTES } from './lib/eatery-site-menu.mjs'

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), 'check-eatery-partners.mjs')
const day = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)

let reply = { status: 200, rows: [], range: null }
const seen = []
// the partner's website: unreadable unless a case sets it, so every age case below tests the 30-day limit on its own
const SITE_DOWN = { replies: [{ status: 404 }], items: [] }
let site = SITE_DOWN
const srv = createServer((req, res) => {
  seen.push(req.url)
  if (req.url === '/site-menu') {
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
  const p = spawn(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', SCRIPT, '--daily', ...extra], { env: { ...process.env, EXPO_PUBLIC_SUPABASE_URL: url, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'anon-test', EATERY_SITE_MENU_URL: `${url}/site-menu`, EATERY_SITE_RETRY_MS: '1', ...env } })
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
const file = rows => `const imagePaths=[\n  "x"\n];\nexport const menuUpdatedAt='2026-11-25';\nconst menuRows=${JSON.stringify(rows, null, 2)};\nexport const products=menuRows.map(x=>x);\n`
const edit = (rows, id, col, v) => rows.map(r => { if (r[0] !== id) return r; const c = [...r]; c[col] = v; return c })
const siteCase = async (label, { body = file(siteRows), replies, items = adaRows, age = 40, ...rest }, want, out, not) => {
  reply = { status: 200, range: null, rows: [{ id: 'p1', slug: 'crunchy-express', name: 'Crunchy Express', is_active: true, menu_verified_on: age === null ? null : day(age) }] }
  site = { replies: replies ?? [{ status: 200, body }], items, ...rest }
  const r = await run({})
  site = SITE_DOWN
  n++
  const text = r.o + r.e
  const ok = (want === 'green' ? r.code === 0 : r.code === 1) && out.test(text) && !(not && not.test(text))
  if (!ok) { bad++; console.log(`  ✗ ${label}: wanted ${want} with ${out}, exit ${r.code}\n${text}`) } else console.log(`  ✓ ${label.padEnd(58)} exit ${r.code}`)
}
const SAME = /ADA matches the website today/
const DOWN = /::warning title=Eatery menu::crunchy-express: website menu not readable/
await siteCase('website = ADA, verified 40 days ago -> green (no age limit)', {}, 'green', SAME)
await siteCase('website = ADA but NO verified date -> RED', { age: null }, 'red', /missing or invalid/)
await siteCase('website = ADA but a future verified date -> RED', { age: -1 }, 'red', /in the future/)
await siteCase('a hidden ADA dish that is not on the website -> green', { items: [...adaRows, { name: 'Old Burger', price: 1, is_available: false }] }, 'green', SAME)
await siteCase('website price changed, verified today -> RED', { body: file(edit(siteRows, ids[0], 3, 999)), age: 0 }, 'red', /price of "[^"]+": site 999, ADA 100/)
await siteCase('website wording changed -> RED', { body: file(edit(siteRows, ids[1], 4, 'Yeni metin')), age: 0 }, 'red', /site's text for .* to "Yeni metin"/)
await siteCase('website dish renamed -> RED', { body: file(edit(siteRows, ids[1], 2, 'Yeni Ad')), age: 0 }, 'red', /renamed .* to "Yeni Ad"/)
await siteCase('website pork mark changed -> RED', { body: file(edit(siteRows, ids[0], 7, true)), age: 0 }, 'red', /pork mark on .* is now true/)
await siteCase('new dish on the website -> RED', { body: file([...siteRows, ['new-one', 'c', 'Yeni Burger', 500, 'x', 1]]), age: 0 }, 'red', /new on the site: "Yeni Burger", 500 TL/)
await siteCase('dish gone from the website, still in ADA -> RED', { body: file(siteRows.slice(1)), age: 0 }, 'red', /shown in ADA but not on the site/)
await siteCase('dish on the website, hidden in ADA -> RED', { items: adaRows.map((r, i) => i ? r : { ...r, is_available: false }), age: 0 }, 'red', /on the site but not shown in ADA/)
await siteCase('website down, verified 3 days ago -> green + warning', { replies: [{ status: 503 }], age: 3 }, 'green', DOWN)
await siteCase('website down, verified 31 days ago -> RED + warning', { replies: [{ status: 503 }], age: 31 }, 'red', DOWN)
await siteCase('website fails twice, then answers -> green', { replies: [{ status: 503 }, { status: 503 }, { status: 200, body: file(siteRows) }] }, 'green', SAME, DOWN)
await siteCase('website redirects -> not followed, warning', { replies: [{ status: 302, headers: { location: '/rest/v1/x' } }], age: 3 }, 'green', DOWN)
await siteCase('an HTML page instead of the file -> warning, never "same"', { body: '<!doctype html><p>hi', age: 3 }, 'green', DOWN, SAME)
await siteCase('a file over the size limit -> warning', { body: file(siteRows) + ' '.repeat(MAX_SITE_BYTES), age: 3 }, 'green', /too large/)
await siteCase('menu items read fails -> RED', { itemsStatus: 500, age: 0 }, 'red', /menu items not read/)
await siteCase('menu items truncated -> RED', { itemsTotal: 99, age: 0 }, 'red', /menu items not read: count 99/)
await siteCase('website text cannot write a workflow command', { body: file([...siteRows, ['bad', 'c', 'x\n::error::hi', 5, 'y', 1]]), age: 0 }, 'red', /new on the site/, /^::error|::error::hi/m)

const eq = (label, got, want) => { n++; if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log(`  ✗ ${label}: got ${JSON.stringify(got)}`) } else console.log(`  ✓ ${label}`) }
const refuses = (label, text) => { n++; let r = 'parsed'; try { parseSiteMenu(text) } catch (e) { r = e.message } if (r === 'parsed') { bad++; console.log(`  ✗ ${label}: parsed`) } else console.log(`  ✓ ${label}: ${r}`) }
eq('parser: the good file reads every dish (positive control)', parseSiteMenu(file(siteRows)).dishes.length, ids.length)
eq('compare: the good file has no differences (positive control)', compareSiteMenu(parseSiteMenu(file(siteRows)), BASE, adaRows), [])
globalThis.PWNED = false
refuses('parser: code inside the list is refused, not run', file(siteRows).replace('const menuRows=[', 'const menuRows=[(globalThis.PWNED=true),'))
eq('parser: that code did not run', globalThis.PWNED, false)
refuses('parser: menuRows missing', 'export const products=[];')
refuses('parser: menuRows twice', file(siteRows) + file(siteRows))
refuses('parser: a price as text', file(edit(siteRows, ids[0], 3, '620')))
refuses('parser: a price of 0', file(edit(siteRows, ids[0], 3, 0)))
refuses('parser: two dishes with one id', file([...siteRows, siteRows[0]]))
refuses('parser: a nearly empty list', file(siteRows.slice(0, 3)))
eq('compare: an id named like an object method is new, not matched', compareSiteMenu({ dishes: [...parseSiteMenu(file(siteRows)).dishes, { id: 'constructor', name: 'C', price: 1, description: 'd', pork: false }] }, BASE, adaRows).length, 1)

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
