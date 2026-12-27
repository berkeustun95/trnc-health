// 20261337_partner_promos.sql (+ the held undo 20261338) against the PGlite harness (PostgreSQL 18; prod is older).
// Fixture = minimal profiles / eatery_partners plus the REAL private.is_adult_on and public.is_anonymous_session, cut from their migrations.
// Covers: eligibility (adult / 18th birthday / 17 / no DOB / guest account / guest session), each RPC as anon / authenticated / service_role,
// no table privilege, tap counting, account deletion, the held undo, the verify_schema.sql tokens, and RED-FIRST mutants.
// NOT evidence about PostgREST or GoTrue (auth.jwt and auth.users are stubs). By hand:  node scripts/test-partner-promos-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb } from './migration-harness.mjs'

const P = (n) => fileURLToPath(new URL(`../supabase/${n}`, import.meta.url))
const F37 = P('migrations/20261337_partner_promos.sql'), F38 = P('migrations/20261338_undo_partner_promos.sql')
const SRC = readFileSync(F37, 'utf8')
const cutFn = (file, name) => {
  const s = readFileSync(P(`migrations/${file}`), 'utf8')
  const m = s.match(new RegExp(`CREATE OR REPLACE FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?\\$(\\w*)\\$[\\s\\S]*?\\$\\1\\$;`))
  if (!m) throw new Error(`${name} not found in ${file}`)
  return m[0]
}
const HX = `
ALTER TABLE auth.users ADD COLUMN email text, ADD COLUMN is_anonymous boolean DEFAULT false;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb $f$;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
CREATE SCHEMA private;
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, role text NOT NULL DEFAULT 'customer', date_of_birth date);
CREATE TABLE public.eatery_partners (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text UNIQUE NOT NULL, is_active boolean NOT NULL DEFAULT false);
INSERT INTO public.eatery_partners (slug, is_active) VALUES ('crunchy-express', true), ('zz-other', true);
${cutFn('20261164_shared_adult_age.sql', 'private.is_adult_on')}
${cutFn('20260714_block_anonymous_writes.sql', 'public.is_anonymous_session')}
`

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
const as = async (d, who, sql) => {
  const [kind, n] = who.split(':')
  const role = kind === 'anon' ? 'anon' : kind === 'pg' ? null : kind === 'service' ? 'service_role' : 'authenticated'
  const claims = n ? JSON.stringify({ sub: UID(n), role: 'authenticated', ...(kind === 'guest' ? { is_anonymous: true } : {}) }) : ''
  await d.exec('RESET ROLE;')
  await d.query(`SELECT set_config('request.jwt.claims', $1, false)`, [claims])
  if (role) await d.exec(`SET ROLE ${role};`)
  try { return { ok: true, rows: (await d.query(sql)).rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0], code: e.code } }
  finally { await d.exec('RESET ROLE;'); await d.query(`SELECT set_config('request.jwt.claims', '', false)`) }
}
const apply = async (d, path) => {
  try { await d.exec(readFileSync(path, 'utf8').replace(/^NOTIFY pgrst.*$/m, '')); return { ok: true, msg: null } }
  catch (e) { await d.exec('ROLLBACK;').catch(() => {}); return { ok: false, msg: String(e.message || e).split('\n')[0] } }
}

// 1 adult, 2 exactly 18 today (Famagusta), 3 18 tomorrow, 4 no DOB, 5 guest account (30), 6 second adult, 7 adult provider
const seed = async (d) => {
  const today = `(now() AT TIME ZONE 'Asia/Famagusta')::date`
  const dob = { 1: `${today} - interval '30 years'`, 2: `${today} - interval '18 years'`, 3: `${today} - interval '18 years' + interval '1 day'`,
    4: 'NULL', 5: `${today} - interval '30 years'`, 6: `${today} - interval '40 years'`, 7: `${today} - interval '30 years'` }
  for (const n of Object.keys(dob)) {
    await d.exec(`INSERT INTO auth.users (id, is_anonymous) VALUES ('${UID(n)}', ${n === '5'});
      INSERT INTO public.profiles (id, role, date_of_birth) VALUES ('${UID(n)}', '${n === '7' ? 'provider' : 'customer'}', (${dob[n]})::date);`)
  }
}
const build = async () => { const d = await freshDb(HX); await seed(d); return d }

const R = async (d, who, sql) => { const r = await as(d, who, `SELECT ${sql} AS r`); return r.ok ? r.rows[0].r : [r.msg, r.code] }
const URL_ = 'https://crunchyexpress.com/sans-carki/?utm_source=ada&utm_medium=app&utm_campaign=sans_carki'
const forMe = (d, who) => R(d, who, `public.partner_promo_for_me('crunchy-wheel')`)
const mine = (d, who) => R(d, who, 'public.my_partner_offers()')
const set = (d, who, v) => R(d, who, `public.set_partner_offers(${v})`)
const tap = async (d, who, s, key = 'crunchy-wheel') => { const r = await as(d, who, `SELECT public.record_partner_promo_tap('${key}', '${s}')`); return r.ok ? 'ok' : r.code }
const taps = async (d) => q(d, `SELECT surface, taps FROM public.partner_promo_taps ORDER BY surface`)
const NOT = ['PARTNER_OFFERS_NOT_ELIGIBLE', '42501']
const live = (d, v) => d.exec(`UPDATE public.partner_promos SET is_active = ${v}`)

const probes = {
  async inactive(d) {
    const eatery = (await one(d, `SELECT id FROM public.eatery_partners WHERE slug = 'crunchy-express'`)).id
    const off = await forMe(d, 'user:1'), offTap = await tap(d, 'user:1', 'home'), n = (await taps(d)).length
    await live(d, true)
    const on = await forMe(d, 'user:1')
    await d.exec(`UPDATE public.eatery_partners SET is_active = false WHERE slug = 'crunchy-express'`)
    const hidden = await forMe(d, 'user:1')
    return [['seeded off: eligible adult sees active false and no link', off, { url: null, active: false, eligible: true, eatery_id: null }],
      ['a tap while off counts nothing', [offTap, n], ['ok', 0]],
      ['switched on: link and eatery id (positive control)', on, { url: URL_, active: true, eligible: true, eatery_id: eatery }],
      ['the eatery itself hidden: the promo is not active', [hidden.active, hidden.url], [false, null]]]
  },
  async eligibility(d) {
    await live(d, true)
    const who = ['user:1', 'user:2', 'user:3', 'user:4', 'user:5', 'guest:6', 'user:7']
    const e = [], u = []
    for (const w of who) { const r = await forMe(d, w); e.push(r.eligible); u.push(r.url !== null) }
    const helper = (await q(d, `SELECT private.partner_offer_eligible(id) AS e FROM auth.users ORDER BY id`)).map(r => r.e)
    return [['eligible: adult, 18 today, provider; not 17, no DOB, guest account, guest session', e, [true, true, false, false, false, false, true]],
      ['the link follows eligibility', u, e],
      ['the sender helper (account only, no session) agrees per account', helper, [true, true, false, false, false, true, true]],
      ['an unknown user id and NULL are not eligible', [await R(d, 'pg', `private.partner_offer_eligible('${UID(99)}')`), await R(d, 'pg', 'private.partner_offer_eligible(NULL)')], [false, false]]]
  },
  async consent(d) {
    const none = { asked: false, eligible: true, opted_in: false }
    const start = await mine(d, 'user:1'), on = await set(d, 'user:1', true)
    const first = await one(d, `SELECT asked_at FROM public.partner_offer_consents`)
    const off = await set(d, 'user:1', false), marked = await R(d, 'user:1', 'public.mark_partner_offers_asked()')
    const row = await one(d, `SELECT opted_in_at IS NULL AS cleared, asked_at = '${first.asked_at.toISOString()}'::timestamptz AS kept FROM public.partner_offer_consents`)
    const asked = await R(d, 'user:6', 'public.mark_partner_offers_asked()')
    const refused = []
    for (const w of ['user:3', 'user:4', 'user:5', 'guest:6']) refused.push(await set(d, w, true), await set(d, w, false), await R(d, w, 'public.mark_partner_offers_asked()'))
    const blank = []
    for (const w of ['user:3', 'user:4', 'user:5', 'guest:6']) blank.push(await mine(d, w))
    return [['an eligible adult starts not asked', start, none],
      ['opt in (positive control)', on, { asked: true, eligible: true, opted_in: true }],
      ['opt out keeps asked; mark does not move the stamp', [off.opted_in, marked.asked, row], [false, true, { cleared: true, kept: true }]],
      ['mark alone never opts in', asked, { asked: true, eligible: true, opted_in: false }],
      ['another adult sees only their own state', await mine(d, 'user:2'), none],
      ['17 / no DOB / guest account / guest session are refused set on, set off and mark', refused, Array(12).fill(NOT)],
      ['and read all false (an adult\'s account on a guest session too)', blank, Array(4).fill({ asked: false, eligible: false, opted_in: false })],
      ['only the two eligible callers have a row', (await one(d, 'SELECT count(*)::int n FROM public.partner_offer_consents')).n, 2],
      ['NULL is refused', (await as(d, 'user:1', 'SELECT public.set_partner_offers(NULL)')).code, '22023']]
  },
  async taps(d) {
    await live(d, true)
    const r = [await tap(d, 'user:1', 'home'), await tap(d, 'user:2', 'home'), await tap(d, 'user:1', 'push'), await tap(d, 'user:1', 'eatery')]
    for (const w of ['user:3', 'user:4', 'user:5', 'guest:6']) r.push(await tap(d, w, 'home'))
    r.push(await tap(d, 'user:1', 'home', 'zz-nope'))
    const day = await one(d, `SELECT bool_and(day = (now() AT TIME ZONE 'Asia/Famagusta')::date) AS ok FROM public.partner_promo_taps`)
    return [['eligible taps count; ineligible and unknown keys are silent no-ops', r, Array(9).fill('ok')],
      ['one row per surface per Famagusta day', [await taps(d), day.ok], [[{ surface: 'eatery', taps: 1 }, { surface: 'home', taps: 2 }, { surface: 'push', taps: 1 }], true]],
      ['an unknown surface is refused', await tap(d, 'user:1', 'zz'), '23514']]
  },
  async locked(d) {
    await live(d, true); await set(d, 'user:1', true); await tap(d, 'user:1', 'home')
    const out = []
    for (const t of ['partner_promos', 'partner_offer_consents', 'partner_promo_taps']) {
      const res = []
      for (const who of ['anon', 'user:1', 'guest:6', 'service']) res.push((await as(d, who, `SELECT * FROM public.${t}`)).code ?? 'ran', (await as(d, who, `DELETE FROM public.${t}`)).code ?? 'ran')
      out.push([`${t}: anon / user / guest / service_role can neither read nor delete`, res, Array(8).fill('42501')],
        ['  the owner reads the row (positive control)', (await as(d, 'pg', `SELECT * FROM public.${t}`)).rows.length, 1])
    }
    for (const sql of [`public.partner_promo_for_me('crunchy-wheel')`, 'public.my_partner_offers()', 'public.set_partner_offers(true)', 'public.mark_partner_offers_asked()', `public.record_partner_promo_tap('crunchy-wheel', 'home')`]) {
      const res = []
      for (const who of ['anon', 'service', 'user:1']) res.push((await as(d, who, `SELECT ${sql}`)).code ?? 'ran')
      out.push([`${sql}: anon and service_role denied, authenticated runs (positive control)`, res, ['42501', '42501', 'ran']])
    }
    for (const sql of [`private.partner_offer_eligible('${UID(1)}')`, 'private.partner_offer_caller_eligible()', `private.partner_promo_live('crunchy-wheel')`]) {
      const res = []
      for (const who of ['anon', 'user:1', 'service', 'pg']) res.push((await as(d, who, `SELECT ${sql}`)).code ?? 'ran')
      out.push([`${sql.slice(0, 40)}: owner only`, res, ['42501', '42501', '42501', 'ran']])
    }
    return out
  },
  async deletion(d) {
    await set(d, 'user:1', true); await set(d, 'user:2', true)
    await d.exec(`DELETE FROM auth.users WHERE id = '${UID(1)}'`)
    return [['deleting the account removes its consent row and only its own', (await q(d, 'SELECT user_id FROM public.partner_offer_consents')).map(r => r.user_id), [UID(2)]]]
  },
}

const dir = mkdtempSync(join(tmpdir(), 'pp-'))
const run = async (name, file = F37, quiet = false) => {
  const d = await build()
  const a = await apply(d, file)
  if (!a.ok) { await d.close(); return { applied: false, msg: a.msg, failed: 1 } }
  let failed
  try { failed = report(await probes[name](d), quiet) } catch (e) { failed = 1; if (!quiet) console.log(`  ✗ ${name} threw: ${String(e.message).split('\n')[0]}`) }
  await d.close()
  return { applied: true, failed }
}

for (const name of Object.keys(probes)) {
  console.log(`\n${name}`)
  const r = await run(name)
  if (!r.applied) check([[`20261337 applies`, r.msg, null]]); else bad += r.failed
}

console.log('\nundo and verify_schema tokens')
{
  const VS = readFileSync(P('verify_schema.sql'), 'utf8')
  const cut = (a, b) => { const i = VS.indexOf(a), j = VS.indexOf(b); if (i < 0 || j < i) throw new Error('anchor ' + a); return VS.slice(i + a.length, j) }
  const block = (n) => cut(`  -- ${n}-BEGIN`, `  -- ${n}-END`)
  const tokens = async (d, n) => (await q(d, `SELECT * FROM (SELECT ''::text AS migration, ''::text AS label, true AS ok WHERE false\n${block(n)}\n) t`)).map(r => r.ok)
  const filtered = async (d) => !(await one(d, `SELECT (true\n${cut('-- undo-filter:begin', '-- undo-filter:end').split('\n').filter(l => l.includes('20261337')).join('\n')}) AS keep FROM (VALUES ('20261337_partner_promos')) r(migration)`)).keep
  const d = await build()
  check([['tokens before: red, not an error', await tokens(d, 1337), Array(5).fill(false)], ['the undo token is pending', await tokens(d, 1338), [true]],
    ['the undo refuses before 20261337', (await apply(d, F38)).ok, false]])
  check([['applies', (await apply(d, F37)).msg, null]])
  check([['tokens after apply: all green', await tokens(d, 1337), Array(5).fill(true)], ['not filtered while applied', await filtered(d), false],
    ['a second apply refuses (objects exist)', (await apply(d, F37)).ok, false]])
  await d.exec('GRANT SELECT ON public.partner_offer_consents TO authenticated; GRANT EXECUTE ON FUNCTION public.set_partner_offers(boolean) TO anon')
  const red = await tokens(d, 1337)
  check([['a stray table grant and an anon EXECUTE turn their tokens red', [red[0], red[3]], [false, false]]])
  await d.exec('REVOKE SELECT ON public.partner_offer_consents FROM authenticated; REVOKE EXECUTE ON FUNCTION public.set_partner_offers(boolean) FROM anon')
  check([['the undo applies', (await apply(d, F38)).msg, null]])
  check([['ledger row of 20261337 removed', (await q(d, `SELECT filename FROM public.schema_migrations_applied ORDER BY 1`)).map(r => r.filename), ['20261338_undo_partner_promos.sql']],
    ['the 1337 rows are filtered', await filtered(d), true], ['the undo token is green on the end state', await tokens(d, 1338), [true]],
    ['and 20261337 can be applied again', (await apply(d, F37)).msg, null]])
  await d.close()
}

console.log('\nred first (each mutant must fail its apply or its probe)')
const mutants = [
  ['age rule dropped', 'eligibility', 'private.is_adult_on(p.date_of_birth, (now() AT TIME ZONE \'Asia/Famagusta\')::date)', 'true'],
  ['guest session allowed', 'eligibility', 'NOT public.is_anonymous_session()', 'true'],
  ['anon granted', 'locked', 'TO authenticated;', 'TO authenticated, anon;'],
  ['seeded active', 'inactive', "utm_campaign=sans_carki', false", "utm_campaign=sans_carki', true"],
  ['no cascade', 'deletion', 'REFERENCES auth.users(id) ON DELETE CASCADE', 'REFERENCES auth.users(id)'],
]
for (const [label, probe, from, to] of mutants) {
  const n = SRC.split(from).length - 1
  if (!n) { check([[`${label}: anchor present`, n, '>0']]); continue }
  const path = join(dir, `${label.replaceAll(' ', '-')}.sql`)
  // the in-file verification is cut too, so the outside probe is proven on its own
  const bare = SRC.split(from).join(to)
  writeFileSync(path, bare)
  const whole = await run(probe, path, true)
  let outside = whole
  if (!whole.applied) {
    const i = bare.indexOf('-- ═══ VERIFICATION'), j = bare.indexOf('-- ─── ledger:stamp:begin')
    if (i < 0 || j < i) throw new Error('verification anchors missing')
    writeFileSync(path, bare.slice(0, i) + bare.slice(j))
    outside = await run(probe, path, true)
  }
  check([[`${label}: caught${whole.applied ? '' : ' by the file itself'}; the outside probe also fails`, outside.failed > 0, true]])
}

console.log(bad ? `\n${bad} FAILED` : '\nall passed')
process.exit(bad ? 1 : 0)
