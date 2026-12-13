// Column references of a migration's SQL, checked against the live-column reference supabase/schema_drift_audit.sql.
// Why: 20261286's first production apply (run 49116627379) died at its self-test setup with 42703, because an INSERT named
// reviews.appointment_id (dropped by 20261004) and the PGlite stand-in still had the column, so the harness passed.
import { readFileSync } from 'node:fs'

const strip = s => s.replace(/--[^\n]*/g, m => ' '.repeat(m.length))

// table -> Map(column -> { nn, hasDefault }) from the audit's expected(tbl, col, is_notnull, dflt, typ) VALUES rows
export const parseAudit = (text) => {
  const m = new Map()
  for (const l of text.split('\n')) {
    const r = l.match(/^\s*\('([a-z_0-9]+)', '([a-z_0-9]+)', (true|false), (NULL|'(?:[^']|'')*'), '[^']*'\),?\s*$/)
    if (!r) continue
    if (!m.has(r[1])) m.set(r[1], new Map())
    m.get(r[1]).set(r[2], { nn: r[3] === 'true', hasDefault: r[4] !== 'NULL' })
  }
  return m
}

// a table the audit does not cover, read from the repo DDL that created it (CREATE TABLE <qualified> ( ... ); one column per line)
export const parseCreateTable = (text, qualified) => {
  const s = strip(text)
  const i = s.search(new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${qualified.replace('.', '\\.')}\\s*\\(`, 'i'))
  if (i < 0) return null
  const body = s.slice(s.indexOf('(', i) + 1)
  const cols = new Map()
  for (const line of body.split('\n')) {
    if (/^\s*\)\s*;/.test(line)) break
    const c = line.match(/^\s*([a-z_][a-z0-9_]*)\s+[a-z]/i)
    if (!c || /^(constraint|primary|unique|check|foreign)$/i.test(c[1])) continue
    cols.set(c[1], { nn: /NOT\s+NULL/i.test(line), hasDefault: /\bDEFAULT\b/i.test(line) })
  }
  return cols
}

const KEYWORDS = new Set(['and', 'or', 'not', 'is', 'null', 'in', 'any', 'all', 'array', 'uuid', 'text', 'jsonb', 'true', 'false', 'now', 'current_date', 'interval',
  'exists', 'select', 'from', 'where', 'case', 'when', 'then', 'else', 'end', 'like', 'distinct', 'date', 'count', 'coalesce', 'as', 'on', 'between', 'int', 'boolean'])

// the top-level comma split of a SET list
const splitTop = (s) => {
  const out = []; let depth = 0, q = false, cur = ''
  for (const ch of s) {
    if (ch === "'") q = !q
    if (!q) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue } }
    cur += ch
  }
  if (cur.trim()) out.push(cur)
  return out
}

const bare = t => t.replace(/^public\./i, '').toLowerCase()
const isPlaceholder = t => /[%$]/.test(t)

// Every column the SQL names: INSERT column lists, UPDATE ... SET targets, columns read in WHERE, (SELECT col FROM tbl), and the
// per-table columns of the self-test's step table (tbl, id, ucol) rows. Returns Map(table -> Map(column -> Set(kinds)))
// plus the INSERT column lists (for the NOT NULL check). `placeholderTables` is what a %I table placeholder stands for.
export const columnRefs = (rawSql, placeholderTables) => {
  const s = strip(rawSql)
  const refs = new Map()
  const add = (tbl, col, kind) => {
    const tables = isPlaceholder(tbl) ? placeholderTables : [bare(tbl)]
    for (const t of tables) {
      if (!refs.has(t)) refs.set(t, new Map())
      if (!refs.get(t).has(col)) refs.get(t).set(col, new Set())
      refs.get(t).get(col).add(kind)
    }
  }
  const inserts = []
  for (const m of s.matchAll(/INSERT\s+INTO\s+((?:[a-z_]+\.)?[a-z_]+)\s*\(([^)]*)\)/gi)) {
    const tbl = bare(m[1]); const cols = m[2].split(',').map(c => c.trim()).filter(Boolean)
    inserts.push({ tbl, cols })
    for (const c of cols) add(tbl, c, 'insert')
  }
  for (const m of s.matchAll(/UPDATE\s+(?:ONLY\s+)?((?:[a-z_]+\.)?[a-z_%$0-9]+)\s+SET\s+/gi)) {
    const rest = s.slice(m.index + m[0].length)
    const end = rest.search(/\bWHERE\b|\bRETURNING\b|;/i)
    for (const part of splitTop(end < 0 ? rest.slice(0, 300) : rest.slice(0, end))) {
      const c = part.match(/^\s*([a-z_][a-z0-9_]*)\s*=/i)
      if (c) add(m[1], c[1], 'set')
    }
  }
  for (const m of s.matchAll(/\(\s*SELECT\s+([a-z_][a-z0-9_]*)\s+FROM\s+((?:[a-z_]+\.)?[a-z_]+)\b/gi)) add(m[2], m[1], 'select')
  for (const m of s.matchAll(/\bFROM\s+((?:[a-z_]+\.)?[a-z_%$0-9]+)(?:\s+(?:AS\s+)?[a-z_][a-z0-9_]*)?\s+WHERE\s/gi)) {
    let rest = s.slice(m.index + m[0].length); let depth = 0, cut = rest.length
    for (let i = 0; i < rest.length; i++) {
      const ch = rest[i]
      if (ch === '(') depth++
      if (ch === ')') { if (depth === 0) { cut = i; break } depth-- }
      if (ch === ';') { cut = i; break }
    }
    let cond = rest.slice(0, cut).replace(/\bRETURNING\b[\s\S]*/i, '').replace(/'(?:[^']|'')*'/g, ' ').replace(/'/g, ' ')
      .replace(/%\d*\$?[A-Za-z]/g, ' ').replace(/::[a-z_]+(\[\])?/gi, ' ')
    for (const t of cond.matchAll(/(?<![.\w$])([a-z_][a-z0-9_]*)(\.)?([a-z_][a-z0-9_]*)?(?![\w$])(\s*\()?/g)) {
      if (t[4]) continue
      const name = t[2] ? t[3] : t[1]
      if (!name || KEYWORDS.has(name) || /^(v|p)_/.test(name)) continue
      add(m[1], name, 'where')
    }
  }
  for (const m of s.matchAll(/\(\s*'([a-z_]+)',\s+v_[a-z0-9_]+,\s+'([a-z_]+)',/g)) add(m[1], m[2], 'step-ucol')
  return { refs, inserts }
}

// -> { checked: [{tbl, col, kinds, status: 'OK'|'MISSING'}], skipped: [tbl], nnMissing: [{tbl, cols}] }
export const checkRefs = (sql, audit, ddlFallbacks, placeholderTables) => {
  const { refs, inserts } = columnRefs(sql, placeholderTables)
  const known = new Map()
  const skipped = []
  const source = {}
  for (const tbl of refs.keys()) {
    if (audit.has(tbl)) { known.set(tbl, audit.get(tbl)); source[tbl] = 'schema_drift_audit.sql' } else if (ddlFallbacks[tbl]) { known.set(tbl, ddlFallbacks[tbl]); source[tbl] = 'repo DDL' } else skipped.push(tbl)
  }
  const checked = []
  for (const [tbl, cols] of refs) {
    if (!known.has(tbl)) continue
    for (const [col, kinds] of cols) checked.push({ tbl, col, kinds: [...kinds].join('+'), status: known.get(tbl).has(col) ? 'OK' : 'MISSING' })
  }
  const nnMissing = []
  for (const { tbl, cols } of inserts) {
    if (!known.has(tbl)) continue
    const need = [...known.get(tbl)].filter(([, v]) => v.nn && !v.hasDefault).map(([c]) => c)
    const miss = need.filter(c => !cols.includes(c))
    if (miss.length) nnMissing.push({ tbl, cols: miss, insert: cols.join(',') })
  }
  return { checked, skipped, nnMissing, source }
}

export const readFile = p => readFileSync(p, 'utf8')
