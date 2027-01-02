#!/usr/bin/env node
// Weekly draw: constants/checkinDraw.js must say what the SQL does.
//
//   npm run draw:check                                  (supabase/migrations)
//   node scripts/check-checkin-draw.mjs <migrationsDir>
//
// Reads TEXT: it answers "were the two written to agree", never "was the migration applied".
// Each object is taken from the LATEST migration that defines it; held undo files are not part of
// the chain. DRAW_WINNERS_PER_WEEK is not compared (it is draw_wins' primary key, not a number).
// No migration defines private.draw_limits() yet → SKIPPED, exit 0.

import { readFileSync, readdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { undoTargets } from './lib/undo-directive.mjs'
import * as C from '../constants/checkinDraw.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIR = resolve(process.argv[2] ?? resolve(ROOT, 'supabase/migrations'))
const DRAW_FILE = '20261342_checkin_draw.sql'

const LIMIT_KEYS = {
  bonus_tickets: 'DRAW_BONUS_TICKETS',
  tickets_per_day: 'DRAW_TICKETS_PER_DAY',
  code_days: 'DRAW_CODE_DAYS',
  cooldown_weeks: 'DRAW_COOLDOWN_WEEKS',
  max_teens: 'DRAW_MAX_TEENS',
  invite_hours: 'DRAW_INVITE_HOURS',
  rules_version: 'DRAW_RULES_VERSION',
  consent_version: 'DRAW_CONSENT_VERSION',
}

const fail = msg => { console.error(`draw check: FAIL — ${msg}`); process.exit(1) }

const names = readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const chain = names
  .map(name => ({ name, raw: readFileSync(resolve(DIR, name), 'utf8') }))
  .filter(f => !undoTargets(f.raw, f.name, names))
  .map(f => ({ name: f.name, sql: f.raw.replace(/--[^\n]*/g, '') }))

const latest = re => chain.filter(f => re.test(f.sql)).at(-1) ?? null

function latestBody(fn) {
  const head = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${fn.replace('.', '\\.')}\\s*\\(`, 'gi')
  const file = latest(new RegExp(head.source, 'i'))
  if (!file) return null
  const at = [...file.sql.matchAll(head)].at(-1).index
  const body = /\bAS\s+(\$\w*\$)([\s\S]*?)\1/.exec(file.sql.slice(at))
  if (!body) fail(`${file.name}: ${fn} has no dollar-quoted body that can be read`)
  return { file: file.name, body: body[2] }
}

const limits = latestBody('private.draw_limits')
if (!limits) {
  if (names.includes(DRAW_FILE)) fail(`${DRAW_FILE} is there but no migration defines private.draw_limits()`)
  console.log(`draw check: SKIPPED: no migration in ${DIR} defines private.draw_limits(), nothing was compared`)
  process.exit(0)
}

const object = /^\s*SELECT\s+jsonb_build_object\s*\(([\s\S]*)\)\s*;?\s*$/i.exec(limits.body)
if (!object) fail(`${limits.file}: private.draw_limits() is not a single SELECT jsonb_build_object(...)`)
const inner = object[1].trim()
const pair = /\s*'([a-z0-9_]+)'\s*,\s*(\d+|'[^'\\]*')\s*(?:,(?=\s*')|$)/y
const sql = new Map()
while (pair.lastIndex < inner.length) {
  const at = pair.lastIndex
  const m = pair.exec(inner)
  if (!m) fail(`${limits.file}: cannot read draw_limits() at: ${inner.slice(at, at + 60)}`)
  if (sql.has(m[1])) fail(`${limits.file}: draw_limits() repeats the key ${m[1]}`)
  sql.set(m[1], m[2].startsWith("'") ? m[2].slice(1, -1) : Number(m[2]))
}

const rules = latestBody('public.get_draw_rules')
const strip = rules && /private\.draw_limits\(\)\s*-\s*ARRAY\s*\[([^\]]*)\]/i.exec(rules.body)
if (!strip) fail('cannot read which keys get_draw_rules() keeps from users')
const hidden = new Set([...strip[1].matchAll(/'([a-z0-9_]+)'/g)].map(m => m[1]))

const problems = []
let compared = 0
const same = (label, sqlValue, constant) => {
  compared++
  if (C[constant] !== sqlValue) problems.push(`${label}: SQL says ${JSON.stringify(sqlValue)}, ${constant} says ${JSON.stringify(C[constant])}`)
}

for (const [key, constant] of Object.entries(LIMIT_KEYS)) {
  if (!sql.has(key)) fail(`${limits.file}: draw_limits() has no key ${key}`)
  if (hidden.has(key)) problems.push(`${key}: get_draw_rules() hides it from users, yet the app holds it as ${constant}`)
  same(`${key} (${limits.file})`, sql.get(key), constant)
}
for (const key of sql.keys()) {
  if (!(key in LIMIT_KEYS) && !hidden.has(key)) problems.push(`${key}: users get it from get_draw_rules() but constants/checkinDraw.js has no value for it`)
}

const draw = latestBody('private.run_weekly_draw')
const when = draw && /\(\s*p_week\s*\+\s*(\d+)\s*\)\s*\+\s*time\s+'(\d{2}):00'/i.exec(draw.body)
if (!when) fail("cannot read the draw day and hour from private.run_weekly_draw: expected (p_week + N) + time 'HH:00'")
same(`draw day, 1 = Monday (${draw.file})`, (Number(when[1]) % 7) + 1, 'DRAW_ISO_DAY')
same(`draw hour (${draw.file})`, Number(when[2]), 'DRAW_HOUR')

// One second before the Cyprus midnight that ends the last day.
const endOfDay = /private\.cyprus_day\s*\(\s*p_now\s*\)[^;]*?\+\s*1\s*\)\s*::\s*timestamp\s+AT\s+TIME\s+ZONE\s+'Asia\/Famagusta'\s*\)\s*-\s*interval\s+'1 second'/i.test(draw.body)
same(`prize code's last minute (${draw.file})`, endOfDay ? '23:59' : 'not the end of a Cyprus day', 'DRAW_CODE_END')

const slotFile = latest(/CONSTRAINT\s+draw_tickets_slot_check\s+CHECK/i)
const slot = slotFile && /source\s*=\s*'checkin'\s+AND\s+slot\s*(?:=\s*\d+|IN\s*\(([^)]*)\))/i.exec(slotFile.sql)
if (!slot) fail('cannot read the check-in slots from draw_tickets_slot_check')
same(`tickets per check-in (${slotFile.name})`, slot[1] ? slot[1].split(',').length : 1, 'DRAW_TICKETS_PER_CHECKIN')

if (problems.length) fail(`\n  ${problems.join('\n  ')}`)
console.log(`draw check: OK (${compared} values agree; draw_limits from ${limits.file})`)
