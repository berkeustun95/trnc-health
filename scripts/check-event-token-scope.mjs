#!/usr/bin/env node
// Consent boundary: event_push_tokens (20261318) holds the push address of people who said yes to EVENT REMINDERS ONLY.
// Only send-event-reminders may read it, through event_address.ts, and only for messages about events a person is going to.
// Offline and light (text only). `node scripts/check-event-token-scope.mjs --self-test` proves every rule can go red.
//   1. Outside supabase/functions/send-event-reminders/, no file under supabase/functions/ (subfolders and files directly in it; .ts .tsx .mts
//      .js .mjs .json, test files too) may contain event_push_tokens, event_address or overlayEventAddresses.
//   2. Inside it, only event_address.ts and event_address_test.ts name the table.
//   3. index.ts calls overlayEventAddresses exactly once, before filterSends and before the event_reminder_sends claim.
//   4. If index.ts has sendAdminNotices (arrives with PR #840), no call passes it the profiles map and its body never uses that map.
//   5. In supabase/migrations only 20261318* and 20261319* name the table.
// Not covered (out of scope): a name built from string pieces; the table named in files outside supabase/functions and supabase/migrations.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const FUNCS = 'supabase/functions'
const OWN = `${FUNCS}/send-event-reminders/`
const EXT = /\.(ts|tsx|mts|js|mjs|json)$/
const NAMES = /event_push_tokens|event_address|overlayEventAddresses/
const TABLE = /event_push_tokens/

// files: Map relPath -> text for everything under supabase/functions; migrations: Map filename -> text.
export function scan(files, migrations) {
  const problems = []
  for (const [p, text] of files) {
    if (!EXT.test(p)) continue
    if (!p.startsWith(OWN)) { if (NAMES.test(text)) problems.push(`${p}: references the event-only address (${text.match(NAMES)[0]})`) }
    else if (TABLE.test(text) && !/^event_address(_test)?\.ts$/.test(p.slice(OWN.length))) problems.push(`${p}: names event_push_tokens; only event_address.ts may`)
  }
  for (const [f, text] of migrations) if (TABLE.test(text) && !/^2026131[89]/.test(f)) problems.push(`supabase/migrations/${f}: names event_push_tokens (only 20261318*/20261319* may)`)

  const idx = files.get(`${OWN}index.ts`)
  if (idx == null) problems.push(`${OWN}index.ts is missing`)
  else {
    const calls = [...idx.matchAll(/overlayEventAddresses\(supabase/g)].map(m => m.index)
    const filter = idx.indexOf('filterSends(planned.sends'), claim = idx.indexOf("from('event_reminder_sends')")
    if (calls.length !== 1) problems.push(`index.ts: overlayEventAddresses must be called exactly once (found ${calls.length})`)
    else if (filter < 0 || claim < 0 || calls[0] > filter || calls[0] > claim) problems.push('index.ts: the overlay must come before filterSends and before the event_reminder_sends claim')
    const decl = idx.search(/function sendAdminNotices\(/)
    if (decl >= 0) {
      const end = idx.indexOf('\n}\n', decl)
      const body = idx.slice(decl, end < 0 ? undefined : end).replace(/from\('profiles'\)/g, '')
      if (/\bprofiles\b/.test(body)) problems.push('index.ts: sendAdminNotices uses the profiles map (admin notices must not get event-only addresses)')
      for (const m of idx.matchAll(/sendAdminNotices\(([^)]*)\)/g)) {
        if (idx.slice(Math.max(0, m.index - 20), m.index).includes('function ')) continue
        if (/\bprofiles\b/.test(m[1])) problems.push('index.ts: a sendAdminNotices call is handed the profiles map')
      }
    }
  }
  return problems
}

function walk(dir, out = new Map()) {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`
    if (e.isDirectory()) walk(p, out)
    else if (EXT.test(e.name)) out.set(p, readFileSync(join(ROOT, p), 'utf8'))
  }
  return out
}
const loadMigrations = () => {
  const m = new Map()
  if (existsSync(join(ROOT, 'supabase/migrations'))) for (const f of readdirSync(join(ROOT, 'supabase/migrations'))) if (f.endsWith('.sql')) m.set(f, readFileSync(join(ROOT, 'supabase/migrations', f), 'utf8'))
  return m
}

function selfTest() {
  const good = () => new Map([
    [`${FUNCS}/other/index.ts`, 'x'], [`${FUNCS}/top.ts`, 'x'], [`${FUNCS}/deploy-config.json`, '{}'],
    [`${OWN}event_address.ts`, "from('event_push_tokens')"], [`${OWN}event_address_test.ts`, 'event_push_tokens'],
    [`${OWN}index.ts`, "overlayEventAddresses(supabase, ids, profiles)\nfilterSends(planned.sends\nfrom('event_reminder_sends')\nasync function sendAdminNotices(supabase, n) {\n  from('profiles').select('x')\n}\nawait sendAdminNotices(supabase, notices)\n"],
  ])
  const mig = () => new Map([['20261318_event_push_tokens.sql', 'event_push_tokens'], ['20261319_undo_event_push_tokens.sql', 'event_push_tokens'], ['20261001_a.sql', 'x']])
  let bad = 0
  const t = (name, files, migs, expect) => {
    const got = scan(files, migs).length
    const ok = expect ? got > 0 : got === 0
    if (!ok) bad++
    console.log(`  ${ok ? 'OK ' : 'BAD'}  ${name} (${got} problem${got === 1 ? '' : 's'}, expected ${expect ? 'some' : 'none'})`)
  }
  t('clean tree (positive control)', good(), mig(), false)
  for (const [ext, content] of [['ts', 'event_push_tokens'], ['mjs', 'overlayEventAddresses'], ['json', '"event_address"'], ['tsx', 'event_push_tokens'], ['mts', 'event_address'], ['js', 'event_push_tokens']]) {
    const f = good(); f.set(`${FUNCS}/other/x.${ext}`, `// ${content}`); t(`another function names it (.${ext}, ${content})`, f, mig(), true)
  }
  { const f = good(); f.set(`${FUNCS}/top.ts`, "import './send-event-reminders/event_address.ts'"); t('file directly in supabase/functions/ imports the overlay', f, mig(), true) }
  { const f = good(); f.set(`${FUNCS}/other/x.txt`, 'event_push_tokens'); t('a non-code extension is not scanned (control)', f, mig(), false) }
  { const f = good(); f.set(`${OWN}organiser.ts`, "from('event_push_tokens')"); t('another file inside send-event-reminders names the table', f, mig(), true) }
  { const f = good(); f.set(`${OWN}index.ts`, f.get(`${OWN}index.ts`).replace('overlayEventAddresses(supabase, ids, profiles)\nfilterSends(planned.sends', 'filterSends(planned.sends\noverlayEventAddresses(supabase, ids, profiles)')); t('overlay after filterSends', f, mig(), true) }
  { const f = good(); f.set(`${OWN}index.ts`, f.get(`${OWN}index.ts`).replace("overlayEventAddresses(supabase, ids, profiles)\nfilterSends(planned.sends\nfrom('event_reminder_sends')", "filterSends(planned.sends\noverlayEventAddresses(supabase, ids, profiles)\nfrom('event_reminder_sends')")); t('overlay after filterSends only', f, mig(), true) }
  { const f = good(); f.set(`${OWN}index.ts`, f.get(`${OWN}index.ts`).replace('overlayEventAddresses(supabase, ids, profiles)\n', '')); t('overlay call missing', f, mig(), true) }
  { const f = good(); f.set(`${OWN}index.ts`, f.get(`${OWN}index.ts`).replace('sendAdminNotices(supabase, notices)', 'sendAdminNotices(supabase, notices, profiles)')); t('sendAdminNotices handed the profiles map', f, mig(), true) }
  { const f = good(); f.set(`${OWN}index.ts`, f.get(`${OWN}index.ts`).replace("from('profiles').select('x')", 'profiles.get(id)')); t('sendAdminNotices body uses the profiles map', f, mig(), true) }
  { const m = mig(); m.set('20261320_other.sql', 'select * from event_push_tokens'); t('another migration names the table', good(), m, true) }
  process.exit(bad ? 1 : 0)
}

if (process.argv.includes('--self-test')) selfTest()
else {
  const files = walk(FUNCS), migs = loadMigrations()
  const problems = scan(files, migs)
  if (problems.length) { console.error(problems.map(p => `  ✗ ${p}`).join('\n')); console.error('\n  event_push_tokens is a consent boundary: see the header of scripts/check-event-token-scope.mjs.'); process.exit(1) }
  console.log(`event-token scope: OK — ${files.size} function files and ${migs.size} migrations scanned, 0 findings`)
}
