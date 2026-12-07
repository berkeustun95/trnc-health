// 20261267 (event_venue_places, event_sources, preview_official_events) against the PGlite harness
// (PostgreSQL 18; prod is older, see supabase/CLAUDE.md). Seeds events / places / is_previewer() / private.preview_key_hashes
// as stand-ins. Says nothing about prod's Postgres version, PostgREST, the real events triggers or the real events RLS.
// Run by hand: node scripts/test-events-find-sql.mjs   (npm run events:find:sql:test)
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'
const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK;').catch(() => {}); return r }

const F = '20261267_events_find_sources.sql'
const file = fileURLToPath(new URL(`../supabase/migrations/${F}`, import.meta.url))
const KEY = 'zz-harness-preview-key', KEYHASH = '__KEYHASH__'
const PLACES = ['fc64a82e-d758-49df-91fb-f099734e1504', '87172510-afce-48f9-9be8-e311601f03bd', 'd1d9761c-a9e8-4f62-8b3b-4c0b6b8fdf7c', '28f69a7c-48f1-4a51-b84e-37beda5e29b8']
const FIXTURE = `
CREATE SCHEMA private;
CREATE TABLE private.preview_key_hashes (hash text PRIMARY KEY, label text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
REVOKE ALL ON private.preview_key_hashes FROM PUBLIC, anon, authenticated;
INSERT INTO private.preview_key_hashes (hash, label) VALUES (encode(sha256(convert_to('${KEY}','UTF8')),'hex'), 'harness');
CREATE FUNCTION public.is_previewer() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $fn$
  SELECT COALESCE((SELECT EXISTS (SELECT 1 FROM private.preview_key_hashes h WHERE h.hash = encode(pg_catalog.sha256(pg_catalog.convert_to(k.key,'UTF8')),'hex'))
    FROM (SELECT NULLIF(COALESCE(NULLIF(pg_catalog.current_setting('request.headers', true),''),'{}')::json ->> 'x-ada-preview-key','') AS key) k WHERE k.key IS NOT NULL), false)
$fn$;
GRANT EXECUTE ON FUNCTION public.is_previewer() TO anon, authenticated, service_role;
CREATE TABLE public.places (id uuid PRIMARY KEY, name text);
ALTER TABLE public.places ENABLE ROW LEVEL SECURITY;
INSERT INTO public.places (id, name) VALUES ${PLACES.map((p, i) => `('${p}','p${i}')`).join(',')};
CREATE TABLE public.events (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY, organizer_id uuid, organizer_name text NOT NULL, title text NOT NULL, description text,
  description_i18n jsonb, images text[] DEFAULT '{}', start_date timestamptz NOT NULL, end_date timestamptz, location text, location_url text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','approved','rejected','cancelled')),
  category text DEFAULT 'other', ticket_url text, latitude numeric, longitude numeric, price_from numeric, price_text text,
  source text DEFAULT 'manual', external_id text UNIQUE, last_seen_at timestamptz);
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read approved events" ON public.events FOR SELECT TO authenticated USING (status = 'approved');
`
let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? 'ok ' : 'BAD'} ${name}  got ${JSON.stringify(got)}${ok ? '' : `, want ${JSON.stringify(want)}`}`)
}
const mutant = (from, to) => {
  const sql = readFileSync(file, 'utf8')
  if (!sql.includes(from)) throw new Error(`anchor not found: ${from}`)
  const p = join(mkdtempSync(join(tmpdir(), 'evf-')), F)
  writeFileSync(p, sql.replace(from, to)); return p
}
const q = async (d, role, claims, headers, sql) => {
  await d.exec('RESET ROLE;')
  await d.query("SELECT set_config('request.jwt.claims', $1, false), set_config('request.headers', $2, false)", [claims ? JSON.stringify(claims) : '', headers ? JSON.stringify(headers) : ''])
  if (role) await d.exec(`SET ROLE ${role};`)
  try { return { ok: true, rows: (await d.query(sql)).rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } }
  finally { await d.exec('RESET ROLE;') }
}
const ANON = [null, 'anon'], GUEST = [{ sub: '00000000-0000-4000-8000-0000000000e2', role: 'authenticated', is_anonymous: true }, 'authenticated'],
      USER = [{ sub: '00000000-0000-4000-8000-000000000001', role: 'authenticated' }, 'authenticated']
const as = (who, hdr, d, sql) => q(d, who[1], who[0], hdr, sql)
const KEYH = { 'x-ada-preview-key': KEY }

console.log('apply')
const d = await freshDb(FIXTURE)
t('applies incl. own assertions + sentinel proof', await applyFile(d, file), { ok: true, msg: null })
t('re-run safe', await applyFile(d, file), { ok: true, msg: null })
t('owner view: 4 venue rows, 0 events, 1 hash', (await as([null, null], null, d, 'SELECT (SELECT count(*) FROM public.event_venue_places)::int v, (SELECT count(*) FROM public.events)::int e, (SELECT count(*) FROM private.preview_key_hashes)::int h')).rows[0], { v: 4, e: 0, h: 1 })
t('policies: exactly one each', (await as([null, null], null, d, "SELECT tablename, count(*)::int c FROM pg_policies WHERE schemaname='public' AND tablename IN ('event_venue_places','event_sources') GROUP BY 1 ORDER BY 1")).rows,
  [{ tablename: 'event_sources', c: 1 }, { tablename: 'event_venue_places', c: 1 }])

console.log('behaviour on outside fixtures (harness-owned rows, so the migration proof and these are independent)')
await d.exec(`
INSERT INTO public.events (id, title, organizer_name, status, start_date, source, external_id, organizer_id) VALUES
 ('11111111-1111-4111-8111-111111111111','official draft','o','draft',now()+interval '2 days','official','off-girne-1','99999999-9999-4999-8999-999999999999'),
 ('22222222-2222-4222-8222-222222222222','official approved','o','approved',now()+interval '2 days','official','off-girne-2',NULL),
 ('33333333-3333-4333-8333-333333333333','manual draft','o','draft',now()+interval '2 days','manual',NULL,NULL),
 ('55555555-5555-4555-8555-555555555555','self-labelled official draft, no source row','o','draft',now()+interval '2 days','official','off-self-1','99999999-9999-4999-8999-999999999999'),
 ('44444444-4444-4444-8444-444444444444','official past draft','o','draft',now()-interval '5 days','official','off-girne-3',NULL);
INSERT INTO public.event_sources (event_id, source, external_id, url, title_i18n) VALUES
 ('11111111-1111-4111-8111-111111111111','girne','1','https://example.invalid/1','{"tr":"a"}'),
 ('11111111-1111-4111-8111-111111111111','arucad','9','https://example.invalid/9',NULL),
 ('22222222-2222-4222-8222-222222222222','girne','2','https://example.invalid/2',NULL),
 ('44444444-4444-4444-8444-444444444444','girne','3','https://example.invalid/3',NULL),
 ('33333333-3333-4333-8333-333333333333','girne','4','https://example.invalid/4',NULL);`)
const prev = sql => (who, hdr) => as(who, hdr, d, sql)
const RPC = 'SELECT id, sources FROM public.preview_official_events()'
for (const [name, who] of [['anon', ANON], ['guest', GUEST], ['user', USER]]) {
  t(`${name} + key: only the official future draft, 2 sources`, (await as(who, KEYH, d, RPC)).rows.map(r => [r.id.slice(0, 2), r.sources.length]), [['11', 2]])
  t(`${name} no header: nothing`, (await as(who, null, d, RPC)).rows, [])
  t(`${name} wrong key: nothing`, (await as(who, { 'x-ada-preview-key': 'nope' }, d, RPC)).rows, [])
}
t('self-labelled official draft with no source row is never listed (control: the real one is, above)', (await as(ANON, KEYH, d, RPC)).rows.some(r => r.id.startsWith('55')), false)
t('result has no organizer_id', (await as(ANON, KEYH, d, 'SELECT * FROM public.preview_official_events()')).rows.every(r => !('organizer_id' in r)), true)
t('sources ordered by source then external id', (await as(ANON, KEYH, d, RPC)).rows[0].sources.map(s => s.source), ['arucad', 'girne'])
for (const [name, who] of [['guest', GUEST], ['user', USER]]) {
  t(`${name} reads sources of the approved event (control)`, (await as(who, null, d, 'SELECT count(*)::int c FROM public.event_sources')).rows[0].c, 1)
  t(`${name} cannot read the draft event's sources`, (await as(who, null, d, "SELECT count(*)::int c FROM public.event_sources WHERE event_id='11111111-1111-4111-8111-111111111111'")).rows[0].c, 0)
}
t('anon cannot read event_sources', (await as(ANON, null, d, 'SELECT 1 FROM public.event_sources')).ok, false)
t('anon reads the venue map (control)', (await as(ANON, null, d, 'SELECT count(*)::int c FROM public.event_venue_places')).rows[0].c, 4)
t('guest reads the venue map (control)', (await as(GUEST, null, d, 'SELECT count(*)::int c FROM public.event_venue_places')).rows[0].c, 4)
for (const [name, who] of [['anon', ANON], ['guest', GUEST], ['user', USER]]) {
  t(`${name} venue INSERT refused`, (await as(who, KEYH, d, `INSERT INTO public.event_venue_places (venue, place_id) VALUES ('x','${PLACES[0]}')`)).ok, false)
  t(`${name} sources INSERT refused (even with key)`, (await as(who, KEYH, d, "INSERT INTO public.event_sources (event_id, source, external_id, url) VALUES ('22222222-2222-4222-8222-222222222222','girne','w','https://example.invalid/w')")).ok, false)
  t(`${name} sources DELETE refused`, (await as(who, KEYH, d, 'DELETE FROM public.event_sources')).ok, false)
}
t('service_role writes a source (control)', (await as([null, 'service_role'], null, d, "INSERT INTO public.event_sources (event_id, source, external_id, url) VALUES ('22222222-2222-4222-8222-222222222222','eul','w','https://example.invalid/w')")).ok, true)
await d.exec("DELETE FROM public.events WHERE id='11111111-1111-4111-8111-111111111111'")
t('deleting the event cascades its sources', (await d.query("SELECT count(*)::int c FROM public.event_sources WHERE event_id='11111111-1111-4111-8111-111111111111'")).rows[0].c, 0)
await d.exec(`DELETE FROM public.places WHERE id='${PLACES[0]}'`)
t('deleting a place cascades its venue link', (await d.query('SELECT count(*)::int c FROM public.event_venue_places')).rows[0].c, 3)

console.log('refuses when a seed place is missing')
{
  const d2 = await freshDb(FIXTURE)
  await d2.exec(`DELETE FROM public.places WHERE id='${PLACES[2]}'`)
  const r = await applyFile(d2, file)
  t('refused', r.ok, false); console.log(`       why: ${r.msg}`)
  t('nothing applied', (await d2.query("SELECT to_regclass('public.event_sources') IS NULL AS n")).rows[0].n, true)
}

console.log('red-first mutants (each must be refused)')
const refused = async (name, from, to) => {
  const r = await applyFile(await freshDb(FIXTURE), mutant(from, to))
  t(`${name}: refused`, r.ok, false); console.log(`       why: ${r.msg}`)
}
await refused('preview gate removed', 'WHERE (SELECT public.is_previewer())\n     AND e.source', 'WHERE true\n     AND e.source')
await refused('source-row requirement removed', '     AND EXISTS (SELECT 1 FROM public.event_sources es WHERE es.event_id = e.id)\n', '')
await refused('approved events included', "AND e.source = 'official' AND e.status = 'draft'", "AND e.source = 'official' AND e.status IN ('draft','approved')")
await refused('sources policy drops the approved test', "AND e.status = 'approved'))", 'AND true))')
await refused('anon granted event_sources', 'GRANT SELECT ON public.event_sources TO authenticated;', 'GRANT SELECT ON public.event_sources TO authenticated, anon;')
await refused('authenticated granted INSERT on venue map', 'GRANT SELECT ON public.event_venue_places TO anon, authenticated;', 'GRANT SELECT, INSERT ON public.event_venue_places TO anon, authenticated;')
await refused('PUBLIC keeps EXECUTE', 'REVOKE ALL ON FUNCTION public.preview_official_events() FROM PUBLIC, anon, authenticated;', '')
await refused('past events listed', "AT TIME ZONE 'Asia/Famagusta'\n         ) > now()", "AT TIME ZONE 'Asia/Famagusta'\n         ) > now() - interval '100 years'")
await refused('organizer_id returned', 'price_from numeric, price_text text, source text, sources jsonb)', 'price_from numeric, price_text text, source text, sources jsonb, organizer_id uuid)')
await refused('http urls accepted', "CHECK (url ~ '^https://' AND", 'CHECK (true AND')
await refused('wrong seed mapping', "('Chamada Club',         'fc64a82e", "('Chamada Klub',         'fc64a82e")
console.log(bad ? `\n${bad} FAILED` : '\nall passed')
process.exit(bad ? 1 : 0)
