// 20261252 (announcement_share_daily) against the PGlite harness (PostgreSQL 18; prod is older, see supabase/CLAUDE.md).
// Seeds announcements, profiles, is_admin() only. Run by hand: node scripts/test-announcement-share-daily-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile, asRole } from './migration-harness.mjs'

const NAME = '20261252_announcement_share_daily.sql'
const FILE = fileURLToPath(new URL(`../supabase/migrations/${NAME}`, import.meta.url))
const SQL = readFileSync(FILE, 'utf8')
const ADMIN = '00000000-0000-4000-8000-000000000001', GUEST = '00000000-0000-4000-8000-000000000003'
const FIXTURE = `
CREATE TABLE public.announcements (id bigint PRIMARY KEY, title text);
INSERT INTO public.announcements VALUES (7, 'real');
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id), role text NOT NULL DEFAULT 'customer');
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $f$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$f$;
INSERT INTO auth.users (id) VALUES ('${ADMIN}'), ('${GUEST}');
INSERT INTO public.profiles (id, role) VALUES ('${ADMIN}', 'admin'), ('${GUEST}', 'customer');
`
let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? 'ok ' : 'BAD'} ${name}  got ${JSON.stringify(got)}${ok ? '' : `, want ${JSON.stringify(want)}`}`)
}
const mutant = (from, to) => {
  if (!SQL.includes(from)) throw new Error(`anchor not found: ${from}`)
  const p = join(mkdtempSync(join(tmpdir(), 'ash-')), NAME)
  writeFileSync(p, SQL.replace(from, to)); return p
}
const rows = (d, role, uid, q) => asRole(d, role, uid, q)

console.log('real file')
{
  const d = await freshDb(FIXTURE)
  t('applies incl. own assertions', await applyFile(d, FILE), { ok: true, msg: null })
  t('table empty after run', (await rows(d, null, null, 'SELECT count(*)::int n FROM public.announcement_share_daily')).rows[0].n, 0)
  t('re-run safe', await applyFile(d, FILE), { ok: true, msg: null })
  await rows(d, 'anon', null, "SELECT public.bump_announcement_stat(7,'web_view')")
  await rows(d, 'authenticated', GUEST, "SELECT public.bump_announcement_stat(7,'web_view')")
  await rows(d, 'authenticated', GUEST, "SELECT public.bump_announcement_stat(7,'share_sms')")
  t('unknown event: no-op, no raise', (await rows(d, 'anon', null, "SELECT public.bump_announcement_stat(7,'evil')")).ok, true)
  t('unknown id: no-op, no raise', (await rows(d, 'anon', null, "SELECT public.bump_announcement_stat(999,'web_view')")).ok, true)
  t('null args: no-op, no raise', (await rows(d, 'anon', null, 'SELECT public.bump_announcement_stat(NULL,NULL)')).ok, true)
  t('admin reads 3 (2 web_view + 1 share_sms), 2 rows', (await rows(d, 'authenticated', ADMIN, 'SELECT sum(n)::int s, count(*)::int c FROM public.announcement_share_daily')).rows[0], { s: 3, c: 2 })
  t('no row for ghost id / bad event', (await rows(d, 'authenticated', ADMIN, "SELECT count(*)::int c FROM public.announcement_share_daily WHERE announcement_id=999 OR event='evil'")).rows[0].c, 0)
  t('guest reads 0 rows', (await rows(d, 'authenticated', GUEST, 'SELECT count(*)::int c FROM public.announcement_share_daily')).rows[0].c, 0)
  t('anon SELECT refused', (await rows(d, 'anon', null, 'SELECT 1 FROM public.announcement_share_daily')).ok, false)
  t('guest INSERT refused', (await rows(d, 'authenticated', GUEST, "INSERT INTO public.announcement_share_daily VALUES (now()::date,7,'web_view',1)")).ok, false)
  t('admin INSERT refused', (await rows(d, 'authenticated', ADMIN, "INSERT INTO public.announcement_share_daily VALUES (now()::date,7,'web_view',1)")).ok, false)
  t('anon table UPDATE refused', (await rows(d, 'anon', null, 'UPDATE public.announcement_share_daily SET n=0')).ok, false)
  t('re-run keeps rows', (await applyFile(d, FILE)).ok && (await rows(d, 'authenticated', ADMIN, 'SELECT sum(n)::int s FROM public.announcement_share_daily')).rows[0].s, 3)
  t('Famagusta day', (await rows(d, null, null, "SELECT bool_and(day = (now() AT TIME ZONE 'Asia/Famagusta')::date) ok FROM public.announcement_share_daily")).rows[0].ok, true)
}

console.log('red-first mutants (each must be refused)')
for (const [name, from, to] of [
  ['anon granted SELECT', 'GRANT SELECT ON public.announcement_share_daily TO authenticated;', 'GRANT SELECT ON public.announcement_share_daily TO authenticated, anon;'],
  ['authenticated granted INSERT', 'GRANT SELECT ON public.announcement_share_daily TO authenticated;', 'GRANT SELECT, INSERT ON public.announcement_share_daily TO authenticated;'],
  ['extra permissive policy', 'REVOKE ALL ON public.announcement_share_daily FROM PUBLIC', 'CREATE POLICY x ON public.announcement_share_daily FOR SELECT TO authenticated USING (true);\nREVOKE ALL ON public.announcement_share_daily FROM PUBLIC'],
  ['existence check removed', 'IF NOT EXISTS (SELECT 1 FROM public.announcements a WHERE a.id = p_id) THEN', 'IF false THEN'],
]) {
  const d = await freshDb(FIXTURE)
  const r = await applyFile(d, mutant(from, to))
  t(`mutant: ${name}`, r.ok, false)
}
console.log(bad ? `\n${bad} BAD` : '\nall ok'); process.exit(bad ? 1 : 0)
