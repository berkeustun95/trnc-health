// scripts/lib/q1-read-only.mjs against PGlite (PostgreSQL 18; prod is 17.6): does the wrapped QUERY 1 really run
// in a read-only transaction when sent as ONE multi-statement request (the simple protocol, one implicit
// transaction, as the Management API runs a request), and does Postgres refuse a write made inside it, also
// from a SECURITY DEFINER function? The full QUERY 1 is too deep for PGlite's stack; a small one of the same
// shape (WITH, ';' inside a literal, ORDER BY, trailing ';' and comments) stands in for it.
// NOT evidence of: how the Management API itself splits or returns a request (the run's proof column is).
import { PGlite } from '@electric-sql/pglite'
import { wrapQuery1, readQuery1Rows } from './lib/q1-read-only.mjs'

let bad = 0, ok = 0
const t = (name, cond, detail = '') => { cond ? ok++ : bad++; console.log(`  ${cond ? 'ok ' : 'BAD'} ${name}${cond || !detail ? '' : '  -- ' + detail}`) }
const run = async (db, sql) => { try { return { res: await db.exec(sql) } } catch (e) { return { err: String(e.message) } } finally { await db.exec('ROLLBACK').catch(() => {}) } }

const db = new PGlite()
await db.exec(`CREATE TABLE public.t (n int);
  CREATE FUNCTION public.writes() RETURNS int LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN INSERT INTO public.t VALUES (1); RETURN 1; END $$;`)
const shape = extra => `WITH report AS (SELECT 'A-table' section, 'm' migration, 'a;b' object, 'OK' status ${extra})
SELECT section, migration, object, status FROM (
  SELECT 0 AS ord, 'Z-VERDICT' AS section, '-' AS migration, 'ALL 1 CHECKS PASS' AS object, 'OK' AS status
  UNION ALL SELECT 1, section, migration, object, status FROM report
) x ORDER BY ord;  -- problems float to top
-- ═══════`
const count = async () => (await db.query('SELECT count(*)::int n FROM public.t')).rows[0].n

const r1 = await run(db, wrapQuery1(shape('')))
t('the wrapped query runs as one request', !r1.err, r1.err)
const rows = r1.res ? readQuery1Rows(r1.res.map(x => x.rows)) : []
t('every row was read with transaction_read_only = on (the reader accepted them)', rows.length === 2 && rows[0].section === 'Z-VERDICT' && rows[1].object === 'a;b', JSON.stringify(rows))

const r2 = await run(db, wrapQuery1(shape(', public.writes() AS w')))
t('a write inside it (SECURITY DEFINER function) is REFUSED as read-only', /read-only transaction/.test(r2.err ?? ''), r2.err ?? 'it ran')
t('  …and nothing was written', await count() === 0)

const r3 = await run(db, wrapQuery1(shape(', public.writes() AS w')).replace('SET TRANSACTION READ ONLY;\n', ''))
t('POSITIVE CONTROL: the same request without SET TRANSACTION READ ONLY does write', !r3.err && await count() === 1, r3.err)
t('POSITIVE CONTROL: and the reader refuses its rows (proof column is off)', (() => { try { readQuery1Rows(r3.res.map(x => x.rows)); return false } catch (e) { return /read-only/.test(e.message) } })())

// The two bypasses the security review of #819 found. Each is first shown to WRITE when the guard is skipped
// (the same wrapper text, built by hand), so the refusal below is a refusal of something real.
const handWrap = q => `SET TRANSACTION READ ONLY;\nSELECT q1.*, current_setting('transaction_read_only') AS q1_read_only FROM (\n${q}\n) q1`
const BYPASSES = [
  ["E'\\''", "SELECT E'\\'' AS section) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS x FROM (SELECT 1 --'"],
  ['x$$$', 'SELECT 1 AS x$$$) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS z FROM (SELECT 1 AS y$$'],
  ['$é$ tag', 'SELECT $é$ $$ $é$ AS section) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS z FROM (SELECT $$x$$ AS y'],
  ['$a<NBSP>$ tag', 'SELECT $a $ $$ $a $ AS section) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS z FROM (SELECT $$x$$ AS y'],
  ["E'a' <newline> '\\''", "SELECT E'a'\n'\\'' AS section) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS x FROM (SELECT 1 --'"],
  ['-- x <CR> ;', 'SELECT 1 AS section -- x\r) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS z FROM (SELECT 1'],
  ["E'a' -- c <CR> '\\''", "SELECT E'a' -- c\r'\\'' AS section) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS x FROM (SELECT 1 --'"],
  ["E'a' -- c <newline> '\\''", "SELECT E'a' -- c\n'\\'' AS section) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS x FROM (SELECT 1 --'"],
]
for (const [name, q] of BYPASSES) {
  await db.exec('DELETE FROM public.t; INSERT INTO public.t VALUES (1)')
  const raw = await run(db, handWrap(q))
  t(`POSITIVE CONTROL: the ${name} bypass, sent without the guard, deletes the row`, await count() === 0, raw.err ?? 'row still there')
  await db.exec('INSERT INTO public.t VALUES (1)')
  let refused = false
  try { wrapQuery1(q) } catch { refused = true }
  t(`the ${name} bypass is REFUSED by wrapQuery1 before anything is sent; the row stays`, refused && await count() === 1)
}

console.log(`\n${ok} ok, ${bad} bad`)
process.exit(bad ? 1 : 0)
