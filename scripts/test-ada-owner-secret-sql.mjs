// 20261332 (the Vault owner secret 'ada_owner_user_id') on the PGlite harness. The real e-mail hash is swapped for a
// fixture account (a@test.invalid), Vault is a stand-in (secrets table + decrypted view + create_secret), and the REAL
// 20261332 body runs on it. Each refusal is red-first: same file, only the DB state differs, and the baseline passes.
// The value is never printed. PostgreSQL 18 here, prod is older (supabase/CLAUDE.md). Run by hand:
//
//   node scripts/test-ada-owner-secret-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const F = '20261332_ada_owner_secret.sql'
const SRC = readFileSync(rel(`../supabase/migrations/${F}`), 'utf8')
const SRC1133 = readFileSync(rel('../supabase/migrations/20261133_order_testers_berke.sql'), 'utf8')
const h = s => createHash('sha256').update(s, 'utf8').digest('hex')
const A = { id: '1aa4b1a5-4176-498d-8921-cbccb193959d', email: 'a@test.invalid' }
const B = { id: 'd2f37c06-04b9-4528-b25c-caf3124a88dd', email: 'b@test.invalid' }
let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

const realA = /c_email_a\s+constant text := '([^']*)'/.exec(SRC)?.[1]
const pubA = /c_email_a\s+constant text := '([^']*)'/.exec(SRC1133)?.[1]
t('real constant: the e-mail hash 20261133 already publishes', [/^[0-9a-f]{64}$/.test(realA || ''), realA === pubA], [true, true])
t('no other 64-hex value outside the ledger stamp', SRC.split('-- ─── ledger:stamp:begin')[0].match(/[0-9a-f]{64}/g)?.length, 1)
t('no e-mail address or uuid literal', [/@[a-z0-9.-]+\.[a-z]{2,}/i.test(SRC), /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(SRC)], [false, false])
t('the only NOTICE is a fixed phrase (no %)', [...SRC.matchAll(/RAISE NOTICE '([^']*)'/g)].map(m => m[1].includes('%')), [false])

const dir = mkdtempSync(join(tmpdir(), 'own-'))
const V = join(dir, F); writeFileSync(V, SRC.replace(/(c_email_a\s+constant text := ')[^']*'/, `$1${h(A.email)}'`))
const SEED = `
ALTER TABLE auth.users ADD COLUMN email text, ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false;
CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text);
CREATE FUNCTION public.ada_is_owner() RETURNS boolean LANGUAGE sql AS $f$ SELECT false $f$;
CREATE SCHEMA vault;
CREATE TABLE vault.secrets (id uuid DEFAULT gen_random_uuid(), name text, secret text, description text);
CREATE VIEW vault.decrypted_secrets AS SELECT name, secret AS decrypted_secret FROM vault.secrets;
CREATE FUNCTION vault.create_secret(new_secret text, new_name text DEFAULT NULL, new_description text DEFAULT '', new_key_id uuid DEFAULT NULL)
  RETURNS uuid LANGUAGE sql AS $f$ INSERT INTO vault.secrets (name, secret, description) VALUES (new_name, new_secret, new_description) RETURNING id $f$;`
const STATE = `
INSERT INTO auth.users (id, email) VALUES ('${A.id}', '${A.email}'), ('${B.id}', '${B.email}');
INSERT INTO public.profiles (id, role) VALUES ('${A.id}', 'admin'), ('${B.id}', 'customer');
INSERT INTO vault.secrets (name, secret) VALUES ('novest_sync_key', 'harness-not-a-key');
INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261321_eatery_auto_orders.sql', 'x');`
const q = async (d, sql) => (await d.query(sql)).rows
const fresh = async () => { const d = await freshDb(SEED); await d.exec(STATE); return d }
const owner = async d => (await q(d, `SELECT count(*)::int n, bool_and(secret = '${A.id}') a FROM vault.secrets WHERE name = 'ada_owner_user_id'`))[0]
const others = async d => (await q(d, `SELECT count(*)::int n FROM vault.secrets WHERE name IS DISTINCT FROM 'ada_owner_user_id'`))[0].n
const recorded = async d => (await q(d, `SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '${F}'`))[0].n
const reset = async d => { await d.exec('ROLLBACK').catch(() => {}); await d.exec('RESET ROLE').catch(() => {}) }

console.log('20261332 owner secret')
{
  const d = await fresh()
  t('baseline applies', await applyFile(d, V), { ok: true, msg: null })
  t('exactly one owner secret, value = account A', await owner(d), { n: 1, a: true })
  t('other secrets untouched', await others(d), 1)
  t('recorded in the ledger', await recorded(d), 1)
  const r = await applyFile(d, V); await reset(d)
  t('second run refuses (secret exists)', [r.ok, (r.msg || '').includes('already exists')], [false, true]); console.log(`      ${r.msg}`)
  t('second run: still exactly one', await owner(d), { n: 1, a: true })
}

for (const [name, change, msg] of [
  ['1321 not recorded', `DELETE FROM public.schema_migrations_applied WHERE filename = '20261321_eatery_auto_orders.sql'`, 'is not applied'],
  ['ada_is_owner missing', `DROP FUNCTION public.ada_is_owner()`, 'is not applied'],
  ['Vault create_secret missing', `DROP FUNCTION vault.create_secret(text, text, text, uuid)`, 'Vault is not available'],
  ['a secret already exists', `INSERT INTO vault.secrets (name, secret) VALUES ('ada_owner_user_id', '${B.id}')`, 'already exists'],
  ['account A missing', `DELETE FROM auth.users WHERE id = '${A.id}'`, 'found 0'],
  ['account A is a guest', `UPDATE auth.users SET is_anonymous = true WHERE id = '${A.id}'`, 'found 0'],
  ['account A is not an admin', `UPDATE public.profiles SET role = 'customer' WHERE id = '${A.id}'`, 'not an admin'],
  ['account A has no profile', `DELETE FROM public.profiles WHERE id = '${A.id}'`, 'not an admin'],
  ['create_secret stores something else', `CREATE OR REPLACE FUNCTION vault.create_secret(new_secret text, new_name text DEFAULT NULL, new_description text DEFAULT '', new_key_id uuid DEFAULT NULL)
     RETURNS uuid LANGUAGE sql AS $f$ INSERT INTO vault.secrets (name, secret) VALUES (new_name, 'x') RETURNING id $f$`, 'expected exactly 1 matching owner secret'],
  ['create_secret stores two', `CREATE OR REPLACE FUNCTION vault.create_secret(new_secret text, new_name text DEFAULT NULL, new_description text DEFAULT '', new_key_id uuid DEFAULT NULL)
     RETURNS uuid LANGUAGE sql AS $f$ INSERT INTO vault.secrets (name, secret) VALUES (new_name, new_secret), (new_name, new_secret) RETURNING id $f$`, 'expected exactly 1 matching owner secret'],
]) {
  const d = await fresh()
  await d.exec(change)
  const before = await owner(d)
  const r = await applyFile(d, V); await reset(d)
  t(`${name}: refused`, [r.ok, (r.msg || '').includes(msg)], [false, true]); console.log(`      ${r.msg}`)
  t(`${name}: nothing changed, not recorded`, [await owner(d), await recorded(d)], [before, 0])
}

console.log('verify_schema token')
{
  const VS = readFileSync(rel('../supabase/verify_schema.sql'), 'utf8')
  const name = '20261332_ada_owner_secret'
  const a = VS.indexOf(`UNION ALL SELECT '${name}'`); if (a < 0) throw new Error('token missing')
  const T = VS.slice(a, VS.indexOf('\n    -- ', a + 10)).replace(new RegExp(`^UNION ALL SELECT '${name}','(?:[^']|'')*',\\s*`), '').replaceAll(pubA, h(A.email))
  t('token text swapped to the fixture (landed)', [T.includes(h(A.email)), T.includes(pubA)], [true, false])
  const run = async (d, expr) => { try { return (await q(d, `SELECT (${expr}) AS ok`))[0].ok } catch (e) { return 'ERROR: ' + e.message } }

  const bare = await freshDb(`ALTER TABLE auth.users ADD COLUMN email text, ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false; CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text);`)
  t('no Vault, nothing recorded: false, no error', await run(bare, T), false)
  await bare.exec(`INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${F}','x')`)
  t('recorded but no Vault: false, no error', await run(bare, T), false)

  const d = await fresh()
  t('before 1332: false', await run(d, T), false)
  await applyFile(d, V)
  t('after 1332: true', await run(d, T), true)
  await d.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '${F}'`)
  t('control: same secret without the record: false', await run(d, T), false)
  await d.exec(`INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${F}','x')`)
  await d.exec(`INSERT INTO vault.secrets (name, secret) VALUES ('ada_owner_user_id', '${A.id}')`)
  t('two owner secrets: false', await run(d, T), false)
  await d.exec(`DELETE FROM vault.secrets WHERE name = 'ada_owner_user_id'; INSERT INTO vault.secrets (name, secret) VALUES ('ada_owner_user_id', '${B.id}')`)
  t('one secret, wrong account: false', await run(d, T), false)
  await d.exec(`UPDATE vault.secrets SET secret = '${A.id}' WHERE name = 'ada_owner_user_id'; UPDATE public.profiles SET role = 'customer' WHERE id = '${A.id}'`)
  t('account A no longer admin: false', await run(d, T), false)
}
console.log(bad ? `\n${bad} FAILED` : '\nall passed'); process.exit(bad ? 1 : 0)
