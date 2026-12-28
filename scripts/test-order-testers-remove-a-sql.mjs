// 20261329 (remove order_testers row A, keep row B) on the PGlite harness. Same method as test-order-testers-sql.mjs:
// the real e-mail hashes are swapped for fixture accounts (a@test.invalid / b@test.invalid), the REAL 20261133 builds
// the starting state and the REAL 20261329 body runs on it. Each refusal is red-first: same file, only the DB state
// differs, and the baseline passes. PostgreSQL 18 here, prod is older (supabase/CLAUDE.md). Run by hand:
//
//   node scripts/test-order-testers-remove-a-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile } from './migration-harness.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const F1133 = '20261133_order_testers_berke.sql', F1329 = '20261329_order_testers_remove_a.sql'
const SRC1133 = readFileSync(rel(`../supabase/migrations/${F1133}`), 'utf8')
const SRC = readFileSync(rel(`../supabase/migrations/${F1329}`), 'utf8')
const h = s => createHash('sha256').update(s, 'utf8').digest('hex')
const A = { id: '1aa4b1a5-4176-498d-8921-cbccb193959d', email: 'a@test.invalid' }
const B = { id: 'd2f37c06-04b9-4528-b25c-caf3124a88dd', email: 'b@test.invalid' }
const C = h('99999999-9999-4999-8999-999999999999')
let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

const constsOf = src => Object.fromEntries([...src.matchAll(/c_(email_a|email_b|uid_a)\s+constant text := '([^']*)'/g)].map(m => [m[1], m[2]]))
const real = constsOf(SRC), published = constsOf(SRC1133)
t('real constants: the two e-mail hashes, 64 lowercase hex', Object.entries(real).map(([k, v]) => [k, /^[0-9a-f]{64}$/.test(v)]), [['email_a', true], ['email_b', true]])
t('both are the ones 20261133 already publishes', [real.email_a === published.email_a, real.email_b === published.email_b], [true, true])
t('no other 64-hex value outside the ledger stamp', SRC.split('-- ─── ledger:stamp:begin')[0].match(/[0-9a-f]{64}/g)?.length, 2)
t('no e-mail address or uuid literal', [/@[a-z0-9.-]+\.[a-z]{2,}/i.test(SRC), /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(SRC)], [false, false])

const dir = mkdtempSync(join(tmpdir(), 'otr-'))
const variant = (src, name) => {
  const s = src.replace(/(c_email_a\s+constant text := ')[^']*'/, `$1${h(A.email)}'`)
               .replace(/(c_email_b\s+constant text := ')[^']*'/, `$1${h(B.email)}'`)
               .replace(/(c_uid_a\s+constant text := ')[^']*'/, `$1${h(A.id)}'`)
  const p = join(dir, name); writeFileSync(p, s); return p
}
const V1133 = variant(SRC1133, F1133), V1329 = variant(SRC, F1329)
const USERS = `ALTER TABLE auth.users ADD COLUMN email text, ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false;`
const TABLE = `CREATE TABLE public.order_testers (uid_sha256 text NOT NULL, added_at timestamptz NOT NULL DEFAULT now(), note text,
  CONSTRAINT order_testers_pkey PRIMARY KEY (uid_sha256), CONSTRAINT order_testers_uid_sha256_check CHECK (uid_sha256 ~ '^[0-9a-f]{64}$'));`
const INS_USERS = `INSERT INTO auth.users (id, email) VALUES ('${A.id}', '${A.email}'), ('${B.id}', '${B.email}');`
const L1132 = `INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261132_eatery_orders_is_test.sql', 'x');`
const q = async (d, sql) => (await d.query(sql)).rows
const applied1133 = async () => {
  const d = await freshDb(USERS + TABLE); await d.exec(L1132 + INS_USERS)
  const r = await applyFile(d, V1133); if (!r.ok) throw new Error('fixture: 20261133 did not apply: ' + r.msg)
  return d
}
const rows = d => q(d, `SELECT CASE uid_sha256 WHEN '${h(A.id)}' THEN 'A' WHEN '${h(B.id)}' THEN 'B' ELSE 'other' END who, note FROM public.order_testers ORDER BY 1`)
const recorded = async d => (await q(d, `SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '${F1329}'`))[0].n
const reset = async d => { await d.exec('ROLLBACK').catch(() => {}); await d.exec('RESET ROLE').catch(() => {}) }
const ROW_A = { who: 'A', note: 'Berke live checks (A)' }, ROW_B = { who: 'B', note: 'Berke live checks (B)' }

console.log('20261329 remove row A')
{
  const d = await applied1133()
  t('start: rows A and B', await rows(d), [ROW_A, ROW_B])
  t('baseline applies', await applyFile(d, V1329), { ok: true, msg: null })
  t('only row B left', await rows(d), [ROW_B])
  t('recorded in the ledger', await recorded(d), 1)
  const r = await applyFile(d, V1329); await reset(d)
  t('second run refuses (row A is gone)', [r.ok, (r.msg || '').includes('row (A) is not in order_testers')], [false, true]); console.log(`      ${r.msg}`)
  t('second run: still only row B', await rows(d), [ROW_B])
}

const trigger = (timing, body) => `
CREATE FUNCTION public.zz_t() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN ${body} END $f$;
CREATE TRIGGER zz_t ${timing} DELETE ON public.order_testers FOR EACH ROW WHEN (OLD.note = 'Berke live checks (A)') EXECUTE FUNCTION public.zz_t();`
for (const [name, change, msg] of [
  ['1133 not applied', `DELETE FROM public.schema_migrations_applied WHERE filename = '${F1133}'`, 'is not applied'],
  ['auth user A missing', `DELETE FROM auth.users WHERE id = '${A.id}'`, 'exactly 1 account per email hash: A 0 rows, B 1'],
  ['auth user B missing', `DELETE FROM auth.users WHERE id = '${B.id}'`, 'exactly 1 account per email hash: A 1 rows, B 0'],
  ['row A missing', `DELETE FROM public.order_testers WHERE uid_sha256 = '${h(A.id)}'`, 'row (A) is not in order_testers'],
  ['row A has another note', `UPDATE public.order_testers SET note = 'x' WHERE uid_sha256 = '${h(A.id)}'`, 'row (A) is not in order_testers'],
  ['row B missing', `DELETE FROM public.order_testers WHERE uid_sha256 = '${h(B.id)}'`, 'row (B) is not in order_testers'],
  ['a third row exists', `INSERT INTO public.order_testers (uid_sha256, note) VALUES ('${C}', 'someone else')`, 'rows other than (A) and (B)'],
  ['a second row noted (A)', `INSERT INTO public.order_testers (uid_sha256, note) VALUES ('${C}', 'Berke live checks (A)')`, 'rows other than (A) and (B)'],
  ['the delete removes nothing', trigger('BEFORE', 'RETURN NULL;'), 'removed 0 rows'],
  ['the count does not drop by 1', trigger('AFTER', `INSERT INTO public.order_testers (uid_sha256) VALUES ('${C}'); RETURN OLD;`), 'did not shrink by exactly 1'],
  ['row A is back after the delete', trigger('AFTER', `DELETE FROM public.order_testers WHERE uid_sha256 = '${h(B.id)}'; INSERT INTO public.order_testers (uid_sha256, note) VALUES (OLD.uid_sha256, OLD.note); RETURN OLD;`), 'row (A) is still'],
  ['row B changed during the delete', trigger('AFTER', `UPDATE public.order_testers SET note = 'x' WHERE uid_sha256 = '${h(B.id)}'; RETURN OLD;`), 'row (B) is gone or changed'],
]) {
  const d = await applied1133()
  await d.exec(change)
  const before = await rows(d)
  const r = await applyFile(d, V1329); await reset(d)
  t(`${name}: refused`, [r.ok, (r.msg || '').includes(msg)], [false, true]); console.log(`      ${r.msg}`)
  t(`${name}: nothing changed, not recorded`, [await rows(d), await recorded(d)], [before, 0])
}

console.log('verify_schema tokens')
{
  const VS = readFileSync(rel('../supabase/verify_schema.sql'), 'utf8')
  const token = name => {
    const a = VS.indexOf(`UNION ALL SELECT '${name}'`); if (a < 0) throw new Error('token missing: ' + name)
    const expr = VS.slice(a, VS.indexOf('\n    -- ', a + 10)).replace(new RegExp(`^UNION ALL SELECT '${name}','[^']*',\\s*`), '')
    return expr.replaceAll(published.email_a, h(A.email)).replaceAll(published.email_b, h(B.email))
  }
  const T1133 = token('20261133_order_testers_berke'), T1329 = token('20261329_order_testers_remove_a')
  t('token text swapped to fixtures (landed)', [T1133, T1329].map(e => [e.includes(h(A.email)), e.includes(h(B.email)), e.includes(published.email_a)]), [[true, true, false], [true, true, false]])
  const run = async (d, expr) => { try { return (await q(d, `SELECT (${expr}) AS ok`))[0].ok } catch (e) { return 'ERROR: ' + e.message } }

  const bare = await freshDb(USERS); await bare.exec(INS_USERS)
  t('1329: no order_testers, nothing recorded: false, no error', await run(bare, T1329), false)
  await bare.exec(`INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${F1329}','x')`)
  t('1329: recorded but the table is missing: false, no error', await run(bare, T1329), false)

  const d = await applied1133()
  t('before 1329: 1329 token false, 1133 token true', [await run(d, T1329), await run(d, T1133)], [false, true])
  await d.exec(`DELETE FROM public.order_testers WHERE uid_sha256 = '${h(B.id)}'`)
  t('before 1329: 1133 token still counts 2 (one row deleted: false)', await run(d, T1133), false)

  const e = await applied1133(); await applyFile(e, V1329)
  t('after 1329: 1329 token true, 1133 token true (retired)', [await run(e, T1329), await run(e, T1133)], [true, true])
  await e.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '${F1329}'`)
  t('control: same rows without the 1329 record: both false', [await run(e, T1329), await run(e, T1133)], [false, false])
  await e.exec(`INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${F1329}','x')`)
  await e.exec(`INSERT INTO public.order_testers (uid_sha256, note) VALUES ('${h(A.id)}', 'Berke live checks (A)')`)
  t('row A re-added: 1329 token false', await run(e, T1329), false)
  await e.exec(`DELETE FROM public.order_testers WHERE uid_sha256 = '${h(B.id)}'`)
  t('only row A (one row, wrong account): false', await run(e, T1329), false)
  await e.exec(`DELETE FROM public.order_testers`)
  t('row B removed later: false', await run(e, T1329), false)
  await e.exec(`INSERT INTO public.order_testers (uid_sha256) VALUES ('${C}')`)
  t('one row that is neither account: false', await run(e, T1329), false)
}
console.log(bad ? `\n${bad} FAILED` : '\nall passed'); process.exit(bad ? 1 : 0)
