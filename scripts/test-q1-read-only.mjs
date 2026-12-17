// Offline proofs for scripts/lib/q1-read-only.mjs (no database, no packages): run by the supabase-migration-status
// workflow before it sends anything. The PGlite half (does Postgres really refuse a write?) is test-q1-read-only-sql.mjs.
import { readFileSync } from 'node:fs'
import { statementEnds, wrapQuery1, readQuery1Rows } from './lib/q1-read-only.mjs'

let bad = 0, ok = 0
const t = (name, cond, detail = '') => { cond ? ok++ : bad++; console.log(`  ${cond ? 'ok ' : 'BAD'} ${name}${cond || !detail ? '' : '  -- ' + detail}`) }
const throws = (fn, re) => { try { fn(); return false } catch (e) { return re.test(e.message) } }

console.log('statement ends outside quotes and comments')
t("a ';' inside '…' does not count", statementEnds(`SELECT 'a;b', 'it''s;'`).length === 0)
t('a \';\' inside "…" does not count', statementEnds(`SELECT 1 AS "x;y"`).length === 0)
t("a ';' in a -- comment does not count", statementEnds(`SELECT 1 -- a; b\n`).length === 0)
t("a ';' in a /* */ comment (nested) does not count", statementEnds(`SELECT /* a /* ; */ ; */ 1`).length === 0)
t("a ';' in $$…$$ and $q$…$q$ does not count", statementEnds(`SELECT $$a;b$$, $q$c;d$q$`).length === 0)
t("a bare ';' counts (positive control)", statementEnds(`SELECT 1; SELECT 2`).length === 1)
t("a ';' right after a closed quote counts", statementEnds(`SELECT 'x'; DELETE FROM t`).length === 1)

console.log('wrapping')
const vs = readFileSync(new URL('../supabase/verify_schema.sql', import.meta.url), 'utf8')
const a = vs.lastIndexOf('\n', vs.indexOf('═══ QUERY 1 / 5')) + 1, b = vs.lastIndexOf('\n', vs.indexOf('═══ QUERY 2 / 5')) + 1
const realQ1 = vs.slice(a, b)
let w = ''
t('the real QUERY 1 of verify_schema.sql wraps (one statement, its trailing ; and comments stripped)', (() => { try { w = wrapQuery1(realQ1); return true } catch (e) { console.log('     ', e.message); return false } })())
t('  …and the wrapped text has exactly one statement end, after SET TRANSACTION READ ONLY', statementEnds(w).length === 1 && w.startsWith('SET TRANSACTION READ ONLY;\n'))
t('  …and the SELECT carries the proof column', w.includes("SELECT current_setting('transaction_read_only') AS q1_read_only, q1.* FROM (\n"))
t('REFUSED: QUERY 1 followed by a second statement', throws(() => wrapQuery1(realQ1.replace(/;([^;]*)$/, '; DELETE FROM public.events;$1')), /not one statement/))
t('REFUSED: a COMMIT smuggled in the middle', throws(() => wrapQuery1('SELECT 1; COMMIT; SELECT 2'), /not one statement/))
t('a trailing ; then only comments is stripped', wrapQuery1('SELECT 1;  -- end\n-- more\n').includes('\nSELECT 1\n) q1'))
t('REFUSED: a trailing ; followed by more SQL', throws(() => wrapQuery1('SELECT 1; SELECT 2'), /not one statement/))

console.log('reading the answer')
const V = { section: 'Z-VERDICT', migration: '-', object: 'ALL 3 CHECKS PASS', status: 'OK' }
const R = { section: 'A-table', migration: 'm', object: 'x', status: 'OK' }
const on = r => ({ q1_read_only: 'on', ...r })
t('last-statement shape: rows returned, proof column removed, verdict first', JSON.stringify(readQuery1Rows([on(R), on(V)])) === JSON.stringify([V, R]))
t('one-array-per-statement shape: the last array is read', JSON.stringify(readQuery1Rows([[], [on(V), on(R)]])) === JSON.stringify([V, R]))
t('REFUSED: a row read outside a read-only transaction (off)', throws(() => readQuery1Rows([on(V), { q1_read_only: 'off', ...R }]), /not read in a read-only transaction/))
t('REFUSED: rows without the proof column', throws(() => readQuery1Rows([V, R]), /not read in a read-only transaction/))
t('REFUSED: no rows', throws(() => readQuery1Rows([]), /no rows/))
t('REFUSED: no verdict row', throws(() => readQuery1Rows([on(R)]), /Z-VERDICT/))
t('REFUSED: not an array', throws(() => readQuery1Rows({ message: 'x' }), /not an array/))

console.log(`\n${ok} ok, ${bad} bad`)
process.exit(bad ? 1 : 0)
