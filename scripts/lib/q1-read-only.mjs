// ─── verify_schema QUERY 1, run as the post-apply check runs it, but held read-only ─────────────────────
//
// QUERY 1 calls functions supabase_read_only_user may not execute (42501 on data_job_check_spec, status run
// 49912074140). scripts/supabase-migrate.mjs runs it after every apply through /database/query (postgres), so
// the status tool sends it there too, and only it. Nothing is granted on production.
//
// What keeps it read-only:
//   1. ONE statement: QUERY 1 may not contain a ';' outside quotes and comments (trailing one stripped), so it
//      cannot end early and run something after it. It is also wrapped as a subquery, which would not parse if
//      it were more than one SELECT.
//   2. SET TRANSACTION READ ONLY runs first in the same request: a multi-statement request is one implicit
//      transaction, so the SELECT runs inside it and Postgres refuses any write, also inside functions.
//   3. Every returned row carries current_setting('transaction_read_only') from that same SELECT, as its LAST
//      column (and QUERY 1 may not name that column), so QUERY 1 cannot overwrite it. A row without 'on' fails
//      the run and no row is reported.
// The lexer is a guard, not a parser, and it reads strings as Postgres does with standard_conforming_strings on:
// E'…' takes backslash escapes, a plain '…' does not. QUERY 1 needs that setting anyway (its regex strings carry
// 385 backslashes), and the status tool confirms it is on, in its own request, before QUERY 1 is sent.
// Today's QUERY 1 is on main and reviewed; these refusals are for the day a string in it is not.

// A character that can continue an identifier in Postgres: letters, digits, _, $ and every non-ASCII character.
const IDENT = /[A-Za-z0-9_$\u0080-\uffff]/

// Positions of every ';' outside '…' / "…" / $tag$…$tag$ / -- … / /* … */.
export function statementEnds(sql) {
  const ends = []
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i], n = sql[i + 1]
    if (c === "'" || c === '"') {
      // E'…' / e'…' (the E not part of a longer identifier): a backslash escapes the next character, as Postgres reads it.
      const escapes = c === "'" && /[Ee]/.test(sql[i - 1] ?? '') && !IDENT.test(sql[i - 2] ?? '')
      for (i++; i < sql.length; i++) {
        if (escapes && sql[i] === '\\') { i++; continue }
        if (sql[i] === c) { if (sql[i + 1] === c) { i++; continue } break }
      }
      // Postgres joins E'a' <newline> '…' into one string and keeps reading backslash escapes in the second piece.
      // Rather than follow that, an E-string followed (across whitespace or comments) by another quote is refused.
      if (escapes && /^(\s|--[^\n\r]*([\n\r]|$)|\/\*[\s\S]*?\*\/)*'/.test(sql.slice(i + 1))) {
        throw new Error("an E'…' string is continued by another string. Refusing to read it.")
      }
    } else if (c === '-' && n === '-') {
      // Postgres ends a -- comment at \n OR \r.
      const m = /[\n\r]/.exec(sql.slice(i)); i = m ? i + m.index : sql.length
    } else if (c === '/' && n === '*') {
      let depth = 1
      for (i += 2; i < sql.length && depth; i++) {
        if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i++ } else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i++ }
      }
      i--
    } else if (c === '$' && !IDENT.test(sql[i - 1] ?? '')) {
      // Postgres 17: a dollar-quote tag starts with a letter, _ or ANY non-ASCII character, and goes on with those or
      // digits (dolq_start / dolq_cont). Read it the same way; a tag with a non-ASCII character is refused outright.
      const m = /^\$([A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/.exec(sql.slice(i))
      if (m) {
        if (/[^\x00-\x7f]/.test(m[0])) throw new Error('a dollar-quote tag with a non-ASCII character. Refusing to read it.')
        const close = sql.indexOf(m[0], i + m[0].length)
        if (close < 0) throw new Error('unterminated dollar quote')
        i = close + m[0].length - 1
      }
    } else if (c === ';') ends.push(i)
  }
  return ends
}

export function wrapQuery1(q1) {
  // \r ends a comment and joins strings in Postgres; no control character but \n and \t has any business in QUERY 1.
  const ctl = /[\x00-\x08\x0b-\x1f\x7f]/.exec(q1)
  if (ctl) throw new Error(`QUERY 1 has a control character (code ${ctl[0].charCodeAt(0)}) at ${ctl.index}. Refusing to send it.`)
  const ends = statementEnds(q1)
  const tail = ends.at(-1)
  const body = tail !== undefined && /^\s*(--[^\n]*\n?\s*)*$/.test(q1.slice(tail + 1))
    ? q1.slice(0, tail) : q1
  if (!body.replace(/--[^\n]*/g, '').trim()) throw new Error('QUERY 1 is empty. Refusing to send it.')
  if (/q1_read_only/i.test(body)) throw new Error('QUERY 1 names the proof column q1_read_only. Refusing to send it.')
  const inner = statementEnds(body)
  if (inner.length) throw new Error(`QUERY 1 is not one statement: ${inner.length} ';' outside quotes and comments. Refusing to send it.`)
  return `SET TRANSACTION READ ONLY;\nSELECT q1.*, current_setting('transaction_read_only') AS q1_read_only FROM (\n${body}\n) q1`
}

// The endpoint may answer with the last statement's rows, or with one array per statement.
export function readQuery1Rows(json) {
  if (!Array.isArray(json)) throw new Error('QUERY 1: the answer is not an array')
  const rows = json.length && json.every(Array.isArray) ? json.at(-1) : json
  if (!rows.length) throw new Error('QUERY 1 returned no rows (it always returns its verdict row)')
  const notRo = rows.filter(r => r?.q1_read_only !== 'on')
  if (notRo.length) throw new Error(`QUERY 1: ${notRo.length} of ${rows.length} rows were not read in a read-only transaction (q1_read_only = ${JSON.stringify(notRo[0]?.q1_read_only)}). Nothing is reported.`)
  const out = rows.map(({ q1_read_only, ...r }) => r)
  const v = out.findIndex(r => r.section === 'Z-VERDICT')
  if (v < 0) throw new Error('QUERY 1: no Z-VERDICT row')
  return [out[v], ...out.filter((_, i) => i !== v)]
}
