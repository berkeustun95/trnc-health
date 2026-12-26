// 20261332 (CHECK that the Vault owner secret 'ada_owner_user_id' exists once and points at a non-guest admin) on the
// PGlite harness, with a Vault stand-in. The real file runs unchanged; it names no account. Each refusal is red-first:
// same file, only the DB state differs, and the baseline passes. PostgreSQL 18 here, prod is older. Run by hand:
//
//   node scripts/test-ada-owner-secret-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { freshDb, applyFile } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const F = '20261332_ada_owner_secret.sql'
const PATH = rel(`../supabase/migrations/${F}`)
const SRC = readFileSync(PATH, 'utf8')
const ADMIN = '1aa4b1a5-4176-498d-8921-cbccb193959d', USER = 'd2f37c06-04b9-4528-b25c-caf3124a88dd'
let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const body = SRC.split('-- ─── ledger:stamp:begin')[0]
t('names no account: no 64-hex, e-mail or uuid literal', [/[0-9a-f]{64}/.test(body), /@[a-z0-9.-]+\.[a-z]{2,}/i.test(body), /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(body)], [false, false, false])
t('changes nothing: no INSERT/UPDATE/DELETE or create_secret outside the ledger stamp', /\b(INSERT|UPDATE|DELETE)\b|create_secret/i.test(body.replace(/^--.*$/gm, '')), false)

const SEED = `
ALTER TABLE auth.users ADD COLUMN email text, ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false;
CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text);
CREATE FUNCTION public.ada_is_owner() RETURNS boolean LANGUAGE sql AS $f$ SELECT false $f$;
CREATE SCHEMA vault;
CREATE TABLE vault.secrets (name text, secret text);
CREATE VIEW vault.decrypted_secrets AS SELECT name, secret AS decrypted_secret FROM vault.secrets;`
const STATE = `
INSERT INTO auth.users (id) VALUES ('${ADMIN}'), ('${USER}');
INSERT INTO public.profiles (id, role) VALUES ('${ADMIN}', 'admin'), ('${USER}', 'customer');
INSERT INTO vault.secrets VALUES ('novest_sync_key', 'harness-not-a-key'), ('ada_owner_user_id', '${ADMIN}');
INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261321_eatery_auto_orders.sql', 'x');`
const q = async (d, sql) => (await d.query(sql)).rows
const fresh = async () => { const d = await freshDb(SEED); await d.exec(STATE); return d }
const recorded = async d => (await q(d, `SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '${F}'`))[0].n
const secrets = async d => q(d, `SELECT name, secret FROM vault.secrets ORDER BY 1, 2`)
const reset = async d => { await d.exec('ROLLBACK').catch(() => {}); await d.exec('RESET ROLE').catch(() => {}) }

console.log('20261332 owner secret check')
{
  const d = await fresh()
  const before = await secrets(d)
  t('baseline applies', await applyFile(d, PATH), { ok: true, msg: null })
  t('recorded in the ledger', await recorded(d), 1)
  t('Vault unchanged', await secrets(d), before)
}
for (const [name, change, msg] of [
  ['1321 not recorded', `DELETE FROM public.schema_migrations_applied WHERE filename = '20261321_eatery_auto_orders.sql'`, 'is not applied'],
  ['ada_is_owner missing', `DROP FUNCTION public.ada_is_owner()`, 'is not applied'],
  ['no owner secret', `DELETE FROM vault.secrets WHERE name = 'ada_owner_user_id'`, 'found 0'],
  ['two owner secrets', `INSERT INTO vault.secrets VALUES ('ada_owner_user_id', '${ADMIN}')`, 'found 2'],
  ['secret points at a customer', `UPDATE vault.secrets SET secret = '${USER}' WHERE name = 'ada_owner_user_id'`, 'does not point at a non-guest admin'],
  ['secret is not a uuid', `UPDATE vault.secrets SET secret = 'not-a-uuid' WHERE name = 'ada_owner_user_id'`, 'does not point at a non-guest admin'],
  ['secret points at nobody', `UPDATE vault.secrets SET secret = '99999999-9999-4999-8999-999999999999' WHERE name = 'ada_owner_user_id'`, 'does not point at a non-guest admin'],
  ['the admin is a guest', `UPDATE auth.users SET is_anonymous = true WHERE id = '${ADMIN}'`, 'does not point at a non-guest admin'],
  ['the admin lost the role', `UPDATE public.profiles SET role = 'customer' WHERE id = '${ADMIN}'`, 'does not point at a non-guest admin'],
]) {
  const d = await fresh()
  await d.exec(change)
  const r = await applyFile(d, PATH); await reset(d)
  t(`${name}: refused`, [r.ok, (r.msg || '').includes(msg)], [false, true]); console.log(`      ${r.msg}`)
  t(`${name}: not recorded`, await recorded(d), 0)
}
{
  const d = await fresh()
  await d.exec(`UPDATE vault.secrets SET secret = ' ${ADMIN} ' WHERE name = 'ada_owner_user_id'`)
  t('surrounding spaces are fine (ada_is_owner btrims too)', (await applyFile(d, PATH)).ok, true)
}

console.log('verify_schema token')
{
  const VS = readFileSync(rel('../supabase/verify_schema.sql'), 'utf8')
  const name = '20261332_ada_owner_secret'
  const a = VS.indexOf(`UNION ALL SELECT '${name}'`); if (a < 0) throw new Error('token missing')
  const T = VS.slice(a, VS.indexOf('\n    -- ', a + 10)).replace(new RegExp(`^UNION ALL SELECT '${name}','(?:[^']|'')*',\\s*`), '')
  t('token names no account', [/[0-9a-f]{64}/.test(T), /@/.test(T)], [false, false])
  const run = async (d, expr) => { try { return (await q(d, `SELECT (${expr}) AS ok`))[0].ok } catch (e) { return 'ERROR: ' + e.message } }

  const bare = await freshDb(`ALTER TABLE auth.users ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false; CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text);`)
  t('no Vault, nothing recorded: false, no error', await run(bare, T), false)
  await bare.exec(`INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${F}','x')`)
  t('recorded but no Vault: false, no error', await run(bare, T), false)

  const d = await fresh()
  t('before 1332: false', await run(d, T), false)
  await applyFile(d, PATH)
  t('after 1332: true', await run(d, T), true)
  await d.exec(`INSERT INTO vault.secrets VALUES ('ada_owner_user_id', '${ADMIN}')`)
  t('two owner secrets: false', await run(d, T), false)
  await d.exec(`DELETE FROM vault.secrets WHERE name = 'ada_owner_user_id'; INSERT INTO vault.secrets VALUES ('ada_owner_user_id', 'not-a-uuid')`)
  t('not a uuid: false, no error', await run(d, T), false)
  await d.exec(`UPDATE vault.secrets SET secret = '${USER}' WHERE name = 'ada_owner_user_id'`)
  t('points at a customer: false', await run(d, T), false)
  await d.exec(`DELETE FROM vault.secrets WHERE name = 'ada_owner_user_id'`)
  t('secret removed later: false', await run(d, T), false)
}
console.log(bad ? `\n${bad} FAILED` : '\nall passed'); process.exit(bad ? 1 : 0)
