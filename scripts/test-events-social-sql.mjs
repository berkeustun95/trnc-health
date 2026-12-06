// 20261260 (event_share_daily), 20261261 (event_going + ledger + runs) and 20261262 (cron) against the PGlite harness
// (PostgreSQL 18; prod is older, see supabase/CLAUDE.md). Seeds events, profiles, auth.users.is_anonymous,
// is_admin(), is_anonymous_session() and stubs for cron / net / vault. Says nothing about prod's Postgres version,
// PostgREST or the real events triggers. Run by hand: node scripts/test-events-social-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile as applyRaw, asRole } from './migration-harness.mjs'
const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK;').catch(() => {}); return r }

const dir = f => fileURLToPath(new URL(`../supabase/migrations/${f}`, import.meta.url))
const A = '20261260_event_share_daily.sql', B = '20261261_event_going.sql', C = '20261262_event_reminders_cron.sql'
const U1 = '00000000-0000-4000-8000-000000000001', U2 = '00000000-0000-4000-8000-000000000002',
      U3 = '00000000-0000-4000-8000-000000000003', U4 = '00000000-0000-4000-8000-000000000004',
      GUEST = '00000000-0000-4000-8000-0000000000e2'
const FIXTURE = `
ALTER TABLE auth.users ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false;
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id), role text NOT NULL DEFAULT 'customer');
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $f$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$f$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $f$;
CREATE FUNCTION public.is_anonymous_session() RETURNS boolean LANGUAGE sql STABLE AS $f$
  select coalesce((auth.jwt()->>'is_anonymous')::boolean, false);
$f$;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
CREATE TABLE public.events (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY, organizer_id uuid, organizer_name text NOT NULL, title text NOT NULL,
  images text[] DEFAULT '{}', start_date timestamptz NOT NULL, end_date timestamptz, location text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','approved','rejected','cancelled')),
  category text DEFAULT 'other', ticket_url text, latitude numeric, longitude numeric, price_from numeric, price_text text,
  source text DEFAULT 'manual', source_image_url text, last_seen_at timestamptz);
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "read approved events" ON public.events FOR SELECT TO authenticated USING (status = 'approved');
INSERT INTO auth.users (id, is_anonymous) VALUES ('${U1}',false),('${U2}',false),('${U3}',false),('${U4}',false),('${GUEST}',true);
INSERT INTO public.profiles (id, role) VALUES ('${U1}','customer'),('${U2}','customer'),('${U3}','customer'),('${U4}','admin'),('${GUEST}','customer');
CREATE SCHEMA cron; CREATE SCHEMA net; CREATE SCHEMA vault;
CREATE TABLE cron.job (jobid serial PRIMARY KEY, jobname text UNIQUE, schedule text, command text, active boolean DEFAULT true);
CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS $f$ INSERT INTO cron.job (jobname, schedule, command) VALUES (n, s, c) RETURNING jobid::bigint $f$;
CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $f$ DELETE FROM cron.job WHERE jobname = n RETURNING true $f$;
CREATE FUNCTION net.http_post(url text, headers jsonb DEFAULT '{}', body jsonb DEFAULT '{}', timeout_milliseconds int DEFAULT 5000) RETURNS bigint LANGUAGE sql AS $f$ select 1::bigint $f$;
CREATE TABLE vault.decrypted_secrets (name text, decrypted_secret text);
INSERT INTO cron.job (jobname, schedule, command) VALUES ('weekend-digest', '3,33 * * * 5,6', 'x');
`
let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? 'ok ' : 'BAD'} ${name}  got ${JSON.stringify(got)}${ok ? '' : `, want ${JSON.stringify(want)}`}`)
}
const mutant = (file, from, to) => {
  const sql = readFileSync(dir(file), 'utf8')
  if (!sql.includes(from)) throw new Error(`anchor not found: ${from}`)
  const p = join(mkdtempSync(join(tmpdir(), 'evs-')), file)
  writeFileSync(p, sql.replace(from, to)); return p
}
const q = async (d, role, uid, sql) => {
  if (uid !== GUEST) return asRole(d, role, uid, sql)
  await d.exec('RESET ROLE;')
  await d.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: uid, role, is_anonymous: true })])
  await d.exec(`SET ROLE ${role};`)
  try { return { ok: true, rows: (await d.query(sql)).rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } }
  finally { await d.exec('RESET ROLE;') }
}

console.log('A event_share_daily')
{
  const d = await freshDb(FIXTURE)
  t('applies incl. own assertions', await applyFile(d, dir(A)), { ok: true, msg: null })
  t('re-run safe', await applyFile(d, dir(A)), { ok: true, msg: null })
  await d.exec(`INSERT INTO public.events (id, title, organizer_name, status, start_date) VALUES
    ('11111111-1111-4111-8111-111111111111','a','o','approved',now()+interval '1 day'),
    ('22222222-2222-4222-8222-222222222222','d','o','draft',now()+interval '1 day'),
    ('33333333-3333-4333-8333-333333333333','c','o','cancelled',now()+interval '1 day')`)
  await q(d, 'anon', null, "SELECT public.bump_event_stat('11111111-1111-4111-8111-111111111111','web_view')")
  await q(d, 'authenticated', GUEST, "SELECT public.bump_event_stat('11111111-1111-4111-8111-111111111111','web_view')")
  await q(d, 'anon', null, "SELECT public.bump_event_stat('33333333-3333-4333-8333-333333333333','web_view')")
  t('draft: no-op, no raise', (await q(d, 'anon', null, "SELECT public.bump_event_stat('22222222-2222-4222-8222-222222222222','web_view')")).ok, true)
  t('unknown event: no-op, no raise', (await q(d, 'anon', null, "SELECT public.bump_event_stat('99999999-9999-4999-8999-999999999999','web_view')")).ok, true)
  t('rows: approved x2, cancelled x1, nothing else', (await q(d, null, null, 'SELECT sum(n)::int s, count(*)::int c FROM public.event_share_daily')).rows[0], { s: 3, c: 2 })
  t('anon SELECT refused', (await q(d, 'anon', null, 'SELECT 1 FROM public.event_share_daily')).ok, false)
  t('guest reads 0 rows', (await q(d, 'authenticated', GUEST, 'SELECT count(*)::int c FROM public.event_share_daily')).rows[0].c, 0)
  t('guest INSERT refused', (await q(d, 'authenticated', GUEST, "INSERT INTO public.event_share_daily VALUES (now()::date,'11111111-1111-4111-8111-111111111111','web_view',1)")).ok, false)
}

console.log('B event_going')
const dB = await freshDb(FIXTURE)
{
  const d = dB
  t('applies incl. own assertions', await applyFile(d, dir(B)), { ok: true, msg: null })
  t('re-run safe', await applyFile(d, dir(B)), { ok: true, msg: null })
  t('tables empty after the run', (await q(d, null, null, 'SELECT (SELECT count(*) FROM public.event_going)::int g, (SELECT count(*) FROM public.event_reminder_sends)::int s, (SELECT count(*) FROM public.event_reminder_runs)::int r')).rows[0], { g: 0, s: 0, r: 0 })
  t('fixture events gone', (await q(d, null, null, "SELECT count(*)::int c FROM public.events WHERE title LIKE 'zz-probe%'")).rows[0].c, 0)
  await d.exec(`INSERT INTO public.events (id, title, organizer_name, status, start_date) VALUES
    ('11111111-1111-4111-8111-111111111111','a','o','approved',now()+interval '1 day')`)
  const E = "'11111111-1111-4111-8111-111111111111'"
  t('U1 goes', (await q(d, 'authenticated', U1, `INSERT INTO public.event_going (user_id,event_id) VALUES ('${U1}',${E})`)).ok, true)
  t('count NULL at 1', (await q(d, 'anon', null, `SELECT public.event_going_count(${E}) c`)).rows[0].c, null)
  await q(d, 'authenticated', U2, `INSERT INTO public.event_going (user_id,event_id) VALUES ('${U2}',${E})`)
  t('count NULL at 2', (await q(d, 'anon', null, `SELECT public.event_going_count(${E}) c`)).rows[0].c, null)
  t('counts empty at 2', (await q(d, 'anon', null, `SELECT count(*)::int c FROM public.event_going_counts(ARRAY[${E}]::uuid[])`)).rows[0].c, 0)
  await q(d, 'authenticated', U3, `INSERT INTO public.event_going (user_id,event_id) VALUES ('${U3}',${E})`)
  t('count 3 at 3', (await q(d, 'anon', null, `SELECT public.event_going_count(${E}) c`)).rows[0].c, 3)
  t('counts has the row at 3', (await q(d, 'anon', null, `SELECT n FROM public.event_going_counts(ARRAY[${E}]::uuid[])`)).rows, [{ n: 3 }])
  t('U1 reads only its own row', (await q(d, 'authenticated', U1, 'SELECT count(*)::int c FROM public.event_going')).rows[0].c, 1)
  t('U4 reads nothing', (await q(d, 'authenticated', U4, 'SELECT count(*)::int c FROM public.event_going')).rows[0].c, 0)
  t('anon SELECT refused', (await q(d, 'anon', null, 'SELECT 1 FROM public.event_going')).ok, false)
  t('anon my_event_plans refused', (await q(d, 'anon', null, 'SELECT * FROM public.my_event_plans()')).ok, false)
  t('U1 my_event_plans: 1 row', (await q(d, 'authenticated', U1, 'SELECT count(*)::int c FROM public.my_event_plans()')).rows[0].c, 1)
  t('anon card: link kept, count 3', (await q(d, 'anon', null, `SELECT going_count g, ended e, ticket_url u FROM public.event_public_card(${E})`)).rows[0], { g: 3, e: false, u: null })
  t('ledger refused to authenticated', (await q(d, 'authenticated', U1, 'SELECT 1 FROM public.event_reminder_sends')).ok, false)
  t('ledger usable by service_role', (await q(d, 'service_role', null, `INSERT INTO public.event_reminder_sends (user_id,event_id,kind) VALUES ('${U1}',${E},'day_before')`)).ok, true)
}

console.log('C cron')
{
  const d = dB
  t('refuses without B', (await applyFile(await freshDb(FIXTURE), dir(C))).msg, 'REFUSING: 20261261_event_going has not been applied. Nothing applied.')
  t('applies incl. own assertions', await applyFile(d, dir(C)), { ok: true, msg: null })
  t('re-run safe, one job each', [(await applyFile(d, dir(C))).ok, (await q(d, null, null, "SELECT count(*)::int c FROM cron.job WHERE jobname IN ('event-reminders','purge-event-going')")).rows[0].c], [true, 2])
  t('weekend-digest untouched', (await q(d, null, null, "SELECT schedule FROM cron.job WHERE jobname='weekend-digest'")).rows[0].schedule, '3,33 * * * 5,6')
}

console.log('red-first mutants (each must be refused)')
const refused = async (name, file, from, to, pre = []) => {
  const d = await freshDb(FIXTURE)
  for (const f of pre) await applyFile(d, dir(f))
  const r = await applyFile(d, mutant(file, from, to))
  t(`${name}: refused`, r.ok, false)
  console.log(`       why: ${r.msg}`)
}
await refused('A: draft counts', A, "ev.status IN ('approved', 'cancelled')", "ev.status IN ('approved', 'cancelled', 'draft')")
await refused('A: PUBLIC keeps EXECUTE', A, 'REVOKE ALL ON FUNCTION public.bump_event_stat(uuid, text) FROM PUBLIC;', '')
await refused('A: admin policy is true', A, 'USING ((select public.is_admin()))', 'USING (true)')
await refused('B: count threshold 2', B, 'CASE WHEN c.n >= 3', 'CASE WHEN c.n >= 2')
await refused('B: counts threshold 2', B, 'HAVING count(*) >= 3', 'HAVING count(*) >= 2')
await refused('B: guest clause dropped from SELECT', B, 'USING (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));\n\nDROP POLICY IF EXISTS "event_going_insert_own"', 'USING (user_id = (select auth.uid()));\n\nDROP POLICY IF EXISTS "event_going_insert_own"')
await refused('B: insert allows past events', B, 'AND e.status = \'approved\' AND e.start_date > now()', "AND e.status = 'approved'")
await refused('B: anon granted SELECT', B, 'GRANT SELECT, INSERT, DELETE ON public.event_going TO authenticated;', 'GRANT SELECT, INSERT, DELETE ON public.event_going TO authenticated, anon;')
await refused('B: authenticated granted UPDATE', B, 'GRANT SELECT, INSERT, DELETE ON public.event_going TO authenticated;', 'GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_going TO authenticated;')
await refused('B: ledger readable by authenticated', B, "REVOKE ALL ON public.event_reminder_sends FROM PUBLIC, anon, authenticated;", "REVOKE ALL ON public.event_reminder_sends FROM PUBLIC, anon;")
await refused('B: card keeps the link when ended', B, 'CASE WHEN x.ended THEN NULL ELSE e.ticket_url END', 'e.ticket_url')
await refused('B: card keeps the count when ended', B, 'CASE WHEN x.ended THEN NULL ELSE public.event_going_count(e.id) END', 'public.event_going_count(e.id)')
await refused('B: my_event_plans open to anon', B, 'REVOKE ALL ON FUNCTION public.my_event_plans() FROM PUBLIC, anon;', 'REVOKE ALL ON FUNCTION public.my_event_plans() FROM PUBLIC;')
await refused('B: my_event_plans lists everyone', B, 'WHERE g.user_id = (select auth.uid())\n     AND NOT', 'WHERE true\n     AND NOT')
await refused('B: wrong listed-until hour', B, "interval '6 hours') AT TIME ZONE", "interval '7 hours') AT TIME ZONE")
await refused('B: off-sale window 24 h', B, "interval '20 hours'", "interval '24 hours'")
await refused('B: events FK without cascade', B, 'REFERENCES public.events (id) ON DELETE CASCADE\n);\nCREATE INDEX IF NOT EXISTS event_going_event_idx', 'REFERENCES public.events (id)\n);\nCREATE INDEX IF NOT EXISTS event_going_event_idx')
await refused('C: purge keeps 60 days', C, "public.event_listed_until(e) < now() - interval '30 days';\n  DELETE FROM public.event_reminder_sends", "public.event_listed_until(e) < now() - interval '60 days';\n  DELETE FROM public.event_reminder_sends", [B])
await refused('C: wrong schedule slot', C, "cron.schedule('event-reminders', '1,16,31,46 * * * *'", "cron.schedule('event-reminders', '3,33 * * * *'", [B])
await refused('C: no timeout', C, ",\n    timeout_milliseconds := 60000);", ');', [B])
console.log(bad ? `\n${bad} FAILED` : '\nall passed')
process.exit(bad ? 1 : 0)
