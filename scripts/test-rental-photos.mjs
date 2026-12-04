// Araç Kiralama photo path (scripts/lib/rental-photos.mjs, upload-dealer-photos --partner, import-rental-photos) and the
// Preview demo data (scripts/lib/araclar-demo-rental.mjs), node only, no network, no key:
//   node scripts/test-rental-photos.mjs
// Proves: the partner number is validated hard; every path we build passes the dealer-intake policy / vehicle_images CHECK;
// the importer and the Mac command print only "partner #N, car cK: n photos" (never a slug, name, phone or id); the nightly
// sweep (the REAL scripts/cleanup-vehicle-photos.mjs, run against an in-memory Storage) never lists or deletes partner/rental/;
// the demo seed data satisfies the 20261255 CHECKs and shows the cases it exists for.
import { readFileSync, mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { parsePartnerNo, stagingPrefix, stagingPath, stagingLogoPath, INTAKE_POLICY_RE, livePhotoPath, liveLogoPath, VEHICLE_IMAGE_PATH_RE, ownsLivePath, partnerTag, carLine, logoLine, CAR_REF_RE } from './lib/rental-photos.mjs'
import { FIRMS, CARS, LANGUAGES, FIELDS, PHOTO_DIR, photoPath } from './lib/araclar-demo-rental.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let bad = 0
const check = (name, ok, got) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  -> ${JSON.stringify(got)}`}`) }
const throws = f => { try { f(); return false } catch { return true } }
const code = file => readFileSync(resolve(ROOT, file), 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')

const D = '6a1f3c5e-7b9d-4e2f-8a10-c3e5a7b9d100', V = '0c2e4a6b-8d1f-4a3c-9e50-b1d3f5a7c901'

// ── Partner number ──
check('partner number: 1 to 4 digits, no leading zero', ['1', '7', '42', '9999'].every(s => parsePartnerNo(s) === Number(s)))
check('partner number: refuses 0, 07, 12345, letters, a slug, empty, a path, a negative, a decimal, a space',
  ['0', '07', '12345', '12a', 'abc', 'mustafa-ustuner-otomotiv', '', '../1', '-3', '1.5', ' 7', '7 ', '1e2', '0x10'].every(s => parsePartnerNo(s) === null))
check('partner number: refuses non-strings', [7, null, undefined, {}, ['7']].every(v => parsePartnerNo(v) === null))
const wf = readFileSync(resolve(ROOT, '.github/workflows/araclar-rental-photos.yml'), 'utf8')
const wfRe = new RegExp(wf.match(/\[\[ "\$IN_PARTNER" =~ (\S+) \]\]/)?.[1] ?? '$^')
check('workflow: the shell gate accepts and refuses exactly what parsePartnerNo does', ['1', '7', '9999', '0', '07', '12345', 'x', '1; id', '7\n8', ''].every(s => wfRe.test(s) === (parsePartnerNo(s) !== null)), wfRe.source)

// ── Paths ──
check('staging: rental-<uuid>/<car>/<n>.<ext> passes the dealer-intake INSERT policy regex (20261188)', ['jpg', 'png', 'webp'].every(e => INTAKE_POLICY_RE.test(stagingPath(D, 'c12', 99, e)))
  && INTAKE_POLICY_RE.test(stagingLogoPath(D, 'png')), stagingPath(D, 'c12', 99, 'jpg'))
check("staging: the contract's four-segment rental/<uuid>/<car>/<n> would be refused (why the first segment is rental-<uuid>)", !INTAKE_POLICY_RE.test(`rental/${D}/c1/1.jpg`))
check('staging: shapes', stagingPath(D, 'c1', 1, 'jpg') === `rental-${D}/c1/1.jpg` && stagingLogoPath(D, 'webp') === `rental-${D}/logo/1.webp` && stagingPrefix(D) === `rental-${D}`)
check('staging: a bad uuid, car, number or extension throws', throws(() => stagingPath('not-a-uuid', 'c1', 1, 'jpg')) && throws(() => stagingPath(D, '12345', 1, 'jpg')) && throws(() => stagingPath(D, 'c1/../x', 1, 'jpg'))
  && throws(() => stagingPath(D, 'c1', 0, 'jpg')) && throws(() => stagingPath(D, 'c1', 100, 'jpg')) && throws(() => stagingPath(D, 'c1', 1, 'heic')) && throws(() => stagingPath(D.toUpperCase(), 'c1', 1, 'jpg')))
check("staging: 'logo' can never be a car folder", !CAR_REF_RE.test('logo') && CAR_REF_RE.test('c1') && !CAR_REF_RE.test('C1') && !CAR_REF_RE.test('c'))
const live = livePhotoPath(D, V, 3, 'ab12cd34ef56ab12cd34ef56ab12cd34', 'webp')
check('live: partner/rental/<dealer>/<vehicle>/<n>-<hash>.<ext>, passes vehicle_images_path_check', live === `partner/rental/${D}/${V}/3-ab12cd34ef56ab12cd34ef56ab12cd34.webp` && VEHICLE_IMAGE_PATH_RE.test(live) && live.length <= 300 && !live.includes('..'), live)
check('live: logo at partner/rental/<dealer>/logo-<hash>.<ext>; ownership test is prefix-exact', liveLogoPath(D, 'ab12cd34ef56ab12', 'png') === `partner/rental/${D}/logo-ab12cd34ef56ab12.png`
  && ownsLivePath(D, live) && !ownsLivePath(D, `partner/rental/${D}x/a.jpg`) && !ownsLivePath(D, `partner/dealer/${D}/a.jpg`) && !ownsLivePath(D, `${V}/a.jpg`))
check('live: a bad hash or id throws', throws(() => livePhotoPath(D, V, 1, 'xyz', 'jpg')) && throws(() => livePhotoPath(D, 'nope', 1, 'abcdef12', 'jpg')) && throws(() => liveLogoPath(D, '../..', 'jpg')))

// ── No slug, name, phone or id in logs ──
check('log vocabulary: "partner #7, car c1: 3 photos"', carLine(7, 'c1', 3) === 'partner #7, car c1: 3 photos' && carLine(7, 'c2', 1) === 'partner #7, car c2: 1 photo' && logoLine(7) === 'partner #7, logo' && partnerTag(7) === 'partner #7')
const IMP = code('scripts/import-rental-photos.mjs')
check('importer: resolves by number through rental_partner_dealer and never reads a slug column', IMP.includes("rpc('rental_partner_dealer', { p_partner_no: N })") && !/\bslug\b/.test(IMP))
check('importer: guard first, writes only after the dry-run exit, rows after the verified upload, never touches is_active',
  IMP.indexOf('prodWriteGuard(') < IMP.indexOf('serviceRoleKey()') && IMP.indexOf("if (!apply)") < IMP.indexOf('bucket.upload(') && IMP.indexOf('bucket.upload(') < IMP.indexOf("from('vehicle_images')\n    .upsert(")
  && !/is_active\s*:/.test(IMP), null)
check('importer: refuses a demo firm and a car folder that is not the firm\'s car; only live paths it owns are removed', IMP.includes('is_demo') && IMP.includes("not one of this firm's rental cars") && IMP.includes('ownsLivePath(dealerId, p)'))
const UP = code('scripts/upload-dealer-photos.mjs')
check('Mac command: never reads or prints a firm name, slug, phone or id (only the partner number and car refs)', !/firm\.(name|slug|phone|whatsapp|region)/.test(UP) && /carLine\(partnerNo/.test(UP) && /logoLine\(partnerNo/.test(UP))
check('Mac command: the partner number is resolved only after the admin check, through admin_rental_firms', UP.indexOf("rpc('is_admin')") < UP.indexOf("rpc('admin_rental_firms')") && UP.indexOf('signInWithPassword') < UP.indexOf("rpc('admin_rental_firms')")
  && UP.indexOf("rpc('admin_rental_firms')") < UP.indexOf('bucket.' + 'upload(') && UP.includes('PREFIX = stagingPrefix(firm.id)') && UP.includes('INTAKE_POLICY_RE.test(o.path)'))
check('Mac command: refuses an unknown car folder, and --dealer with --partner', UP.includes('no such car:') && UP.includes("use --dealer <slug> OR --partner <number>, not both"))
const run = (args, env = {}) => spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } })
const bogus = ['abc', '07', '0', '12345', 'some-slug-name', ''].map(v => run(['scripts/import-rental-photos.mjs', '--partner', v]))
check('importer CLI: a bad partner number exits 1 with a usage line and echoes nothing back', bogus.every(r => r.status === 1 && /usage: --partner <number>/.test(r.stderr) && !/some-slug-name/.test(r.stderr + r.stdout)), bogus.map(r => r.stderr))
const loc = run(['scripts/import-rental-photos.mjs', '--partner', '7', '--apply'])
check('importer CLI: an apply outside CI is refused by the guard and names only the workflow', loc.status === 1 && /araclar-rental-photos/.test(loc.stderr) && !/service|key/i.test(loc.stderr.replace(/service key/gi, '')) , loc.stderr)
const up2 = run(['scripts/upload-dealer-photos.mjs', '--partner', 'abc', '/tmp'])
const up3 = run(['scripts/upload-dealer-photos.mjs', '--partner', '7', '--dealer', 'x', '/tmp'])
check('Mac CLI: a bad number and --partner with --dealer both exit 1 before any sign-in', up2.status === 1 && /usage/.test(up2.stderr) && up3.status === 1 && /not both/.test(up3.stderr), [up2.stderr, up3.stderr])
check('Mac CLI: a folder that is not c<number> is refused without a sign-in', (r => r.status === 1 && /a car folder is named c<number>/.test(r.stderr))((() => {
  const d = mkdtempSync(join(tmpdir(), 'rental-photos-test-')); try { spawnSync('mkdir', ['-p', join(d, 'mercedes')]); writeFileSync(join(d, 'mercedes', '1.jpg'), 'x'); return run(['scripts/upload-dealer-photos.mjs', '--partner', '7', d, '--check']) } finally { rmSync(d, { recursive: true, force: true }) } })()))

// ── Sandbox: run a REAL script with its imports pointed at a fake supabase-js (in-memory Storage + tables) ──
const photo = readFileSync(resolve(ROOT, 'data/araclar-preview/3c1e2f6a-6b7d-4f0e-9a51-0e7c2b8d4a01.jpg'))
const photo2 = readFileSync(resolve(ROOT, 'data/araclar-preview/8d0f2b4d-6a1c-4e3f-9b63-5a6b7c8d9e11.jpg'))
function sandbox(file, fakeSource, state, args, env) {
  const tmp = mkdtempSync(join(tmpdir(), 'rental-sandbox-'))
  try {
    let src = readFileSync(resolve(ROOT, file), 'utf8')
    src = src.replace(/(from|import\()\s*'(\.{1,2}\/[^']+)'/g, (_, kw, rel) => `${kw} '${pathToFileURL(resolve(dirname(resolve(ROOT, file)), rel)).href}'`)
    if (!src.includes("'@supabase/supabase-js'")) throw new Error(`${file} no longer imports supabase-js`)
    src = src.replace("'@supabase/supabase-js'", `'${pathToFileURL(join(tmp, 'fake-supabase.mjs')).href}'`)
    writeFileSync(join(tmp, 'script.mjs'), src)
    writeFileSync(join(tmp, 'fake-supabase.mjs'), fakeSource)
    writeFileSync(join(tmp, 'state.json'), JSON.stringify(state))
    const r = spawnSync(process.execPath, [join(tmp, 'script.mjs'), ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, NODE_NO_WARNINGS: '1', GITHUB_ACTIONS: 'true', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_fake', EXPO_PUBLIC_SUPABASE_URL: 'https://fake.invalid', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'anon-key', FAKE_STATE: join(tmp, 'state.json'), FAKE_LOG: join(tmp, 'log.json'), ...env } })
    const logPath = join(tmp, 'log.json')
    return { r, log: existsSync(logPath) ? JSON.parse(readFileSync(logPath, 'utf8')) : null }
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}
const U = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

// ── The nightly sweep never touches partner/rental/: the REAL script against an in-memory Storage ──
{
  const old = new Date(Date.now() - 400 * 86400000).toISOString()
  const privDue = U(1), privGone = U(2), rentalCar = U(3), rentalGone = U(4)
  const files = {
    [`${privDue}/a.jpg`]: old,                                   // positive control: a due private listing's file IS deleted
    [`${privGone}/orphan.jpg`]: old,                             // positive control: a UUID folder with no listing IS deleted
    [`partner/rental/${D}/${rentalCar}/1-aaaaaaaaaaaaaaaa.jpg`]: old,
    [`partner/rental/${D}/${rentalCar}/2-bbbbbbbbbbbbbbbb.webp`]: old,
    [`partner/rental/${D}/logo-cccccccccccccccc.png`]: old,
    [`partner/rental/${D}/${rentalGone}/1-dddddddddddddddd.jpg`]: old,   // even a file no row points at and no car exists for
    [`partner/ada-test-oto/x.jpg`]: old,
  }
  const rows = [
    { id: privDue, source: 'private', status: 'removed', updated_at: old, hidden_at: null, vehicle_images: [{ id: 'i1', storage_path: `${privDue}/a.jpg` }] },
    { id: rentalCar, source: 'dealer', status: 'removed', updated_at: old, hidden_at: old, vehicle_images: [{ id: 'i2', storage_path: `partner/rental/${D}/${rentalCar}/1-aaaaaaaaaaaaaaaa.jpg` }, { id: 'i3', storage_path: `partner/rental/${D}/${rentalCar}/2-bbbbbbbbbbbbbbbb.webp` }] },
  ]
  const fake = `
import { readFileSync, writeFileSync } from 'node:fs'
const { files, rows } = JSON.parse(readFileSync(process.env.FAKE_STATE, 'utf8'))
const log = { lists: [], removed: [], rowsDeleted: [] }
process.on('exit', () => writeFileSync(process.env.FAKE_LOG, JSON.stringify(log)))
const children = prefix => {
  const base = prefix ? prefix + '/' : '', seen = new Map()
  for (const [p, created_at] of Object.entries(files)) {
    if (!p.startsWith(base)) continue
    const rest = p.slice(base.length), first = rest.split('/')[0]
    seen.set(first, rest.includes('/') ? { name: first } : { name: first, id: 'id-' + p, created_at })
  }
  return [...seen.values()]
}
const done = data => ({ then: r => r({ data, error: null }) })
const chain = () => { const c = { select: () => c, order: () => c, range: (a, b) => done(rows.slice(a, b + 1)),
  delete: () => ({ in: (col, ids) => { log.rowsDeleted.push(...ids); return done(null) } }), in: () => done([]) }; return c }
export const createClient = () => ({
  from: t => { if (t !== 'vehicles' && t !== 'vehicle_images') throw new Error('unexpected table ' + t); return chain() },
  storage: { from: () => ({
    list: async (prefix, o) => { log.lists.push(prefix); return { data: children(prefix).slice(o.offset, o.offset + o.limit), error: null } },
    remove: async paths => { log.removed.push(...paths); return { error: null } } }) },
})
`
  const { r, log } = sandbox('scripts/cleanup-vehicle-photos.mjs', fake, { files, rows }, ['--apply'])
  check('sweep (real script, fake Storage) ran to the end', r.status === 0 && !!log, [r.status, r.stderr.slice(0, 300)])
  if (log) {
    check('sweep: positive control, it DID delete the due private listing file and the folder with no listing', log.removed.includes(`${privDue}/a.jpg`) && log.removed.includes(`${privGone}/orphan.jpg`), log.removed)
    check('sweep: it deleted exactly those two files, nothing under partner/', log.removed.length === 2 && !log.removed.some(p => p.startsWith('partner/')), log.removed)
    check('sweep: it never even LISTED partner/ or partner/rental/ (a dealer car "removed" and hidden for 400 days included)', !log.lists.some(p => p === 'partner' || p.startsWith('partner/')), log.lists)
    check('sweep: it deleted no photo row of the rental car, and the private row (positive control)', !log.rowsDeleted.includes('i2') && !log.rowsDeleted.includes('i3') && log.rowsDeleted.includes('i1'), log.rowsDeleted)
  }
}

// ── The importer (REAL script, fake supabase): what it writes, and that nothing identifying reaches its output ──
{
  const SENT = { name: 'SENTINEL-FIRM-NAME', slug: 'sentinel-firm-slug', phone: '+9005550199', logo: `partner/rental/${D}/logo-oldoldoldoldold1.jpg`, foreign: 'partner/dealer/sentinel-other/x.jpg' }
  const V1 = U(11), V2 = U(12)
  const hex = b => b.toString('base64')
  const fakeSrc = `
import { readFileSync, writeFileSync } from 'node:fs'
const S = JSON.parse(readFileSync(process.env.FAKE_STATE, 'utf8'))
const store = { 'dealer-intake': new Map(), 'vehicle-images': new Map() }
for (const [p, v] of Object.entries(S.staged)) store['dealer-intake'].set(p, { bytes: Buffer.from(v, 'base64'), id: 'id-' + p, updated_at: '2026-12-01T00:00:00Z' })
for (const p of S.live) store['vehicle-images'].set(p, { bytes: Buffer.from('old'), id: 'live-' + p })
const dealer = { ...S.dealer }
let images = S.images.map(i => ({ ...i }))     // vehicle_images rows
const log = { removed: [], rows: [], logoSet: null, upserts: [], deleted: [] }
process.on('exit', () => writeFileSync(process.env.FAKE_LOG, JSON.stringify({ ...log, live: [...store['vehicle-images'].keys()], staged: [...store['dealer-intake'].keys()], images, dealer })))
const boom = code => ({ code, message: 'SENTINEL raw error text ' + S.dealer.name + ' ' + S.dealer.slug })
const carsNow = () => S.cars.map(c => ({ ...c, vehicle_images: images.filter(i => i.vehicle_id === c.id).map(i => ({ id: i.id, storage_path: i.storage_path })) }))
export const createClient = (url, key) => {
  const isAnon = key === 'anon-key'
  const from = t => {
    let op = 'select', patch = null, rows = null
    const c = { select: () => c, eq: () => c, not: () => c, in: () => c, order: () => c, limit: () => c,
      delete: () => { op = 'delete'; return c }, update: p => { op = 'update'; patch = p; return c }, upsert: r => { op = 'upsert'; rows = r; return c },
      single: () => run().then(x => ({ data: Array.isArray(x.data) ? x.data[0] : x.data, error: x.error })),
      then: (res, rej) => run().then(res, rej) }
    const run = async () => {
      if (isAnon) return { data: [], error: null }
      if (S.failOn === t + ':' + op) return { data: null, error: boom('XX001') }
      if (t === 'dealers') { if (op === 'update') { Object.assign(dealer, patch); log.logoSet = patch.logo_path ?? null; return { data: null, error: null } } return { data: [{ ...dealer }], error: null } }
      if (t === 'vehicles') return { data: carsNow(), error: null }
      if (t === 'vehicle_images') {
        if (op === 'delete') { const ids = rowsToDelete(); log.deleted.push(...ids); images = images.filter(i => !ids.includes(i.id)); return { data: null, error: null } }
        if (op === 'upsert') { for (const r of rows) { log.upserts.push(r); images.push({ id: 'new-' + images.length, ...r }) } return { data: null, error: null } }
        return { data: [], error: null }
      }
      throw new Error('unexpected table ' + t)
    }
    let inIds = []
    c.in = (col, ids) => { inIds = ids; return c }
    const rowsToDelete = () => inIds
    return c
  }
  const bucketApi = name => ({
    list: async (prefix, o = {}) => {
      const base = prefix + '/', seen = new Map()
      for (const [p, f] of store[name]) { if (!p.startsWith(base)) continue; const rest = p.slice(base.length), first = rest.split('/')[0]
        seen.set(first, rest.includes('/') ? { name: first } : { name: first, id: f.id, updated_at: f.updated_at, created_at: f.updated_at }) }
      return { data: [...seen.values()], error: null }
    },
    download: async p => { const f = store[name].get(p); return f ? { data: new Blob([f.bytes]), error: null } : { data: null, error: boom('404') } },
    upload: async (p, bytes) => { store[name].set(p, { bytes: Buffer.from(bytes), id: 'live-' + p, updated_at: '2026-12-03T00:00:00Z' }); return { error: null } },
    remove: async paths => { for (const p of paths) store[name].delete(p); log.removed.push(...paths.map(p => name + ':' + p)); return { error: null } },
  })
  return { rpc: async (fn, a) => (fn === 'rental_partner_dealer' && a.p_partner_no === S.partnerNo ? { data: S.dealer.id, error: null } : { data: null, error: null }),
    from, storage: { from: bucketApi } }
}
`
  const cars = [{ id: V1, external_id: 'c1' }, { id: V2, external_id: 'c2' }]
  const dealer = { id: D, name: SENT.name, slug: SENT.slug, phone: SENT.phone, logo_path: SENT.logo, is_active: false, is_rental_company: true, is_demo: false }
  const base = { partnerNo: 7, dealer, cars, live: [SENT.logo], images: [], staged: { [`rental-${D}/c1/1.jpg`]: hex(photo), [`rental-${D}/c1/2.jpg`]: hex(photo2), [`rental-${D}/logo/1.jpg`]: hex(photo2) } }
  const text = x => `${x.r.stdout}\n${x.r.stderr}`
  const IDENT = [SENT.name, SENT.slug, SENT.phone, 'SENTINEL', D, V1, V2, 'rental-', 'partner/rental', 'dealer-intake']
  const leak = t => IDENT.filter(w => t.includes(w))

  const dry = sandbox('scripts/import-rental-photos.mjs', fakeSrc, base, ['--partner', '7'])
  check('importer (dry): ran, printed "partner #7, car c1: 2 photos" and the logo line, wrote nothing', dry.r.status === 0 && text(dry).includes('partner #7, car c1: 2 photos') && text(dry).includes('partner #7, logo') && text(dry).includes('DRY RUN')
    && dry.log && !dry.log.removed.length && !dry.log.upserts.length && dry.log.staged.length === 3, [dry.r.status, text(dry).slice(0, 400)])
  check('importer (dry): the output carries no firm name, slug, phone, dealer or car id, bucket or path', leak(text(dry)).length === 0, leak(text(dry)))

  const bad = { ...base, staged: { ...base.staged, [`rental-${D}/mercedes/1.jpg`]: hex(photo), [`rental-${D}/c9/1.jpg`]: hex(photo), [`rental-${D}/c2/2.jpg`]: hex(photo) } }
  const refused = sandbox('scripts/import-rental-photos.mjs', fakeSrc, bad, ['--partner', '7', '--apply'])
  check('importer: a non-c<number> folder, a car that is not the firm\'s and a partial set REFUSE the run (exit 1, nothing written), still no identifier in the output',
    refused.r.status === 1 && /REFUSED/.test(text(refused)) && text(refused).includes('c9: not one of this firm') && refused.log.removed.length === 0 && refused.log.upserts.length === 0 && leak(text(refused)).length === 0, [refused.r.status, text(refused).slice(0, 600), leak(text(refused))])

  const FIRM = 'mustafa-ustuner-otomotiv'
  const named = sandbox('scripts/import-rental-photos.mjs', fakeSrc, { ...base, staged: { ...base.staged, [`rental-${D}/${FIRM}/1.jpg`]: hex(photo), [`rental-${D}/${FIRM}.jpg`]: hex(photo) } }, ['--partner', '7', '--apply'])
  check('importer: a staged folder or file named like a firm refuses the run but its name is never printed ("(unexpected folder)")',
    named.r.status === 1 && /REFUSED/.test(text(named)) && text(named).includes('(unexpected folder)') && !text(named).includes(FIRM) && !text(named).includes('mustafa'), [named.r.status, text(named).slice(0, 500)])

  const errored = sandbox('scripts/import-rental-photos.mjs', fakeSrc, { ...base, failOn: 'dealers:select' }, ['--partner', '7'])
  check('importer: a database error is reported as a class only, the raw error text (which carried the sentinel name) never reaches the log', errored.r.status === 1 && /failed \(XX001\)/.test(text(errored)) && leak(text(errored)).length === 0, text(errored))
  const unknown = sandbox('scripts/import-rental-photos.mjs', fakeSrc, base, ['--partner', '8'])
  check('importer: an unknown partner number stops with "no such rental partner" and echoes nothing else', unknown.r.status === 1 && text(unknown).includes('partner #8: no such rental partner') && leak(text(unknown)).length === 0, text(unknown))
  const demo = sandbox('scripts/import-rental-photos.mjs', fakeSrc, { ...base, dealer: { ...dealer, is_demo: true } }, ['--partner', '7', '--apply'])
  check('importer: a demo firm is refused', demo.r.status === 1 && /demo firm/.test(text(demo)) && !demo.log.upserts.length, text(demo))

  // Apply over an existing set: old rows go, owned old files go, a foreign path's FILE is left alone, new rows are 0-based with the cover first.
  const over = { ...base, live: [SENT.logo, `partner/rental/${D}/${V1}/1-oldoldoldoldoldoldoldoldoldold12.jpg`, SENT.foreign],
    images: [{ id: 'o1', vehicle_id: V1, storage_path: `partner/rental/${D}/${V1}/1-oldoldoldoldoldoldoldoldoldold12.jpg`, sort_order: 0, is_primary: true }, { id: 'o2', vehicle_id: V1, storage_path: SENT.foreign, sort_order: 1, is_primary: false }] }
  const ap = sandbox('scripts/import-rental-photos.mjs', fakeSrc, over, ['--partner', '7', '--apply'])
  const L = ap.log
  const mine = L ? L.images.filter(i => i.vehicle_id === V1).sort((a, b) => a.sort_order - b.sort_order) : []
  check('importer (apply): exit 0, car c1 stored + linked + unstaged, logo set, anon production check passed', ap.r.status === 0 && text(ap).includes('partner #7, car c1: 2 photos: stored, linked, unstaged') && text(ap).includes('partner #7, logo: set') && text(ap).includes('anon sees none of it'), [ap.r.status, text(ap).slice(0, 600)])
  check('importer (apply): new rows are partner/rental/<dealer>/<car>/<n>-<hash>.<ext>, cover first, nothing but those two on the car', mine.length === 2
    && mine.every((i, k) => i.sort_order === k && i.is_primary === (k === 0) && new RegExp(`^partner/rental/${D}/${V1}/${k + 1}-[0-9a-f]{32}\\.jpg$`).test(i.storage_path)), mine)
  check('importer (apply): the new files exist, the old OWNED photo and old logo files are removed, the foreign path\'s file is left', mine.every(i => L.live.includes(i.storage_path))
    && !L.live.includes(`partner/rental/${D}/${V1}/1-oldoldoldoldoldoldoldoldoldold12.jpg`) && !L.live.includes(SENT.logo) && L.live.includes(SENT.foreign) && L.deleted.includes('o1') && L.deleted.includes('o2'), [L.live, L.deleted])
  check('importer (apply): the logo is partner/rental/<dealer>/logo-<hash>.<ext>, set on the firm; staging is empty; the firm stays inactive',
    new RegExp(`^partner/rental/${D}/logo-[0-9a-f]{16}\\.jpg$`).test(L.logoSet ?? '') && L.dealer.logo_path === L.logoSet && L.staged.length === 0 && L.dealer.is_active === false, [L.logoSet, L.staged])
  check('importer (apply): the output carries no firm name, slug, phone, dealer or car id, bucket or path', leak(text(ap)).length === 0, leak(text(ap)))
  const again = sandbox('scripts/import-rental-photos.mjs', fakeSrc, { ...base, staged: {} }, ['--partner', '7', '--apply'])
  check('importer: nothing staged is "nothing to do", exit 1, nothing written', again.r.status === 1 && /nothing staged/.test(text(again)) && !again.log.upserts.length, text(again))
}
check('sweep: every storage path the rental importer writes starts with partner/ (which the sweep skips: not a UUID)', live.startsWith('partner/') && liveLogoPath(D, 'ab12cd34ef56ab12', 'png').startsWith('partner/'))
check('workflow: the dealer-intake staging prefix rental-<uuid> is not a sweep target either (the sweep reads vehicle-images only)', code('scripts/cleanup-vehicle-photos.mjs').includes('VEHICLE_BUCKET') && !code('scripts/cleanup-vehicle-photos.mjs').includes('dealer-intake'))

// ── Workflow shape ──
check('workflow: dispatch only, dry by default, production environment, actor guard, pinned actions, secrets from env', /workflow_dispatch:/.test(wf) && !/\n\s*(schedule|push|pull_request):/.test(wf) && /apply:[\s\S]*?default: false/.test(wf) && /environment: production/.test(wf)
  && /github\.actor == 'ada-dispatcher\[bot\]'/.test(wf) && [...wf.matchAll(/uses: (\S+)/g)].every(m => /@[0-9a-f]{40}$/.test(m[1])) && wf.includes('IN_PARTNER: ${{ inputs.partner }}') && !/\$\{\{\s*inputs\./.test(wf.replace(/IN_(PARTNER|APPLY): \$\{\{ inputs\.\w+ \}\}/g, '')))

// ── Demo seed data against the 20261255 / 20261165 CHECKs ──
const DAY = /^((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|[12][0-9]))$/
const firmOk = f => Object.keys(f.profile_i18n).every(l => LANGUAGES.includes(l)) && Object.values(f.profile_i18n).every(b => Object.entries(b).every(([k, v]) => FIELDS.includes(k) && typeof v === 'string' && v.trim() && v.length <= 2000))
check('demo: exactly two firms, is_demo + rental + inactive, no partner number, fictional phones', FIRMS.length === 2 && FIRMS.every(f => f.is_demo === true && f.is_rental_company === true && f.is_active === false && !('partner_no' in f) && /^\+9000000000\d\d$/.test(f.phone)))
check('demo: dealers CHECKs (slug, name, website https, currency, payment methods, ranges)', FIRMS.every(f => /^[a-z0-9][a-z0-9-]{1,59}$/.test(f.slug) && f.name.length <= 120 && (f.website === null || f.website.startsWith('https://')) && (f.currency === null || ['GBP', 'TRY', 'EUR', 'USD'].includes(f.currency))
  && (f.payment_methods === null || f.payment_methods.every(m => ['cash', 'card', 'bank_transfer', 'online'].includes(m))) && f.sort_rank >= 0 && f.sort_rank <= 10000 && (f.min_age === null || (f.min_age >= 16 && f.min_age <= 99))), FIRMS.map(f => f.slug))
check('demo: profile_i18n keys are exactly full English names, fields are the eleven known, no blanks', FIRMS.every(firmOk) && !FIRMS.some(f => ['tr', 'en'].some(k => k in f.profile_i18n)))
check('demo: firm 1 has all nine languages x all eleven fields; firm 2 is sparse (two languages, one field)', Object.keys(FIRMS[0].profile_i18n).join() === LANGUAGES.join() && Object.values(FIRMS[0].profile_i18n).every(b => Object.keys(b).length === 11)
  && Object.keys(FIRMS[1].profile_i18n).length === 2 && Object.values(FIRMS[1].profile_i18n).every(b => Object.keys(b).join() === 'description'))
check('demo: every translation differs from the English one (no copy-paste left in place)', LANGUAGES.slice(1).every(l => FIELDS.every(f => FIRMS[0].profile_i18n[l][f] !== FIRMS[0].profile_i18n.English[f])))
check('demo: desk_languages are full English names (an ISO code would fail the CHECK)', FIRMS.every(f => f.desk_languages.every(l => /^[A-Z][A-Za-z]+( [A-Z][A-Za-z]+)*$/.test(l) && l.length >= 3)) && FIRMS[0].desk_languages.join() === 'Turkish,English,Russian')
check('demo: firm 1 fills every firm-page field, firm 2 leaves them empty', ['airport_delivery', 'airport_fee', 'min_days', 'min_age', 'min_licence_years', 'deposit_amount', 'excess_amount', 'currency', 'payment_methods', 'website', 'whatsapp', 'area'].every(k => FIRMS[0][k] != null)
  && ['airport_delivery', 'airport_fee', 'min_days', 'min_age', 'min_licence_years', 'deposit_amount', 'excess_amount', 'currency', 'payment_methods', 'website', 'whatsapp', 'area'].every(k => FIRMS[1][k] === null))
check('demo: rental cars only, none left as a sale; every car belongs to a seeded firm; refs unique per firm', CARS.every(c => c.row.intent === 'rent' && c.row.price === null && FIRMS.some(f => f.id === c.row.dealer_id) && /^c[0-9]+$/.test(c.row.external_id))
  && new Set(CARS.map(c => `${c.row.dealer_id}/${c.row.external_id}`)).size === CARS.length)
check('demo: vehicles CHECKs (price_per_day range, currency, year, seats, km)', CARS.every(c => { const r = c.row; return (r.price_per_day === null || (r.price_per_day > 0 && r.price_per_day <= 1000000)) && (r.currency === null || ['GBP', 'TRY', 'EUR', 'USD'].includes(r.currency)) && r.year >= 1950 && r.seats >= 1 && (r.km === null || r.km >= 0) && r.make.length <= 40 && r.model.length <= 60 }))
const sr = CARS.filter(c => c.row.season_rates)
check('demo: one car with season_rates (valid MM-DD, <= 6 entries, keys exactly from/to/price_per_day), one rental with an EMPTY price, one more with a day price in TRY',
  sr.length === 1 && sr[0].row.season_rates.length <= 6 && sr[0].row.season_rates.every(e => Object.keys(e).sort().join() === 'from,price_per_day,to' && DAY.test(e.from) && DAY.test(e.to) && e.price_per_day > 0)
  && CARS.filter(c => c.row.price_per_day === null).length === 1 && CARS.some(c => c.row.currency === 'TRY' && c.row.price_per_day > 0))
check('demo: photo paths unchanged from the first seed (partner/ada-test-oto/<id>.jpg), all under partner/', photoPath('x') === 'partner/ada-test-oto/x.jpg' && PHOTO_DIR.startsWith('partner/'))
const SEED = code('scripts/seed-araclar-preview.mjs')
check('seed: refuses without the columns, refuses an active demo firm, never writes private.rental_firm_ops / partner numbers / is_active', SEED.includes('Apply 20261254_rental_only.sql + 20261255_rental_firms.sql first') && SEED.includes("eq('is_demo', true).eq('is_active', true)")
  && !/rental_firm_ops|partner_no|is_active\s*:\s*true|admin_rental/.test(SEED) && SEED.includes('sale car(s) are left on a seeded firm'))

console.log(bad ? `rental photos: ${bad} FAILED` : 'rental photos: OK')
process.exit(bad ? 1 : 0)
