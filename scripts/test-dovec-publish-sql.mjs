// 20261324 (Döveç published on) and its undo 20261325 against the PGlite harness (PostgreSQL 18; prod is older, see
// supabase/CLAUDE.md), on top of 20261229 + 20261231. Says nothing about PostgREST, the edge functions or partner_off.
//
//   node scripts/test-dovec-publish-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile, asRole } from './migration-harness.mjs'

const path = rel => fileURLToPath(new URL(`../supabase/${rel}`, import.meta.url))
const ON_NAME = '20261324_dovec_publish.sql', OFF_NAME = '20261325_undo_dovec_publish.sql'
const ON = path(`migrations/${ON_NAME}`), OFF = path(`migrations/${OFF_NAME}`)
const ADMIN = '00000000-0000-4000-8000-000000000001', CUSTOMER = '00000000-0000-4000-8000-000000000002'
const FIXTURE = `
CREATE TABLE public.contact_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), module text NOT NULL, entity_id uuid NOT NULL, action text NOT NULL,
  region text, lang text, item_id text, created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contact_events_module_check CHECK (module IN (${['accommodation','events','explore','garages','grooming','homeServices','hotels','insurance','jobs','pets','studentHub','towing','transport','ehliyet','connectivity','eatery','cars','news'].map(m => `'${m}'`).join(',')})),
  CONSTRAINT contact_events_action_check CHECK (action IN ('call','whatsapp','call_secondary','website')));
ALTER TABLE public.contact_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.contact_events FROM PUBLIC, anon, authenticated;
GRANT INSERT (id, module, entity_id, action, region, item_id, lang) ON public.contact_events TO anon, authenticated;
CREATE POLICY ce_insert_public ON public.contact_events FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, role text NOT NULL DEFAULT 'customer');
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $f$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$f$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
$f$;
GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $f$;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
CREATE FUNCTION public.is_anonymous_session() RETURNS boolean LANGUAGE sql STABLE AS $f$ SELECT coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) $f$;
INSERT INTO auth.users (id) VALUES ('${ADMIN}'), ('${CUSTOMER}');
INSERT INTO public.profiles (id, role) VALUES ('${ADMIN}', 'admin'), ('${CUSTOMER}', 'customer');
`

let bad = 0, n = 0
const t = (label, got, want) => {
  n++
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${label}${ok ? '' : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`)
}
const base = async () => {
  const d = await freshDb(FIXTURE)
  for (const f of ['20261229_dovec_projects.sql', '20261231_dovec_read_gate.sql']) {
    const r = await apply(d, path(`migrations/${f}`))
    if (!r.ok) { console.log(`  ✗ prerequisite ${f} did not apply: ${r.msg}`); process.exit(1) }
  }
  await d.exec(`INSERT INTO public.dovec_projects (id, name, city, status, website_url) VALUES ('p1', 'Fictional Heights', 'Testville', 'on_sale', 'https://example.com/p1')`)
  return d
}
const apply = async (d, file) => {
  const r = await applyFile(d, file)
  if (!r.ok) await d.exec('ROLLBACK;')
  await d.exec('RESET ROLE;')
  return r
}
const row = async d => (await d.query(`SELECT published p, to_jsonb(s) - 'published' AS rest FROM public.dovec_settings s`)).rows
const published = async d => (await row(d)).map(r => r.p)
const ledger = async d => (await d.query(`SELECT filename FROM public.schema_migrations_applied WHERE filename LIKE '2026132%' ORDER BY 1`)).rows.map(r => r.filename)
// one connection: the role switches must run one after another
const seen = async d => {
  const out = []
  for (const [r, u] of [['anon', null], ['authenticated', CUSTOMER], ['authenticated', ADMIN]]) {
    out.push((await asRole(d, r, u, `SELECT count(*)::int n FROM public.dovec_projects`)).rows[0].n)
  }
  return out
}
const fresh = d => d.exec(`UPDATE public.dovec_settings SET suspended = false, last_good_sync_at = now()`)
const gateToken = async d => {
  const vs = readFileSync(path('verify_schema.sql'), 'utf8')
  const from = vs.indexOf("UNION ALL SELECT '20261231_dovec_read_gate','dovec_projects read gate")
  const to = vs.indexOf("UNION ALL SELECT '20261231_dovec_read_gate','dovec_coord_report()")
  if (from < 0 || to <= from || !vs.slice(from, to).includes("attname = 'published'")) return 'slice broken'
  return (await d.query(`SELECT 'x'::text AS m, 'x'::text AS o, true AS ok WHERE false ${vs.slice(from, to)}`)).rows.map(r => r.ok)
}

const d = await base()
console.log('── refusals before launch')
let r = await apply(d, ON)
t('never synced: refused', [r.ok, /feed is suspended or has no good sync/.test(r.msg)], [false, true])
await d.exec(`UPDATE public.dovec_settings SET last_good_sync_at = now() - interval '25 hours'`)
t('stale feed: refused', (await apply(d, ON)).ok, false)
await d.exec(`UPDATE public.dovec_settings SET suspended = true, last_good_sync_at = now()`)
t('suspended feed: refused', (await apply(d, ON)).ok, false)
t('nothing changed, nothing recorded', [await published(d), await ledger(d)], [[false], []])

console.log('── publish')
await fresh(d)
t('before: anon / customer / admin read', await seen(d), [0, 0, 1])
t('verify_schema read-gate token while unpublished', await gateToken(d), [true])
const rest = (await row(d))[0].rest
r = await apply(d, ON)
t('publish applies', [r.ok, r.msg], [true, null])
t('published true, every other column identical', [await published(d), (await row(d))[0].rest], [[true], rest])
t('after: anon / customer / admin read', await seen(d), [1, 1, 1])
t('recorded', await ledger(d), [ON_NAME])
t('verify_schema read-gate token while published', await gateToken(d), [true])
await d.exec(`UPDATE public.dovec_settings SET suspended = true`)
t('second run is a no-op, even with the feed suspended since', [(await apply(d, ON)).ok, await published(d)], [true, [true]])

console.log('── undo (feed still suspended: rollback must not depend on it)')
r = await apply(d, OFF)
t('undo applies', [r.ok, r.msg], [true, null])
t('published false', await published(d), [false])
t('ledger: the publish row is gone, the undo row is there', await ledger(d), [OFF_NAME])
await fresh(d)
t('after: anon / customer / admin read', await seen(d), [0, 0, 1])
t('second run is a no-op', [(await apply(d, OFF)).ok, await published(d)], [true, [false]])
t('publish again after a rollback, and the undo becomes available again',
  [(await apply(d, ON)).ok, await published(d), await ledger(d)], [true, [true], [ON_NAME]])

console.log('── a trigger on dovec_settings could reach elsewhere: both refuse')
await d.exec(`CREATE FUNCTION public.probe_trg() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$;
  CREATE TRIGGER probe_trg BEFORE UPDATE ON public.dovec_settings FOR EACH ROW EXECUTE FUNCTION public.probe_trg();`)
for (const [label, file] of [['publish', ON], ['undo', OFF]]) {
  r = await apply(d, file)
  t(`${label} refused`, [r.ok, /has a trigger/.test(r.msg)], [false, true])
}

console.log('── red-first: the end-state assertions can fail')
const dir = mkdtempSync(join(tmpdir(), 'dovec-publish-'))
for (const [label, file, start, from, to, want] of [
  ['publish also edits the WhatsApp line', ON, false, 'SET published = true WHERE', "SET published = true, whatsapp_e164 = '+905330000000' WHERE", /other than published changed/],
  ['publish writes false', ON, false, 'SET published = true WHERE', 'SET published = false WHERE', /published is not true/],
  ['undo also suspends the feed', OFF, true, 'SET published = false WHERE', 'SET published = false, suspended = true WHERE', /other than published changed/],
  ['undo writes nothing', OFF, true, 'SET published = false WHERE', 'SET published = published WHERE', /published is not false/],
]) {
  const sql = readFileSync(file, 'utf8')
  if (!sql.includes(from)) { t(`${label}: anchor present`, false, true); continue }
  const mutant = join(dir, 'mutant.sql')
  writeFileSync(mutant, sql.replace(from, () => to))
  const m = await base()
  await fresh(m)
  await m.exec(`UPDATE public.dovec_settings SET published = ${start}`)
  const before = await row(m)
  r = await apply(m, mutant)
  t(`${label}: refused`, [r.ok, want.test(r.msg)], [false, true])
  t(`${label}: rolled back`, await row(m), before)
}

console.log(bad ? `\n${bad} of ${n} checks FAILED` : `\nall passed (${n} checks)`)
process.exit(bad ? 1 : 0)
