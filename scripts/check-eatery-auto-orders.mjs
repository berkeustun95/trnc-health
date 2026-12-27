#!/usr/bin/env node
// ─── Automatic WhatsApp orders (20261321): contact rows are erased on time; sends that need a look ─────────────────────────
//
//   node scripts/check-eatery-auto-orders.mjs --self   # offline: the rule and the reader, red-first against mutants
//   node scripts/check-eatery-auto-orders.mjs          # daily-health (production env: service key, READ ONLY)
//
// RED (exit 1): an eatery_order_contacts row older than 2 h. Unreadable table / truncated read: exit 2 (red). Tables not applied
// yet (PostgREST 404 PGRST205): "skipped", exit 0 (daily-health must stay green until 20261321 is applied).
// ATTENTION (exit 0, a ::warning:: annotation): a send of the last 24 h ended failed / expired / fallback.
// This repo and its Actions logs are PUBLIC: the output is fixed phrases only. No counts, ids, state names of single rows, codes.
// The two tables have no client policy at all; the service key (daily-health's `production` environment) is the only reader.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { judge, ATTENTION_STATES, SENDS_WINDOW_MS } from './lib/eatery-auto-orders-health.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const PAGE = 1000

function loadEnv() {
  const out = {}
  try {
    for (const line of readFileSync(resolve(HERE, '..', '.env'), 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '')
    }
  } catch { /* process.env only */ }
  return { ...out, ...process.env }
}

// Pages by Range; the total comes from Content-Range and must equal the rows received (CLAUDE.md principle 12).
async function readAll(fetchFn, base, key, path) {
  const rows = []
  for (;;) {
    let res
    try {
      res = await fetchFn(`${base}/rest/v1/${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: 'count=exact', Range: `${rows.length}-${rows.length + PAGE - 1}` } })
    } catch { return { error: 'network' } }
    let body = null
    try { body = await res.json() } catch { /* not JSON */ }
    if (res.status === 404 && body?.code === 'PGRST205') return { notApplied: true }
    if (!res.ok && res.status !== 206) return { error: `http_${res.status}` }
    if (!Array.isArray(body)) return { error: 'body' }
    const total = Number((res.headers.get('content-range') || '').split('/')[1])
    if (Number.isNaN(total)) return { error: 'count' }
    rows.push(...body)
    if (rows.length >= total) { if (rows.length !== total) return { error: 'truncated' }; return { rows } }
    if (!body.length) return { error: 'truncated' }
  }
}

// -> { code, lines }. Everything printed comes from here.
export async function runCheck({ base, key, fetchFn = fetch, now = Date.now() }) {
  if (!base || !key) return { code: 2, lines: ['eatery auto-order check: not configured (failing closed)'] }
  const since = new Date(now - SENDS_WINDOW_MS).toISOString()
  const contacts = await readAll(fetchFn, base, key, 'eatery_order_contacts?select=created_at&order=created_at')
  const sends = await readAll(fetchFn, base, key, `eatery_order_sends?select=state,created_at&state=in.(${ATTENTION_STATES.join(',')})&created_at=gte.${encodeURIComponent(since)}&order=created_at`)
  if (contacts.notApplied || sends.notApplied) return { code: 0, lines: ['eatery auto-order check: tables not applied yet, skipped'] }
  if (contacts.error || sends.error) return { code: 2, lines: ['eatery auto-order check: a table could not be read (failing closed)'] }
  const v = judge({ contacts: contacts.rows, sends: sends.rows, now })
  return { code: v.red ? 1 : 0, lines: v.lines, attention: v.attention }
}

// ─── --self ─────────────────────────────────────────────────────────────────
async function self() {
  const problems = []
  let controls = 0
  const eq = (name, got, want) => { controls++; if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) }
  const NOW = Date.parse('2026-12-23T10:00:00Z')
  const ago = ms => new Date(NOW - ms).toISOString()
  const H = 36e5
  // a fake PostgREST: tables = { contacts: rows | Error-ish, sends: rows }
  const rig = (t = {}) => async url => {
    const u = String(url)
    const which = u.includes('eatery_order_contacts') ? 'contacts' : 'sends'
    const spec = t[which] ?? []
    const mk = (body, status = 200, total = Array.isArray(body) ? body.length : 0) => new Response(JSON.stringify(body), { status, headers: { 'content-range': `0-${Math.max(0, total - 1)}/${total}` } })
    if (spec === 'down') return mk({ message: 'x' }, 500)
    if (spec === 'gone') return mk({ code: 'PGRST205', message: 'x' }, 404)
    if (spec === 'truncated') return mk(spec.length ? [] : [{ created_at: ago(1) }], 206, 5)
    if (spec === 'throw') throw new Error('offline')
    return mk(which === 'sends' ? spec.filter(r => ATTENTION_STATES.includes(r.state) && NOW - Date.parse(r.created_at) <= SENDS_WINDOW_MS) : spec)
  }
  const go = async (t, over = {}) => runCheck({ base: 'https://x.supabase.co', key: 'K', fetchFn: rig(t), now: NOW, ...over })
  const c = ms => ({ created_at: ago(ms) })
  const s = (state, ms) => ({ state, created_at: ago(ms) })

  eq('nothing at all: OK', (await go({})).lines, ['eatery auto-order contacts: OK', 'eatery auto-order sends: OK'])
  eq('a fresh contact row (30 min): OK, exit 0', (await go({ contacts: [c(0.5 * H)] })).code, 0)
  eq('a contact row of exactly 2 h: not yet red (the purge deletes strictly older)', (await go({ contacts: [c(2 * H)] })).code, 0)
  const stale = await go({ contacts: [c(0.5 * H), c(2 * H + 1000)] })
  eq('STALE contact row (2 h 1 s): RED, exit 1', stale.code, 1)
  eq('stale contact: the phrase, with no count', stale.lines[0], 'eatery auto-order contacts: RED: a contact row is older than 2 h (the purge is not running)')
  eq('unreadable created_at is stale (fails closed)', (await go({ contacts: [{ created_at: 'nonsense' }] })).code, 1)
  eq('a missing created_at is stale', (await go({ contacts: [{}] })).code, 1)
  for (const st of ['failed', 'expired', 'fallback']) {
    const r = await go({ sends: [s(st, 3 * H)] })
    eq(`a ${st} send in the last 24 h: attention, still exit 0`, [r.code, r.lines[1]], [0, 'eatery auto-order sends: attention: see admin'])
  }
  eq('delivered / read / accepted sends need no attention', (await go({ sends: [s('delivered', H), s('read', H), s('accepted', H), s('sending', H)] })).lines[1], 'eatery auto-order sends: OK')
  eq('a failed send older than 24 h is not attention', (await go({ sends: [s('failed', 25 * H)] })).lines[1], 'eatery auto-order sends: OK')
  eq('stale contact AND failed send: red and attention both say so', (await go({ contacts: [c(3 * H)], sends: [s('failed', H)] })).lines.map(l => l.split(': ').slice(1).join(': ')), ['RED: a contact row is older than 2 h (the purge is not running)', 'attention: see admin'])
  eq('server error on contacts: exit 2', (await go({ contacts: 'down' })).code, 2)
  eq('server error on sends: exit 2', (await go({ sends: 'down' })).code, 2)
  eq('truncated read: exit 2', (await go({ contacts: 'truncated' })).code, 2)
  eq('network failure: exit 2', (await go({ contacts: 'throw' })).code, 2)
  eq('tables not applied yet (404 PGRST205): skipped, exit 0', (await go({ contacts: 'gone', sends: 'gone' })).code, 0)
  eq('no service key: exit 2', (await runCheck({ base: 'https://x.supabase.co', key: '', fetchFn: rig(), now: NOW })).code, 2)
  // output hygiene: whatever the fixture holds, the printed lines are only these fixed phrases
  const FIXED = new Set(['eatery auto-order contacts: OK', 'eatery auto-order contacts: RED: a contact row is older than 2 h (the purge is not running)', 'eatery auto-order sends: OK', 'eatery auto-order sends: attention: see admin',
    'eatery auto-order check: not configured (failing closed)', 'eatery auto-order check: tables not applied yet, skipped', 'eatery auto-order check: a table could not be read (failing closed)'])
  const many = await go({ contacts: [c(3 * H), c(4 * H), c(5 * H)], sends: [s('failed', H), s('expired', H), s('fallback', H), s('failed', 2 * H)] })
  eq('output: only fixed phrases, no digits beyond the "2 h", no count', [many.lines.every(l => FIXED.has(l)), many.lines.join(' ').replace('2 h', '').match(/\d/g)], [true, null])

  // Red-first: each mutant breaks the rule in one way; at least one case must change its answer, or the cases prove nothing.
  const libPath = resolve(HERE, 'lib/eatery-auto-orders-health.mjs')
  const src = readFileSync(libPath, 'utf8')
  const dir = mkdtempSync(join(tmpdir(), 'eatery-auto-health-'))
  const MUTANTS = [
    ['threshold 2 h -> 20 h (a stale row passes)', 'CONTACT_MAX_AGE_MS = 2 * 36e5', 'CONTACT_MAX_AGE_MS = 20 * 36e5'],
    ['boundary: exactly 2 h is red', 'now - t > CONTACT_MAX_AGE_MS', 'now - t >= CONTACT_MAX_AGE_MS'],
    ['stale rows ignored', 'const stale = staleContacts(contacts, now).length > 0', 'const stale = false'],
    ['unreadable time passes', '!Number.isFinite(t) || now - t > CONTACT_MAX_AGE_MS', 'Number.isFinite(t) && now - t > CONTACT_MAX_AGE_MS'],
    ['expired sends not watched', "['failed', 'expired', 'fallback']", "['failed', 'fallback']"],
    ['24 h window removed', 'now - t <= SENDS_WINDOW_MS', 'true'],
    ['attention made red', 'red: stale,', 'red: stale || attention,'],
    ['the stale line prints a count', "'eatery auto-order contacts: RED: a contact row is older than 2 h (the purge is not running)'", '`eatery auto-order contacts: RED: ${staleContacts(contacts, now).length} contact rows are older than 2 h (the purge is not running)`'],
  ]
  const probe = async mod => {
    const j = (contacts, sends) => mod.judge({ contacts, sends, now: NOW })
    return JSON.stringify([j([c(2 * H + 1000)], []), j([c(2 * H)], []), j([{ created_at: 'x' }], []), j([], [s('expired', H)]), j([], [s('failed', 30 * H)]), j([c(3 * H), c(4 * H)], [s('failed', H)])])
  }
  const real = await probe({ judge })
  try {
    for (const [i, [name, from, to]] of MUTANTS.entries()) {
      if (!src.includes(from)) { problems.push(`mutant anchor missing: ${name}`); continue }
      const f = join(dir, `m${i}.mjs`)
      writeFileSync(f, src.replace(from, to))
      const mod = await import(pathToFileURL(f).href)
      controls++
      const noticed = (await probe(mod)) !== real
      console.log(`  mutant "${name}": ${noticed ? 'RED' : 'NOT NOTICED'}`)
      if (!noticed) problems.push(`mutant not noticed: ${name}`)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
  if (problems.length) { console.error(`✗ eatery auto-orders self-test: ${problems.length} problem(s)`); for (const p of problems) console.error('  - ' + p); process.exit(1) }
  console.log(`✓ eatery auto-orders self-test ok (${controls} controls, ${MUTANTS.length} mutants all noticed)`)
}

if (process.argv.includes('--self')) { await self(); process.exit(0) }

// ─── the real run ───────────────────────────────────────────────────────────
const E = loadEnv()
const r = await runCheck({ base: E.EXPO_PUBLIC_SUPABASE_URL, key: E.SUPABASE_SERVICE_ROLE_KEY })
for (const l of r.lines) console.log(l)
if (r.attention) console.log('::warning title=Automatic WhatsApp orders::a send ended failed, expired or fallback in the last 24 h: see the admin screen')
if (r.code === 1) console.error('::error::a contact row of an automatic order is older than 2 hours: the purge job is not running')
process.exit(r.code)
