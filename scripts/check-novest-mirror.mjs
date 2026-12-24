#!/usr/bin/env node
// Offline proof of scripts/mirror-novest-images.mjs: the REAL script runs in a subprocess against a fake Novest, a
// fake Supabase and a fake clock (scripts/lib/novest-mirror-test-preload.mjs). No network, no keys.
//
//   node scripts/check-novest-mirror.mjs
//   node scripts/check-novest-mirror.mjs --root <dir>   # red-first: run against a broken copy of the tree

import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ri = process.argv.indexOf('--root')
const ROOT = ri !== -1 ? resolve(process.argv[ri + 1]) : resolve(dirname(fileURLToPath(import.meta.url)), '..')
const lib = f => import(pathToFileURL(join(ROOT, 'scripts/lib', f)).href)
const { parseOnly, stopLine } = await lib('novest-mirror-plan.mjs')
const { createRetryingFetch } = await lib('novest-fetch-policy.mjs')

let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `\n      got    ${JSON.stringify(got)}\n      wanted ${JSON.stringify(want)}`}`)
}

const dir = mkdtempSync(join(tmpdir(), 'novest-mirror-'))
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))

const HOST = 'https://coldwellbankernovest.com'
const range = (from, n) => Array.from({ length: n }, (_, i) => from + i)
const world = (listings = { 1: [101, 102, 103], 2: [201, 202], 3: [301, 302] }, more = {}) => ({
  feed: Object.entries(listings).map(([id, ids]) => ({ id: Number(id), ids })),
  properties: Object.keys(listings).map(id => ({ id: `p${id}`, external_id: `novest-${id}`, status: 'active' })),
  images: [], faults: [], ...more,
})
// An image row the mirror already made.
const have = (n, media, sort_order, is_primary = false) => ({ id: `h${media}`, property_id: `p${n}`, url: `https://x.invalid/storage/v1/object/public/property-images/partner/novest/novest-${n}/${media}.jpg`, source_url: `${HOST}/wp-content/uploads/${media}.jpg`, sort_order, is_primary })

let runNo = 0
function mirror(w, args = [], env = {}) {
  const file = join(dir, `world-${++runNo}.json`)
  writeFileSync(file, JSON.stringify(w))
  const at = args.indexOf('--only')
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(join(ROOT, 'scripts/lib/novest-mirror-test-preload.mjs')).href, join(ROOT, 'scripts/mirror-novest-images.mjs'), ...args], {
    encoding: 'utf8', timeout: 60000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME ?? '', GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch', SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-key', EXPO_PUBLIC_SUPABASE_URL: 'https://x.invalid', MIRROR_WORLD: file, IN_ONLY: at !== -1 ? args[at + 1] ?? '' : '', ...env },
  })
  const out = JSON.parse(readFileSync(file, 'utf8'))
  const log = out.log ?? []
  const writes = out.writes ?? []
  const stdout = r.stdout ?? ''
  return {
    status: r.status, stdout, all: stdout + (r.stderr ?? ''), log, writes, world: out,
    inserted: writes.filter(x => x.op === 'insert').map(x => Number(/(\d+)\.jpg$/.exec(x.source_url)[1])).sort((a, b) => a - b),
    primaries: writes.filter(x => x.op === 'insert' && x.is_primary).map(x => Number(/(\d+)\.jpg$/.exec(x.source_url)[1])).sort((a, b) => a - b),
    repairs: writes.filter(x => x.op === 'primary').map(x => `${x.property_id}:${x.sort_order}`).sort(),
    downloads: log.filter(x => x.line.includes('/wp-content/uploads/')).map(x => Number(/(\d+)\.jpg/.exec(x.line)[1])),
    novest: log.filter(x => x.host !== 'x.invalid'),
    last: stdout.trimEnd().split('\n').at(-1),
  }
}
// The next run, against the database the last one left behind.
const again = (r, faults = []) => mirror({ ...r.world, faults })
const download = (media, over) => ({ match: `^GET /wp-content/uploads/${media}\\.jpg`, times: -1, ...over })
const OUTSIDE = /outside ADA/
const stopLines = r => r.stdout.split('\n').filter(l => /outside ADA|rate limiting this job|relay stayed busy|through the relay|time limit for Novest calls\./.test(l)).length

console.log('a clean run')
{
  const r = mirror(world())
  t('exit 0, every photo in, the first of each listing is the main', [r.status, r.inserted, r.primaries, stopLines(r)], [0, [101, 102, 103, 201, 202, 301, 302], [101, 201, 301], 0])
  t('mains are downloaded before any other photo', r.downloads.slice(0, 3).sort(), [101, 201, 301])
  t('no request left the fake Novest and Supabase', r.log.filter(x => !['coldwellbankernovest.com', 'x.invalid'].includes(x.host)), [])
}

console.log('main photos first; a listing without its main gets nothing else')
for (const [name, fault] of [['download 403', download(101, { status: 403 })], ['upload fails', { match: '^POST /storage/v1/object/property-images/partner/novest/novest-1/101\\.', times: -1, status: 500 }], ['row insert fails', { match: '^POST /rest/v1/property_images', times: 1, status: 500 }]]) {
  const r = mirror(world(undefined, { faults: [fault] }))
  t(`main ${name}: no photo of that listing, the others are complete, red`, [r.status, r.inserted, r.downloads.filter(m => m > 101 && m < 200)], [1, [201, 202, 301, 302], []])
  t(`  and it is not a Novest stop line`, stopLines(r), 0)
  const next = again(r)
  t('  the following run gives that listing the right main', [next.status, next.inserted, next.primaries], [0, [101, 102, 103], [101]])
}

console.log('a main photo file that is gone (404/410): the next available photo becomes the main')
for (const status of [404, 410]) {
  const r = mirror(world(undefined, { faults: [download(101, { status })] }))
  t(`${status}: the listing is complete without it, the next photo is its main, still red, nothing reported as held back`, [r.status, r.inserted, r.primaries, stopLines(r), r.stdout.includes('held back')], [1, [102, 103, 201, 202, 301, 302], [102, 201, 301], 0, false])
  const next = again(r, [download(101, { status })])
  t('  the following run changes nothing', [next.status, next.writes], [1, []])
}
{
  const two = mirror(world(undefined, { faults: [download('10[12]', { status: 404 })] }))
  t('two gone in a row: the third is the main', [two.inserted, two.primaries], [[103, 201, 202, 301, 302], [103, 201, 301]])
  const all = mirror(world(undefined, { faults: [download('10[123]', { status: 404 })] }))
  t('all gone: nothing for that listing, each file asked for once', [all.status, all.inserted, all.downloads.filter(m => m < 200)], [1, [201, 202, 301, 302], [101, 102, 103]])
  const row = mirror(world(undefined, { images: [have(1, 102, 1)], faults: [download(101, { status: 404 })] }))
  t('the next photo is already mirrored: its row is promoted', [row.repairs, row.inserted, row.primaries], [['p1:1'], [103, 201, 202, 301, 302], [201, 301]])
  // Real media ids have 4+ digits; only those are recognised from the row's path without reading the media record.
  const known = mirror(world({ 1: [10101, 10102, 10103] }, { images: [have(1, 10102, 1)], faults: [download(10101, { status: 404 })] }))
  t('  the same when its media record was never read', [known.repairs, known.inserted, known.primaries], [['p1:1'], [10103], []])
  const later = mirror(world(undefined, { images: [have(1, 103, 2)], faults: [download(101, { status: 404 })] }))
  t('a mirrored photo further down does not beat the next one', [later.repairs, later.primaries], [[], [102, 201, 301]])
  const held = mirror(world(undefined, { faults: [download(101, { status: 404 }), download(102, { status: 403 })] }))
  t('the next photo fails another way: the listing waits', [held.inserted, held.downloads.includes(103)], [[201, 202, 301, 302], false])
  const cut = mirror(world(undefined, { faults: [download(101, { status: 404 })] }), ['--limit', '3'])
  t('a next photo beyond --limit is not used', [cut.inserted, cut.primaries], [[201, 301], [201, 301]])
}

console.log('--limit and the primary repair')
{
  const r = mirror(world(), ['--limit', '2'])
  t('--limit cuts after ordering: mains come first; leftovers alone are green', [r.status, r.inserted, r.primaries], [0, [101, 201], [101, 201]])
  const four = mirror(world(), ['--limit', '4'])
  t('--limit 4: three mains then one more', [four.inserted, four.primaries], [[101, 102, 201, 301], [101, 201, 301]])
  const hole = mirror(world(undefined, { images: [have(3, 302, 1)] }), ['--limit', '1'])
  t('a main left out by --limit is not stolen by the repair', [hole.status, hole.inserted, hole.repairs], [0, [101], []])
  t('  the following run inserts that main as primary', again(hole).primaries, [201, 301])
  const fail = mirror(world(undefined, { images: [have(1, 102, 1)], faults: [download(101, { status: 403 })] }))
  t('a main that fails to download is not replaced by the repair', [fail.repairs, again(fail).primaries], [[], [101]])
  const done = mirror(world({ 1: [101, 102] }, { images: [have(1, 101, 0), have(1, 102, 1)] }))
  t('positive control: all mirrored and no primary -> the lowest sort_order is repaired', [done.status, done.repairs, done.inserted], [0, ['p1:0'], []])
}

console.log('a partial media read')
{
  const many = { 1: range(1000, 60), 2: range(2000, 60), 3: range(3000, 3) }
  const second = { match: '^GET /wp-json/wp/v2/media\\?include=2040', times: -1, status: 404 }
  const images = [have(3, 3001, 1)]
  const r = mirror(world(many, { faults: [second], images, notServed: [1001] }))
  t('only listings whose ids were all read are processed; red', [r.status, r.inserted.length, r.inserted.every(m => m >= 1000 && m < 1060)], [1, 59, true])
  t('  "not served" and "never read" are reported apart', [/media not served\s+1\s+1001/.test(r.stdout), /never read\s+63\s+reference\(s\) of 2 listing\(s\)/.test(r.stdout), r.stdout.includes('the media read is incomplete (100/122 ids)')], [true, true, true])
  t('  a listing that was not read is not repaired', r.repairs, [])
  t('  no query string in the output', /[?&](include|_fields|per_page|page)=/.test(r.all), false)
  const pr = mirror(world(many, { faults: [second], images: [have(1, 9999, 70)] }), ['--prune'], { IN_PRUNE: 'true' })
  t('  --prune after a partial read deletes nothing', [pr.status, pr.writes.filter(x => x.op.includes('delete')).length, pr.stdout.includes('prune skipped')], [1, 0, true])
  const whole = mirror(world(many, { images: [have(1, 9999, 70)] }), ['--prune'], { IN_PRUNE: 'true' })
  t('  positive control: after a full read the same row is pruned', [whole.status, whole.writes.filter(x => x.op === 'delete').length], [0, 1])
  const slow = mirror(world(many, { faults: [{ match: '^GET /wp-json/wp/v2/media', times: 1, delayMs: 21 * 60000 }] }))
  t('no new media batch after 20 minutes; what was read still gets photos', [slow.status, slow.novest.filter(x => x.line.includes('/media')).length, slow.inserted.length, slow.stdout.includes('no new batch after 20 minutes')], [1, 1, 60, true])
}

console.log('Novest refuses')
{
  const down = mirror(world(undefined, { images: [have(1, 101, 0), have(1, 102, 1)], faults: [{ match: '^GET /wp-json/wp/v2/properties', times: -1, status: 503, headers: { 'retry-after': '6' } }] }))
  const asked = down.novest.map(x => x.at)
  t('listing feed refused: 4 calls with 60/240/600 s between, then nothing', [down.status, asked.slice(1).map((a, i) => a - asked[i])], [1, [60, 240, 600]])
  t('  nothing is processed, not even a repair', down.writes, [])
  t('  the last line blames Novest and says nothing was processed', down.last, "::error::Novest's own server is refusing requests (503). The cause is outside ADA. Nothing was processed; the next run tries again.")
  t('  clean error line without a query string', [down.all.includes('::error::Reading the Novest listing feed failed'), /[?&](orderby|per_page)=/.test(down.all), /\n\s+at /.test(down.all)], [true, false, false])

  const img = mirror(world(undefined, { faults: [download(101, { status: 503 })] }))
  t('4 workers in one refusing window: one ladder, no other photo is asked for after the stop', [img.status, img.downloads.filter(m => m === 101).length, img.downloads.filter(m => m !== 101)], [1, 4, []])
  t('  the rest is one count, not one failure each', [/ 1 failure\(s\) /.test(img.all), /not attempted, the run stopped calling Novest: 6 photo\(s\)/.test(img.stdout)], [true, true])
  t('  last line names what was left', img.last, "::error::Novest's own server is refusing requests (503). The cause is outside ADA. 3 listing(s) were left for the next run.")

  const twice = mirror(world(undefined, { faults: [download(101, { status: 503, times: 1 }), download(302, { status: 503, times: 1 })] }))
  t('each refused request gets its own ladder; a run that recovers is green with no stop line', [twice.status, twice.inserted.length, (twice.stdout.match(/wait=60s retry 1\/3/g) ?? []).length, stopLines(twice)], [0, 7, 2, 0])

  const limited = mirror(world(undefined, { faults: [download(101, { status: 429 })] }))
  t('429: stops with its own line, not "outside ADA"', [limited.status, limited.last, OUTSIDE.test(limited.all)], [1, '::error::Novest is rate limiting this job (429). 3 listing(s) were left for the next run.', false])
  const slow = mirror(world(undefined, { faults: [download(101, { delayMs: 31 * 60000, times: 1 })] }))
  t('deadline: no Novest call after it, red, its own line', [slow.status, slow.downloads.length, OUTSIDE.test(slow.all), slow.last], [1, 1, false, '::error::This run reached its time limit for Novest calls. 3 listing(s) were left for the next run.'])
  const media = mirror(world(undefined, { faults: [{ match: '^GET /wp-json/wp/v2/media', times: -1, status: 503 }] }))
  t('media list refused: nothing is written, all listings left', [media.status, media.writes, media.downloads, media.last.includes('3 listing(s) were left')], [1, [], [], true])

  for (const [name, fault] of [['storage failure', { match: '^POST /storage/', times: -1, status: 500 }], ['database write failure', { match: '^POST /rest/v1/property_images', times: -1, status: 500 }], ['database read failure', { match: '^GET /rest/v1/properties', times: -1, status: 500 }]]) {
    const r = mirror(world(undefined, { faults: [fault] }))
    t(`${name}: red, no Novest stop line`, [r.status, stopLines(r), OUTSIDE.test(r.all)], [1, 0, false])
  }
  const left = n => stopLine({ kind: n, status: n === 'relay-busy' ? 429 : 502 }, 2)
  t('relay busy and a relay-made 5xx never say "outside ADA"', [left('relay-busy'), left('relay-5xx')].map(l => OUTSIDE.test(l)), [false, false])
  const refusedBy = async headers => {
    let clock = 0
    const f = createRetryingFetch({ fetch: async () => new Response('x', { status: 503, headers }), route: 'relay', sleep: async ms => { clock += ms }, now: () => clock, log: () => {} })
    await f(`${HOST}/wp-json/wp/v2/media`, {}).catch(() => {})
    return OUTSIDE.test(stopLine(f.stopped(), 2))
  }
  t('through the relay only a 503 it passed on from Novest is called outside ADA', [await refusedBy({ 'x-relay-source': 'upstream' }), await refusedBy({ 'x-relay-source': 'relay' }), await refusedBy({})], [true, false, false])
  t('nothing left -> no stop line', [stopLine({ kind: 'novest-5xx', status: 503 }, 0), stopLine(null, 3)], [null, null])
}

console.log('one photo that always fails')
for (const [name, bad500, inserted] of [['a main', 101, [201, 202, 301, 302]], ['not a main', 102, [101, 103, 201, 202, 301, 302]]]) {
  const r = mirror(world(undefined, { faults: [download(bad500, { status: 500 })] }))
  t(`500 on ${name}: only what depends on it is left, red, no stop line`, [r.status, r.inserted, r.downloads.filter(m => m === bad500).length, stopLines(r), OUTSIDE.test(r.all)], [1, inserted, 4, 0, false])
  t('  reported as one failed photo', [/ 1 failure\(s\) /.test(r.all), r.all.includes(`novest-1/${bad500}`), r.all.includes('not attempted')], [true, true, false])
}
{
  const r = mirror(world(undefined, { faults: [{ match: '^GET /wp-json/wp/v2/media', times: -1, status: 500 }] }))
  t('500 on an API call still stops the run', [r.status, r.writes, r.last.includes('3 listing(s) were left')], [1, [], true])
}

console.log('a media record is read only for a photo that is not mirrored yet')
{
  const asked = r => r.novest.filter(x => x.line.includes('/media')).flatMap(x => new URLSearchParams(x.line.split('?')[1]).get('include').split(',').map(Number))
  const two = { 1: [1101, 1102, 1103], 2: [2201, 2202] }
  const all = [have(1, 1101, 0, true), have(1, 1102, 1), have(1, 1103, 2), have(2, 2201, 0, true), have(2, 2202, 1)]
  const quiet = mirror(world(two, { images: all }))
  t('quiet run: the feed request and nothing else', [quiet.status, quiet.novest.length, asked(quiet), quiet.downloads, quiet.writes], [0, 1, [], [], []])
  t('  and the plan says so', /total references +5\n +already mirrored +5 .*\n +to mirror +0\n/.test(quiet.stdout), true)
  const gone = mirror(world({ 1: [1101, 1102], 2: [2201] }, { images: [have(1, 1101, 0, true), have(2, 2201, 0, true)], notServed: [1102] }))
  t('quiet run with one photo Novest does not serve: feed + one media read', [gone.status, gone.novest.length, asked(gone)], [0, 2, [1102]])

  const shared = mirror(world({ 1: [1101, 1500], 2: [2201, 1500] }, { images: [have(1, 1101, 0, true), have(1, 1500, 1), have(2, 2201, 0, true)] }))
  t('a media id shared by two listings is read and mirrored for the one that lacks it, once', [asked(shared), shared.downloads, shared.writes.filter(x => x.op === 'insert').map(x => x.property_id)], [[1500], [1500], ['p2']])

  const main = mirror(world({ 1: [1101, 1102, 1103] }, { images: [have(1, 1102, 0), have(1, 1101, 5)] }))
  t('no primary, main already mirrored: THAT row is promoted, not the lowest sort_order', [main.repairs, main.inserted, main.primaries, asked(main)], [['p1:5'], [1103], [], [1103]])
  const dryMain = mirror(world({ 1: [1101, 1102, 1103] }, { images: [have(1, 1102, 0), have(1, 1101, 5)] }), ['--dry'])
  t('  the dry run prints the same repair', [...dryMain.stdout.matchAll(/repair {2}\S+ {2}sort=(\d+)/g)].map(m => m[1]), ['5'])
  const stray = { ...have(1, 1199, 0), url: 'https://x.invalid/storage/v1/object/public/property-images/partner/novest/novest-1/1.jpg', source_url: null }
  t('a row that no feed image identifies never outranks one that is', mirror(world({ 1: [1101] }, { images: [stray, have(1, 1101, 5)] })).repairs, ['p1:5'])
  const noMain = mirror(world({ 1: [1101, 1102] }, { images: [have(1, 1102, 0)] }))
  t('no primary, main not mirrored: inserted as main, no repair', [noMain.primaries, noMain.repairs], [[1101], []])
  const second = mirror(world({ 1: [1101, 1102, 1103] }, { images: [have(1, 1103, 1), have(1, 1102, 3)], notServed: [1101] }))
  t('main not served: the next feed image already mirrored is the one promoted', [second.repairs, second.inserted], [['p1:3'], []])

  const legacy = { ...have(1, 1101, 0, true), url: 'https://x.invalid/storage/v1/object/public/property-images/partner/novest/novest-1/1.jpg' }
  const kept = mirror(world({ 1: [1101] }, { images: [legacy] }))
  t('a url that does not parse: the record is read and source_url decides (no re-mirror)', [asked(kept), kept.inserted], [[1101], []])
  const other = { ...have(1, 1101, 0), url: have(2, 1101, 0).url, source_url: `${HOST}/wp-content/uploads/old.jpg` }
  const foreign = mirror(world({ 1: [1101], 2: [2201] }, { images: [other, have(2, 2201, 0, true)] }))
  t("a url naming another listing does not count", [asked(foreign), foreign.downloads], [[1101], [1101]])
  const replaced = { ...have(1, 1101, 0, true), source_url: `${HOST}/wp-content/uploads/old.jpg` }
  t('a normal run does not notice a replaced file (the stated trade-off)', mirror(world({ 1: [1101] }, { images: [replaced] })).novest.length, 1)

  const pr = mirror(world(two, { images: all }), ['--prune'], { IN_PRUNE: 'true' })
  t('--prune reads every id', [pr.status, asked(pr).sort()], [0, [1101, 1102, 1103, 2201, 2202]])

  const part = mirror(world(two, { images: [have(1, 1101, 0), have(1, 1102, 1), have(1, 1103, 2)], faults: [{ match: '^GET /wp-json/wp/v2/media', times: -1, status: 404 }] }))
  t('a failed media read does not hold back a fully mirrored listing', [part.status, part.repairs, /never read +2 +reference\(s\) of 1 listing\(s\)/.test(part.stdout), /already mirrored +3 /.test(part.stdout)], [1, ['p1:0'], true, true])

  const sizes = { 1: range(1000, 3), 2: range(2000, 13) }
  const only = mirror(world(sizes), ['--only', 'novest-1,novest-2'])
  t('--only, two listings with 3 + 13 photos: 1 feed + 1 media + 16 downloads', [only.status, only.novest.length, asked(only).length, only.downloads.length], [0, 18, 16, 16])
  t('  --only holds mirrored ids too', asked(mirror(world(sizes, { images: range(1000, 3).map((m, i) => have(1, m, i, !i)) }), ['--only', 'novest-1,novest-2'])).length, 13)
}

console.log('a body that is not an image')
{
  const r = mirror(world(undefined, { faults: [download(101, { status: 200, contentType: 'text/html; charset=utf-8', body: '<html>check your browser</html>' })] }))
  t('a 200 HTML page is a failure, never uploaded or recorded; no sibling either', [r.status, r.inserted, r.writes.filter(x => x.path?.includes('novest-1')).length], [1, [201, 202, 301, 302], 0])
  t('  reported by id', r.all.includes('novest-1/101'), true)
}

console.log('--only')
{
  const ten = range(1, 10).map(i => `novest-${i}`).join(',')
  const p = (args, e = {}) => parseOnly(args, e)
  t('accepts one, two, ten; collapses duplicates', [p(['--only', 'novest-1']).only, p(['--only', 'novest-2,novest-1,novest-2']).only, p(['--only', ten]).only.length, p(['--dry']).only], [['novest-1'], ['novest-2', 'novest-1'], 10, null])
  const refused = [['--only'], ['--only', ''], ['--only', '--dry'], ['--only=novest-1'], ['--onlyx', 'novest-1'], ['--only', 'novest-1', '--only', 'novest-2'],
    ...[' novest-1', 'novest-1 ', 'novest-1, novest-2', 'novest-1,', 'novest-0', 'novest-01', 'novest-1234567890', '1', 'novest-1;id', '$(id)', 'novest-1\nnovest-2', 'novest-1\n', `${ten},novest-11`].map(v => ['--only', v]),
    ['--only', 'novest-1', '--prune'], ['--only', 'novest-1', '--limit', '2']]
  t('refuses every unclear or combined form', refused.filter(a => !p(a).refusal), [])
  t('refuses on the schedule, in a timer slot, and when IN_ONLY differs', [p(['--only', 'novest-1'], { GITHUB_EVENT_NAME: 'schedule' }), p(['--only', 'novest-1'], { TIMER_SLOT: 'true' }), p(['--only', 'novest-1'], { GITHUB_ACTIONS: 'true', IN_ONLY: 'novest-2' }), p([], { GITHUB_ACTIONS: 'true', IN_ONLY: 'novest-1' })].map(x => !!x.refusal), [true, true, true, true])

  for (const [name, args, e] of [['no value', ['--only'], {}], ['= form', ['--only=novest-1'], {}], ['with --prune', ['--only', 'novest-1', '--prune'], { IN_PRUNE: 'true' }], ['with --limit', ['--only', 'novest-1', '--limit', '1'], {}], ['timer slot', ['--only', 'novest-1'], { TIMER_SLOT: 'true' }], ['schedule', ['--only', 'novest-1'], { GITHUB_EVENT_NAME: 'schedule' }], ['IN_ONLY differs', ['--only', 'novest-1'], { IN_ONLY: 'novest-2' }], ['flag missing', [], { IN_ONLY: 'novest-1' }]]) {
    const r = mirror(world(), args, e)
    t(`${name}: exit 1 before any network`, [r.status, r.log.length, r.all.includes('REFUSED:')], [1, 0, true])
  }
  const unknown = mirror(world(), ['--only', 'novest-2,novest-99'])
  t('an id that is not in the database fails before any Novest call, and is named', [unknown.status, unknown.novest.length, unknown.writes, unknown.all.includes('not in the database: novest-99')], [1, 0, [], true])
  const gone = world()
  gone.feed = gone.feed.filter(l => l.id !== 3)
  const g = mirror(gone, ['--only', 'novest-2,novest-3'])
  t('an id that Novest does not list fails before any write, all-or-nothing', [g.status, g.writes, g.all.includes("not in Novest's feed: novest-3")], [1, [], true])
  const all = world({ 1: [101, 102], 2: [201, 202] })
  all.images = [have(1, 101, 0), have(1, 102, 1), have(2, 201, 0), have(2, 202, 1)]
  const scoped = mirror(all, ['--only', 'novest-2'])
  t('the repair is scoped too', [scoped.status, scoped.repairs], [0, ['p2:0']])
  const one = mirror(world(), ['--only', 'novest-2'])
  t('only that listing is mirrored', [one.status, one.inserted], [0, [201, 202]])
  t('the feed is asked for just those ids; without --only the request is unchanged', [one.novest[0].line, mirror(world()).novest[0].line],
    ['GET /wp-json/wp/v2/properties?orderby=modified&order=desc&include=2&per_page=100&page=1', 'GET /wp-json/wp/v2/properties?orderby=modified&order=desc&per_page=100&page=1'])
}

console.log('a dry run prints every write the apply makes')
for (const args of [[], ['--limit', '3']]) {
  const start = world({ 1: [101, 102, 103], 2: [201, 202], 3: [301, 302], 4: [401, 402] }, { images: [have(4, 401, 0), have(4, 402, 1), have(3, 302, 1)] })
  const dry = mirror(start, ['--dry', ...args])
  const apply = mirror(start, args)
  const lines = [...dry.stdout.matchAll(/^ {2}mirror {2}(\S+) {2}(\d+) photo\(s\) {2}main=(\S+) {2}media=(\S+)$/gm)]
  const label = args.join(' ') || 'no limit'
  t(`${label}: dry writes nothing`, [dry.status, dry.writes], [0, []])
  t(`${label}: same photos, same mains, per listing count`, [lines.flatMap(m => m[4].split(',').map(Number)).sort((a, b) => a - b), lines.map(m => m[3]).filter(x => x !== '-').map(Number).sort((a, b) => a - b), lines.every(m => Number(m[2]) === m[4].split(',').length)], [apply.inserted, apply.primaries, true])
  t(`${label}: same repairs`, [...dry.stdout.matchAll(/^ {2}repair {2}(\S+) {2}sort=(\d+)/gm)].map(m => `p${m[1].split('-')[1]}:${m[2]}`).sort(), apply.repairs)
  t(`${label}: the repair positive control is in it`, apply.repairs.includes('p4:0'), true)
}

console.log('the limiter with retries and downloads')
{
  let clock = 0, n = 0
  const at = []
  const f = createRetryingFetch({ fetch: async () => { at.push(clock); return new Response('x', { status: ++n % 5 === 0 ? 503 : 200 }) }, route: 'relay', rate: { calls: 4, windowMs: 65000, countDownloads: true }, sleep: async ms => { clock += ms }, now: () => clock, log: () => {} })
  await Promise.all(range(0, 20).map(i => f(`${HOST}/${i % 2 ? 'wp-content/uploads/a.jpg' : 'wp-json/wp/v2/media'}`, {})))
  t('never more than 4 calls in any 65 s; the first 4 start at once', [Math.max(...at.map(x => at.filter(y => y >= x && y < x + 65000).length)), at.slice(0, 4)], [4, [0, 0, 0, 0]])
  clock = 0
  const starts = []
  const g = createRetryingFetch({ fetch: async () => { starts.push(clock); return new Response('x') }, route: 'relay', rate: { calls: 4, windowMs: 65000, countDownloads: true }, sleep: async ms => { clock += ms }, now: () => clock, log: () => {} })
  await Promise.all(range(0, 18).map(() => g(`${HOST}/wp-json/wp/v2/media`, {})))
  t('the 18 calls of that --only run: the last starts after 260 s on the relay', starts.at(-1), 260000)
}

console.log('workflow wiring')
{
  const wf = readFileSync(join(ROOT, '.github/workflows/novest-images.yml'), 'utf8')
  t('input, env, Mirror argument and the offline step', [/\n {6}only:\n/.test(wf), wf.includes('IN_ONLY: ${{ inputs.only }}'), wf.includes('[ -z "$IN_ONLY" ] || args+=(--only "$IN_ONLY")'), wf.includes('run: node scripts/check-novest-mirror.mjs')], [true, true, true, true])
}

console.log(bad ? `\n${bad} check(s) FAILED` : '\nall checks passed')
process.exit(bad ? 1 : 0)
