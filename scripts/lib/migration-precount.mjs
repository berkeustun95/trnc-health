// ─── A migration's companion count: supabase/migration_precounts/<same file name>.sql ───────────────────
//
// scripts/supabase-migrate.mjs runs it before the migration is sent and prints the result in a PUBLIC Actions log, so
// this prints labelled non-negative integers and nothing else: the labels are fixed here (never taken from the query),
// and any other shape of answer is refused without printing a value or a key from it.
//
// Read-only the way scripts/lib/q1-read-only.mjs does it: one request, SET TRANSACTION READ ONLY first, the SELECT LAST
// (the endpoint may answer with the last statement's rows, or one array per statement; a trailing COMMIT would leave the
// first shape empty), wrapped as a subquery beside a column proving the transaction really was read-only.
import { statementEnds } from './q1-read-only.mjs'

export const PRECOUNT_REQUIRED = /^-- precount: required[ \t\r]*$/m
export const PRECOUNT_COLUMNS = { matches: null, orders: 'orders', tap_counters: 'tap counters', admin_audit_rows: 'admin_audit rows', partner_off_rows: 'partner_off rows' }
const PROOF = 'precount_read_only'

export function wrapPrecount(sql) {
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(sql.replace(/\r\n/g, '\n'))) throw new Error('it has a control character')
  const text = sql.replace(/\r\n/g, '\n')
  const ends = statementEnds(text)
  const tail = ends.at(-1)
  const body = tail !== undefined && /^\s*(--[^\n]*\n?\s*)*$/.test(text.slice(tail + 1)) ? text.slice(0, tail) : text
  if (statementEnds(body).length) throw new Error('it is not one statement')
  if (!/^(SELECT|WITH)\b/i.test(body.replace(/^(\s+|--[^\n]*(\n|$)|\/\*[\s\S]*?\*\/)+/, ''))) throw new Error('it does not start with SELECT or WITH')
  if (body.toLowerCase().includes(PROOF)) throw new Error(`it names the proof column ${PROOF}`)
  return `SET TRANSACTION READ ONLY;\nSET LOCAL statement_timeout = '10s';\nSELECT pc.*, current_setting('transaction_read_only') AS ${PROOF} FROM (\n${body}\n) pc`
}

// Returns the integers by column, or throws a FIXED message (nothing from the answer).
export function readPrecount(json) {
  const refuse = why => { throw new Error(why) }
  if (!Array.isArray(json)) refuse('the answer is not a list of rows')
  const rows = json.length && json.every(Array.isArray) ? json.at(-1) : json
  if (rows.length !== 1) refuse('the answer is not exactly one row')
  const row = rows[0]
  const want = [...Object.keys(PRECOUNT_COLUMNS), PROOF].sort().join(',')
  if (row === null || typeof row !== 'object' || Object.keys(row).sort().join(',') !== want) refuse('the row does not have exactly the expected columns')
  if (row[PROOF] !== 'on') refuse('the count was not read in a read-only transaction')
  const out = {}
  for (const k of Object.keys(PRECOUNT_COLUMNS)) {
    if (typeof row[k] !== 'number' || !Number.isSafeInteger(row[k]) || row[k] < 0) refuse('a column is not a non-negative integer')
    out[k] = row[k]
  }
  return out
}

export const precountLine = c => 'partner #1: ' + Object.entries(PRECOUNT_COLUMNS).filter(([, label]) => label).map(([k, label]) => `${label} ${c[k]}`).join(', ')
