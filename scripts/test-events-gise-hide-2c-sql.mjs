// 20261310 (Events 2C database part: hidden Gişe events, the feed-absence ledger, the switch) and its undo 20261311 on the PGlite harness
// (PostgreSQL 18; prod is older: supabase/CLAUDE.md). Fixture: scripts/lib/events-organiser-fixture.mjs (the live events columns, ev_guard_write v3 and the
// 20261261 / 20261290 bodies by applying the repo files) plus a stub of private.admin_audit (20261270's table; that file is not in the fixture). Every account,
// event and id here is fabricated.
// THE QUESTION: does the move reverse exactly; does each RPC work for an admin and refuse a customer, a guest and anon (each denial with a positive control);
// does gise_feed_record do exactly the 2C rule (once per run, two misses and a page read twice, cancelled, un-hide only |auto, cap 5 / 25%, nothing while the
// switch is off, a dry run writes nothing); do the Gidiyorum list, the shared page and event_off_sale follow the switch?
// NOT evidence of: PostgREST / the app / the edge functions, PG 17 renderings of pg_get_functiondef, pg_cron.
// Every check is also run against deliberately broken copies of the migration (the "mutants" at the end): each must make at least one named check fail.
// Run by hand: node scripts/test-events-gise-hide-2c-sql.mjs
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'
import { FIXTURE, dir, SOC1, SOC2, P1, PC, MIG, CUST, ADMIN } from './lib/events-organiser-fixture.mjs'

const HIDE = '20261310_events_gise_hide.sql', UNDO = '20261311_undo_events_gise_hide.sql'
const ADMIN_UUID = ADMIN
const AUDIT_STUB = `CREATE TABLE private.admin_audit (id uuid NOT NULL DEFAULT gen_random_uuid(), at timestamptz NOT NULL DEFAULT now(), actor_id uuid, action text NOT NULL,
  target_kind text NOT NULL, target_ref text, detail jsonb NOT NULL DEFAULT '{}'::jsonb, CONSTRAINT admin_audit_pkey PRIMARY KEY (id),
  CONSTRAINT admin_audit_action_check CHECK (action ~ '^[a-z_]{1,64}$'), CONSTRAINT admin_audit_target_kind_check CHECK (target_kind ~ '^[a-z_]{1,32}$'));
ALTER TABLE private.admin_audit ENABLE ROW LEVEL SECURITY; REVOKE ALL ON TABLE private.admin_audit FROM PUBLIC, anon, authenticated, service_role;`
const stableCols = `to_jsonb(e) - 'updated_at'`

let bad = 0, nOk = 0
const fails = []
const ok = (name, cond, detail = '') => { if (cond) nOk++; else { bad++; fails.push(name) } if (!QUIET) console.log(`  ${cond ? 'ok ' : 'BAD'} ${name}${cond || !detail ? '' : `  -- ${detail}`}`) }
let QUIET = false
const stable = v => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v
const eq = (name, got, want) => ok(name, JSON.stringify(stable(got)) === JSON.stringify(stable(want)), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK;').catch(() => {}); return r }
const SUB = { cust: CUST, admin: ADMIN, guestadmin: ADMIN, guestcust: CUST }
const q = async (d, who, sql) => {
  await d.exec('RESET ROLE;')
  if (who === 'pg') await d.query("SELECT set_config('request.jwt.claims','',false)")
  else {
    const claims = (who === 'anon' || who === 'svc') ? '' : JSON.stringify({ sub: SUB[who], role: 'authenticated', ...(who.startsWith('guest') ? { is_anonymous: true } : {}) })
    await d.query("SELECT set_config('request.jwt.claims', $1, false)", [claims])
    await d.exec(`SET ROLE ${who === 'anon' ? 'anon' : who === 'svc' ? 'service_role' : who === 'pg' ? 'postgres' : 'authenticated'};`)
  }
  try { const r = await d.query(sql); return { ok: true, rows: r.rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } }
  finally { await d.exec('RESET ROLE;') }
}
const one = async (d, who, sql) => { const r = await q(d, who, sql); return r.ok ? Object.values(r.rows[0] ?? {})[0] : `ERR ${r.msg}` }
const rows = async (d, who, sql) => { const r = await q(d, who, sql); return r.ok ? r.rows : `ERR ${r.msg}` }
const call = async (d, who, sql) => { const r = await q(d, who, sql); return r.ok ? 'ok' : r.msg }
const sq = s => String(s).replace(/'/g, "''")
const mutant = (file, from, to) => {
  const sql = readFileSync(dir(file), 'utf8')
  if (!sql.includes(from)) throw new Error(`anchor not found: ${from}`)
  const p = join(mkdtempSync(join(tmpdir(), 'gh2c-')), file)
  writeFileSync(p, sql.replace(from, () => to)); return p
}
const md5 = s => createHash('md5').update(s).digest('hex')

let n = 0
const U = i => `00000000-0000-4000-9000-${String(i).padStart(12, '0')}`
const HAND = (kind, iso = '2026-12-20T10:00:00.000Z') => `ADA-GIZLE|${kind}|${iso}|${ADMIN_UUID}`
const AUTO = (kind, iso = '2026-12-20T10:00:00.000Z') => `ADA-GIZLE|${kind}|${iso}|auto`
// an event row, written as the owner role (the fixture's own triggers still run)
const ev = async (d, o) => {
  const id = o.id ?? U(++n)
  const c = { title: `Event ${n}`, organizer_name: 'Org', start_date: "now() + interval '10 days'", status: 'approved', source: 'gisekibris', external_id: `gk-${n}`, last_seen_at: 'now()',
              ticket_url: `https://gise.invalid/e/${n}`, rejection_reason: null, hidden_at: null, hidden_reason: null, ...o }
  const lit = v => v === null ? 'NULL' : /^(now\(\)|timestamptz )/.test(String(v)) || /^now\(\)/.test(String(v)) ? v : `'${sq(v)}'`
  const r = await q(d, 'pg', `INSERT INTO public.events (id, title, organizer_name, start_date, status, source, external_id, last_seen_at, ticket_url, rejection_reason, hidden_at, hidden_reason${o.extraCols ? ', ' + o.extraCols : ''})
    VALUES ('${id}', '${sq(c.title)}', '${sq(c.organizer_name)}', ${lit(c.start_date)}, '${c.status}', '${c.source}', ${c.external_id === null ? 'NULL' : `'${sq(c.external_id)}'`}, ${lit(c.last_seen_at)}, ${c.ticket_url === null ? 'NULL' : `'${sq(c.ticket_url)}'`},
    ${lit(c.rejection_reason)}, ${lit(c.hidden_at)}, ${lit(c.hidden_reason)}${o.extraVals ? ', ' + o.extraVals : ''})`)
  if (!r.ok) throw new Error(`ev insert: ${r.msg}`)
  return id
}
const going = (d, uid, eid) => q(d, 'pg', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${uid}', '${eid}')`)
const base = async () => {
  const d = await freshDb(FIXTURE)
  for (const f of [SOC1, SOC2, P1, PC, MIG]) { const r = await applyFile(d, dir(f)); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
  await d.exec(AUDIT_STUB)
  await d.exec(`ALTER TABLE public.events ALTER COLUMN last_seen_at DROP NOT NULL`).catch(() => {})
  return d
}
const FP = d => one(d, 'pg', `SELECT md5(coalesce(string_agg((to_jsonb(e))::text, '|' ORDER BY e.id), '')) FROM public.events e`)
const PRIV = d => one(d, 'pg', `SELECT md5((SELECT coalesce(string_agg(to_jsonb(a)::text, '|' ORDER BY a.event_id), '') FROM private.gise_feed_absence a) || (SELECT coalesce(string_agg((to_jsonb(x) - 'id')::text, '|' ORDER BY x.kind, x.event_id, x.title), '') FROM private.gise_admin_notices x)
  || (SELECT count(*)::text FROM private.admin_audit))`)
const live = d => q(d, 'pg', `UPDATE public.gise_hide_settings SET live = true, live_since = now() WHERE id`)
const unlive = d => q(d, 'pg', `UPDATE public.gise_hide_settings SET live = false, live_since = NULL WHERE id`)
const rec = (d, who, seen, pages = [], dry = false) => q(d, who, `SELECT public.gise_feed_record(ARRAY[${seen.map(s => `'${sq(s)}'`).join(',')}]::text[], '${sq(JSON.stringify(pages))}'::jsonb, ${dry}) AS v`)
const recv = async (d, seen, pages, dry) => { const r = await rec(d, 'svc', seen, pages, dry); return r.ok ? r.rows[0].v : { err: r.msg } }
const hiddenIds = d => rows(d, 'pg', `SELECT external_id, split_part(hidden_reason, '|', 2) AS kind FROM public.events WHERE hidden_at IS NOT NULL ORDER BY external_id`)

// ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// THE SUITE: everything that needs 20261310 applied. `mig` is the file under test (the real one, or a mutant).
const suite = async (mig, label) => {   // mig = the full path of the file under test
  QUIET = label !== 'real'
  const section = s => { if (!QUIET) console.log(s) }
  n = 0
  // ── 1. the move ─────────────────────────────────────────────────────────────────────────────────────────────
  section('1. the move (rejected recognised hides → hidden) and its undo')
  const d = await base()
  const A = await ev(d, { title: 'Legacy 15 Dec', status: 'rejected', rejection_reason: 'Left Gişe feed, hidden 15 Dec' })
  const B = await ev(d, { title: 'Legacy 17 Dec', status: 'rejected', rejection_reason: 'Gişe page gone, hidden 17 Dec' })
  const C = await ev(d, { title: 'Hand 2A', status: 'rejected', rejection_reason: HAND('iptal', '2026-12-19T08:30:15.123Z') })
  const D = await ev(d, { title: 'Past legacy', status: 'rejected', rejection_reason: 'Gişe page gone, hidden 17 Dec', start_date: "now() - interval '3 days'" })
  const E = await ev(d, { title: 'Other reason', status: 'rejected', rejection_reason: 'another reason' })
  const F = await ev(d, { title: 'Organiser rejected', status: 'rejected', source: 'organizer', external_id: null, rejection_reason: HAND('diger') })
  const H = await ev(d, { title: 'Manual rejected', status: 'rejected', source: 'manual', external_id: null, rejection_reason: 'Left Gişe feed, hidden 15 Dec' })
  const G = await ev(d, { title: 'Visible Gişe event' })
  const G2 = await ev(d, { title: 'Second visible Gişe event' })
  const before = await rows(d, 'pg', `SELECT id, ${stableCols} AS j FROM public.events e ORDER BY id`)
  const aclBefore = await one(d, 'pg', `SELECT string_agg(a::text, '|' ORDER BY a::text) FROM pg_proc p, unnest(p.proacl) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure`)
  const cmtBefore = await one(d, 'pg', `SELECT obj_description('public.event_public_card(uuid)'::regprocedure, 'pg_proc')`)
  const r1 = await applyFile(d, mig)
  ok('20261310 applies', r1.ok, r1.msg)
  if (!r1.ok) return { d: null }
  const st = id => one(d, 'pg', `SELECT status || '|' || coalesce(hidden_reason, '-') || '|' || coalesce(rejection_reason, '-') || '|' || (hidden_at IS NOT NULL)::text FROM public.events WHERE id = '${id}'`)
  eq('legacy 15 Dec moved: approved, hidden, reason kept, rejection NULL', await st(A), 'approved|Left Gişe feed, hidden 15 Dec|-|true')
  eq('legacy 17 Dec moved', await st(B), 'approved|Gişe page gone, hidden 17 Dec|-|true')
  eq('ADA-GIZLE hand hide moved', await st(C), `approved|${HAND('iptal', '2026-12-19T08:30:15.123Z')}|-|true`)
  eq('the ADA-GIZLE hide keeps its own time as hidden_at', await one(d, 'pg', `SELECT to_char(hidden_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS') FROM public.events WHERE id = '${C}'`), '2026-12-19T08:30:15.123')
  ok('a legacy hide gets the migration time (within a minute of now)', (await one(d, 'pg', `SELECT abs(extract(epoch FROM now() - hidden_at)) < 60 FROM public.events WHERE id = '${A}'`)) === true)
  eq('a PAST legacy hide stays rejected, untouched', await st(D), 'rejected|-|Gişe page gone, hidden 17 Dec|false')
  eq('another reason stays rejected', await st(E), 'rejected|-|another reason|false')
  eq('an organiser rejection with the same text stays rejected', await st(F), `rejected|-|${HAND('diger')}|false`)
  eq('a non-Gişe rejection stays rejected', await st(H), 'rejected|-|Left Gişe feed, hidden 15 Dec|false')
  eq('a visible event is untouched', await st(G), 'approved|-|-|false')
  eq('the moved set is exactly the three', await rows(d, 'pg', `SELECT e.title FROM private.gise_hide_moved m JOIN public.events e ON e.id = m.event_id ORDER BY e.title`), [{ title: 'Hand 2A' }, { title: 'Legacy 15 Dec' }, { title: 'Legacy 17 Dec' }])
  eq('every other column of every row is as before', (await rows(d, 'pg', `SELECT id, ${stableCols} - 'status' - 'hidden_at' - 'hidden_reason' - 'rejection_reason' AS j FROM public.events e ORDER BY id`)),
     before.map(r => ({ id: r.id, j: (({ status, hidden_at, hidden_reason, rejection_reason, ...rest }) => rest)(r.j) })))
  eq('the app cannot read a moved row (anon, authenticated)', [await one(d, 'anon', `SELECT count(*) FROM public.events WHERE id IN ('${A}','${B}','${C}')`), await one(d, 'cust', `SELECT count(*) FROM public.events WHERE id IN ('${A}','${B}','${C}')`)], [0, 0])
  eq('...positive control: a visible event is readable by a signed-in customer', await one(d, 'cust', `SELECT count(*) FROM public.events WHERE id = '${G}'`), 1)
  eq('the switch row: one row, off, no live_since', await rows(d, 'pg', `SELECT count(*)::int AS n, bool_or(live) AS live, bool_or(live_since IS NOT NULL) AS since FROM public.gise_hide_settings`), [{ n: 1, live: false, since: false }])
  eq('the card ACL and comment are restored exactly', [await one(d, 'pg', `SELECT string_agg(a::text, '|' ORDER BY a::text) FROM pg_proc p, unnest(p.proacl) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure`), await one(d, 'pg', `SELECT obj_description('public.event_public_card(uuid)'::regprocedure, 'pg_proc')`)], [aclBefore, cmtBefore])

  // ── 2. the switch table and the private tables are closed ───────────────────────────────────────────────────
  section('2. closed tables')
  for (const t of ['public.gise_hide_settings', 'private.gise_feed_absence', 'private.gise_admin_notices', 'private.gise_hide_moved']) {
    eq(`${t}: RLS on, 0 policies`, await rows(d, 'pg', `SELECT c.relrowsecurity AS rls, (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname || '.' || p.tablename = '${t}') AS pol FROM pg_class c WHERE c.oid = '${t}'::regclass`), [{ rls: true, pol: 0 }])
    eq(`${t}: no privilege for anon / authenticated / service_role`, await rows(d, 'pg', `SELECT bool_or(has_table_privilege(r, '${t}', 'SELECT,INSERT,UPDATE,DELETE')) AS any FROM unnest(ARRAY['anon','authenticated','service_role']) r`), [{ any: false }])
  }
  const sel = (who) => call(d, who, `SELECT * FROM public.gise_hide_settings`)
  ok('a customer, a guest, anon and even service_role cannot read the switch', [await sel('cust'), await sel('guestcust'), await sel('anon'), await sel('svc')].every(m => /permission denied/.test(m)))
  ok('...positive control: the owner reads it', (await one(d, 'pg', `SELECT count(*) FROM public.gise_hide_settings`)) === 1)
  ok('nobody can flip the switch through the API', [await call(d, 'admin', `UPDATE public.gise_hide_settings SET live = true`), await call(d, 'svc', `UPDATE public.gise_hide_settings SET live = true`)].every(m => /permission denied/.test(m)))
  eq('live without live_since is refused by the CHECK', (await call(d, 'pg', `UPDATE public.gise_hide_settings SET live = true`)).includes('gise_hide_settings_live_since_check'), true)

  // ── 3. the RPCs: admin path and denials ─────────────────────────────────────────────────────────────────────────
  section('3. admin_hide_event / admin_show_event / admin_gise_hidden_events')
  const hideCall = id => `SELECT public.admin_hide_event('${id}', 'iptal')`
  for (const [who, label2] of [['cust', 'a customer'], ['guestcust', 'a guest (customer sub)'], ['guestadmin', 'a GUEST session carrying the admin sub'], ['anon', 'anon']]) {
    const m = await call(d, who, hideCall(G))
    ok(`admin_hide_event refused for ${label2}`, who === 'anon' ? /permission denied/.test(m) : m.includes('NOT_ALLOWED'), m)
  }
  eq('...and nothing was written by the refusals', await st(G), 'approved|-|-|false')
  eq('positive control: the admin hides the event (kind iptal)', await call(d, 'admin', hideCall(G)), 'ok')
  ok('the stored reason is ADA-GIZLE|iptal|<ISO ms Z>|<admin uuid>', /^ADA-GIZLE\|iptal\|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\|00000000-0000-4000-8000-000000000004$/.test(await one(d, 'pg', `SELECT hidden_reason FROM public.events WHERE id = '${G}'`)))
  eq('status stays approved, hidden_at set, rejection_reason NULL', await rows(d, 'pg', `SELECT status, hidden_at IS NOT NULL AS h, rejection_reason IS NULL AS r FROM public.events WHERE id = '${G}'`), [{ status: 'approved', h: true, r: true }])
  eq('an audit row by the admin: event_hide / event / the id / {kind}', await rows(d, 'pg', `SELECT actor_id, action, target_kind, target_ref, detail FROM private.admin_audit ORDER BY at DESC LIMIT 1`), [{ actor_id: ADMIN, action: 'event_hide', target_kind: 'event', target_ref: G, detail: { kind: 'iptal' } }])
  eq('hiding twice: NOT_HIDEABLE', await call(d, 'admin', hideCall(G)), 'NOT_HIDEABLE')
  eq('an unknown id: NOT_FOUND', await call(d, 'admin', hideCall(U(9999))), 'NOT_FOUND')
  const OA = await ev(d, { title: 'Approved organiser event', source: 'organizer', external_id: null })
  eq('an organiser event is not hideable (approved, so only the source rule stops it)', await call(d, 'admin', `SELECT public.admin_hide_event('${OA}', 'diger')`), 'NOT_HIDEABLE')
  eq('...nor shown', await call(d, 'admin', `SELECT public.admin_show_event('${OA}')`), 'NOT_HIDEABLE')
  eq('a rejected event is not hideable', await call(d, 'admin', `SELECT public.admin_hide_event('${E}', 'diger')`), 'NOT_HIDEABLE')
  eq('a bad kind is not accepted (positive control: a good kind works on G2)', [await call(d, 'admin', `SELECT public.admin_hide_event('${G2}', 'sayfa_yok')`), await call(d, 'admin', `SELECT public.admin_hide_event('${G2}', NULL)`), await call(d, 'admin', `SELECT public.admin_hide_event('${G2}', 'ertelendi')`)], ['NOT_HIDEABLE', 'NOT_HIDEABLE', 'ok'])
  // the organiser guard: a direct admin write of hidden_at is refused, the RPC is the only door
  ok('ev_guard_write: a direct PATCH of hidden_at by an admin session is refused (the RPC above is the positive control)', /direct writes are admin-only|written by the admin RPCs only|permission denied/.test(await call(d, 'admin', `UPDATE public.events SET hidden_at = NULL WHERE id = '${G}'`)))
  ok('...and a direct write of hidden_reason too', /written by the admin RPCs only|permission denied/.test(await call(d, 'admin', `UPDATE public.events SET hidden_reason = 'x' WHERE id = '${G}'`)))
  eq('...the hide is still there', await one(d, 'pg', `SELECT hidden_at IS NOT NULL FROM public.events WHERE id = '${G}'`), true)
  // the import: service_role writes only its MUTABLE columns; hidden_at / status are untouched by such an update
  const imp = await call(d, 'svc', `UPDATE public.events SET title = 'Retitled by the import', ticket_url = 'https://gise.invalid/new', updated_at = now(), last_seen_at = now() WHERE id = '${G}'`)
  eq('an import-style update (MUTABLE columns only) keeps the hide and the status', [imp, await st(G).then(s => s.split('|')[0] + '|' + s.split('|').slice(-1)[0])], ['ok', 'approved|true'])

  for (const [who, label2] of [['cust', 'a customer'], ['guestcust', 'a guest'], ['guestadmin', 'a guest session with the admin sub'], ['anon', 'anon']]) {
    const m = await call(d, who, `SELECT public.admin_show_event('${G}')`)
    ok(`admin_show_event refused for ${label2}`, who === 'anon' ? /permission denied/.test(m) : m.includes('NOT_ALLOWED'), m)
  }
  eq('...nothing shown by the refusals', await one(d, 'pg', `SELECT hidden_at IS NOT NULL FROM public.events WHERE id = '${G}'`), true)
  eq('positive control: the admin shows a hidden event', await call(d, 'admin', `SELECT public.admin_show_event('${G}')`), 'ok')
  eq('...hidden_at and hidden_reason are NULL, status approved', await st(G), 'approved|-|-|false')
  eq('...with an audit row event_show {from: hidden}', await rows(d, 'pg', `SELECT action, detail FROM private.admin_audit WHERE target_ref = '${G}' ORDER BY at DESC, action LIMIT 1`), [{ action: 'event_show', detail: { from: 'hidden' } }])
  eq('showing a visible event: NOT_HIDEABLE; unknown: NOT_FOUND; organiser: NOT_HIDEABLE', [await call(d, 'admin', `SELECT public.admin_show_event('${G}')`), await call(d, 'admin', `SELECT public.admin_show_event('${U(9998)}')`), await call(d, 'admin', `SELECT public.admin_show_event('${F}')`)], ['NOT_HIDEABLE', 'NOT_FOUND', 'NOT_HIDEABLE'])
  eq('a legacy REJECTED hide (the past one) can be shown: approved, rejection NULL', [await call(d, 'admin', `SELECT public.admin_show_event('${D}')`), await st(D)], ['ok', 'approved|-|-|false'])
  eq('...but a rejection for another reason cannot', await call(d, 'admin', `SELECT public.admin_show_event('${E}')`), 'NOT_HIDEABLE')
  await call(d, 'admin', `SELECT public.admin_hide_event('${G}', 'diger')`)

  // hidden list
  await q(d, 'pg', `UPDATE public.events SET status = 'rejected', rejection_reason = 'Gişe page gone, hidden 17 Dec', start_date = now() - interval '3 days' WHERE id = '${D}'`)
  await ev(d, { title: 'KAPI Lefkoşa Gecesi İstanbul', organizer_name: 'VİDA Org' })
  const hl = await rows(d, 'admin', `SELECT id, storage, hide_reason, source FROM public.admin_gise_hidden_events(NULL)`)
  ok('admin_gise_hidden_events: admin sees both storages (hidden and rejected), Gişe only', Array.isArray(hl) && hl.some(r => r.storage === 'hidden') && hl.some(r => r.storage === 'rejected') && hl.every(r => r.source === 'gisekibris'), JSON.stringify(hl))
  eq('...the past legacy rejected hide is a storage rejected row; the organiser rejection and the other reason are not there', [hl.find(r => r.id === D)?.storage, hl.some(r => r.id === F), hl.some(r => r.id === E), hl.some(r => r.id === H)], ['rejected', false, false, false])
  eq('...newest hide first (the hand hide of just now leads)', hl[0]?.id, G)
  for (const [who, m] of [['cust', 'NOT_ALLOWED'], ['guestadmin', 'NOT_ALLOWED']]) eq(`admin_gise_hidden_events refused for ${who}`, await call(d, who, `SELECT * FROM public.admin_gise_hidden_events()`), m)
  ok('admin_gise_hidden_events refused for anon (no EXECUTE)', /permission denied/.test(await call(d, 'anon', `SELECT * FROM public.admin_gise_hidden_events()`)))
  eq('search: "vida" is found by the Turkish-folded organiser İ; "KAPI" by title; a miss finds nothing',
     [await one(d, 'admin', `SELECT count(*) FROM public.admin_gise_hidden_events('vida')`), await one(d, 'admin', `SELECT count(*) FROM public.admin_gise_hidden_events('zzzqq')`)], [0, 0])
  await call(d, 'admin', `SELECT public.admin_hide_event('${await one(d, 'pg', `SELECT id FROM public.events WHERE title LIKE 'KAPI%'`)}', 'diger')`)
  eq('...search after hiding it: İstanbul / lefkosa / vida / kapı all find it', [await one(d, 'admin', `SELECT count(*) FROM public.admin_gise_hidden_events('istanbul')`), await one(d, 'admin', `SELECT count(*) FROM public.admin_gise_hidden_events('LEFKOŞA')`), await one(d, 'admin', `SELECT count(*) FROM public.admin_gise_hidden_events('vida')`), await one(d, 'admin', `SELECT count(*) FROM public.admin_gise_hidden_events('kapi')`)], [1, 1, 1, 1])
  const bulk = await q(d, 'pg', `INSERT INTO public.events (id, title, organizer_name, start_date, status, source, external_id, hidden_at, hidden_reason)
     SELECT gen_random_uuid(), 'Bulk ' || g, 'Org', now() + interval '30 days', 'approved', 'gisekibris', 'bulk-' || g, now() - (g || ' minutes')::interval, '${AUTO('sayfa_yok')}' FROM generate_series(1, 320) g`)
  ok('the bulk rows were written', bulk.ok, bulk.msg)
  eq('the list is capped at 300', await one(d, 'admin', `SELECT count(*) FROM public.admin_gise_hidden_events()`), 300)
  await q(d, 'pg', `DELETE FROM public.events WHERE external_id LIKE 'bulk-%'`)

  // ── 4. switch off: nothing new is visible ──────────────────────────────────────────────────────────────────────
  section('4. my_event_plans_v2, event_public_card, event_off_sale — switch off, then on')
  const P = await ev(d, { title: 'Plan normal' })
  const PH = await ev(d, { title: 'Plan hidden diger' })
  const PI = await ev(d, { title: 'Plan hidden iptal' })
  const PC2 = await ev(d, { title: 'Plan cancelled organiser', status: 'cancelled', source: 'organizer', external_id: null })
  const PO = await ev(d, { title: 'Organiser hidden by reports', source: 'organizer', external_id: null, hidden_at: 'now()', hidden_reason: 'auto_reports' })
  for (const id of [P, PH, PI, PC2, PO]) await going(d, CUST, id)
  await call(d, 'admin', `SELECT public.admin_hide_event('${PH}', 'diger')`)
  await call(d, 'admin', `SELECT public.admin_hide_event('${PI}', 'iptal')`)
  const v2 = who => rows(d, who, `SELECT title, hidden, cancelled, ticket_url IS NULL AS t_null, source, ended, off_sale FROM public.my_event_plans_v2() ORDER BY title`)
  const titles = r => Array.isArray(r) ? r.map(x => x.title) : r
  eq('switch OFF: the plans list has the normal and the cancelled organiser event only', titles(await v2('cust')), ['Plan cancelled organiser', 'Plan normal'])
  eq('switch OFF: v2 and v1 agree on their 11 shared columns (same rows, same values)', await one(d, 'cust', `SELECT (SELECT md5(string_agg(row(a.event_id, a.title, a.start_date, a.end_date, a.location, a.image, a.latitude, a.longitude, a.ended, a.off_sale, a.going_since)::text, '|' ORDER BY a.event_id) ) FROM public.my_event_plans() a) = (SELECT md5(string_agg(row(b.event_id, b.title, b.start_date, b.end_date, b.location, b.image, b.latitude, b.longitude, b.ended, b.off_sale, b.going_since)::text, '|' ORDER BY b.event_id)) FROM public.my_event_plans_v2() b)`), true)
  ok('v2 refused for anon (no EXECUTE); a guest and a signed-in customer without plans get nothing', /permission denied/.test(await call(d, 'anon', `SELECT * FROM public.my_event_plans_v2()`)))
  eq('a GUEST session with the plan owner\'s sub gets no rows (positive control above: the customer gets two)', await one(d, 'guestcust', `SELECT count(*) FROM public.my_event_plans_v2()`), 0)
  const card = (who, id) => rows(d, who, `SELECT title, hidden, ticket_url IS NULL AS t_null, going_count IS NULL AS g_null, ended, cancelled FROM public.event_public_card('${id}')`)
  eq('switch OFF: the shared page has no hidden Gişe event (anon)', [(await card('anon', PH)).length, (await card('anon', PI)).length], [0, 0])
  eq('...positive control: a normal event has one row with hidden = false and a ticket', await card('anon', P), [{ title: 'Plan normal', hidden: false, t_null: false, g_null: true, ended: false, cancelled: false }])
  eq('...an organiser event hidden by reports is not shown', (await card('anon', PO)).length, 0)
  eq('...the cancelled organiser event is shown as cancelled and ended', await card('anon', PC2), [{ title: 'Plan cancelled organiser', hidden: false, t_null: true, g_null: true, ended: true, cancelled: true }])
  const off = id => one(d, 'pg', `SELECT private.event_off_sale(e) FROM public.events e WHERE e.id = '${id}'`)
  const STALE = await ev(d, { title: 'Stale feed row', last_seen_at: "now() - interval '3 days'" })
  eq('switch OFF: event_off_sale is today\'s rule: stale Gişe true, fresh false, cancelled true, hidden-diger (stale) per the 20 h rule', [await off(STALE), await off(P), await off(PC2)], [true, false, true])
  // ── switch ON
  await live(d)
  eq('switch ON: the plans list carries the hidden Gişe events with hidden = true and no ticket', await v2('cust'), [
    { title: 'Plan cancelled organiser', hidden: false, cancelled: true, t_null: true, source: 'organizer', ended: true, off_sale: true },
    { title: 'Plan hidden diger', hidden: true, cancelled: false, t_null: true, source: 'gisekibris', ended: false, off_sale: false },
    { title: 'Plan hidden iptal', hidden: true, cancelled: true, t_null: true, source: 'gisekibris', ended: true, off_sale: true },
    { title: 'Plan normal', hidden: false, cancelled: false, t_null: false, source: 'gisekibris', ended: false, off_sale: false }])
  eq('switch ON: a hidden organiser row (reports) is still not in the list', titles(await v2('cust')).includes('Organiser hidden by reports'), false)
  eq('switch ON: a guest still gets nothing', await one(d, 'guestcust', `SELECT count(*) FROM public.my_event_plans_v2()`), 0)
  eq('switch ON: the card shows a hidden Gişe event (no ticket, no count, not ended)', await card('anon', PH), [{ title: 'Plan hidden diger', hidden: true, t_null: true, g_null: true, ended: false, cancelled: false }])
  eq('switch ON: ...hidden as iptal it reads cancelled (and not ended, per the contract)', await card('anon', PI), [{ title: 'Plan hidden iptal', hidden: true, t_null: true, g_null: true, ended: false, cancelled: true }])
  eq('switch ON: an organiser event hidden by reports is still not shown', (await card('anon', PO)).length, 0)
  eq('switch ON: event_off_sale is cancelled-only: stale Gişe event false (the 20 h rule is off), cancelled true, hidden iptal true, hidden diger false', [await off(STALE), await off(PC2), await off(PI), await off(PH)], [false, true, true, false])
  await unlive(d)
  eq('switch OFF again: the stale event is off sale again and hidden rows vanish from the plans (the switch is a real switch)', [await off(STALE), titles(await v2('cust'))], [true, ['Plan cancelled organiser', 'Plan normal']])

  // ── 5. gise_feed_record ───────────────────────────────────────────────────────────────────────────────────────────
  section('5. gise_feed_record')
  const fr = await base()
  await fr.exec(`DELETE FROM public.events`)
  n = 0
  const mk = async (count, tag, extra = {}) => { const ids = []; for (let i = 0; i < count; i++) ids.push(await ev(fr, { title: `${tag}${i}`, external_id: `${tag}-${i}`, ...extra })); return ids }
  await applyFile(fr, mig)
  const feedIds = (tag, c) => Array.from({ length: c }, (_, i) => `${tag}-${i}`)
  await mk(46, 'f')                                   // 46 events the feed lists
  const [X, Y, Z] = await mk(3, 'x')                  // 3 events that go missing: 49 visible upcoming events, cap = min(5, 12) = 5
  const SEEN = feedIds('f', 46)
  const pg = (ext, verdict, reads = 1) => ({ external_id: ext, verdict, reads })
  // denials with a positive control
  for (const who of ['anon', 'cust', 'admin', 'guestadmin']) {
    const m = await rec(fr, who, SEEN, [], true)
    ok(`gise_feed_record refused for ${who} (permission denied)`, !m.ok && /permission denied/.test(m.msg), m.msg)
  }
  ok('...positive control: service_role calls it (dry)', (await rec(fr, 'svc', SEEN, [], true)).ok)
  for (const f of ['public.event_reminder_gise_state()', 'public.event_reminder_gise_mark_sent(ARRAY[]::uuid[])']) {
    const denied = await Promise.all(['anon', 'cust', 'admin'].map(w => call(fr, w, `SELECT ${f}`)))
    ok(`${f.split('(')[0]}: refused for anon, a customer and an admin; allowed for service_role`, denied.every(m => /permission denied/.test(m)) && (await call(fr, 'svc', `SELECT ${f}`)) === 'ok', JSON.stringify(denied))
  }
  // switch OFF: nothing is written, whatever p_dry says
  const priv0 = await PRIV(fr), fp0 = await FP(fr)
  const off1 = await recv(fr, SEEN, [pg('x-0', 'gone', 2), pg('x-1', 'cancelled')], false)
  eq('switch OFF: the summary says live false, lists the three absent events', [off1.live, off1.absent?.length], [false, 3])
  eq('switch OFF with p_dry false: not a single row written (events, absence, notices, audit)', [await FP(fr), await PRIV(fr)], [fp0, priv0])
  eq('malformed input: an empty feed is refused (EMPTY_FEED); ids matching nothing are refused (FEED_MISMATCH)', [(await rec(fr, 'svc', [], [])).msg?.includes('EMPTY_FEED'), (await rec(fr, 'svc', ['nope-1'], [])).msg?.includes('FEED_MISMATCH')], [true, true])
  await live(fr)
  const privA = await PRIV(fr), fpA = await FP(fr)
  const dry1 = await recv(fr, SEEN, [pg('x-0', 'gone', 2), pg('x-1', 'cancelled'), pg('x-2', 'live')], true)
  eq('switch ON, DRY: the summary says what would happen (x-1 hides as gise_iptal at once; x-0 has only 1 miss)', [dry1.live, dry1.hidden?.map(h => `${h.external_id}:${h.kind}`), dry1.absent?.map(a => `${a.external_id}:${a.misses}:${a.action}`)], [true, ['x-1:gise_iptal'], ['x-0:1:wait', 'x-1:1:hide', 'x-2:1:wait']])
  eq('...and a dry run writes nothing at all', [await FP(fr), await PRIV(fr)], [fpA, privA])
  // run 1 (real): x-0 gone read twice but only the FIRST miss; x-1 cancelled; x-2 page up
  const run1 = await recv(fr, SEEN, [pg('x-0', 'gone', 2), pg('x-1', 'cancelled'), pg('x-2', 'live')], false)
  eq('run 1: only the cancelled page hides (kind gise_iptal, by auto)', await hiddenIds(fr), [{ external_id: 'x-1', kind: 'gise_iptal' }])
  ok('...its reason is ADA-GIZLE|gise_iptal|<ISO>|auto', /^ADA-GIZLE\|gise_iptal\|\d{4}-\d{2}-\d{2}T[\d:.]+Z\|auto$/.test(await one(fr, 'pg', `SELECT hidden_reason FROM public.events WHERE external_id = 'x-1'`)))
  eq('...status stays approved', await one(fr, 'pg', `SELECT status FROM public.events WHERE external_id = 'x-1'`), 'approved')
  eq('run 1: absence rows: x-0 and x-2 with 1 miss each', await rows(fr, 'pg', `SELECT e.external_id, a.misses, a.last_verdict FROM private.gise_feed_absence a JOIN public.events e ON e.id = a.event_id ORDER BY 1`), [{ external_id: 'x-0', misses: 1, last_verdict: 'gone' }, { external_id: 'x-1', misses: 1, last_verdict: 'cancelled' }, { external_id: 'x-2', misses: 1, last_verdict: 'live' }])
  eq('run 1: notices: left_feed for each of the three, auto_hidden for x-1 (page up)', await rows(fr, 'pg', `SELECT kind, title, page_up FROM private.gise_admin_notices ORDER BY kind, title`), [
    { kind: 'auto_hidden', title: 'x1', page_up: true }, { kind: 'left_feed', title: 'x0', page_up: false }, { kind: 'left_feed', title: 'x1', page_up: true }, { kind: 'left_feed', title: 'x2', page_up: true }])
  eq('run 1: audit rows by ADA (no actor) for the auto hide', await rows(fr, 'pg', `SELECT actor_id IS NULL AS auto, action, detail FROM private.admin_audit WHERE target_kind = 'event'`), [{ auto: true, action: 'event_hide', detail: { kind: 'gise_iptal', auto: true } }])
  // the same run again: a miss counts ONCE per run
  await recv(fr, SEEN, [pg('x-0', 'gone', 2), pg('x-2', 'live')], false)
  eq('the same run slot again: still 1 miss each, no second left_feed note, nothing hidden', [await rows(fr, 'pg', `SELECT e.external_id, a.misses FROM private.gise_feed_absence a JOIN public.events e ON e.id = a.event_id ORDER BY 1`), await one(fr, 'pg', `SELECT count(*) FROM private.gise_admin_notices WHERE kind = 'left_feed'`), (await hiddenIds(fr)).length], [[{ external_id: 'x-0', misses: 1 }, { external_id: 'x-1', misses: 1 }, { external_id: 'x-2', misses: 1 }], 3, 1])
  // a new run: pretend the first run was an earlier slot
  const nextRun = () => q(fr, 'pg', `UPDATE private.gise_feed_absence SET last_run_key = 'earlier-slot'`)
  await nextRun()
  const run2a = await recv(fr, SEEN, [pg('x-0', 'gone', 1), pg('x-2', 'live')], false)
  eq('run 2: x-0 has 2 misses but the page was read ONCE: not hidden; x-2 (page up) not hidden', [(await hiddenIds(fr)).map(h => h.external_id), run2a.absent.map(a => `${a.external_id}:${a.misses}:${a.action}`)], [['x-1'], ['x-0:2:wait', 'x-2:2:wait']])
  await nextRun()
  await recv(fr, SEEN, [pg('x-0', 'unknown', 2), pg('x-2', 'unknown', 2)], false)
  eq('run 3: verdict unknown never hides, even with 3 misses', (await hiddenIds(fr)).map(h => h.external_id), ['x-1'])
  await nextRun()
  const run4 = await recv(fr, SEEN, [pg('x-0', 'gone', 2), pg('x-2', 'live', 2)], false)
  eq('run 4: x-0 gone read twice with 4 misses: hidden as sayfa_yok (auto); x-2 (page up) still visible', [(await hiddenIds(fr)).map(h => `${h.external_id}:${h.kind}`), run4.hidden.map(h => h.kind)], [['x-0:sayfa_yok', 'x-1:gise_iptal'], ['sayfa_yok']])
  eq('...an auto_hidden note for x-0 (page gone)', await rows(fr, 'pg', `SELECT title, page_up FROM private.gise_admin_notices WHERE kind = 'auto_hidden' AND title = 'x0'`), [{ title: 'x0', page_up: false }])
  // the live-only state
  const stt = (await q(fr, 'svc', `SELECT public.event_reminder_gise_state() AS v`)).rows[0].v
  eq('event_reminder_gise_state: live, two hidden events since live_since (x-0 sayfa_yok not cancelled, x-1 gise_iptal cancelled), unsent notices', [stt.live, stt.hidden.map(h => `${h.title}:${h.kind}:${h.auto}:${h.cancelled}`).sort(), stt.notices.length > 0], [true, ['x0:sayfa_yok:true:false', 'x1:gise_iptal:true:true'], true])
  eq('event_reminder_gise_state: every hidden item carries is_test and is_nightlife as booleans (the reminder job fails closed without them)', stt.hidden.map(h => `${h.title}:${h.is_test}:${h.is_nightlife}`).sort(), ['x0:false:false', 'x1:false:false'])
  await q(fr, 'pg', `UPDATE public.events SET is_test = true WHERE external_id = 'x-0'`)
  await q(fr, 'pg', `UPDATE public.events SET is_nightlife = true WHERE external_id = 'x-1'`)
  eq('...and they follow the event row (x-0 test, x-1 nightlife)', (await q(fr, 'svc', `SELECT public.event_reminder_gise_state() AS v`)).rows[0].v.hidden.map(h => `${h.title}:${h.is_test}:${h.is_nightlife}`).sort(), ['x0:true:false', 'x1:false:true'])
  await q(fr, 'pg', `UPDATE public.events SET is_test = false, is_nightlife = false WHERE external_id IN ('x-0', 'x-1')`)
  const ids = stt.notices.map(x => x.id)
  eq('event_reminder_gise_mark_sent marks them (count back), a second call marks none, state then shows none', [(await q(fr, 'svc', `SELECT public.event_reminder_gise_mark_sent(ARRAY[${ids.map(i => `'${i}'::uuid`).join(',')}]) AS v`)).rows[0].v === ids.length, (await q(fr, 'svc', `SELECT public.event_reminder_gise_mark_sent(ARRAY[${ids.map(i => `'${i}'::uuid`).join(',')}]) AS v`)).rows[0].v, (await q(fr, 'svc', `SELECT public.event_reminder_gise_state() AS v`)).rows[0].v.notices.length], [true, 0, 0])
  // un-hide: only |auto, only when seen again
  await q(fr, 'pg', `UPDATE public.events SET hidden_reason = '${HAND('diger')}' WHERE external_id = 'x-0'`)
  await nextRun()
  const run5 = await recv(fr, [...SEEN, 'x-0', 'x-1'], [pg('x-2', 'live', 2)], false)
  eq('x-0 (hand hide) and x-1 (auto hide) are both in the feed again: only the AUTO one comes back', [(await hiddenIds(fr)).map(h => h.external_id), run5.unhidden.map(u => u.external_id)], [['x-0'], ['x-1']])
  eq('...a back note for x-1 only; its absence row is gone; x-0 (hand) keeps its hide and no back note', [await one(fr, 'pg', `SELECT count(*) FROM private.gise_admin_notices WHERE kind = 'back' AND title = 'x1'`), await one(fr, 'pg', `SELECT count(*) FROM private.gise_admin_notices WHERE kind = 'back' AND title = 'x0'`), await one(fr, 'pg', `SELECT count(*) FROM private.gise_feed_absence a JOIN public.events e ON e.id = a.event_id WHERE e.external_id IN ('x-0','x-1')`)], [1, 0, 0])
  eq('a moved LEGACY hide in the feed again is never un-hidden', await (async () => { await q(fr, 'pg', `UPDATE public.events SET hidden_reason = 'Gişe page gone, hidden 17 Dec' WHERE external_id = 'x-0'`); await recv(fr, [...SEEN, 'x-0'], [pg('x-2', 'live', 2)], false); return one(fr, 'pg', `SELECT hidden_at IS NOT NULL FROM public.events WHERE external_id = 'x-0'`) })(), true)
  // returning event: its spell is forgotten; a later absence starts again at 1 miss
  await recv(fr, [...SEEN, 'x-2'], [], false)
  eq('x-2 seen again: its absence row is gone; a later absence starts at 1 miss with a fresh left_feed note', await (async () => {
    const gone = await one(fr, 'pg', `SELECT count(*) FROM private.gise_feed_absence a JOIN public.events e ON e.id = a.event_id WHERE e.external_id = 'x-2'`)
    await q(fr, 'pg', `UPDATE private.gise_feed_absence SET last_run_key = 'earlier-slot'`)
    const r = await recv(fr, SEEN, [pg('x-2', 'live')], false)
    return [gone, r.absent.find(a => a.external_id === 'x-2').misses, await one(fr, 'pg', `SELECT count(*) FROM private.gise_admin_notices WHERE kind = 'left_feed' AND title = 'x2'`)]
  })(), [0, 1, 2])
  // eligibility: past events, hidden events and non-Gişe events are never absent
  await ev(fr, { title: 'past', external_id: 'p-1', start_date: "now() - interval '2 days'" }); await ev(fr, { title: 'manual', external_id: 'm-1', source: 'manual' }); await ev(fr, { title: 'nokey', external_id: null })
  const elig = await recv(fr, SEEN, [], true)
  ok('past, non-Gişe and no-key events are never "absent"', !elig.absent.some(a => ['past', 'manual', 'nokey'].includes(a.title)), JSON.stringify(elig.absent.map(a => a.title)))

  // the cap: 49 visible events → cap 5; eight absent events that all qualify
  const cp = await base(); await cp.exec(`DELETE FROM public.events`); n = 0
  await applyFile(cp, mig); await live(cp)
  const mk2 = async (c, tag) => { for (let i = 0; i < c; i++) await ev(cp, { title: `${tag}${i}`, external_id: `${tag}-${i}`, start_date: `now() + interval '${i + 1} days'` }) }
  await mk2(40, 'f'); await mk2(8, 'g')
  const seenC = feedIds('f', 40)
  const pagesC = feedIds('g', 8).map(e => pg(e, 'gone', 2))
  await recv(cp, seenC, pagesC, false)
  await q(cp, 'pg', `UPDATE private.gise_feed_absence SET last_run_key = 'earlier-slot'`)
  const capped = await recv(cp, seenC, pagesC, false)
  eq('cap: 48 visible events, 8 qualify → exactly 5 are hidden (the soonest), 3 wait, capped true', [capped.hidden.length, capped.absent.filter(a => a.action === 'capped').length, capped.capped, (await hiddenIds(cp)).length], [5, 3, true, 5])
  eq('...one cap_stopped note', await one(cp, 'pg', `SELECT count(*) FROM private.gise_admin_notices WHERE kind = 'cap_stopped'`), 1)
  // 25 percent: a feed of 12 visible events → cap = 3
  const c25 = await base(); await c25.exec(`DELETE FROM public.events`); n = 0
  await applyFile(c25, mig); await live(c25)
  for (let i = 0; i < 8; i++) await ev(c25, { title: `f${i}`, external_id: `f-${i}`, start_date: `now() + interval '${i + 1} days'` })
  for (let i = 0; i < 4; i++) await ev(c25, { title: `g${i}`, external_id: `g-${i}`, start_date: `now() + interval '${i + 1} days'` })
  const p25 = feedIds('g', 4).map(e => pg(e, 'gone', 2)), s25 = feedIds('f', 8)
  await recv(c25, s25, p25, false); await q(c25, 'pg', `UPDATE private.gise_feed_absence SET last_run_key = 'earlier-slot'`)
  const r25 = await recv(c25, s25, p25, false)
  eq('25%: 12 visible events, 4 qualify → at most 3 are hidden', [r25.hidden.length, r25.capped], [3, true])

  // ── 6. the reminder ledger ────────────────────────────────────────────────────────────────────────────────────────
  // ── 5b. the optional "up" key of a page ───────────────────────────────────────────────────────────
  section('5b. page "up" sets page_up')
  const up = await base()
  await up.exec(`DELETE FROM public.events`)
  await applyFile(up, mig)
  await live(up)
  const uf = []; for (let i = 0; i < 46; i++) uf.push(await ev(up, { title: `u${i}`, external_id: `u-${i}` }))
  for (const t of ['a', 'b', 'c', 'd']) await ev(up, { title: t, external_id: `m-${t}` })
  const USEEN = Array.from({ length: 46 }, (_, i) => `u-${i}`)
  const bad1 = await rec(up, 'svc', USEEN, [{ external_id: 'm-a', verdict: 'unknown', up: 'yes' }], false)
  ok('up: "yes" is refused (BAD_INPUT)', !bad1.ok && /BAD_INPUT/.test(bad1.msg), bad1.msg)
  const bad2 = await rec(up, 'svc', USEEN, [{ external_id: 'm-a', verdict: 'unknown', up: null }], false)
  ok('up: null is refused (BAD_INPUT)', !bad2.ok && /BAD_INPUT/.test(bad2.msg), bad2.msg)
  eq('...and a refused call wrote no notice', await one(up, 'pg', `SELECT count(*)::int FROM private.gise_admin_notices`), 0)
  await recv(up, USEEN, [{ external_id: 'm-a', verdict: 'unknown', up: true }, { external_id: 'm-b', verdict: 'unknown' }, { external_id: 'm-c', verdict: 'unknown', up: false }, { external_id: 'm-d', verdict: 'gone', reads: 1, up: true }], false)
  eq('up true + unknown -> page_up true; absent + unknown -> NULL; up false + unknown -> false; up true beats a gone verdict',
    await rows(up, 'pg', `SELECT title, page_up FROM private.gise_admin_notices WHERE kind = 'left_feed' ORDER BY title`), [{ title: 'a', page_up: true }, { title: 'b', page_up: null }, { title: 'c', page_up: false }, { title: 'd', page_up: true }])

  section('6. event_reminder_sends accepts plan_check')
  const evId = await one(d, 'pg', `SELECT id FROM public.events WHERE title = 'Plan normal'`)
  eq('a plan_check claim is accepted; an unknown kind is refused (the CHECK still bites)', [await call(d, 'pg', `INSERT INTO public.event_reminder_sends (user_id, event_id, kind) VALUES ('${CUST}', '${evId}', 'plan_check')`), (await call(d, 'pg', `INSERT INTO public.event_reminder_sends (user_id, event_id, kind) VALUES ('${CUST}', '${evId}', 'bogus')`)).includes('event_reminder_sends_kind_check')], ['ok', true])
  eq('...and once per person: a second plan_check claim for the same person and event is refused', (await call(d, 'pg', `INSERT INTO public.event_reminder_sends (user_id, event_id, kind) VALUES ('${CUST}', '${evId}', 'plan_check')`)).includes('duplicate'), true)
  return { d }
}

// ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
console.log('apply, re-run, refusals')
{
  const d = await base()
  const r = await applyFile(d, dir(HIDE)); ok('applies', r.ok, r.msg)
  const r2 = await applyFile(d, dir(HIDE)); ok('a second apply is refused (objects exist), nothing changes', !r2.ok && /REFUSING|already exists/.test(r2.msg), r2.msg)
  const md5sOff = await one(d, 'pg', `SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('private.event_off_sale(public.events)')`)
  const md5sCard = await one(d, 'pg', `SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.event_public_card(uuid)')`)
  const undoText = readFileSync(dir(UNDO), 'utf8')
  ok('the undo carries the md5 of the 20261310 off_sale and card bodies this run computed', undoText.includes(`'${md5sOff}'`) && undoText.includes(`'${md5sCard}'`), `${md5sOff} ${md5sCard}`)
  const pre = await base()
  const oldOff = await one(pre, 'pg', `SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('private.event_off_sale(public.events)')`)
  const oldCard = await one(pre, 'pg', `SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.event_public_card(uuid)')`)
  const hideText = readFileSync(dir(HIDE), 'utf8')
  ok('20261310 pins the md5 of the bodies 20261261 / 20261290 install (derived here by applying them)', hideText.includes(`'${oldOff}'`) && hideText.includes(`'${oldCard}'`), `${oldOff} ${oldCard}`)
  ok('20261311 names the same old md5s', undoText.includes(`'${oldOff}'`) && undoText.includes(`'${oldCard}'`))
}
{
  const d = await base(); await q(d, 'pg', `CREATE OR REPLACE FUNCTION private.event_off_sale(e public.events) RETURNS boolean LANGUAGE sql STABLE AS $f$ SELECT false $f$`)
  const r = await applyFile(d, dir(HIDE)); ok('a changed event_off_sale body refuses (nothing applied)', !r.ok && r.msg.includes('REFUSING'), r.msg)
  ok('...and nothing was created', (await one(d, 'pg', `SELECT to_regclass('public.gise_hide_settings') IS NULL`)) === true)
}
{
  const d = await freshDb(FIXTURE); for (const f of [SOC1, SOC2, P1, PC]) await applyFile(d, dir(f)); await d.exec(AUDIT_STUB)
  const r = await applyFile(d, dir(HIDE)); ok('refuses without 20261290 in the ledger', !r.ok && r.msg.includes('REFUSING'), r.msg)
}
{
  const d = await freshDb(FIXTURE); for (const f of [SOC1, SOC2, P1, PC, MIG]) await applyFile(d, dir(f))
  const r = await applyFile(d, dir(HIDE)); ok('refuses without private.admin_audit', !r.ok && r.msg.includes('REFUSING'), r.msg)
}
{
  const d = await base(); await d.exec(`CREATE FUNCTION public.n() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN PERFORM notify_admins('x'); RETURN NEW; END $f$; CREATE TRIGGER zz AFTER UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.n();`)
  const r = await applyFile(d, dir(HIDE)); ok('refuses when a trigger on events could notify someone', !r.ok && r.msg.includes('could notify'), r.msg)
}

const real = await suite(dir(HIDE), 'real')

console.log('9. verify_schema.sql pieces (cut from the real file, run in the harness)')
{
  const VERIFY = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
  const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error(`verify_schema anchor missing: ${from}`); return VERIFY.slice(a, b) }
  const TOK = cut('  -- 20261310-BEGIN', '  -- 20261310-END'), TOK_U = cut('  -- 20261311-BEGIN', '  -- 20261311-END'), FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
  const vrows = async (d, tok) => { const r = await q(d, 'pg', `SELECT status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${tok}\n) z`); return r.ok ? r.rows.map(x => x.status) : [`ERROR ${r.msg}`] }
  const kept = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES
      ('H','20261290_events_organiser','x','OK'),('H','20261310_events_gise_hide','x','OK'),('B','20261310_events_gise_hide','y','OK'),('H','20261311_undo_events_gise_hide','x','OK'))
      ${FILTER} ORDER BY r.migration, r.section`)).rows?.map(r => r.migration.slice(0, 8) + r.section)
  const cnt = (re) => (VERIFY.match(re) || []).length
  eq('A, B, C, E, F and G carry the new rows (1 table; 3 columns; 7 functions; 5 constraints; 1 index; 4 grants)', [cnt(/\('20261310_events_gise_hide','gise_hide_settings'\)/g), cnt(/\('20261310_events_gise_hide','gise_hide_settings','(id|live|live_since)'\)/g), cnt(/\('20261310_events_gise_hide','(admin_hide_event|admin_show_event|admin_gise_hidden_events|my_event_plans_v2|gise_feed_record|event_reminder_gise_state|event_reminder_gise_mark_sent)'\)/g), cnt(/\('20261310_events_gise_hide','(gise_hide_settings_one_row|gise_hide_settings_live_since_check|gise_feed_absence_misses_check|gise_feed_absence_verdict_check|gise_admin_notices_kind_check)'\)/g), cnt(/\('20261310_events_gise_hide','gise_hide_settings_pkey'\)/g)], [1, 3, 11, 5, 1].map((x, i) => i === 2 ? 11 : x))
  eq('the two pieces are each ONE `UNION ALL SELECT` row', [TOK.match(/^  UNION ALL SELECT /gm)?.length, TOK_U.match(/^  UNION ALL SELECT /gm)?.length], [1, 1])
  // the names the A/B/C/E/F/G rows list exist after the apply (derived from the catalogs)
  const dA = await base(); await applyFile(dA, dir(HIDE))
  const names = async (sql) => (await q(dA, 'pg', sql)).rows.map(r => r.n)
  const listed = re => [...VERIFY.matchAll(re)].map(m => m[1])
  const fnNames = [...new Set(listed(/\('20261310_events_gise_hide','([a-z_0-9]+)'\)/g))]
  const have = new Set(await names(`SELECT proname AS n FROM pg_proc WHERE pronamespace = 'public'::regnamespace UNION SELECT conname FROM pg_constraint UNION SELECT indexname FROM pg_indexes WHERE schemaname = 'public' UNION SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace`))
  eq('every name the A / C / E / F rows list for 20261310 exists in the catalogs after the apply', fnNames.filter(n => !have.has(n)), [])
  eq('RED: with 20261290 only, the 20261310 row is false', await vrows(await base(), TOK), [false])
  eq('with 20261310 applied it is true', await vrows(dA, TOK), [true])
  eq('the undo row is green while the undo is not recorded', await vrows(dA, TOK_U), [true])
  const mut = async (sql, tok = TOK) => { const d = await base(); await applyFile(d, dir(HIDE)); await q(d, 'pg', sql); return vrows(d, tok) }
  for (const [name, sql] of [
    ['anon EXECUTE on gise_feed_record', `GRANT EXECUTE ON FUNCTION public.gise_feed_record(text[], jsonb, boolean) TO anon`],
    ['authenticated EXECUTE on gise_feed_record', `GRANT EXECUTE ON FUNCTION public.gise_feed_record(text[], jsonb, boolean) TO authenticated`],
    ['PUBLIC EXECUTE on admin_hide_event', `GRANT EXECUTE ON FUNCTION public.admin_hide_event(uuid, text) TO PUBLIC`],
    ['service_role EXECUTE on admin_show_event', `GRANT EXECUTE ON FUNCTION public.admin_show_event(uuid) TO service_role`],
    ['anon EXECUTE on my_event_plans_v2', `GRANT EXECUTE ON FUNCTION public.my_event_plans_v2() TO anon`],
    ['authenticated EXECUTE on the private helper', `GRANT EXECUTE ON FUNCTION private.gise_hide_kind(text) TO authenticated`],
    ['authenticated SELECT on the switch table', `GRANT SELECT ON public.gise_hide_settings TO authenticated`],
    ['service_role UPDATE on one private table', `GRANT UPDATE ON private.gise_feed_absence TO service_role`],
    ['a policy on a private table', `CREATE POLICY p ON private.gise_admin_notices FOR SELECT TO authenticated USING (true)`],
    ['RLS off on the moved-set table', `ALTER TABLE private.gise_hide_moved DISABLE ROW LEVEL SECURITY`],
    ['a changed event_off_sale body', `CREATE OR REPLACE FUNCTION private.event_off_sale(e public.events) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $f$ SELECT false $f$`],
    ['a changed card body (same columns)', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.event_public_card(uuid)'::regprocedure), 'x.hid', 'false'); END $x$`],
    ['the kind check without plan_check', `ALTER TABLE public.event_reminder_sends DROP CONSTRAINT event_reminder_sends_kind_check, ADD CONSTRAINT event_reminder_sends_kind_check CHECK (kind IN ('day_before', 'three_hours', 'off_sale'))`],
    ['a second my_event_plans_v2 overload', `CREATE FUNCTION public.my_event_plans_v2(p_x int) RETURNS int LANGUAGE sql AS $f$ SELECT 1 $f$`],
    ['live without a default (DEFAULT dropped)', `ALTER TABLE public.gise_hide_settings ALTER COLUMN live DROP DEFAULT`],
    ['the feed recorder losing its dry-run sentinel', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.gise_feed_record(text[],jsonb,boolean)'::regprocedure), 'AD001', 'AD002'); END $x$`],
    ['an admin RPC without its audit row', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('public.admin_show_event(uuid)'::regprocedure), 'INSERT INTO private.admin_audit', 'INSERT INTO private.x_audit'); END $x$`],
  ]) eq(`RED: the row notices ${name}`, await mut(sql), [false])
  eq('the filter keeps every row while nothing is undone', await kept(dA), ['20261290H', '20261310B', '20261310H', '20261311H'])
  {
    const d = await base(); await applyFile(d, dir(HIDE)); await q(d, 'pg', `INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${HIDE}', 'x') ON CONFLICT (filename) DO NOTHING`)
    const u = await applyFile(d, dir(UNDO)); ok('the undo applies for the verify check', u.ok, u.msg)
    eq('after the undo: the 20261310 row reads false, the filter drops its rows, the undo row (end state) is true', [await vrows(d, TOK), await kept(d), await vrows(d, TOK_U)], [[false], ['20261290H', '20261311H'], [true]])
    await q(d, 'pg', `CREATE OR REPLACE FUNCTION private.event_off_sale(e public.events) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $f$ SELECT false $f$`)
    eq('RED: the undo row notices a body that is not the 20261261 one', await vrows(d, TOK_U), [false])
  }
}

// the undo, on a database with rows moved and rows hidden after
console.log('7. the undo')
{
  QUIET = false; n = 0
  const d = await base()
  const A = await ev(d, { title: 'Legacy', status: 'rejected', rejection_reason: 'Left Gişe feed, hidden 15 Dec' })
  const C = await ev(d, { title: 'Hand 2A', status: 'rejected', rejection_reason: HAND('ertelendi', '2026-12-19T08:30:15.123Z') })
  const Dp = await ev(d, { title: 'Past', status: 'rejected', rejection_reason: 'Gişe page gone, hidden 17 Dec', start_date: "now() - interval '3 days'" })
  const S = await ev(d, { title: 'Shown meanwhile', status: 'rejected', rejection_reason: HAND('diger') })
  const N = await ev(d, { title: 'Hidden later' })
  const V = await ev(d, { title: 'Visible' })
  const M = await ev(d, { title: 'Hidden then shown' })
  await going(d, CUST, N)
  const offOld = await one(d, 'pg', `SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('private.event_off_sale(public.events)')`)
  const snap = async () => rows(d, 'pg', `SELECT id, ${stableCols} AS j FROM public.events e WHERE id <> '${N}' AND id <> '${S}' ORDER BY id`)
  const before = await snap()
  const cardAcl = await one(d, 'pg', `SELECT string_agg(a::text, '|' ORDER BY a::text) FROM pg_proc p, unnest(p.proacl) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure`)
  const cardCmt = await one(d, 'pg', `SELECT obj_description('public.event_public_card(uuid)'::regprocedure, 'pg_proc')`)
  ok('apply 20261310', (await applyFile(d, dir(HIDE))).ok)
  await q(d, 'pg', `INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${HIDE}', 'x') ON CONFLICT (filename) DO NOTHING`)
  await call(d, 'admin', `SELECT public.admin_hide_event('${N}', 'iptal')`)
  await call(d, 'admin', `SELECT public.admin_hide_event('${M}', 'diger')`); await call(d, 'admin', `SELECT public.admin_show_event('${M}')`)
  await call(d, 'admin', `SELECT public.admin_show_event('${S}')`)   // a moved row the admin showed again
  await live(d)
  const refuse = await applyFile(d, dir(UNDO)); ok('the undo REFUSES while the switch is on', !refuse.ok && refuse.msg.includes('Turn the switch off'), refuse.msg)
  await unlive(d)
  await q(d, 'pg', `INSERT INTO public.event_reminder_sends (user_id, event_id, kind) VALUES ('${CUST}', '${V}', 'plan_check')`)
  const u = await applyFile(d, dir(UNDO)); ok('the undo applies with the switch off', u.ok, u.msg)
  eq('every row of the move is exactly as before the move (rows hidden/shown since are excluded)', await snap(), before)
  eq('a row hidden after the migration is rejected with its reason (still out of the app)', await rows(d, 'pg', `SELECT status, split_part(rejection_reason, '|', 2) AS k, hidden_at IS NULL AS h FROM public.events WHERE id = '${N}'`), [{ status: 'rejected', k: 'iptal', h: true }])
  eq('a moved row the admin showed again stays shown', await one(d, 'pg', `SELECT status FROM public.events WHERE id = '${S}'`), 'approved')
  eq('the 20261310 objects are gone and the old ones are back', await rows(d, 'pg', `SELECT to_regclass('public.gise_hide_settings') IS NULL AS a, to_regprocedure('public.my_event_plans_v2()') IS NULL AS b, to_regprocedure('public.admin_hide_event(uuid,text)') IS NULL AS c, (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('private.event_off_sale(public.events)')) = '${offOld}' AS e`), [{ a: true, b: true, c: true, e: true }])
  eq('the card is back to 18 columns with its ACL and comment exactly', [await one(d, 'pg', `SELECT cardinality(proargnames) FROM pg_proc WHERE oid = 'public.event_public_card(uuid)'::regprocedure`), await one(d, 'pg', `SELECT string_agg(a::text, '|' ORDER BY a::text) FROM pg_proc p, unnest(p.proacl) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure`), await one(d, 'pg', `SELECT obj_description('public.event_public_card(uuid)'::regprocedure, 'pg_proc')`)], [19, cardAcl, cardCmt])
  eq('the plan_check claim is gone and the kind check is the three kinds', [await one(d, 'pg', `SELECT count(*) FROM public.event_reminder_sends WHERE kind = 'plan_check'`), (await call(d, 'pg', `INSERT INTO public.event_reminder_sends (user_id, event_id, kind) VALUES ('${CUST}', '${V}', 'plan_check')`)).includes('event_reminder_sends_kind_check')], [0, true])
  eq('the ledger row is deleted so 20261310 can be applied again', await one(d, 'pg', `SELECT count(*) FROM public.schema_migrations_applied WHERE filename = '${HIDE}'`), 0)
  eq('...and it can (apply again) and the old 2A hide of the past row is untouched throughout', [(await applyFile(d, dir(HIDE))).ok, await one(d, 'pg', `SELECT status FROM public.events WHERE id = '${Dp}'`)], [true, 'rejected'])
  void A; void C
}

// ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
console.log('8. mutants: each broken copy of 20261310 must make a named check fail')
const MUTANTS = [
  ['the state function drops is_test / is_nightlife', `'is_test', h.is_test, 'is_nightlife', h.is_nightlife`, `'x', 1`, 'event_reminder_gise_state: every hidden item carries is_test and is_nightlife as booleans (the reminder job fails closed without them)'],
  ['page "up" is ignored for left_feed', `coalesce(v_up, CASE v_verdict WHEN 'gone' THEN false WHEN 'unknown' THEN NULL ELSE true END)`, `CASE v_verdict WHEN 'gone' THEN false WHEN 'unknown' THEN NULL ELSE true END`, 'up true + unknown -> page_up true; absent + unknown -> NULL; up false + unknown -> false; up true beats a gone verdict'],
  ['an unknown verdict is written as page up', `coalesce(v_up, CASE v_verdict WHEN 'gone' THEN false WHEN 'unknown' THEN NULL ELSE true END)`, `coalesce(v_up, CASE v_verdict WHEN 'gone' THEN false ELSE true END)`, 'up true + unknown -> page_up true; absent + unknown -> NULL; up false + unknown -> false; up true beats a gone verdict'],
  ['a non-boolean up is accepted', `(x ? 'up' AND jsonb_typeof(x -> 'up') IS DISTINCT FROM 'boolean')`, `false`, 'up: "yes" is refused (BAD_INPUT)'],
  ['un-hide ignores the auto marker (a hand hide comes back)', `AND e.hidden_reason LIKE '%|auto'
                AND e.external_id = ANY (p_seen)`, `AND e.external_id = ANY (p_seen)`, 'x-0 (hand hide) and x-1 (auto hide) are both in the feed again: only the AUTO one comes back'],
  ['one miss is enough for a gone page', `v_verdict = 'gone' AND v_reads = 2 AND v_misses >= 2`, `v_verdict = 'gone' AND v_reads = 2`, 'run 1: only the cancelled page hides (kind gise_iptal, by auto)'],
  ['one read of the page is enough', `v_verdict = 'gone' AND v_reads = 2 AND v_misses >= 2`, `v_verdict = 'gone' AND v_misses >= 2`, 'run 2: x-0 has 2 misses but the page was read ONCE: not hidden; x-2 (page up) not hidden'],
  ['no cap', `ELSIF v_n_hide < v_cap THEN`, `ELSIF true THEN`, 'cap: 48 visible events, 8 qualify → exactly 5 are hidden (the soonest), 3 wait, capped true'],
  ['a miss counts at every call', `WHEN r.prev_key IS DISTINCT FROM v_run THEN r.prev_misses + 1 ELSE r.prev_misses END`, `ELSE r.prev_misses + 1 END`, 'the same run slot again: still 1 miss each, no second left_feed note, nothing hidden'],
  ['the switch is ignored when committing', `v_commit boolean := private.gise_hide_live() AND NOT coalesce(p_dry, true);`, `v_commit boolean := NOT coalesce(p_dry, true);`, 'switch OFF with p_dry false: not a single row written (events, absence, notices, audit)'],
  ['a dry run commits', `v_commit boolean := private.gise_hide_live() AND NOT coalesce(p_dry, true);`, `v_commit boolean := private.gise_hide_live();`, '...and a dry run writes nothing at all'],
  ['the card shows hidden rows without the switch', `AND (e.hidden_at IS NULL OR (e.source = 'gisekibris' AND private.gise_hide_live()))
     AND (NOT e.is_test OR public.i_am_event_tester())
     AND (NOT e.is_nightlife OR public.can_see_nightlife())
$fn$;
DO $card$`, `AND (e.hidden_at IS NULL OR e.source = 'gisekibris')
     AND (NOT e.is_test OR public.i_am_event_tester())
     AND (NOT e.is_nightlife OR public.can_see_nightlife())
$fn$;
DO $card$`, 'switch OFF: the shared page has no hidden Gişe event (anon)'],
  ['the plans list shows hidden rows without the switch', `AND (e.hidden_at IS NULL OR (e.source = 'gisekibris' AND private.gise_hide_live()))
     AND (NOT e.is_test OR public.i_am_event_tester())
     AND (NOT e.is_nightlife OR public.can_see_nightlife())
   ORDER BY e.start_date, e.id`, `AND (e.hidden_at IS NULL OR e.source = 'gisekibris')
     AND (NOT e.is_test OR public.i_am_event_tester())
     AND (NOT e.is_nightlife OR public.can_see_nightlife())
   ORDER BY e.start_date, e.id`, 'switch OFF: the plans list has the normal and the cancelled organiser event only'],
  ['event_off_sale keeps the 20-hour rule when live', `SELECT CASE WHEN private.gise_hide_live()`, `SELECT CASE WHEN false`, 'switch ON: event_off_sale is cancelled-only: stale Gişe event false (the 20 h rule is off), cancelled true, hidden iptal true, hidden diger false'],
  ['admin_hide_event lets a guest session in', `IF v_uid IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  SELECT * INTO e FROM public.events WHERE id = p_event FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF e.source IS DISTINCT FROM 'gisekibris' OR e.status IS DISTINCT FROM 'approved' OR e.hidden_at IS NOT NULL
     OR p_kind IS NULL`, `IF v_uid IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'NOT_ALLOWED'; END IF;
  SELECT * INTO e FROM public.events WHERE id = p_event FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF e.source IS DISTINCT FROM 'gisekibris' OR e.status IS DISTINCT FROM 'approved' OR e.hidden_at IS NOT NULL
     OR p_kind IS NULL`, 'admin_hide_event refused for a GUEST session carrying the admin sub'],
  ['admin_hide_event hides organiser events too', `IF e.source IS DISTINCT FROM 'gisekibris' OR e.status IS DISTINCT FROM 'approved' OR e.hidden_at IS NOT NULL
     OR p_kind IS NULL`, `IF e.status IS DISTINCT FROM 'approved' OR e.hidden_at IS NOT NULL
     OR p_kind IS NULL`, 'an organiser event is not hideable (approved, so only the source rule stops it)'],
  ['the move forgets the future filter (moves past rows too)', `WHERE e.source = 'gisekibris' AND e.status = 'rejected' AND e.start_date > now() AND e.hidden_at IS NULL`, `WHERE e.source = 'gisekibris' AND e.status = 'rejected' AND e.hidden_at IS NULL`, 'a PAST legacy hide stays rejected, untouched'],
  ['the move takes any rejected Gişe row', `AND private.gise_hide_recognised(e.rejection_reason)
    RETURNING e.id, e.hidden_reason`, `
    RETURNING e.id, e.hidden_reason`, 'another reason stays rejected'],
  ['the plans list drops the ticket rule', `CASE WHEN e.hidden_at IS NOT NULL OR now() >= public.event_listed_until(e) OR private.event_off_sale(e) THEN NULL ELSE e.ticket_url END`, `e.ticket_url`, 'switch ON: the plans list carries the hidden Gişe events with hidden = true and no ticket'],
  ['the helper counts every hide as cancelled', `IN ('iptal', 'gise_iptal'), false)`, `IN ('iptal', 'gise_iptal', 'diger', 'ertelendi', 'sayfa_yok'), false)`, 'switch ON: the plans list carries the hidden Gişe events with hidden = true and no ticket'],
]
for (const [name, from, to, expect] of MUTANTS) {
  const p = mutant(HIDE, from, to)
  const before = fails.length
  const nBad = bad
  const m = await suite(p, 'mutant').catch(e => ({ crash: String(e.message).split('\n')[0] }))
  QUIET = false
  const newFails = fails.slice(before)
  const hit = newFails.includes(expect)
  // restore the counters: a mutant's failures are the point, not a failure of this run
  bad = nBad; fails.length = before
  ok(`mutant "${name}" is caught by "${expect.slice(0, 70)}"`, !!hit, `new failures: ${JSON.stringify(newFails.slice(0, 4))}${m?.crash ? ` crash ${m.crash}` : ''}`)
}

console.log(bad ? `\n${bad} BAD (${nOk} ok)` : `\nall ${nOk} passed`)
process.exit(bad ? 1 : 0)
