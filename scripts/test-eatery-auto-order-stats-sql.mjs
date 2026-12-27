// 20261333_eatery_auto_order_stats.sql (+ the held undo 20261334) against the PGlite harness (PostgreSQL 18; prod is older).
// Fixture = the 20261321 test's own (read from test-eatery-auto-orders-sql.mjs, not copied), its migration chain, then the REAL 20261321.
// Covers: admin / customer / guest-admin / anon on the two RPCs, no privilege on the tables and owner-only functions (each denial beside a
// positive control), every send state landing in one bucket, the late button tap, counts outliving the order delete, the Famagusta day, the
// estimate, the e-mail mask and what the people list returns, the held undo, the verify_schema.sql tokens, and RED-FIRST mutants.
// Fake numbers and .example addresses only. NOT evidence about pg_cron or PostgREST (stubs). By hand:  node scripts/test-eatery-auto-order-stats-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { freshDb, applyFile } from './migration-harness.mjs'

const M = (n) => fileURLToPath(new URL(`../supabase/migrations/${n}`, import.meta.url))
const F33 = M('20261333_eatery_auto_order_stats.sql'), F34 = M('20261334_undo_eatery_auto_order_stats.sql')
const SRC = readFileSync(F33, 'utf8')

const SIBURL = new URL('./test-eatery-auto-orders-sql.mjs', import.meta.url)
const SIB = readFileSync(fileURLToPath(SIBURL), 'utf8')
const s0 = SIB.indexOf('const M = (n) =>'), s1 = SIB.indexOf('// ───────────────────────────────────────────────────────────── helpers')
if (s0 < 0 || s1 < s0) throw new Error('fixture anchors missing in test-eatery-auto-orders-sql.mjs')
const fixture = new Function('fileURLToPath', 'readFileSync', 'SIBURL',
  SIB.slice(s0, s1).replaceAll('import.meta.url', 'SIBURL') + '; return { HX, files: [F1125, F1132, F1134, F1144, FA, FB, F98, F47, F49, F21] }')(fileURLToPath, readFileSync, SIBURL)

const dir = mkdtempSync(join(tmpdir(), 'eas-'))
let bad = 0
const report = (rows, quiet = false) => {
  let n = 0
  for (const [name, got, want] of rows) {
    const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) n++
    if (!quiet || !ok) console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
  }
  return n
}
const check = (rows) => { bad += report(rows) }

const q = async (d, sql) => (await d.query(sql)).rows
const one = async (d, sql) => (await q(d, sql))[0]
const UID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const REQ = (n) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const PID = { a: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', e: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' }
const WA = '+905480000000', WA_DIGITS = '905480000000', CUST = '+447700900123'
const EMAIL = 'zzsecretlocal@zzsecretdomain.example', NAME = 'Harness Person'
const J = (x) => `'${JSON.stringify(x).replace(/'/g, "''")}'::jsonb`
const as = async (d, who, sql) => {
  const [kind, n] = who.split(':')
  const role = kind === 'anon' ? 'anon' : kind === 'pg' ? null : kind === 'service' ? 'service_role' : 'authenticated'
  const claims = n ? JSON.stringify({ sub: UID(n), role: 'authenticated', ...(kind === 'guest' ? { is_anonymous: true } : {}) }) : ''
  await d.exec('RESET ROLE;')
  await d.query(`SELECT set_config('request.jwt.claims', $1, false), set_config('request.headers', '', false)`, [claims])
  if (role) await d.exec(`SET ROLE ${role};`)
  try { return { ok: true, rows: (await d.query(sql)).rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0], code: e.code } }
  finally { await d.exec('RESET ROLE;'); await d.query(`SELECT set_config('request.jwt.claims', '', false)`) }
}
const apply = async (d, path) => {
  try { await d.exec(readFileSync(path, 'utf8').replace(/^NOTIFY pgrst.*$/m, '')); return { ok: true, msg: null } }
  catch (e) { await d.exec('ROLLBACK;').catch(() => {}); return { ok: false, msg: String(e.message || e).split('\n')[0] } }
}
const clone = async (blob) => PGlite.create({ loadDataDir: blob })

// ── the database just before this file, and its seed ──
const buildPre = async () => {
  const d = await freshDb(fixture.HX + `\nALTER TABLE auth.users ADD COLUMN email text;\nALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS display_name text;\n`)
  for (const f of fixture.files) { const r = await applyFile(d, f); if (!r.ok) throw new Error(f + ' did not apply: ' + r.msg) }
  return d
}
const seed = async (d) => {
  await d.query(`INSERT INTO vault.secrets (name, secret) VALUES ('ada_owner_user_id', $1)`, [UID(9)])
  const ids = Array.from({ length: 40 }, (_, i) => `('${UID(i + 1)}')`).join(',')
  await d.exec(`INSERT INTO auth.users (id) VALUES ${ids};
    INSERT INTO public.profiles (id, role) SELECT id, 'customer' FROM auth.users;
    UPDATE public.profiles SET role = 'admin' WHERE id = '${UID(9)}';
    UPDATE auth.users SET email = '${EMAIL}' WHERE id = '${UID(1)}';
    UPDATE public.profiles SET display_name = '${NAME}' WHERE id = '${UID(1)}';`)
  const D24 = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(k => [k, { open: '00:00', close: '00:00' }]))
  for (const [id, slug] of [[PID.a, 'zz-a'], [PID.e, 'zz-e']]) {
    await d.exec(`INSERT INTO public.eatery_partners (id, slug, name, category, lat, lng, geocode_source, logo_path, menu_verified_on, is_active, order_method, opening_hours)
      VALUES ('${id}', '${slug}', 'Harness ${slug}', 'cafe', 35.1, 33.3, 'partner', '${slug}/logo.png', current_date, true, 'whatsapp', ${J(D24)});
      INSERT INTO public.eatery_menu_items (partner_id, section, name, price, currency) VALUES ('${id}', 'zz', 'zz dish', 10, 'TRY');`)
    const r = await as(d, 'user:9', `SELECT public.admin_set_eatery_auto_order('${id}', true, '${WA}')`)
    if (!r.ok) throw new Error('seed admin_set failed: ' + r.msg)
  }
  await d.exec(`UPDATE public.data_jobs SET paused = false, paused_note = NULL WHERE key = 'eatery-order-send'`)
}

// An automatic order through the REAL RPC, then moved to the wanted age. `local` = [days ago, 'HH:MM' Famagusta]; default: now.
let reqN = 0
const order = async (d, user, { partner = PID.a, ago = null, test = false } = {}) => {
  const it = await one(d, `SELECT id, price::text AS price FROM public.eatery_menu_items WHERE partner_id = '${partner}'`)
  const r = await as(d, `user:${user}`, `SELECT public.place_eatery_order('${partner}', ${J([{ item_id: it.id, qty: 1 }])}, 'pickup', '${REQ(++reqN)}',
    ${J({ total: Number(it.price), lines: [{ item_id: it.id, qty: 1, unit_price: Number(it.price) }], currency: 'TRY' })}, ${J({ phone: CUST, note: 'x' })}) AS r`)
  if (!r.ok || !r.rows[0].r.auto) throw new Error(`order(${user}) did not go automatic: ${JSON.stringify(r)}`)
  const code = r.rows[0].r.code
  const o = await one(d, `SELECT o.id, s.id AS send_id FROM public.eatery_orders o JOIN public.eatery_order_sends s ON s.order_id = o.id WHERE o.code = '${code}'`)
  if (ago) await d.exec(`UPDATE public.eatery_orders SET created_at = ${ago} WHERE id = '${o.id}'`)
  if (test) await d.exec(`UPDATE public.eatery_orders SET is_test = true WHERE id = '${o.id}'`)
  return { code, id: o.id, send: Number(o.send_id) }
}
const result = async (d, send, state) => { const r = await as(d, 'service', `SELECT public.eatery_order_send_result(${send}, '${state}', NULL, false, NULL, NULL) AS r`); if (!r.ok) throw new Error(r.msg) }
const confirm = async (d, send) => { const r = await as(d, 'service', `SELECT public.eatery_order_confirm(${send}, NULL, '${WA_DIGITS}') AS r`); if (!r.ok) throw new Error(r.msg) }
const setState = async (d, send, state) => d.exec(`UPDATE public.eatery_order_sends SET state = '${state}' WHERE id = ${send}`)
const refresh = async (d) => { try { await d.query('SELECT public.eatery_auto_order_daily_refresh()'); return 'ok' } catch (e) { return String(e.message).split('\n')[0] } }
const summary = async (d, month = null, who = 'user:9') => {
  const r = await as(d, who, `SELECT public.admin_eatery_auto_order_summary(${month ? `'${month}'` : ''}) AS r`)
  return r.ok ? r.rows[0].r : r
}
const people = async (d, who = 'user:9') => { const r = await as(d, who, 'SELECT public.admin_eatery_auto_order_people() AS r'); return r.ok ? r.rows[0].r : r }
// Every day row of every month the summary lists (the harness's "yesterday" may be in the previous month).
const allDays = async (d) => {
  const out = []
  for (const m of (await summary(d)).months) out.push(...(await summary(d, m)).days)
  return out
}
const sum = (rows, k) => rows.reduce((n, r) => n + r[k], 0)
const counts = (rows) => Object.fromEntries(['total', 'delivered', 'confirmed', 'fell_back', 'in_progress', 'test_total', 'test_delivered'].map(k => [k, sum(rows, k)]))
const stored = async (d) => one(d, `SELECT COALESCE(sum(total),0)::int t, COALESCE(sum(delivered),0)::int d, COALESCE(sum(confirmed),0)::int c, COALESCE(sum(fell_back),0)::int f FROM public.eatery_auto_order_daily`)
const bucketOf = (c) => ({ total: c.total, delivered: c.delivered, confirmed: c.confirmed, fell_back: c.fell_back, in_progress: c.in_progress })
const B = (total, delivered, confirmed, fell_back, in_progress) => ({ total, delivered, confirmed, fell_back, in_progress })

// ───────────────────────────────────────────────────────────── probes (each on its own clone) ──
const probes = {
  async gate(d) {
    await order(d, 2)
    const out = []
    for (const [fn, sql] of [['summary', 'SELECT public.admin_eatery_auto_order_summary()'], ['people', 'SELECT public.admin_eatery_auto_order_people()']]) {
      const admin = await as(d, 'user:9', sql), cust = await as(d, 'user:2', sql), guest = await as(d, 'guest:9', sql), anon = await as(d, 'anon', sql), svc = await as(d, 'service', sql)
      out.push([`${fn}: a real admin gets it (positive control)`, admin.ok, true],
        [`${fn}: a customer is refused NOT_ADMIN`, [cust.ok, cust.msg, cust.code], [false, 'NOT_ADMIN', '42501']],
        [`${fn}: an admin account on a GUEST session is refused NOT_ADMIN`, [guest.ok, guest.msg, guest.code], [false, 'NOT_ADMIN', '42501']],
        [`${fn}: anon has no EXECUTE (permission denied, not the gate)`, [anon.ok, /permission denied/.test(anon.msg || '')], [false, true]],
        [`${fn}: service_role has no EXECUTE`, [svc.ok, /permission denied/.test(svc.msg || '')], [false, true]])
    }
    return out
  },
  async locked(d) {
    const out = []
    for (const t of ['eatery_auto_order_daily', 'wa_rate_card']) {
      for (const who of ['anon', 'user:2', 'user:9', 'guest:3', 'service']) {
        const r = await as(d, who, `SELECT * FROM public.${t}`), w = await as(d, who, `DELETE FROM public.${t}`)
        out.push([`${t}: ${who} can neither read nor delete`, [r.ok, r.code, w.ok, w.code], [false, '42501', false, '42501']])
      }
      out.push([`${t}: the owner reads it (positive control)`, (await as(d, 'pg', `SELECT * FROM public.${t}`)).ok, true])
    }
    out.push(['control: an authenticated session does read a public table in this fixture', (await as(d, 'user:2', 'SELECT id FROM public.eatery_partners')).ok, true])
    for (const sql of [`SELECT public.eatery_mask_email('a@b.co')`, `SELECT * FROM public.eatery_auto_order_daily_live(current_date)`,
      `SELECT * FROM public.eatery_auto_order_daily_merged(current_date)`, `SELECT public.eatery_auto_order_daily_refresh()`]) {
      const res = []
      for (const who of ['anon', 'user:2', 'user:9', 'service']) { const r = await as(d, who, sql); res.push(r.ok ? 'ran' : r.code) }
      out.push([`owner only, anon / customer / admin / service_role denied: ${sql.slice(14, 60)}`, res, ['42501', '42501', '42501', '42501']],
        ['  and the owner runs it (positive control)', (await as(d, 'pg', sql)).ok, true])
    }
    return out
  },
  async buckets(d) {
    const u = []
    for (let i = 2; i <= 11; i++) u.push(await order(d, i))
    const [sending, unknown, accepted, sent, delivered, read, failed, fallback, expired, tapped] = u
    await result(d, unknown.send, 'unknown'); await result(d, accepted.send, 'accepted'); await result(d, sent.send, 'sent')
    await result(d, delivered.send, 'delivered'); await result(d, read.send, 'read'); await result(d, failed.send, 'failed')
    await setState(d, fallback.send, 'fallback'); await setState(d, expired.send, 'expired')
    await result(d, tapped.send, 'sent'); await confirm(d, tapped.send)
    const states = (await q(d, 'SELECT state FROM public.eatery_order_sends ORDER BY id')).map(r => r.state)
    const s = counts(await allDays(d))
    const p = await people(d)
    const outcome = (o) => p.rows.find(x => x.code === o.code)?.outcome
    return [['the fixture really holds every state', states, ['sending', 'unknown', 'accepted', 'sent', 'delivered', 'read', 'failed', 'fallback', 'expired', 'delivered']],
      ['ten orders: 3 delivered (delivered, read, tapped), 1 confirmed, 3 fell back, 4 in progress', bucketOf(s), B(10, 3, 1, 3, 4)],
      ['every order is in exactly one of delivered / fell back / in progress', s.delivered + s.fell_back + s.in_progress, s.total],
      ['the people list says the same per order', u.map(outcome), ['in_progress', 'in_progress', 'in_progress', 'in_progress', 'delivered', 'delivered', 'fell_back', 'fell_back', 'fell_back', 'confirmed']]]
  },
  async lateTap(d) {
    const x = await order(d, 2), y = await order(d, 3)
    await order(d, 4) // stays in progress: without it the total - delivered cap would hide a wrong fell_back
    await setState(d, x.send, 'fallback'); await setState(d, y.send, 'expired')
    const r1 = await refresh(d), before = await stored(d)
    await confirm(d, x.send)
    const row = await one(d, `SELECT state, delivered_at IS NULL AS no_delivered, confirmed_at IS NOT NULL AS tapped FROM public.eatery_order_sends WHERE id = ${x.send}`)
    const r2 = await refresh(d), after = await stored(d), s = counts(await allDays(d))
    await result(d, y.send, 'delivered')
    const late = counts(await allDays(d))
    return [['first refresh: two fell back', [r1, before], ['ok', { t: 3, d: 0, c: 0, f: 2 }]],
      ['the real confirm on a fallback send stamps confirmed_at and NOT delivered_at', row, { state: 'fallback', no_delivered: true, tapped: true }],
      ['refresh still succeeds and MOVES the order: fell back goes down, delivered and confirmed up', [r2, after], ['ok', { t: 3, d: 1, c: 1, f: 1 }]],
      ['the summary agrees', bucketOf(s), B(3, 1, 1, 1, 1)],
      ['a delivery result after the fallback (no tap) stays fell back', bucketOf(late), B(3, 1, 1, 1, 1)]]
  },
  async outlive(d) {
    const real = await order(d, 2, { ago: `now() - interval '30 days 1 hour'` })
    const testo = await order(d, 3, { ago: `now() - interval '25 hours'`, test: true })
    await result(d, real.send, 'delivered'); await confirm(d, real.send); await result(d, testo.send, 'delivered')
    const r1 = await refresh(d), before = await stored(d), sb = counts(await allDays(d))
    const cmd = (await one(d, `SELECT command FROM cron.job WHERE jobname = 'eatery-orders-retention'`)).command
    await d.exec(cmd)
    const left = (await one(d, 'SELECT (SELECT count(*)::int FROM public.eatery_orders) o, (SELECT count(*)::int FROM public.eatery_order_sends) s'))
    const r2 = await refresh(d), after = await stored(d), sa = counts(await allDays(d)), months = (await summary(d)).months.length
    return [['stored before the delete: one real (confirmed) and one test (delivered)', [r1, before], ['ok', { t: 2, d: 2, c: 1, f: 0 }]],
      ['the REAL retention command removes both orders and their sends', left, { o: 0, s: 0 }],
      ['a refresh after the delete changes nothing', [r2, after], ['ok', before]],
      ['and the summary still reports them (real and test apart)', [sa, sa.total, sa.test_total], [sb, 1, 1]],
      ['the months list survives too', months > 0, true]]
  },
  async partial(d) {
    const x = await order(d, 2), y = await order(d, 3)
    await result(d, x.send, 'delivered'); await result(d, y.send, 'delivered'); await refresh(d)
    await d.exec(`DELETE FROM public.eatery_orders WHERE id = '${x.id}'`)
    const s = counts(await allDays(d)), r = await refresh(d)
    return [['one of two orders deleted: the summary keeps both', bucketOf(s), B(2, 2, 0, 0, 0)], ['and the refresh keeps both', [r, await stored(d)], ['ok', { t: 2, d: 2, c: 0, f: 0 }]]]
  },
  async partialFallback(d) {
    const x = await order(d, 2), y = await order(d, 3)
    await setState(d, x.send, 'fallback'); await setState(d, y.send, 'fallback'); await refresh(d)
    await d.exec(`DELETE FROM public.eatery_orders WHERE id = '${x.id}'`); await confirm(d, y.send)
    const r = await refresh(d), s = counts(await allDays(d))
    return [['one order gone and a late tap on the other: the refresh does not hit the CHECK, fell back is capped', [r, await stored(d)], ['ok', { t: 2, d: 1, c: 1, f: 1 }]],
      ['the summary agrees', bucketOf(s), B(2, 1, 1, 1, 0)]]
  },
  async grows(d) {
    const x = await order(d, 2); await result(d, x.send, 'sent'); await refresh(d)
    const before = await stored(d), live = counts(await allDays(d))
    await result(d, x.send, 'delivered')
    const shown = counts(await allDays(d))
    await refresh(d)
    return [['sent: not delivered yet, in progress live, never stored', [before, live.in_progress], [{ t: 1, d: 0, c: 0, f: 0 }, 1]],
      ['delivered later: the summary shows it before any refresh', bucketOf(shown), B(1, 1, 0, 0, 0)],
      ['and the next refresh grows the stored count', await stored(d), { t: 1, d: 1, c: 0, f: 0 }]]
  },
  async dayBoundary(d) {
    await order(d, 2, { ago: `((current_date - 3) + time '23:30') AT TIME ZONE 'UTC'` })
    await refresh(d)
    const want = (await one(d, `SELECT (current_date - 2)::text AS d`)).d
    const month = `${want.slice(0, 7)}-01`
    const s = await summary(d, want)
    return [['an order at 23:30 UTC is stored on the NEXT Famagusta day', (await q(d, 'SELECT day::text FROM public.eatery_auto_order_daily')).map(r => r.day), [want]],
      ['any day of a month selects that month, and the day row carries the local date', [s.month, s.days.map(x => x.day)], [month, [want]]]]
  },
  async money(d) {
    const a = await order(d, 2), b = await order(d, 3, { test: true }), c = await order(d, 4)
    await result(d, a.send, 'delivered'); await result(d, b.send, 'delivered'); await setState(d, c.send, 'fallback')
    const s = await summary(d), row = s.days[0]
    await d.exec(`INSERT INTO public.eatery_auto_order_daily (day, partner_id, partner_name, is_test, total, delivered, confirmed, fell_back) VALUES ('2026-09-15', '${PID.e}', 'Old', false, 1, 1, 0, 0)`)
    const old = await summary(d, '2026-09-01')
    await d.exec(`INSERT INTO public.wa_rate_card VALUES (current_date, '+90', 'utility', 0.002, 'x', current_date)`)
    const repriced = await summary(d)
    await d.exec('DELETE FROM public.wa_rate_card')
    const none = await summary(d)
    return [['one delivered real + one delivered test = 2 x 0.0009; a fallback costs nothing', [row.total, row.delivered, row.test_total, row.test_delivered, row.est_usd], [2, 1, 1, 1, 0.0018]],
      ['the rate block is the seeded row', [s.rate.usd_per_message, s.rate.country_code, s.rate.category, s.rate.effective_from, s.rate.checked_on], [0.0009, '+90', 'utility', '2026-10-01', '2026-12-27']],
      ['a month before the first rate: rate null and est_usd null', [old.rate, old.days.map(x => x.est_usd), old.days.length], [null, [null], 1]],
      ['a newer row wins from its date', repriced.days[0].est_usd, 0.004],
      ['no rate at all: null, counts still there', [none.rate, none.days[0].est_usd, none.days[0].delivered], [null, null, 1]]]
  },
  async shape(d) {
    const x = await order(d, 1); await order(d, 2, { partner: PID.e })
    const s = await summary(d), p = await people(d)
    const keys = (o) => Object.keys(o).sort()
    const today = (await one(d, `SELECT (now() AT TIME ZONE 'Asia/Famagusta')::date::text d`)).d
    return [['summary keys', keys(s), ['days', 'month', 'months', 'rate', 'today']],
      ['month and today are Famagusta dates; NULL = current month', [s.today, s.month, s.months], [today, `${today.slice(0, 7)}-01`, [`${today.slice(0, 7)}-01`]]],
      ['day row keys', keys(s.days[0]), ['confirmed', 'day', 'delivered', 'est_usd', 'fell_back', 'in_progress', 'partner_id', 'partner_name', 'test_delivered', 'test_total', 'total']],
      ['same day: ordered by partner name', s.days.map(r => r.partner_name), ['Harness zz-a', 'Harness zz-e']],
      ['people keys; under the cap total = rows', [keys(p), p.total, p.rows.length], [['rows', 'total'], 2, 2]],
      ['person keys', keys(p.rows[0]), ['code', 'created_at', 'display_name', 'email_masked', 'is_test', 'outcome', 'partner_name']],
      ['newest first', [p.rows.length, p.rows[1].code], [2, x.code]],
      ['an empty month is empty arrays, not null', (await summary(d, '2025-01-01')).days, []]]
  },
  async private(d) {
    await order(d, 1); await order(d, 2)
    const p = await people(d), s = await summary(d), text = JSON.stringify([p, s]).toLowerCase()
    const mine = p.rows.find(x => x.display_name === NAME)
    const leaks = [EMAIL, 'zzsecretlocal', 'zsecretlocal', 'zzsecretdomain', 'secretdomain', UID(1), UID(2), CUST, CUST.slice(1), WA_DIGITS].filter(t => text.includes(t.toLowerCase()))
    const noEmail = p.rows.find(x => x.display_name !== NAME)
    await d.exec(`DELETE FROM public.profiles WHERE id = '${UID(1)}'; DELETE FROM auth.users WHERE id = '${UID(1)}'`)
    const gone = await people(d)
    return [['the list shows the masked address and the display name', [mine?.email_masked, mine?.display_name], ['z***@z***.example', NAME]],
      ['no full e-mail, local part, domain, user id or phone anywhere in either answer', leaks, []],
      ['control: the same search does find what IS returned', [text.includes('z***@z***.example'), text.includes(NAME.toLowerCase())], [true, true]],
      ['a user with no e-mail: null', noEmail?.email_masked, null],
      ['account deleted: the order stays listed with no name and no e-mail', gone.rows.filter(x => x.display_name === null && x.email_masked === null).length, 2]]
  },
  async window(d) {
    const x = await order(d, 2), y = await order(d, 3, { ago: `now() - interval '30 days 1 hour'` })
    const p = await people(d)
    await d.exec(`INSERT INTO public.eatery_orders SELECT (jsonb_populate_record(o, jsonb_build_object('id', gen_random_uuid(), 'code', 'ZZZZ' || translate(lpad(g::text, 4, '0'), '0123456789', 'ABCDEFGHJK'), 'request_id', NULL, 'auto_result', NULL))).* FROM public.eatery_orders o, generate_series(1, 200) g WHERE o.id = '${x.id}';
      INSERT INTO public.eatery_order_sends (order_id, state) SELECT id, 'sending' FROM public.eatery_orders WHERE code LIKE 'ZZZZ%';
      INSERT INTO public.eatery_orders SELECT (jsonb_populate_record(o, jsonb_build_object('id', gen_random_uuid(), 'code', 'PPPPPPPP', 'request_id', NULL, 'auto_result', NULL))).* FROM public.eatery_orders o WHERE o.id = '${x.id}'`)
    const many = await people(d)
    return [['older than 30 days is neither listed nor counted', [p.rows.map(r => r.code).includes(y.code), p.rows.length, p.total], [false, 1, 1]],
      ['201 in the window: rows cut at 200, total says 201', [many.total, many.rows.length], [201, 200]],
      ['an order with no send row (the WhatsApp button) is not an automatic order', [many.rows.some(r => r.code === 'PPPPPPPP'), counts(await allDays(d)).total], [false, 202]]]
  },
  async noPeople(d) {
    const p = await people(d)
    return [['nothing to list: total 0 and an empty array, not null', [p.total, p.rows], [0, []]]]
  },
  async mask(d) {
    const cases = [['sample@example.com', 's***@e***.com'], ['x.y@example.co.uk', 'x***@e***.uk'], ['Sample@Example.COM', 'S***@E***.COM'],
      ['çağrı@örnek.example', 'ç***@ö***.example'], ['user+tag@example.com', 'u***@e***.com'], ['k7xq2m9p@privaterelay.appleid.com', 'k***@p***.com'],
      ['a@b.co', 'a***@b***.co'], ['abcdefghijklmnop@bcdefghijklmnop.co', 'a***@b***.co'], [null, null], ['', null],
      ['nodomain', '***'], ['@example.com', '***'], ['a@localhost', '***'], ['a@', '***'], ['a@.com', '***'], ['a@b.com.', '***'], ['a@b@c.com', '***']]
    const out = []
    for (const [input, want] of cases) out.push([`mask(${JSON.stringify(input)})`, (await d.query('SELECT public.eatery_mask_email($1) m', [input])).rows[0].m, want])
    const fns = await q(d, `SELECT proname, prosrc FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc ~* 'auth\\.users'
      AND (proname LIKE 'eatery\\_auto\\_order\\_daily%' OR proname LIKE 'admin\\_eatery\\_auto\\_order%' OR proname = 'eatery_mask_email')`)
    const uses = fns.map(f => [f.proname, (f.prosrc.match(/\bu\.email\b/g) || []).length, (f.prosrc.match(/eatery_mask_email\(u\.email\)/g) || []).length])
    out.push(['the one function of this file that reads auth.users takes the address only inside the mask', uses, [['admin_eatery_auto_order_people', 1, 1]]])
    out.push(['no view or table column of this file carries an address', (await one(d, `SELECT count(*)::int n FROM information_schema.columns WHERE table_name IN ('eatery_auto_order_daily','wa_rate_card') AND column_name ~ 'mail'`)).n, 0])
    return out
  },
}

// ───────────────────────────────────────────────────────────── run ──
console.log('— apply')
const pre = await buildPre()
const preBlob = await pre.dumpDataDir('none')
const applied = await clone(preBlob)
const r33 = await apply(applied, F33)
check([['20261333 applies on the database 20261321 leaves (its own assertions green)', [r33.ok, r33.msg], [true, null]]])
if (!r33.ok) process.exit(1)
await seed(applied)
const blob = await applied.dumpDataDir('none')
{
  const jobs = await q(applied, `SELECT jobname, schedule FROM cron.job WHERE jobname = 'eatery-auto-order-stats'`)
  const clash = (await one(applied, `SELECT count(*)::int n FROM cron.job WHERE schedule = '36 * * * *'`)).n
  check([['one cron job at minute 36, the only job on that schedule', [jobs.length, jobs[0]?.schedule, clash], [1, '36 * * * *', 1]],
    ['a second apply REFUSES', (await apply(await clone(blob), F33)).msg?.includes('already exists'), true]])
  const bare = await freshDb(fixture.HX)
  check([['without 20261321 it REFUSES', (await apply(bare, F33)).msg?.includes('20261321'), true]])
  const hist = await buildPre(); await seed(hist)
  const h = await order(hist, 2); await result(hist, h.send, 'delivered')
  await apply(hist, F33)
  check([['history starts at apply time: an order already there is stored by the file itself', await stored(hist), { t: 1, d: 1, c: 0, f: 0 }]])
}
for (const [name, probe] of Object.entries(probes)) {
  console.log(`— ${name}`)
  check(await probe(await clone(blob)))
}

console.log('— held undo 20261334')
{
  const d = await clone(blob)
  const shape = async (x) => (await one(x, `SELECT (SELECT count(*)::int FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r') t,
    (SELECT count(*)::int FROM pg_proc WHERE pronamespace = 'public'::regnamespace) f, (SELECT count(*)::int FROM cron.job) c, (SELECT count(*)::int FROM public.data_jobs) j,
    (SELECT count(*)::int FROM public.schema_migrations_applied) l`))
  const without = await clone(preBlob); await seed(without)
  await order(d, 2); await refresh(d)
  const un = await apply(d, F34)
  check([['the undo applies', [un.ok, un.msg], [true, null]],
    ['tables, functions, cron jobs and data_jobs rows are back to the pre-20261333 numbers; the ledger holds one more row, the undo itself', await shape(d), await shape(without).then(x => ({ ...x, l: x.l + 1 }))],
    ['20261321 is intact: an automatic order still goes through', (await order(d, 3).then(() => true, e => e.message)), true],
    ['the undo REFUSES when 20261333 is not recorded', (await apply(d, F34)).msg?.includes('nothing to undo'), true],
    ['and 20261333 applies again', (await apply(d, F33)).ok, true]])
}

console.log('— verify_schema.sql: the 1333 tokens, the Q2 row, the registrations')
const vs = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
const a1 = vs.indexOf('  -- 1333-BEGIN'), b1 = vs.indexOf('  -- 1333-END')
if (!(a1 > 0 && b1 > a1)) throw new Error('verify_schema markers missing')
const tokens = async (d) => (await d.query(`SELECT * FROM (SELECT ''::text AS m, ''::text AS o, true AS ok WHERE false ${vs.slice(a1, b1)}) t`)).rows
const qa = vs.indexOf("SELECT '20261333_eatery_auto_order_stats', 'eatery-auto-order-stats:"), qb = vs.indexOf("UNION ALL\nSELECT '20261321_eatery_auto_orders', 'eatery-order-send:", qa)
if (!(qa > 0 && qb > qa)) throw new Error('verify_schema Q2 row missing')
const q2 = async (d) => (await d.query(`SELECT * FROM (SELECT ''::text AS migration, ''::text AS object, ''::text AS status WHERE false UNION ALL ${vs.slice(qa, qb)}) t`)).rows.map(r => r.status === 'OK')
{
  const g = await clone(blob), t1 = await tokens(g), t0 = await tokens(await clone(preBlob))
  check([['7 H tokens, all true on the applied database', t1.map(r => r.ok), Array(7).fill(true)],
    ['and ALL RED before the file (never an error)', t0.map(r => r.ok), Array(7).fill(false)],
    ['the Q2 cron row: OK applied, red before', [await q2(g), await q2(await clone(preBlob))], [[true], [false]]]])
  const regs = [...vs.matchAll(/\('20261333_eatery_auto_order_stats','([a-z_0-9]+)'(?:,'([a-z_0-9]+)')?\)/g)].map(m => [m[1], m[2]])
  const miss = []
  for (const [x, col] of regs) {
    const ok = col ? (await q(g, `SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.${x}') AND attname = '${col}' AND attnum > 0 AND NOT attisdropped`)).length === 1
      : (await one(g, `SELECT to_regclass('public.${x}') IS NOT NULL OR EXISTS (SELECT 1 FROM pg_proc WHERE proname = '${x}' AND pronamespace = 'public'::regnamespace) OR EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${x}') AS e`)).e
    if (!ok) miss.push([x, col].filter(Boolean).join('.'))
  }
  check([[`A-G registrations resolve (${regs.length} read from verify_schema.sql)`, [miss, regs.length > 30], [[], true]]])
  const redAfter = async (name, sql) => { const x = await clone(blob); await x.exec(sql); check([[`RED: ${name}`, (await tokens(x)).some(r => !r.ok), true]]) }
  await redAfter('an anon SELECT on the daily table', 'GRANT SELECT ON public.eatery_auto_order_daily TO anon')
  await redAfter('a policy on the rate card', 'CREATE POLICY zz_leak ON public.wa_rate_card FOR SELECT TO authenticated USING (true)')
  await redAfter('authenticated may execute the mask', 'GRANT EXECUTE ON FUNCTION public.eatery_mask_email(text) TO authenticated')
  await redAfter('the people read returns the raw address', (await one(g, `SELECT replace(pg_get_functiondef('public.admin_eatery_auto_order_people()'::regprocedure), 'public.eatery_mask_email(u.email)', 'u.email') d`)).d)
  await redAfter('the people total is the capped number', (await one(g, `SELECT replace(pg_get_functiondef('public.admin_eatery_auto_order_people()'::regprocedure), 'count(*) OVER () AS total', '200 AS total') d`)).d)
  await redAfter('a changed price', 'UPDATE public.wa_rate_card SET usd_per_message = 0.001')
  await redAfter('a paused data job', `UPDATE public.data_jobs SET switchable = true, kind = 'push' WHERE key = 'eatery-auto-order-stats'`)
  const u = await clone(blob); await apply(u, F34)
  check([['after the undo the 1333 tokens and Q2 row are filtered out (zero rows)', [(await tokens(u)).length, (await q2(u)).length], [0, 0]]])
}

console.log('— RED-FIRST mutants (anchor asserted, the named probe must go red)')
const mutate = (name, pairs) => {
  let text = SRC
  for (const [from, to, times = 1] of pairs) {
    const n = text.split(from).length - 1
    if (n !== times) { console.log(`  ✗ ${name}: ANCHOR ${JSON.stringify(from.slice(0, 70))} found ${n}x, want ${times}`); bad++; return null }
    text = text.split(from).join(to)
  }
  const p = join(dir, name.replace(/\W+/g, '-') + '.sql'); writeFileSync(p, text); return p
}
const red = async (name, pairs, probeName) => {
  const p = mutate(name, pairs); if (!p) return
  const d = await clone(preBlob), r = await apply(d, p)
  if (!r.ok) { console.log(`  ✗ ${name}: the mutant did not apply (${r.msg})`); bad++; return }
  await seed(d)
  let lines = []
  try { lines = (await probes[probeName](d)).filter(([, got, want]) => JSON.stringify(got) !== JSON.stringify(want)) } catch (e) { lines = [[`probe threw: ${String(e.message).split('\n')[0]}`]] }
  if (!lines.length) { console.log(`  ✗ ${name}: probe ${probeName} stayed GREEN`); bad++; return }
  const [n, got, want] = lines[0]
  console.log(`  ✓ ${name} -> RED in ${probeName}: ${n}${want === undefined ? '' : ` (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`)
}
const refused = async (name, pairs, msg) => {
  const p = mutate(name, pairs); if (!p) return
  const r = await apply(await clone(preBlob), p)
  const ok = !r.ok && r.msg.includes(msg); if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name} -> REFUSED by the file: ${r.msg}`)
}
const GATE = 'IF NOT public.is_admin() OR public.is_anonymous_session() THEN'
await red('gate without the guest check', [[GATE, 'IF NOT public.is_admin() THEN', 2]], 'gate')
await red('gate removed', [[GATE, 'IF false THEN', 2]], 'gate')
await red('people total counts only the rows kept', [["'total', COALESCE(max(x.total), 0),", "'total', LEAST(COALESCE(max(x.total), 0), 200),"]], 'window')
await red('a late tap is not a delivery', [['(s.delivered_at IS NOT NULL OR s.confirmed_at IS NOT NULL) AS arrived', '(s.delivered_at IS NOT NULL) AS arrived']], 'lateTap')
await red('fell back judged by state only', [[" AND s.delivered_at IS NULL AND s.confirmed_at IS NULL) AS back", ') AS back']], 'lateTap')
await red('fell back merged with GREATEST only', [['CASE WHEN l.total >= COALESCE(s.total, 0) THEN l.fell_back ELSE GREATEST(s.fell_back, l.fell_back) END AS back', 'GREATEST(s.fell_back, l.fell_back) AS back'],
  ['LEAST(m.back, m.total - m.delivered),\n', 'm.back,\n']], 'lateTap')
await red('no cap on fell back', [['LEAST(m.back, m.total - m.delivered),\n', 'm.back,\n']], 'partialFallback')
await red('live replaces stored', [['GREATEST(s.total, l.total) AS total', 'COALESCE(l.total, s.total) AS total'], ['GREATEST(s.delivered, l.delivered) AS delivered', 'COALESCE(l.delivered, s.delivered) AS delivered']], 'partial')
await red('refresh deletes what is gone', [['  GET DIAGNOSTICS v_n = ROW_COUNT;', '  GET DIAGNOSTICS v_n = ROW_COUNT;\n  DELETE FROM public.eatery_auto_order_daily x WHERE NOT EXISTS (SELECT 1 FROM public.eatery_auto_order_daily_live(DATE \'2000-01-01\') l WHERE l.day = x.day AND l.partner_id = x.partner_id AND l.is_test = x.is_test);']], 'outlive')
await red('UTC day instead of Famagusta', [["(o.created_at AT TIME ZONE 'Asia/Famagusta')::date AS day", "(o.created_at AT TIME ZONE 'UTC')::date AS day"]], 'dayBoundary')
await red('test sends not costed', [['round((x.delivered + x.test_delivered) * ', 'round((x.delivered) * ']], 'money')
await red('mask keeps the local part', [["ELSE left(p, 1) || '***@'", "ELSE split_part(p, '@', 1) || '***@'"]], 'mask')
await red('people returns the raw address', [["'email_masked', public.eatery_mask_email(u.email)) AS j", "'email_masked', u.email) AS j"]], 'private')
await red('people returns the user id', [["'code',         o.code,", "'code',         o.code, 'uid', o.created_by,"]], 'private')
await refused('the owner-only functions stay executable', [['                       public.eatery_auto_order_daily_refresh(), public.admin_eatery_auto_order_summary(date), public.admin_eatery_auto_order_people()\n  FROM PUBLIC, anon, authenticated, service_role;',
  '                       public.eatery_auto_order_daily_refresh(), public.admin_eatery_auto_order_summary(date), public.admin_eatery_auto_order_people()\n  FROM PUBLIC, anon, service_role;']], 'authenticated EXECUTE is wrong')
await refused('the tables keep their default grants', [['REVOKE ALL ON public.eatery_auto_order_daily, public.wa_rate_card FROM PUBLIC, anon, authenticated, service_role;', '']], 'holds a privilege')
await refused('a table without RLS', [['ALTER TABLE public.wa_rate_card ENABLE ROW LEVEL SECURITY;', '']], 'RLS is not on')

console.log(bad ? `\n${bad} FAILED` : '\nall green')
process.exit(bad ? 1 : 0)
