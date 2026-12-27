#!/usr/bin/env node
// ─── Offline proofs for scripts/eatery-orphan-prune.mjs ──────────────────────
//
//   node scripts/test-eatery-orphan-prune.mjs             # every refusal red, the one allowed delete green
//   node scripts/test-eatery-orphan-prune.mjs --mutants   # breaks the code under test one rule at a time and requires
//                                                           this suite to go red for each break (and the break to land)
//
// The REAL script runs, copied with its lib into a temporary tree, against a PostgREST + Storage stub on 127.0.0.1.
// Each child gets an environment built here from nothing: no real key or URL can reach it. Every output of every run is
// searched for the fixture folder names: the log of the real run is public.

import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, symlinkSync, rmSync, chmodSync, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..')
const FILES = {
  script: resolve(HERE, 'eatery-orphan-prune.mjs'),
  lib: resolve(HERE, 'lib/eatery-images-lib.mjs'),
  guard: resolve(HERE, 'lib/prod-write-guard.mjs'),
}
const SRC = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, readFileSync(f, 'utf8')]))
const LEAK = /zz|crunchy/i
const OLD = '2020-01-01T00:00:00Z'

const obj = (name, at = OLD) => ({ name, id: `id-${name}`, created_at: at, updated_at: at })
const dir = name => ({ name, id: null, created_at: null, updated_at: null })
const ORPHAN = 'zzsentinel'
const ORPHAN_PATHS = ['dish-1-zzaa.webp', 'dish-2-zzbb.webp', 'logo-zzcc.png'].map(n => `${ORPHAN}/${n}`)

// The good state: one active partner whose folder is NOT its slug, one inactive partner, one orphan folder.
function world() {
  return {
    tables: {
      eatery_partners: [
        { id: 'p1', slug: 'crunchy-express', is_active: true, logo_path: 'crunchy/logo.png', banner_path: null },
        { id: 'p2', slug: 'zzshut-partner', is_active: false, logo_path: 'zzshut/logo.png', banner_path: 'zzshut/banner.jpg' },
      ],
      eatery_photos: [{ id: 1, partner_id: 'p1', storage_path: 'crunchy/gallery.jpg' }],
      eatery_menu_items: [1, 2, 3, 4, 5].map(id => ({ id, partner_id: 'p1', photo_path: id === 1 ? 'crunchy/dish.webp' : null })),
      eatery_item_options: [], home_strip_pin: [], ad_banners: [], events: [], event_submissions: [], places: [],
      facilities: [], announcements: [], connectivity_operators: [], hotels: [], beaches: [], dovec_projects: [], towing_companies: [],
      app_public_config: [{ key: 'k', value: 'v' }],
    },
    bucket: {
      crunchy: [obj('logo.png'), obj('gallery.jpg'), obj('dish.webp')],
      zzshut: [obj('logo.png'), obj('banner.jpg')],
      [ORPHAN]: ORPHAN_PATHS.map(p => obj(p.split('/')[1])),
    },
    rootFiles: [],
    app: {},       // extra app-source files, path -> text
    dataDirs: [],  // data/eatery/<name>/ present in the checkout
    fault: {},
  }
}

// ── stub ────────────────────────────────────────────────────────────────────
const SECRET_BODY = JSON.stringify({ message: 'zzsentinel/secret.png failed', details: 'zzsentinel', code: 'XX000', statusCode: '500', error: 'zzsentinel' })
async function stub(w) {
  const log = { removes: [], reads: {} }
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => {
      const u = new URL(req.url, 'http://x')
      const send = (status, data, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(typeof data === 'string' ? data : JSON.stringify(data)) }
      if (req.method === 'GET' && u.pathname.startsWith('/rest/v1/')) {
        const table = u.pathname.slice('/rest/v1/'.length)
        const all = w.tables[table]
        if (!all || w.fault.table === table) return send(500, SECRET_BODY)
        const nth = log.reads[table] = (log.reads[table] ?? 0) + 1
        const from = Number(u.searchParams.get('offset') ?? 0)
        const cap = Math.min(Number(u.searchParams.get('limit') ?? 1000), w.fault.maxRows ?? 1000)
        let rows = all.slice(from, from + cap)
        if (w.fault.overlap === table && from > 0) rows = all.slice(from - 1, from - 1 + rows.length)
        let total = all.length
        if (w.fault.short === table) total += 1
        if (w.fault.drift === table && nth > 1) total += 1
        return send(200, rows, { 'content-range': rows.length ? `${from}-${from + rows.length - 1}/${total}` : `*/${total}` })
      }
      if (req.method === 'POST' && u.pathname === '/storage/v1/object/list/eatery-images') {
        const { prefix, limit } = JSON.parse(body)
        if (w.fault.list === (prefix || 'root')) return send(500, SECRET_BODY)
        const entries = prefix ? (w.bucket[prefix] ?? []) : [...Object.keys(w.bucket).filter(f => w.bucket[f].length).map(dir), ...w.rootFiles]
        return send(200, entries.slice(0, limit))
      }
      if (req.method === 'DELETE' && u.pathname === '/storage/v1/object/eatery-images') {
        const { prefixes } = JSON.parse(body)
        log.removes.push(prefixes)
        if (w.fault.remove === 'error') return send(500, SECRET_BODY)
        const done = w.fault.remove === 'partial' ? prefixes.slice(1) : prefixes
        if (w.fault.remove !== 'lies') for (const p of done) { const [f, n] = p.split('/'); w.bucket[f] = w.bucket[f].filter(o => o.name !== n) }
        if (w.fault.remove === 'collateral') w.bucket.crunchy.pop()
        return send(200, done.map(name => ({ name })))
      }
      send(404, SECRET_BODY)
    })
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  return { server, log, url: `http://127.0.0.1:${server.address().port}` }
}

// ── the tree the script runs in ─────────────────────────────────────────────
function tree(src, w) {
  const root = mkdtempSync(join(tmpdir(), 'orphan-prune-'))
  mkdirSync(join(root, 'scripts/lib'), { recursive: true })
  writeFileSync(join(root, 'scripts/eatery-orphan-prune.mjs'), src.script)
  writeFileSync(join(root, 'scripts/lib/eatery-images-lib.mjs'), src.lib)
  writeFileSync(join(root, 'scripts/lib/prod-write-guard.mjs'), src.guard)
  symlinkSync(join(REPO, 'node_modules'), join(root, 'node_modules'))
  const roots = ['constants', 'screens', 'components', 'utils', 'lib', 'supabase/functions', 'web']
  for (const r of roots) mkdirSync(join(root, r), { recursive: true })
  writeFileSync(join(root, 'App.js'), 'export default 1\n')
  for (const [p, text] of Object.entries(w.app)) writeFileSync(join(root, p), text)
  for (const d of w.dataDirs) mkdirSync(join(root, 'data/eatery', d), { recursive: true })
  return root
}

function run(root, url, args, extra = {}) {
  if (!url.startsWith('http://127.0.0.1:')) throw new Error('the test only ever talks to its own stub')
  const output = join(root, 'gh-output'), sum = join(root, 'gh-summary')
  for (const f of [output, sum]) writeFileSync(f, '')
  const env = {
    PATH: process.env.PATH, GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/main', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: sum,
    EXPO_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: 'stub-key-not-real', ...extra,
  }
  return new Promise(ok => {
    const child = spawn(process.execPath, [join(root, 'scripts/eatery-orphan-prune.mjs'), ...args], { env, cwd: root, timeout: 30000 })
    let text = ''
    child.stdout.on('data', d => { text += d })
    child.stderr.on('data', d => { text += d })
    child.on('close', status => {
      const out = readFileSync(output, 'utf8'), summary = readFileSync(sum, 'utf8')
      ok({ status, text, out, summary, everything: text + out + summary, digest: out.match(/^digest=([0-9a-f]{64})$/m)?.[1] ?? null })
    })
  })
}

// ── scenarios ───────────────────────────────────────────────────────────────
const TARGET = n => ['--index=1', `--expected=${n}`]
const APPLY = [...TARGET(3), '--apply']

// Each returns a list of failures.
function scenarios(src) {
  const S = []
  const test = (name, fn) => S.push({
    name,
    run: async () => {
      const bad = []
      const cleanup = []
      const env = async (mutate = () => {}) => {
        const w = world()
        mutate(w)
        const s = await stub(w)
        const root = tree(src, w)
        cleanup.push(() => { s.server.close(); rmSync(root, { recursive: true, force: true }) })
        const exec = async (args, extra) => {
          const r = await run(root, s.url, args, extra)
          if (LEAK.test(r.everything)) bad.push('a fixture folder or file name reached the output')
          return r
        }
        return { w, root, log: s.log, exec }
      }
      const check = (label, ok) => { if (!ok) bad.push(label) }
      try { await fn({ env, check }) } catch (e) { bad.push(`threw ${e.message}`) } finally { cleanup.forEach(f => f()) }
      return bad
    },
  })

  // A refusal: exit 1, the expected reason, no delete request at all. `mutate` breaks the good world one way.
  const refused = (name, mutate, reason, args = TARGET(3)) => test(name, async ({ env, check }) => {
    const e = await env(mutate)
    const r = await e.exec(args)
    check(`exit 1 (got ${r.status})`, r.status === 1)
    check(`says "${reason}"`, r.text.includes(reason))
    check('no delete request', e.log.removes.length === 0)
    check('hands on no digest', r.digest === null)
  })
  // The folder is referenced somehow: no orphan, so a targeted run has nothing to delete.
  const kept = (name, mutate, n = 3) => refused(name, mutate, '0 orphan folder(s)', TARGET(n))

  test('dry without an index lists numbers and counts, writes nothing', async ({ env, check }) => {
    const e = await env()
    const r = await e.exec([])
    check(`exit 0 (got ${r.status}: ${r.text})`, r.status === 0)
    check('one line per orphan folder', r.text.includes('folder #1: 3 object(s), no reference'))
    check('totals (crunchy/ referenced by a partner whose slug differs)', r.text.includes('totals: 3 folder(s), 2 referenced, 1 without a reference'))
    check('summary has the counts', r.summary.includes('folder #1: 3 object(s)'))
    check('no digest, no delete', r.digest === null && e.log.removes.length === 0)
  })
  test('dry then apply deletes exactly the planned paths and nothing else', async ({ env, check }) => {
    const e = await env()
    const d = await e.exec(TARGET(3))
    check(`dry ok (${d.text})`, d.status === 0 && !!d.digest && e.log.removes.length === 0)
    const a = await e.exec(APPLY, { PRUNE_DIGEST: d.digest })
    check(`apply ok (${a.text})`, a.status === 0 && a.text.includes('DELETED 3 object(s)'))
    check('one remove call with exactly the three paths', JSON.stringify(e.log.removes) === JSON.stringify([ORPHAN_PATHS]))
    check('crunchy untouched', e.w.bucket.crunchy.length === 3 && e.w.bucket.zzshut.length === 2)
  })
  test('the server pages at 2 rows: every page is read', async ({ env, check }) => {
    const e = await env(w => { w.fault.maxRows = 2 })
    const r = await e.exec(TARGET(3))
    check(`exit 0 (${r.text})`, r.status === 0 && e.log.reads.eatery_menu_items === 3)
  })
  test('a reference on the second page only still keeps the folder', async ({ env, check }) => {
    const e = await env(w => { w.fault.maxRows = 2; w.tables.eatery_menu_items[4].photo_path = `${ORPHAN}/logo-zzcc.png` })
    const r = await e.exec([])
    check(`no orphan (${r.text})`, r.status === 0 && r.text.includes('0 without a reference'))
  })

  kept('one referenced object among many keeps the whole folder', w => { w.tables.eatery_menu_items[2].photo_path = `${ORPHAN}/dish-1-zzaa.webp` })
  kept('a reference held only by an inactive partner keeps the folder', w => { w.tables.eatery_partners[1].banner_path = `${ORPHAN}/logo-zzcc.png` })
  kept('a URL in an eatery column that is not a path column keeps it', w => { w.tables.eatery_partners[1].website_url = `https://example.com/x/${ORPHAN}/y` })
  kept('a nested json value in an option label keeps it', w => { w.tables.eatery_item_options = [{ id: 1, label_i18n: { Turkish: [`${ORPHAN}/a.png`] } }] })
  for (const t of ['home_strip_pin', 'ad_banners', 'events', 'event_submissions', 'places', 'facilities', 'announcements', 'connectivity_operators',
    'hotels', 'beaches', 'dovec_projects', 'towing_companies'])
    kept(`an image URL in ${t} keeps the folder`, w => { w.tables[t] = [{ id: 1, images: [`https://h/storage/v1/object/public/eatery-images/${ORPHAN}/logo-zzcc.png`] }] })
  kept('an image URL in app_public_config keeps the folder', w => { w.tables.app_public_config[0].value = `${ORPHAN}/logo-zzcc.png` })
  for (const p of ['App.js', 'constants/a.js', 'screens/a.js', 'components/a.js', 'utils/a.js', 'lib/a.js', 'supabase/functions/a.ts', 'web/a.html'])
    kept(`a hardcoded path in ${p} keeps the folder`, w => { w.app[p] = `const x = '${ORPHAN}/logo.png'\n` })
  kept('a folder named as an inactive partner slug is kept, with no row path', w => { w.tables.eatery_partners[1].slug = ORPHAN })
  for (const enc of ['%2F', '%2f']) {
    kept(`a URL-encoded path (${enc}) in a row keeps the folder`, w => { w.tables.places = [{ id: 1, cover_image_url: `https://h/render?path=eatery-images${enc}${ORPHAN}${enc}logo-zzcc.png` }] })
    kept(`a URL-encoded path (${enc}) in app source keeps the folder`, w => { w.app['screens/a.js'] = `const x = 'https://h/?u=${ORPHAN}${enc}logo.png'\n` })
  }
  kept('data/eatery/<folder>/ in the checkout keeps the folder', w => { w.dataDirs = [ORPHAN] })

  for (const t of Object.keys(world().tables))
    refused(`query error on ${t}`, w => { w.fault.table = t }, `read of ${t} failed (code 500, status 500)`)
  // The whole refusal line, so that no row count can ride along.
  for (const [name, mutate, line] of [
    ['truncated page', w => { w.fault.short = 'eatery_menu_items' }, 'read of eatery_menu_items was truncated'],
    ['count changes between pages', w => { w.fault.maxRows = 2; w.fault.drift = 'eatery_menu_items' }, 'eatery_menu_items changed between pages'],
  ]) test(`${name}: refused, and no count is printed`, async ({ env, check }) => {
    const e = await env(mutate)
    const r = await e.exec(TARGET(3))
    const lines = r.text.split('\n').filter(l => l.startsWith('  - '))
    check(`exit 1 (got ${r.status})`, r.status === 1)
    check(`exactly "${line}" (${r.text})`, JSON.stringify(lines) === JSON.stringify([`  - ${line}`]))
    check('no delete request, no digest', e.log.removes.length === 0 && r.digest === null)
  })
  refused('pages overlap', w => { w.fault.maxRows = 2; w.fault.overlap = 'eatery_menu_items' }, 'pages overlap')
  refused('root listing error', w => { w.fault.list = 'root' }, 'bucket listing failed (code 500')
  refused('folder listing error', w => { w.fault.list = ORPHAN }, 'bucket listing failed (code 500')
  refused('a folder listing at the limit', w => { w.bucket[ORPHAN] = Array.from({ length: 1000 }, (_, i) => obj(`a${i}.png`)) }, '>= 1000 objects', TARGET(999))
  refused('the root listing at the limit', w => { for (let i = 0; i < 1000; i++) w.bucket[`zzf${i}`] = [obj('a.png')] }, '>= 1000 objects')
  refused('a file at the bucket root', w => { w.rootFiles = [obj('zzloose.png')] }, 'file outside any folder')
  refused('a folder name that is not a slug', w => { w.bucket['ZZ_Bad'] = [obj('a.png')] }, 'not a safe slug')

  refused('a referenced path missing from the listing', w => { w.bucket.crunchy = w.bucket.crunchy.filter(o => o.name !== 'dish.webp') }, 'missing from the storage listing')
  refused('positive control: no active partner', w => { w.tables.eatery_partners[0].is_active = false }, 'no active partner')
  refused('positive control: an active partner references nothing', w => { w.tables.eatery_partners.push({ id: 'p3', slug: 'zzbare', is_active: true, logo_path: null, banner_path: null }) }, 'active partner #2 has no referenced folder')

  refused('a fresh object', w => { w.bucket[ORPHAN][1] = obj('dish-2-zzbb.webp', new Date().toISOString()) }, 'younger than 7 days')
  refused('a fresh updated_at on an old object', w => { w.bucket[ORPHAN][1].updated_at = new Date().toISOString() }, 'younger than 7 days')
  refused('an object with no date', w => { w.bucket[ORPHAN][1].created_at = null }, 'no usable date')
  refused('a sub-folder in the orphan folder', w => { w.bucket[ORPHAN].push(dir('zzdeeper')) }, 'holds a sub-folder')
  for (const n of ['ZZ.PNG', '.emptyFolderPlaceholder', 'zz..png', 'zz.two.png'])
    refused(`an unsafe object name (${n.replace(/zz/i, '')})`, w => { w.bucket[ORPHAN][0] = obj(n) }, 'not safe paths')

  refused('wrong expected count', () => {}, 'holds 3 object(s), expected 2', TARGET(2))
  refused('wrong index', () => {}, 'there is no orphan folder #2', ['--index=2', '--expected=3'])
  refused('two orphan folders with a target', w => { w.bucket.zzsecond = [obj('a.png')] }, '2 orphan folder(s)')
  test('two orphan folders: the plain dry lists both', async ({ env, check }) => {
    const e = await env(w => { w.bucket.zzsecond = [obj('a.png')] })
    const r = await e.exec([])
    check(`both (${r.text})`, r.status === 0 && r.text.includes('folder #1: 1 object(s)') && r.text.includes('folder #2: 3 object(s)'))
  })
  test('two orphan folders at apply: nothing is deleted', async ({ env, check }) => {
    const e = await env()
    const d = await e.exec(TARGET(3))
    e.w.bucket.zzsecond = [obj('a.png')]
    const a = await e.exec(APPLY, { PRUNE_DIGEST: d.digest })
    check(`refused (${a.text})`, a.status === 1 && a.text.includes('2 orphan folder(s)') && e.log.removes.length === 0)
  })
  for (const [what, change] of [
    ['an object was re-written', w => { w.bucket[ORPHAN][0].updated_at = '2020-02-02T00:00:00Z' }],
    ['an object was swapped for another', w => { w.bucket[ORPHAN][0] = obj('other-zz.webp') }],
    ['another folder gained an object', w => { w.bucket.zzshut.push(obj('new.png')) }],
  ]) test(`digest mismatch: ${what} since the dry`, async ({ env, check }) => {
    const e = await env()
    const d = await e.exec(TARGET(3))
    change(e.w)
    const a = await e.exec(APPLY, { PRUNE_DIGEST: d.digest })
    check(`refused (${a.text})`, a.status === 1 && a.text.includes('differs from the dry run') && e.log.removes.length === 0)
  })
  refused('apply without a dry digest', () => {}, 'needs the plan digest', APPLY)
  test('apply off main', async ({ env, check }) => {
    const e = await env()
    const d = await e.exec(TARGET(3))
    const a = await e.exec(APPLY, { PRUNE_DIGEST: d.digest, GITHUB_REF: 'refs/heads/other' })
    check(`refused (${a.text})`, a.status === 1 && a.text.includes('main only') && e.log.removes.length === 0)
  })
  test('apply outside CI', async ({ env, check }) => {
    const e = await env()
    const d = await e.exec(TARGET(3))
    const a = await e.exec(APPLY, { PRUNE_DIGEST: d.digest, GITHUB_ACTIONS: '' })
    check(`refused by prodWriteGuard (${a.text})`, a.status === 1 && a.text.includes('written only from GitHub Actions') && e.log.removes.length === 0)
  })
  for (const [name, args] of [['apply without a target', ['--apply']], ['index without count', ['--index=1']], ['index zero', ['--index=0', '--expected=3']],
    ['a count that is not a number', ['--index=1', '--expected=3x']], ['a repeated index', ['--index=1', '--index=1', '--expected=3']], ['an unknown argument', ['--slug=zzsentinel']]])
    refused(name, () => {}, 'REFUSED', args)

  for (const [what, fault, reason] of [
    ['partial deletion', 'partial', 'storage confirmed 2 of 3'],
    ['remove error', 'error', 'remove failed (code 500)'],
    ['storage confirms but the objects are still listed', 'lies', 'still listed in the pruned folder'],
    ['another folder lost an object', 'collateral', 'other folder(s) changed'],
  ]) test(`after the delete: ${what} is red`, async ({ env, check }) => {
    const e = await env()
    const d = await e.exec(TARGET(3))
    e.w.fault.remove = fault
    const a = await e.exec(APPLY, { PRUNE_DIGEST: d.digest })
    check(`exit 1 and "${reason}" (${a.text})`, a.status === 1 && a.text.includes(reason) && !a.text.includes('DELETED'))
  })
  test('an unexpected error prints fixed text, never its message', async ({ env, check }) => {
    const e = await env(w => { w.app['screens/zzsentinel.js'] = 'x' })
    chmodSync(join(e.root, 'screens/zzsentinel.js'), 0)
    const r = await e.exec(TARGET(3))
    check(`fixed text (${r.text})`, r.status === 1 && r.text.includes('details withheld') && e.log.removes.length === 0)
  })
  return S
}

async function suite(src, { stopAtFirst = false } = {}) {
  const queue = scenarios(src)
  const total = queue.length
  const failures = []
  await Promise.all([0, 1, 2, 3].map(async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const bad = await s.run()
      if (bad.length) failures.push(`${s.name}: ${bad.join('; ')}`)
      if (stopAtFirst && failures.length) queue.length = 0
    }
  }))
  return { total, failures }
}

// ── the workflow file and the pure functions ────────────────────────────────
async function statics() {
  const failures = []
  let total = 0
  const t = (name, ok) => { total++; if (!ok) failures.push(name) }
  const y = readFileSync(join(REPO, '.github/workflows/eatery-orphan-prune.yml'), 'utf8')
  const images = readFileSync(join(REPO, '.github/workflows/eatery-images.yml'), 'utf8')
  const group = s => s.match(/^concurrency: .*$/m)?.[0]
  t('same concurrency group as eatery-images', !!group(y) && group(y) === group(images))
  const job = name => y.split(/^  (?=[a-z]+:$)/m).find(b => b.startsWith(`${name}:`)) ?? ''
  t('approve waits in production-db with no permission and no secret', /environment: production-db/.test(job('approve')) && /permissions: \{\}/.test(job('approve')) && !/secrets\./.test(job('approve')))
  t('apply needs the approval', /needs: \[dry, approve\]/.test(job('apply')) && job('apply').includes("needs.approve.result == 'success'"))
  t('all three jobs exclude ada-dispatcher', ['dry', 'approve', 'apply'].every(j => job(j).includes('ada-dispatcher[bot]') && job(j).includes('357529844')))
  t('apply checks main', job('apply').includes('refs/heads/main'))
  t('the offline proofs run with both secrets blanked', /name: Offline proofs\n {8}env:\n {10}SUPABASE_SERVICE_ROLE_KEY: ''\n {10}EXPO_PUBLIC_SUPABASE_URL: ''\n {8}run: node scripts\/test-eatery-orphan-prune\.mjs/.test(job('dry')))
  t('no artifact', !/upload-artifact/.test(y))
  t('no input is interpolated into a script', !y.split('\n').some(l => /\$\{\{ *inputs\./.test(l) && !/^ {6}IN_[A-Z]+: |^ {4}if: /.test(l)))
  t('actions are pinned as in eatery-images', (y.match(/uses: \S+/g) ?? []).every(u => images.includes(u)))

  const lib = await import(pathToFileURL(FILES.lib).href)
  const now = new Date('2026-06-15T00:00:00Z')
  const target = at => lib.orphanTarget({ orphans: [{ name: 'a', subfolders: 0, objects: [obj('a.png', at)] }], index: 1, expected: 1, now })
  t('an object exactly 7 days old may go', target('2026-06-08T00:00:00Z').problems.length === 0)
  t('one second younger may not', target('2026-06-08T00:00:01Z').problems.length === 1)
  t('the digest depends on the key', lib.orphanDigest('a', { folders: [], index: 1, paths: [] }) !== lib.orphanDigest('b', { folders: [], index: 1, paths: [] }))
  t('a mention needs the slash', !lib.mentionsFolder('https://zz.example/x', 'zz') && lib.mentionsFolder({ 'zz/a': 1 }, 'zz'))
  t('an encoded slash counts, in any case, in a key or a value', ['a?p=zz%2Fx', 'a?p=ZZ%2fx'].every(s => lib.mentionsFolder([s], 'zz') && lib.mentionsFolder({ [s]: 1 }, 'zz')) && !lib.mentionsFolder('zz%20x', 'zz'))
  t('the data folder in the repo is scanned from the repo root', existsSync(join(REPO, 'data/eatery')))
  return { total, failures }
}

// [rule, file, anchor, replacement].
const MUTANTS = [
  ['exact collector empty (positive control must notice)', 'lib', 'const refs = []\n', 'const refs = []\n  return refs\n'],
  ['dish photos not collected', 'lib', 'for (const r of items) add(r.photo_path, r.partner_id)', ''],
  ['wide net over rows', 'lib', '|| mentionsFolder(rows, name)\n', '\n'],
  ['app source net', 'lib', '|| appTexts.some(t => mentionsFolder(t, name))', ''],
  ['folder named as a partner slug', 'lib', '|| partners.some(p => p.slug === name)', ''],
  ['URL-encoded mention', 'lib', ' || value.toLowerCase().includes(`${folder.toLowerCase()}%2f`)', ''],
  ['URL-encoded mention in app source', 'lib', 'appTexts.some(t => mentionsFolder(t, name))', 'appTexts.some(t => t.includes(`${name}/`))'],
  ['extra reference tables', 'lib', "'hotels', 'beaches', 'dovec_projects',\n    'towing_companies'", ''],
  ['data/eatery folder', 'lib', '|| dataFolders.includes(name)', ''],
  ['missing referenced path', 'lib', 'if (missing) problems', 'if (false) problems'],
  ['no active partner', 'lib', 'if (!active.length)', 'if (false)'],
  ['per-partner positive control', 'lib', 'if (!shown) problems', 'if (false) problems'],
  ['root file', 'lib', 'if (root.some(e => e.id))', 'if (false)'],
  ['folder slug shape', 'lib', 'if (names.some(n => !SLUG_RE.test(n)))', 'if (false)'],
  ['exactly one orphan', 'lib', 'if (orphans.length !== 1)', 'if (false)'],
  ['sub-folder', 'lib', 'if (target.subfolders)', 'if (false)'],
  ['expected count', 'lib', 'if (target.objects.length !== expected)', 'if (false)'],
  ['safe names', 'lib', 'if (unsafe) problems', 'if (false) problems'],
  ['grace', 'lib', 'if (fresh) problems', 'if (false) problems'],
  ['digest compare', 'script', 'if (digest !== dryDigest)', 'if (false)'],
  ['query error', 'script', 'if (r.error) refuse([`read of', 'if (false) refuse([`read of'],
  ['truncation', 'script', 'if (queryRefusal(`read of ${table}`, { count, received: rows.length })) refuse', 'if (false) refuse'],
  ['count drift', 'script', 'if (count !== null && r.count !== count)', 'if (false)'],
  ['no count in the truncation text', 'script', 'was truncated`', 'was truncated: ${count} vs ${rows.length}`'],
  ['no count in the drift text', 'script', 'changed between pages`', 'changed between pages: ${count}, then ${r.count}`'],
  ['one page only', 'script', 'if (rows.length >= count || r.data.length === 0) break', 'break'],
  ['overlap', 'script', ' || new Set(rows.map(x => x[order])).size !== rows.length', ''],
  ['listing error', 'script', 'if (r.error) refuse([`bucket listing failed', 'if (false) refuse([`bucket listing failed'],
  ['listing limit', 'script', 'if (m) refuse([m])\n  if (!Array', 'if (!Array'],
  ['remove confirmation', 'script', 'if (rmMsg) fail', 'if (false) fail'],
  ['check after delete', 'script', 'if (bad) fail', 'if (false) fail'],
  ['delete the folder instead of the paths', 'script', 'remove(t.paths)', 'remove([pl.orphans[index - 1].name])'],
  ['main only', 'script', "if (apply && process.env.GITHUB_REF !== 'refs/heads/main')", 'if (false)'],
  ['prodWriteGuard', 'script', 'wouldWrite: apply,', 'wouldWrite: false,'],
  ['fixed text on a crash', 'script', 'const crashed = () => {', 'const crashed = err => { console.error(err);'],
  ['no names in the log', 'script', "say(`folder #${i + 1}: ", "say(`folder ${f.name} #${i + 1}: "],
  ['no error text in the log', 'script', 'failed (code ${code(r.error)}, status', 'failed (${r.error.message}) (code ${code(r.error)}, status'],
]

if (process.argv.includes('--mutants')) {
  let survived = 0
  for (const [rule, file, anchor, to] of MUTANTS) {
    if (!SRC[file].includes(anchor)) { console.log(`  ✗ ${rule}: anchor not found, the break did not land`); survived++; continue }
    const { failures } = await suite({ ...SRC, [file]: SRC[file].replace(anchor, () => to) }, { stopAtFirst: true })
    if (failures.length) console.log(`  ✓ red without "${rule}" — ${failures[0].split('\n')[0].slice(0, 110)}`)
    else { console.log(`  ✗ ${rule}: the suite stayed green`); survived++ }
  }
  console.log(survived ? `\n✗ ${survived} of ${MUTANTS.length} mutant(s) survived` : `\n✓ all ${MUTANTS.length} mutants turned the suite red`)
  process.exit(survived ? 1 : 0)
}

const a = await statics(), b = await suite(SRC)
const failures = [...a.failures, ...b.failures]
for (const f of failures) console.log(`  ✗ ${f}`)
console.log(failures.length ? `\n✗ ${failures.length} of ${a.total + b.total} failed` : `✓ eatery orphan prune: ${a.total + b.total}/${a.total + b.total} passed`)
process.exit(failures.length ? 1 : 0)
