// Partner names in the daily-health push (20261253): the item flag in the vocabulary, the validator's item key, the named labels,
// the renderer's partner lookup (active only, sanitized, cut at 30, {days}), the watchdog's code:kind:item signature and the
// recorder keeping an item list, against a Supabase-shaped Postgres (scripts/lib/daily-health-chain.mjs; PGlite = PostgreSQL 18,
// prod is older). By hand: node scripts/test-daily-health-item-names-sql.mjs   (npm run daily-health:checks:sql:test runs it too)
// Chain: 20261205 -> 20261210 -> 20261211 -> 20261218 -> 20261250 -> 20261253, as supabase-migrate applies them.
// Evidence of: the file's own in-transaction assertions run clean, every observation below, and each red-first mutant of the
// file changes at least one observation (or the file refuses). NOT evidence of: the real eatery_partners rows, pg_cron / pg_net,
// PG 17 renderings, PostgREST.
import assert from 'node:assert/strict'
import { freshDb, asRole } from './migration-harness.mjs'
import { SEED, ADMIN, read, run, build, A, B, C, D, E, R1 } from './lib/daily-health-chain.mjs'

let fail = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: ${JSON.stringify(got)}${ok ? '' : `  WANT ${JSON.stringify(want)}`}`)
}
const strip = s => s.replace(/^NOTIFY pgrst.*$/m, '')

const NOW = '2026-12-01 05:07:00+00'
const NOW2 = '2026-12-02 05:07:00+00'
const item = (code, extra = {}, kind = 'ada') => ({ check: 'eatery_menu', code, kind, ...(kind === 'outside' ? { since: '2026-11-29' } : {}), ...extra })
const MENU = { at: '2026-10-30' }
const sqlj = v => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`

// one observation battery: everything the new behaviour must do, as plain values
const observe = async db => {
  const q = async sql => (await db.query(sql)).rows
  await db.exec(`INSERT INTO public.eatery_partners (slug, name, is_active) VALUES
    ('other-cafe', 'Other Cafe', true),
    ('name-30', repeat('b', 30), true), ('name-31', repeat('c', 31), true), ('name-long', repeat('Abcdefghij', 4), true),
    ('name-uni', repeat('ş', 31), true), ('nl-name', E'Line\\nBreak\\r\\x01X', true), ('pad-nl', E'\\n Pad \\n', true),
    ('blank-name', E' \\n ', true), ('brace-name', 'A{days}B{item}C', true),
    ('mention-url', 'Cafe @x https://evil.example/y', true), ('bidi-name', 'A' || chr(8238) || 'B' || chr(8232) || 'C', true), ('symbols-only', '@@@ ...', true)
    ON CONFLICT (slug) DO UPDATE SET name = excluded.name, is_active = excluded.is_active`)
  const txt = async (items, now = NOW, max = null) => (await q(`SELECT public.data_job_checks_text(${sqlj(items)}, '${now}'::timestamptz${max ? `, ${max}` : ''}) t`))[0].t
  const valid = async v => (await q(`SELECT public.data_job_checks_valid(${sqlj(v)}) ok`))[0].ok
  const o = {}
  const menu = (slug, extra = MENU) => [item('eatery_menu_old', { item: slug, ...extra })]
  o.named = await txt(menu('bidda-badadez'))
  o.namedNextDay = await txt(menu('bidda-badadez'), NOW2)
  o.inactive = await txt(menu('shut-partner'))
  o.unknownSlug = await txt(menu('zz-no-such-partner'))
  o.noItem = await txt([item('eatery_menu_old', MENU)])
  o.noAt = await txt(menu('bidda-badadez', {}))
  o.badAt = await txt([item('eatery_menu_old', { item: 'bidda-badadez', at: '2026-02-30' })])
  o.futureAt = await txt(menu('bidda-badadez', { at: '2026-12-05' }))
  o.sameDayAt = await txt(menu('bidda-badadez', { at: '2026-12-01' }))
  o.cutExact30 = await txt(menu('name-30'))
  o.cut31 = await txt(menu('name-31'))
  o.cutLong = await txt(menu('name-long'))
  o.cutUnicode = await txt(menu('name-uni'))
  o.newline = await txt(menu('nl-name'))
  o.padTrim = await txt(menu('pad-nl'))
  o.blankName = await txt(menu('blank-name'))
  o.braces = await txt(menu('brace-name'))
  o.mention = await txt(menu('mention-url'))
  o.bidi = await txt(menu('bidi-name'))
  o.onlySymbols = await txt(menu('symbols-only'))
  o.noNamedLabel = await txt([item('eatery_db_read', { item: 'bidda-badadez' })])
  o.siteRead = await txt([item('eatery_site_read', { item: 'bidda-badadez' })])
  o.outside = await txt([item('eatery_site_down', { item: 'bidda-badadez' }, 'outside')])
  o.dedupe = await txt([...menu('bidda-badadez'), ...menu('bidda-badadez')])
  o.twoPartners = await txt([...menu('bidda-badadez'), ...menu('other-cafe')])
  o.cutByMax = await txt([...menu('bidda-badadez'), ...menu('other-cafe')], NOW, 50)
  o.noItemCodeUnchanged = await txt([{ check: 'hotels', code: 'hotels_list_old', kind: 'ada' }])
  o.itemNotAString = await txt([item('eatery_menu_old', { item: 5, ...MENU })])
  // validator truth table
  const V = (code, extra, kind = 'ada') => valid([item(code, extra, kind)])
  o.valid = {
    menuItemAt: await V('eatery_menu_old', { item: 'bidda-badadez', at: '2026-10-30' }),
    menuItemOnly: await V('eatery_menu_old', { item: 'a' }),
    menuAtOnly: await V('eatery_menu_old', MENU),
    siteDownOutside: await V('eatery_site_down', { item: 'x-1' }, 'outside'),
    siteRead: await V('eatery_site_read', { item: 'x-1' }),
    idGone: await V('eatery_id_gone', { item: 'x-1' }),
    noId: await V('eatery_no_id', { item: 'x-1' }),
    noReader: await V('eatery_no_reader', { item: 'x-1' }),
    slug64: await V('eatery_menu_old', { item: 'a'.repeat(64) }),
  }
  o.invalid = {
    codeWithoutItemFlag: await V('eatery_db_read', { item: 'x-1' }),
    otherCheckCode: await valid([{ check: 'hotels', code: 'hotels_list_old', kind: 'ada', item: 'x-1' }]),
    upper: await V('eatery_menu_old', { item: 'Bad' }),
    space: await V('eatery_menu_old', { item: 'a b' }),
    underscore: await V('eatery_menu_old', { item: 'a_b' }),
    empty: await V('eatery_menu_old', { item: '' }),
    nul: await V('eatery_menu_old', { item: null }),
    number: await V('eatery_menu_old', { item: 5 }),
    array: await V('eatery_menu_old', { item: ['x'] }),
    newline: await V('eatery_menu_old', { item: 'x\ny' }),
    slug65: await V('eatery_menu_old', { item: 'a'.repeat(65) }),
    badAt: await V('eatery_menu_old', { at: '2026-02-30' }),
    atOnSiteDown: await V('eatery_site_down', { at: '2026-10-30' }, 'outside'),
    atOnSiteRead: await V('eatery_site_read', { at: '2026-10-30' }),
    unknownKey: await V('eatery_menu_old', { items: 'x' }),
  }
  // the named-label CHECK
  const labelCheck = async set => (await run(db, `UPDATE data_job_check_labels SET label_item = ${set} WHERE code = 'eatery_no_id'`)).ok
  o.labelCheck = { noPlaceholder: await labelCheck(`'Eatery: no name'`), tooLong: await labelCheck(`'Eatery: {item} ' || repeat('x', 40)`), newline: await labelCheck(`E'Eatery: {item}\\nx'`), empty: await labelCheck(`''`), fine: await labelCheck(`'Eatery: {item} item has no id'`) }
  o.labelItemRows = (await q(`SELECT string_agg(code, ',' ORDER BY code) c FROM data_job_check_labels WHERE label_item IS NOT NULL`))[0].c
  o.specItemCodes = (await q(`SELECT string_agg(k, ',' ORDER BY k) c FROM jsonb_each(data_job_check_spec()->'codes') e(k, v) WHERE (v->>'item')::boolean`))[0].c
  o.specAt = (await q(`SELECT (data_job_check_spec()->'codes'->'eatery_menu_old'->>'at')::boolean b`))[0].b
  // the CHECK on the table and the recorder, from outside
  const REC = list => `SELECT public.record_data_job_run('daily-health', 'failed', 'probe', NULL, 'github', NULL, ${sqlj(list)}) id`
  const GOOD = [item('eatery_menu_old', { item: 'bidda-badadez', at: '2026-10-30' })]
  const rec = await asRole(db, 'service_role', null, REC(GOOD))
  o.recordOk = rec.ok
  const stored = async () => (await q(`SELECT checks c FROM data_job_runs WHERE error_class = 'probe' ORDER BY id DESC LIMIT 1`))[0].c
  o.recordKeepsItem = JSON.stringify(await stored()) === JSON.stringify([{ code: 'eatery_menu_old', kind: 'ada', check: 'eatery_menu', item: 'bidda-badadez', at: '2026-10-30' }]) || JSON.stringify(Object.entries((await stored())[0]).sort()) === JSON.stringify(Object.entries(GOOD[0]).sort())
  await asRole(db, 'service_role', null, REC([item('eatery_menu_old', { item: 'Bad Slug' })]))
  o.recordBadItemMarker = await stored()
  await asRole(db, 'service_role', null, REC([item('eatery_db_read', { item: 'x-1' })]))
  o.recordItemOnPlainCodeMarker = await stored()
  o.directInsertBad = (await asRole(db, 'service_role', null, `INSERT INTO data_job_runs (job_key, outcome, source, checks) VALUES ('daily-health', 'failed', 'github', ${sqlj([item('eatery_db_read', { item: 'x-1' })])})`)).ok
  await db.exec(`DELETE FROM data_job_runs WHERE error_class = 'probe'`)
  // who can call what, with a positive control
  const msg = r => (r.ok ? 'ALLOWED' : r.msg.startsWith('permission denied') ? 'permission denied' : r.msg)
  const TXT = `SELECT public.data_job_checks_text(${sqlj(GOOD)}, now())`
  o.textOwnerOnly = [msg(await asRole(db, null, null, TXT)), ...(await Promise.all(['anon', 'authenticated', 'service_role'].map(async r => msg(await asRole(db, r, ADMIN, TXT)))))]
  const NM = `SELECT public.data_job_item_name('Cafe')`
  o.nameFnOwnerOnly = [msg(await asRole(db, null, null, NM)), ...(await Promise.all(['anon', 'authenticated', 'service_role'].map(async r => msg(await asRole(db, r, ADMIN, NM)))))]
  o.labelsClosed = await Promise.all(['anon', 'authenticated', 'service_role'].map(async r => msg(await asRole(db, r, ADMIN, `SELECT label_item FROM data_job_check_labels`))))
  return o
}

const EXPECT = {
  named: 'ADA: Eatery: Bidda Badadez menu 32 days old',
  namedNextDay: 'ADA: Eatery: Bidda Badadez menu 33 days old',
  inactive: 'ADA: Eatery: menu check overdue',
  unknownSlug: 'ADA: Eatery: menu check overdue',
  noItem: 'ADA: Eatery: menu check overdue',
  noAt: 'ADA: Eatery: menu check overdue',
  badAt: 'ADA: Eatery: menu check overdue',
  futureAt: 'ADA: Eatery: menu check overdue',
  sameDayAt: 'ADA: Eatery: Bidda Badadez menu 0 days old',
  cutExact30: `ADA: Eatery: ${'b'.repeat(30)} menu 32 days old`,
  cut31: `ADA: Eatery: ${'c'.repeat(29)}… menu 32 days old`,
  cutLong: 'ADA: Eatery: Abcdefghij' + 'Abcdefghij' + 'Abcdefghi… menu 32 days old',
  cutUnicode: `ADA: Eatery: ${'ş'.repeat(29)}… menu 32 days old`,
  newline: 'ADA: Eatery: Line Break X menu 32 days old',
  padTrim: 'ADA: Eatery: Pad menu 32 days old',
  blankName: 'ADA: Eatery: menu check overdue',
  braces: 'ADA: Eatery: A days B item C menu 32 days old',
  mention: 'ADA: Eatery: Cafe x https evil example y menu 32 days old',
  bidi: 'ADA: Eatery: A B C menu 32 days old',
  onlySymbols: 'ADA: Eatery: menu check overdue',
  noNamedLabel: 'ADA: Eatery: menu read failed',
  siteRead: 'ADA: Eatery: Bidda Badadez site read broken',
  outside: 'outside: Eatery: Bidda Badadez site unreadable, since 29.11',
  dedupe: 'ADA: Eatery: Bidda Badadez menu 32 days old',
  twoPartners: 'ADA: Eatery: Bidda Badadez menu 32 days old · Eatery: Other Cafe menu 32 days old',
  cutByMax: 'ADA: Eatery: Bidda Badadez menu 32 days old · …+1',
  noItemCodeUnchanged: 'ADA: Hotels: KITOB list over 1 year old',
  itemNotAString: 'ADA: Eatery: menu check overdue',
  valid: { menuItemAt: true, menuItemOnly: true, menuAtOnly: true, siteDownOutside: true, siteRead: true, idGone: true, noId: true, noReader: true, slug64: true },
  invalid: { codeWithoutItemFlag: false, otherCheckCode: false, upper: false, space: false, underscore: false, empty: false, nul: false, number: false, array: false, newline: false, slug65: false, badAt: false, atOnSiteDown: false, atOnSiteRead: false, unknownKey: false },
  labelCheck: { noPlaceholder: false, tooLong: false, newline: false, empty: false, fine: true },
  labelItemRows: 'eatery_id_gone,eatery_menu_old,eatery_no_id,eatery_no_reader,eatery_site_down,eatery_site_read',
  specItemCodes: 'eatery_id_gone,eatery_menu_old,eatery_no_id,eatery_no_reader,eatery_site_down,eatery_site_read',
  specAt: true,
  recordOk: true,
  recordKeepsItem: true,
  recordBadItemMarker: [{ code: 'unlisted_check', kind: 'ada', check: 'setup' }],
  recordItemOnPlainCodeMarker: [{ code: 'unlisted_check', kind: 'ada', check: 'setup' }],
  directInsertBad: false,
  textOwnerOnly: ['ALLOWED', 'permission denied', 'permission denied', 'permission denied'],
  nameFnOwnerOnly: ['ALLOWED', 'permission denied', 'permission denied', 'permission denied'],
  labelsClosed: ['permission denied', 'permission denied', 'permission denied'],
}

// the watchdog's lines for an item list, measured as admin notices (real clock: the item's `at` is 32 days before today, UTC)
const watchdog = async d => {
  const q2 = async sql => (await d.query(sql)).rows
  const day = new Date(Date.now() - 32 * 864e5).toISOString().slice(0, 10)
  const tick = async () => { await d.exec(`DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls`); await d.exec(`SELECT public.data_jobs_watchdog(now())`); return q2(`SELECT body FROM notifications WHERE user_id = '${ADMIN}'`) }
  const lines = async key => (await q2(`SELECT l FROM notifications n, regexp_split_to_table(n.body, E'\\n') l WHERE n.user_id = '${ADMIN}' AND l LIKE '${key}%' ORDER BY l`)).map(r => r.l)
  const failRun = checks => d.exec(`INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, error_class, source, checks) VALUES ('daily-health', clock_timestamp() - interval '1 second', clock_timestamp(), 'failed', 'x', 'github', ${sqlj(checks)})`)
  const lc = async () => (await q2(`SELECT last_checks FROM data_jobs_alert_state WHERE job_key = 'daily-health'`))[0]?.last_checks ?? null
  const o = {}
  await d.exec(`INSERT INTO public.eatery_partners (slug, name, is_active) VALUES ('other-cafe', 'Other Cafe', true) ON CONFLICT (slug) DO NOTHING`)
  await tick(); await tick()
  await failRun([item('eatery_menu_old', { item: 'bidda-badadez', at: day })]); await tick()
  o.first = await lines('daily-health'); o.sig1 = await lc()
  await failRun([item('eatery_menu_old', { item: 'bidda-badadez', at: day })]); o.sameItemSilent = (await tick()).length
  await failRun([item('eatery_menu_old', { item: 'other-cafe', at: day })]); await tick(); o.changedPartner = await lines('daily-health'); o.sig2 = await lc()
  await failRun([item('eatery_menu_old', { at: day })]); await tick(); o.changedToNoItem = await lines('daily-health'); o.sig3 = await lc()
  await failRun([item('eatery_site_down', { item: 'bidda-badadez' }, 'outside'), item('eatery_no_id', { item: 'other-cafe' }), item('eatery_no_id', { item: 'bidda-badadez' })]); await tick()
  o.sigSorted = await lc()
  await failRun([item('eatery_no_id', { item: 'bidda-badadez' }), item('eatery_no_id', { item: 'other-cafe' }), item('eatery_site_down', { item: 'bidda-badadez' }, 'outside')])
  o.sameSetOtherOrderSilent = (await tick()).length
  return o
}
const WEXPECT = {
  first: ['daily-health: failed · ADA: Eatery: Bidda Badadez menu 32 days old'],
  sig1: 'eatery_menu_old:ada:bidda-badadez',
  sameItemSilent: 0,
  changedPartner: ['daily-health: changed · ADA: Eatery: Other Cafe menu 32 days old'],
  sig2: 'eatery_menu_old:ada:other-cafe',
  changedToNoItem: ['daily-health: changed · ADA: Eatery: menu check overdue'],
  sig3: 'eatery_menu_old:ada',
  sigSorted: 'eatery_no_id:ada:bidda-badadez,eatery_no_id:ada:other-cafe,eatery_site_down:outside:bidda-badadez',
  sameSetOtherOrderSilent: 0,
}

const diffs = (got, want) => Object.keys(want).filter(k => JSON.stringify(got[k]) !== JSON.stringify(want[k]))

console.log('── 20261253 applied after the 20261250 chain: its own assertions ran inside the transaction')
const db = await build(5)
const obs = await observe(db)
for (const k of Object.keys(EXPECT)) t(`observe ${k}`, obs[k], EXPECT[k])
console.log('── the watchdog "changed" line follows the partner')
const wd = await watchdog(await build(5))
for (const k of Object.keys(WEXPECT)) t(`watchdog ${k}`, wd[k], WEXPECT[k])
t('re-applying 20261253 is safe', (await run(db, strip(read(E)))).ok, true)
t('before 20261253 the same text is generic (the behaviour is new, not inherited)', (await (await build(4)).query(`SELECT public.data_job_checks_text(${sqlj([item('eatery_menu_old', { item: 'bidda-badadez' })])}, '${NOW}') t`)).rows[0].t, 'ADA: Eatery: menu check overdue')

console.log('── red-first: break ONE thing in 20261253; the file must refuse it or an observation above must change')
const mutate = async (label, from, to) => {
  const text = read(E)
  assert.ok(text.split(from).length === 2, `${label}: anchor must occur exactly once: ${from}`)
  const d = await build(4)
  const r = await run(d, strip(text.replace(from, () => to)))
  if (!r.ok) { t(`red-first ${label}`, `caught by the file: ${r.msg.slice(0, 70)}`, `caught by the file: ${r.msg.slice(0, 70)}`); return }
  const o = await observe(d)
  const w = await watchdog(d)
  const bad = [...diffs(o, EXPECT), ...diffs(w, WEXPECT)]
  t(`red-first ${label}`, bad.length ? `caught (${bad.slice(0, 3).join(', ')}${bad.length > 3 ? ', …' : ''})` : 'NOT caught: every observation read the same', bad.length ? `caught (${bad.slice(0, 3).join(', ')}${bad.length > 3 ? ', …' : ''})` : 'caught')
}
await mutate('renderer reads inactive partners too', 'WHERE p.slug = it->>\'item\' AND p.is_active;', 'WHERE p.slug = it->>\'item\';')
await mutate('the sanitizer never cuts the name', 'char_length(v_out) > 30', 'char_length(v_out) > 3000')
await mutate('renderer does not sanitize the name', 'AND p.is_active;\n          v_name := public.data_job_item_name(v_name);', 'AND p.is_active;\n          v_name := nullif(v_name, \'\');')
await mutate('the sanitizer keeps a mention', 'v_c IN (32, 38, 39, 44) THEN', 'v_c IN (32, 38, 39, 44, 64) THEN')
await mutate('the sanitizer keeps bidi controls', 'OR (v_c BETWEEN 8232 AND 8239) ', '')
await mutate('the sanitizer cuts at 31', 'left(v_out, 29)', 'left(v_out, 30)')
await mutate('the sanitizer gives a blank name, not NULL', "IF v_out = '' THEN RETURN NULL; END IF;", '')
await mutate('the sanitizer is opened to service_role', 'REVOKE ALL ON FUNCTION public.data_job_item_name(text) FROM PUBLIC, anon, authenticated, service_role;', 'REVOKE ALL ON FUNCTION public.data_job_item_name(text) FROM PUBLIC, anon, authenticated, service_role;\nGRANT EXECUTE ON FUNCTION public.data_job_item_name(text) TO service_role;')
await mutate('renderer ignores the missing-at fallback', 'IF v_days IS NULL OR v_days < 0 THEN', 'IF false THEN')
await mutate('renderer allows a future at', 'IF v_days IS NULL OR v_days < 0 THEN', 'IF v_days IS NULL THEN')
await mutate('renderer counts days from the wrong end', 'v_days := v_today - make_date', 'v_days := make_date(substr(it->>\'at\', 1, 4)::int, substr(it->>\'at\', 6, 2)::int, substr(it->>\'at\', 9, 2)::int) - v_today + 0 * make_date')
await mutate('renderer never names anyone', 'IF v_name IS NOT NULL THEN v_label := v_li; END IF;', 'NULL;')
await mutate('renderer substitutes the name before the other placeholders', "IF v_name IS NOT NULL THEN v_label := replace(v_label, '{item}', v_name); END IF;", 'NULL;')
await mutate('renderer names a code with no named label', "IF v_li IS NOT NULL THEN\n          SELECT p.name", "IF true THEN\n          SELECT p.name")
await mutate('validator allows item on any code', "IF NOT coalesce((v_c->>'item')::boolean, false) OR", 'IF false OR')
await mutate('validator drops the slug rule', "OR (e->>'item') !~ '^[a-z0-9-]{1,64}$' THEN", "OR false THEN")
await mutate('validator allows a 65-character slug', '!~ \'^[a-z0-9-]{1,64}$\' THEN RETURN false', '!~ \'^[a-z0-9-]{1,65}$\' THEN RETURN false')
await mutate('validator allows any value type for item', "OR jsonb_typeof(e->'item') IS DISTINCT FROM 'string'", "")
await mutate('validator no longer knows the item key', "'clears_on', 'item')) THEN RETURN false", "'clears_on')) THEN RETURN false")
await mutate('watchdog signature ignores the item', "|| CASE WHEN jsonb_typeof(x->'item') = 'string' THEN ':' || (x->>'item') ELSE '' END) COLLATE", ") COLLATE")
await mutate('watchdog signature is not sorted', 'ORDER BY q.p) INTO v_sig', 'ORDER BY q.p DESC) INTO v_sig')
await mutate('spec marks another code as item', '"eatery_db_read": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false}', '"eatery_db_read": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":true}')
await mutate('spec drops at from eatery_menu_old', '"eatery_menu_old": {"kinds":["ada"],"n":false,"at":true', '"eatery_menu_old": {"kinds":["ada"],"n":false,"at":false')
await mutate('a named label loses its placeholder', "('eatery_site_read', 'Eatery: {item} site read broken')", "('eatery_site_read', 'Eatery: site read broken')")
await mutate('a named label is set on a plain code', "('eatery_no_reader', 'Eatery: {item} has no site reader')", "('eatery_no_reader', 'Eatery: {item} has no site reader'),\n    ('eatery_db_read', 'Eatery: {item} menu read failed')")
await mutate('the named-label CHECK stops needing {item}', " AND position('{item}' IN label_item) > 0", '')
await mutate('the renderer is opened to service_role', 'REVOKE ALL ON FUNCTION public.data_job_checks_text(jsonb, timestamptz, int) FROM PUBLIC, anon, authenticated, service_role;', 'REVOKE ALL ON FUNCTION public.data_job_checks_text(jsonb, timestamptz, int) FROM PUBLIC, anon, authenticated, service_role;\nGRANT EXECUTE ON FUNCTION public.data_job_checks_text(jsonb, timestamptz, int) TO service_role;')

console.log(fail ? `FAIL (${fail})` : 'ALL PASS')
process.exit(fail ? 1 : 0)
