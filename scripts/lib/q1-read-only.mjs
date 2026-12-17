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
//   3. Every returned row carries current_setting('transaction_read_only') from that same SELECT. A row
//      without 'on' fails the run and no row is reported.

// Positions of every ';' outside '…' / "…" / $tag$…$tag$ / -- … / /* … */.
export function statementEnds(sql) {
  const ends = []
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i], n = sql[i + 1]
    if (c === "'" || c === '"') {
      for (i++; i < sql.length; i++) {
        if (sql[i] === c) { if (sql[i + 1] === c) { i++; continue } break }
      }
    } else if (c === '-' && n === '-') {
      const e = sql.indexOf('\n', i); i = e < 0 ? sql.length : e
    } else if (c === '/' && n === '*') {
      let depth = 1
      for (i += 2; i < sql.length && depth; i++) {
        if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i++ } else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i++ }
      }
      i--
    } else if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))
      if (m && !/[A-Za-z0-9_]/.test(sql[i - 1] ?? '')) {
        const close = sql.indexOf(m[0], i + m[0].length)
        if (close < 0) throw new Error('unterminated dollar quote')
        i = close + m[0].length - 1
      }
    } else if (c === ';') ends.push(i)
  }
  return ends
}

export function wrapQuery1(q1) {
  const ends = statementEnds(q1)
  const tail = ends.at(-1)
  const body = tail !== undefined && /^\s*(--[^\n]*\n?\s*)*$/.test(q1.slice(tail + 1))
    ? q1.slice(0, tail) : q1
  const inner = statementEnds(body)
  if (inner.length) throw new Error(`QUERY 1 is not one statement: ${inner.length} ';' outside quotes and comments. Refusing to send it.`)
  return `SET TRANSACTION READ ONLY;\nSELECT current_setting('transaction_read_only') AS q1_read_only, q1.* FROM (\n${body}\n) q1`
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
