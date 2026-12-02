#!/usr/bin/env node
// ─── The Hermes slot timers agree everywhere (offline) ───────────────────────
// One source: ops/hermes/slot-timer/slots.json. Everything else is compared to it, in both directions:
//   * each slot's GitHub cron (the workflow's `schedule`) fires at the slot's UTC minute/hour, and the workflow has no cron
//     that is not a slot;
//   * each slot has a timer file named slot.timer whose OnCalendar is `*-*-* HH:MM:00 UTC`, Persistent=true, and
//     Unit=ada-slot@<workflow>.service; no timer file exists that is not a slot;
//   * the wrapper's allowlist is exactly the set of slot workflows;
//   * the workflows that declare a boolean `timer_slot` input (default false) are exactly the slot workflows;
//   * the wrapper sends only the fixed body (timer_slot true, ref main) and never apply/prune.
// Usage: node scripts/check-slot-timers.mjs [--self]
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { parseSlots } from './lib/slot-timer.mjs'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const WF_DIR = '.github/workflows', DIR = 'ops/hermes/slot-timer'
const WRAPPER = `${DIR}/ada-slot-dispatch`
const WF_FILES = ['araclar-photo-cleanup', 'daily-health', 'gisekibris-feed', 'novest-images']

const hh = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

// src: { slots: text, workflows: {name: text}, timers: {file: text}, wrapper: text }  -> problems[]
export function check(src, yaml) {
  const p = []
  const s = parseSlots(src.slots)
  if (!s.ok) return [`slots.json: ${s.error}`]
  const names = [...new Set(s.slots.map(x => x.workflow))].sort()

  // 1. crons
  for (const wf of WF_FILES) {
    let doc
    try { doc = yaml.load(src.workflows[wf]) } catch { p.push(`${wf}.yml does not parse`); continue }
    const crons = (doc?.on?.schedule ?? []).map(x => x?.cron)
    const want = s.slots.filter(x => x.workflow === wf)
    const got = new Set()
    for (const c of crons) {
      const m = /^(\d{1,2}) ([\d,]+) \* \* \*$/.exec(String(c))
      if (!m) { p.push(`${wf}: cron '${c}' is not "M H[,H] * * *"`); continue }
      for (const h of m[2].split(',')) got.add(hh(Number(h) * 60 + Number(m[1])))
    }
    const wantSet = new Set(want.map(x => x.utc))
    for (const u of wantSet) if (!got.has(u)) p.push(`${wf}: slot ${u} UTC has no matching cron`)
    for (const u of got) if (!wantSet.has(u)) p.push(`${wf}: cron ${u} UTC is not a slot`)
    // 4. timer_slot input
    const ti = doc?.on?.workflow_dispatch?.inputs?.timer_slot
    const declares = ti !== undefined
    if (want.length && !(declares && ti.type === 'boolean' && ti.default === false)) p.push(`${wf}: needs a boolean timer_slot input defaulting to false`)
    if (!want.length && declares) p.push(`${wf}: declares timer_slot but has no slot`)
  }

  // 2. timers
  const files = Object.keys(src.timers)
  for (const x of s.slots) {
    const t = src.timers[`${x.timer}.timer`]
    if (t === undefined) { p.push(`${x.timer}: timer file is missing`); continue }
    const oc = [...t.matchAll(/^OnCalendar=(.*)$/gm)].map(m => m[1].trim())
    if (oc.length !== 1 || oc[0] !== `*-*-* ${x.utc}:00 UTC`) p.push(`${x.timer}: OnCalendar must be exactly "*-*-* ${x.utc}:00 UTC" (found ${oc.length} line(s))`)
    if (!/^Persistent=true$/m.test(t)) p.push(`${x.timer}: Persistent=true is missing`)
    const un = [...t.matchAll(/^Unit=(.*)$/gm)].map(m => m[1].trim())
    if (un.length !== 1 || un[0] !== `ada-slot@${x.workflow}.service`) p.push(`${x.timer}: Unit must be ada-slot@${x.workflow}.service`)
  }
  const known = new Set(s.slots.map(x => `${x.timer}.timer`))
  for (const f of files) if (!known.has(f)) p.push(`${f}: timer file is not in slots.json`)

  // 3. wrapper allowlist and fixed body
  const m = /^ALLOWED=\(([^)]*)\)/m.exec(src.wrapper)
  const al = m ? m[1].trim().split(/\s+/).filter(Boolean).sort() : null
  if (!al) p.push('wrapper: no ALLOWED=(...) line')
  else if (JSON.stringify(al) !== JSON.stringify(names)) p.push(`wrapper: allowlist (${al.join(' ')}) differs from the slot workflows (${names.join(' ')})`)
  const bodies = [...src.wrapper.matchAll(/^body='(.*)'$/gm)].map(x => x[1])
  if (bodies.length !== 1 || bodies[0] !== '{"ref":"main","inputs":{"timer_slot":"true"}}') p.push('wrapper: the request body must be exactly {"ref":"main","inputs":{"timer_slot":"true"}}')
  if (/apply|prune/i.test(src.wrapper.replace(/^#.*$/gm, ''))) p.push('wrapper: code mentions apply/prune (it must never send them)')
  return p
}

function load() {
  const rd = (f) => readFileSync(resolve(ROOT, f), 'utf8')
  const workflows = {}
  for (const w of WF_FILES) workflows[w] = rd(`${WF_DIR}/${w}.yml`)
  const timers = {}
  for (const f of readdirSync(resolve(ROOT, DIR)).filter(f => f.endsWith('.timer'))) timers[f] = rd(`${DIR}/${f}`)
  return { slots: rd(`${DIR}/slots.json`), workflows, timers, wrapper: rd(WRAPPER) }
}

function selftest(yaml) {
  const base = load()
  let bad = 0
  const clean = check(base, yaml)
  if (clean.length) { console.log(`✗ selftest: the real tree is not clean: ${clean[0]}`); bad++ } else console.log('✓ selftest: the real tree is clean')
  const red = (name, mutate, expect) => {
    const c = structuredClone(base)
    const before = JSON.stringify(c); mutate(c)
    if (JSON.stringify(c) === before) { console.log(`✗ ${name}: the break did not land`); bad++; return }
    const out = check(c, yaml)
    if (out.some(x => x.includes(expect))) console.log(`✓ red: ${name}`)
    else { console.log(`✗ ${name}: not noticed (wanted "${expect}", got ${JSON.stringify(out)})`); bad++ }
  }
  const sub = (obj, key, from, to) => { if (!obj[key].includes(from)) throw new Error(`anchor missing: ${from}`); obj[key] = obj[key].replace(from, to) }
  red('timer OnCalendar off by a minute', c => sub(c.timers, 'ada-slot-daily-health.timer', '05:07:00', '05:08:00'), 'OnCalendar must be')
  red('timer Unit points at another workflow', c => sub(c.timers, 'ada-slot-gisekibris-feed.timer', 'ada-slot@gisekibris-feed', 'ada-slot@daily-health'), 'Unit must be')
  red('timer not Persistent', c => sub(c.timers, 'ada-slot-novest-images-pm.timer', 'Persistent=true', 'Persistent=false'), 'Persistent=true is missing')
  red('timer file missing', c => { delete c.timers['ada-slot-novest-images-am.timer'] }, 'timer file is missing')
  red('extra timer file', c => { c.timers['ada-slot-extra.timer'] = '[Timer]\n' }, 'is not in slots.json')
  red('cron moved', c => sub(c.workflows, 'gisekibris-feed', "'15 4 * * *'", "'16 4 * * *'"), 'has no matching cron')
  red('extra cron hour', c => sub(c.workflows, 'novest-images', "'20 5,15 * * *'", "'20 5,15,20 * * *'"), 'is not a slot')
  red('wrapper allowlist loses a workflow', c => sub(c, 'wrapper', 'ALLOWED=(araclar-photo-cleanup daily-health', 'ALLOWED=(araclar-photo-cleanup'), 'allowlist')
  red('wrapper allowlist gains a workflow', c => sub(c, 'wrapper', 'ALLOWED=(', 'ALLOWED=(daily-extra '), 'allowlist')
  red('wrapper body gains apply', c => sub(c, 'wrapper', '"timer_slot":"true"}', '"timer_slot":"true","apply":"true"}'), 'request body')
  red('workflow loses timer_slot input', c => sub(c.workflows, 'daily-health', 'timer_slot:', 'timer_slotx:'), 'timer_slot input')
  red('slot with no timer name', c => sub(c, 'slots', '"ada-slot-daily-health"', '"daily-health"'), 'valid timer name')
  console.log(bad ? `✗ ${bad} selftest problem(s)` : '✓ selftest: every break was seen red')
  process.exit(bad ? 1 : 0)
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('check-slot-timers.mjs')) {
  let yaml; try { yaml = require('js-yaml') } catch { console.error('✗ js-yaml is not installed (npm ci)'); process.exit(1) }
  if (process.argv.includes('--self')) selftest(yaml)
  const problems = check(load(), yaml)
  if (problems.length) { for (const x of problems) console.error(`✗ ${x}`); process.exit(1) }
  console.log('✓ slot timers: slots.json, crons, timers, wrapper allowlist and timer_slot inputs agree')
}
