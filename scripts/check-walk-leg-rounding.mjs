#!/usr/bin/env node
// Walking line: the policy says our server rounds the walker's position to about 10 m before asking HeiGIT.
//   node scripts/check-walk-leg-rounding.mjs          # pre-push
//   node scripts/check-walk-leg-rounding.mjs --self   # prove each rule can fail
// Reads the function as TEXT: r4 must be 4 decimals, the one outgoing body must use it, and the raw position may be
// used only for validation and the distance limit. All four policy copies must state the 10 m and the 7 days.
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { publicCopy } from './lib/legal-claims.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FN = 'supabase/functions/walk-leg/index.ts'
const EN = /our server rounds your position to about 10 m\. .*up to 7 days/
const COPIES = {
  'constants/legal/privacy.en.js': EN,
  'constants/legal/privacy.tr.js': /konumunuzu yaklaşık 10 metreye yuvarlar\. .*en fazla 7 gün/,
  [publicCopy(ROOT, 'web/privacy.html')]: EN,
  [publicCopy(ROOT, 'docs/privacy.html')]: EN,
}
const load = () => Object.fromEntries([FN, ...Object.keys(COPIES)].map(f => [f, readFileSync(resolve(ROOT, f), 'utf8')]))

export function check(files) {
  const bad = []
  const code = files[FN].split('\n').map(l => l.replace(/(^|\s)\/\/.*$/, '')).join('\n')
  const BODY = 'body: JSON.stringify({ coordinates: [[r4(lon), r4(lat)], [place.longitude, place.latitude]] })'
  if (!code.includes('const r4 = (n: number) => Math.round(n * 1e4) / 1e4')) bad.push('r4 is not Math.round(n * 1e4) / 1e4')
  if (!code.includes(BODY)) bad.push('the request to HeiGIT does not start at r4(lon), r4(lat)')
  const fetches = (code.match(/\bfetch\(/g) || []).length
  if (fetches !== 1) bad.push(`expected exactly 1 fetch(...), found ${fetches}`)
  const rest = [
    BODY, 'let lat: number, lon: number, to: string', 'lat = Number(b?.from?.lat); lon = Number(b?.from?.lon)',
    '!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180',
    'km(lat, lon, place.latitude, place.longitude)',
  ].reduce((s, known) => s.replace(known, ''), code)
  const stray = rest.split('\n').find(l => /\b(lat|lon)\b/.test(l))
  if (stray) bad.push(`the walker's position is used somewhere new: ${stray.trim()}`)
  for (const [f, re] of Object.entries(COPIES)) if (!re.test(files[f])) bad.push(`${f} does not state the 10 m rounding and the 7 days`)
  return bad
}

const files = load()
if (process.argv.includes('--self')) {
  const mut = (f, a, b) => ({ ...files, [f]: files[f].replace(a, b) })
  const cases = [
    ['start sent at 5 decimals', FN, '[[r4(lon), r4(lat)]', '[[r5(lon), r5(lat)]'],
    ['start sent unrounded', FN, '[[r4(lon), r4(lat)]', '[[lon, lat]'],
    ['r4 made finer', FN, 'n * 1e4) / 1e4', 'n * 1e6) / 1e6'],
    ['position logged', FN, "console.error('walk-leg: ORS unreachable')", "console.error('walk-leg: ORS unreachable', lat)"],
    ['a second request', FN, 'let res: Response', "let res: Response\n  await fetch('https://example.com')"],
    ...Object.keys(COPIES).map(f => [`${f} loses the 10 m`, f, /10 m(etreye)?/, '1 km']),
  ]
  let ok = check(files).length === 0
  console.log(`  ${ok ? '✓' : '✗'} the real files pass`)
  for (const [name, f, a, b] of cases) {
    const m = mut(f, a, b), landed = m[f] !== files[f], red = check(m).length > 0
    console.log(`  ${landed && red ? '✓' : '✗'} ${name}: mutation ${landed ? 'landed' : 'DID NOT LAND'}, guard ${red ? 'red' : 'GREEN'}`)
    ok = ok && landed && red
  }
  process.exit(ok ? 0 : 1)
}
const bad = check(files)
if (bad.length) { console.error('walk-leg: the rounding and the privacy text disagree:\n  ' + bad.join('\n  ')); process.exit(1) }
console.log('walk-leg: the start reaches HeiGIT at 4 dp (~10 m); all 4 policy copies say so')
