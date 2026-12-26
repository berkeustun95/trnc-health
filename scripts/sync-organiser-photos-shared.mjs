// The organiser photo move code has ONE source (utils/, run by the admin screens). The event-maintenance edge function needs the same
// code under Deno, so this writes byte copies into supabase/functions/_shared/; the only changes are the import specifier (Deno needs the
// file extension) and one guard comment. Never edit the copies.
//   node scripts/sync-organiser-photos-shared.mjs          write the copies
//   node scripts/sync-organiser-photos-shared.mjs --check  exit 1 when a copy differs (pre-push)
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const rel = p => fileURLToPath(new URL(`../${p}`, import.meta.url))
const FILES = [
  { from: 'utils/eventVisibility.js', swaps: [] },
  { from: 'utils/organiserReviewPhotos.js', swaps: [
    ["from './eventVisibility'", "from './eventVisibility.js'"],
    // a comment only: check-unpaged-reads scans supabase/functions, not utils/
    ["      const { data, error } = await client.from('events').select('id, status')",
      "      // unpaged-ok: .in() of at most 100 ids\n      const { data, error } = await client.from('events').select('id, status')"],
  ] },
]

const build = ({ from, swaps }) => {
  let src = readFileSync(rel(from), 'utf8')
  for (const [a, b] of swaps) {
    if (!src.includes(a)) throw new Error(`${from}: expected import ${a} not found`)
    src = src.replace(a, b)
  }
  const left = [...src.matchAll(/^\s*(?:import|export)\b[^\n]*?\bfrom\s+'([^']+)'/gm)].map(m => m[1]).filter(s => !/^\.\/[\w.-]+\.js$/.test(s))
  if (left.length) throw new Error(`${from}: import Deno cannot resolve: ${left.join(', ')}`)
  return `// GENERATED from ${from} by scripts/sync-organiser-photos-shared.mjs. Do not edit.\n${src}`
}

const check = process.argv.includes('--check')
let stale = 0
for (const f of FILES) {
  const to = `supabase/functions/_shared/${f.from.split('/').pop()}`
  const want = build(f)
  if (!check) { writeFileSync(rel(to), want); console.log(`wrote ${to}`); continue }
  let have = null
  try { have = readFileSync(rel(to), 'utf8') } catch { /* missing */ }
  if (have !== want) { stale++; console.error(`✗ ${to} differs from ${f.from}`) }
}
if (stale) { console.error('run: node scripts/sync-organiser-photos-shared.mjs'); process.exit(1) }
if (check) console.log('✓ shared organiser photo code matches utils/')
