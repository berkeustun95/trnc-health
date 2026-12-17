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
t("a ';' in $$…$$ and $q$…$q$ does not count (QUERY 1 uses $q$)", statementEnds('SELECT $$a;b$$, $q$c;d$q$').length === 0)
t('REFUSED: a non-ASCII tag $é$ (fourth security review of #819)', throws(() => wrapQuery1('SELECT $é$ $$ $é$ AS section) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS z FROM (SELECT $$x$$ AS y'), /non-ASCII/))
t('REFUSED: a tag with a no-break space $a $', throws(() => wrapQuery1('SELECT $a $ $$ $a $ AS section) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS z FROM (SELECT $$x$$ AS y'), /non-ASCII/))
t('REFUSED: an unterminated dollar quote', throws(() => statementEnds('SELECT $q$ x'), /unterminated/))
t("a '$' inside a string or comment is fine: '$$', -- $$", statementEnds("SELECT '$$;' -- $$\n").length === 0)
t('a $1-style parameter is not a dollar quote', statementEnds('SELECT $1').length === 0)
t("a bare ';' counts (positive control)", statementEnds(`SELECT 1; SELECT 2`).length === 1)
t("a ';' right after a closed quote counts", statementEnds(`SELECT 'x'; DELETE FROM t`).length === 1)
t("E'…' reads a backslash escape as Postgres does: E'a\\'b;c' has no end", statementEnds("SELECT E'a\\'b;c'").length === 0)
t("E'\\'' closes after the escaped quote, so the ';' after it counts", statementEnds("SELECT E'\\''; DELETE FROM t; SELECT 'x'").length === 2)
t('x$$$ is one identifier ($ continues it), not the start of $$', statementEnds('SELECT 1 AS x$$$; DELETE FROM t; SELECT 1 AS y$$').length === 2)
t('a non-ASCII letter before $$ is part of an identifier too', statementEnds('SELECT 1 AS ş$$; SELECT 2 AS y$$').length === 1)

console.log('wrapping')
const vs = readFileSync(new URL('../supabase/verify_schema.sql', import.meta.url), 'utf8')
const a = vs.lastIndexOf('\n', vs.indexOf('═══ QUERY 1 / 5')) + 1, b = vs.lastIndexOf('\n', vs.indexOf('═══ QUERY 2 / 5')) + 1
const realQ1 = vs.slice(a, b)
let w = ''
t('the real QUERY 1 of verify_schema.sql wraps (one statement, its trailing ; and comments stripped)', (() => { try { w = wrapQuery1(realQ1); return true } catch (e) { console.log('     ', e.message); return false } })())
t('  …and the wrapped text has exactly one statement end, after SET TRANSACTION READ ONLY', statementEnds(w).length === 1 && w.startsWith('SET TRANSACTION READ ONLY;\n'))
t('  …and the SELECT carries the proof column LAST (QUERY 1 cannot overwrite it)', w.includes("SELECT q1.*, current_setting('transaction_read_only') AS q1_read_only FROM (\n"))
t('REFUSED: QUERY 1 followed by a second statement', throws(() => wrapQuery1(realQ1.replace(/;([^;]*)$/, '; DELETE FROM public.events;$1')), /not one statement/))
t('REFUSED: a COMMIT smuggled in the middle', throws(() => wrapQuery1('SELECT 1; COMMIT; SELECT 2'), /not one statement/))
// the two bypasses the security review of #819 ran against PGlite (each committed a DELETE before the fix)
const BYPASS_E = "SELECT E'\\'' AS section) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS x FROM (SELECT 1 --'"
const BYPASS_DOLLAR = 'SELECT 1 AS x$$$) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS z FROM (SELECT 1 AS y$$'
t("REFUSED: the E'\\'' bypass (security review of #819)", throws(() => wrapQuery1(BYPASS_E), /backslash|not one statement/))
t("  …and the lexer alone also sees its statement ends (the backslash rule aside)", statementEnds(BYPASS_E).length >= 1)
t('REFUSED: the x$$$ bypass (security review of #819)', throws(() => wrapQuery1(BYPASS_DOLLAR), /not one statement/))
t("a plain string ending in a backslash ('a\\') wraps (standard strings: the backslash is plain text)", !throws(() => wrapQuery1("SELECT 'a\\' AS x, 1 AS y"), /./))
const BYPASS_CONT = "SELECT E'a'\n'\\'' AS section) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS x FROM (SELECT 1 --'"
const BYPASS_CONT_COMMENT = "SELECT E'a' -- c\n'\\'' AS section) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS x FROM (SELECT 1 --'"
t("REFUSED: an E'…' string continued on the next line (second security review of #819)", throws(() => wrapQuery1(BYPASS_CONT), /continued/))
t("REFUSED: the same with a -- comment before the newline", throws(() => wrapQuery1(BYPASS_CONT_COMMENT), /continued/))
t("REFUSED: the same across a /* */ comment", throws(() => wrapQuery1("SELECT E'a' /* c */\n'x' AS y"), /continued/))
t("an E'…' string followed by something other than a quote is fine", !throws(() => wrapQuery1("SELECT E'a\\nb' AS x, 'c' AS y"), /./))
const BYPASS_CR = 'SELECT 1 AS section -- x\r) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS z FROM (SELECT 1'
const BYPASS_CONT_CR = "SELECT E'a' -- c\r'\\'' AS section) q1; COMMIT; DELETE FROM public.t; SELECT 1 AS x FROM (SELECT 1 --'"
t('REFUSED: a -- comment ended by \\r hiding a ; (third security review of #819)', throws(() => wrapQuery1(BYPASS_CR), /control character/))
t("REFUSED: a continued E'…' string after a comment ended by \\r", throws(() => wrapQuery1(BYPASS_CONT_CR), /control character/))
t('  …and the lexer alone ends a -- comment at \\r, as Postgres does', statementEnds(BYPASS_CR).length === 3)
t("  …and the lexer alone refuses the \\r continuation", throws(() => statementEnds(BYPASS_CONT_CR), /continued/))
t('REFUSED: any other control character (a form feed)', throws(() => wrapQuery1('SELECT 1 AS x\f'), /control character/))
t('a tab is fine', !throws(() => wrapQuery1('SELECT\t1 AS x'), /./))
t('REFUSED: QUERY 1 naming the proof column', throws(() => wrapQuery1("SELECT 7 AS Q1_READ_ONLY, 'Z-VERDICT' AS section"), /proof column/))
t('REFUSED: an empty QUERY 1', throws(() => wrapQuery1(''), /empty/))
t('REFUSED: a QUERY 1 of only ; and comments', throws(() => wrapQuery1(';  -- nothing\n'), /empty/))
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
