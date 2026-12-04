// The ONE small copy of a rental car photo (no Storage image transformations), node only, offline:
//   node scripts/test-rental-small-photo.mjs      (npm run rental:small:test)
// Proves: smallPhotoPath (constants/cars.js, the one source for the app and the scripts); the copy of a REAL GPS-tagged,
// rotated JPEG carries no metadata and is rotated in the pixels (red first: the input has the GPS, a pipeline that keeps
// metadata is caught by the same checks); the REAL importer stores a small copy for every photo, also for one already
// stored, and removes old small copies with old originals; the REAL backfill is add-only, skips existing copies, refuses
// anything outside partner/ and prints no uuid; each of those checks is shown red against a one-line mutation of the script.
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { smallPhotoPath } from '../constants/cars.js'
import { makeSmallCopy, smallTarget, SMALL_WIDTH, SMALL_QUALITY } from './lib/rental-small-photo.mjs'
import { livePhotoPath } from './lib/rental-photos.mjs'
import { stripImageMetadata, metadataFound } from '../supabase/functions/_shared/image-metadata.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let bad = 0
const check = (name, ok, got) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `  -> ${JSON.stringify(got)}`}`) }
const throws = f => { try { f(); return false } catch { return true } }

// ── smallPhotoPath ──
const SP = smallPhotoPath
check('smallPhotoPath: hashed rental path, demo path', SP('partner/rental/d/v/1-abc123.jpg') === 'partner/rental/d/v/1-abc123.sm.jpg' && SP('partner/ada-test-oto/3c1e2f6a-6b7d-4f0e-9a51-0e7c2b8d4a01.jpg') === 'partner/ada-test-oto/3c1e2f6a-6b7d-4f0e-9a51-0e7c2b8d4a01.sm.jpg')
check('smallPhotoPath: jpeg, png, webp, any case', SP('p/a.jpeg') === 'p/a.sm.jpg' && SP('p/a.png') === 'p/a.sm.jpg' && SP('p/a.webp') === 'p/a.sm.jpg' && SP('p/a.JPG') === 'p/a.sm.jpg' && SP('p/a.WebP') === 'p/a.sm.jpg')
check('smallPhotoPath: only the extension changes (a dot earlier in the name stays)', SP('p/a.b.png') === 'p/a.b.sm.jpg' && SP('p.jpg/x.webp') === 'p.jpg/x.sm.jpg')
check('smallPhotoPath: already a small copy, no extension, another extension, empty, null, undefined, non-string -> null',
  [SP('p/a.sm.jpg'), SP('p/a.SM.JPG'), SP('p/a'), SP('p/a.gif'), SP('p/a.jpg.txt'), SP(''), SP(null), SP(undefined), SP(7), SP({})].every(v => v === null))
check('smallTarget: a path outside partner/ throws, a small copy and a no-extension path throw, partner/ works',
  throws(() => smallTarget('abc/1.jpg')) && throws(() => smallTarget('private/partner/1.jpg')) && throws(() => smallTarget('partner/x.sm.jpg')) && throws(() => smallTarget('partner/x')) && smallTarget('partner/a/1.png') === 'partner/a/1.sm.jpg')

// ── The copy of a REAL GPS-tagged photo ──
const demoDir = resolve(ROOT, 'data/araclar-preview')
const car = readFileSync(join(demoDir, '3c1e2f6a-6b7d-4f0e-9a51-0e7c2b8d4a01.jpg'))
const GPS = { IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '35/1 20/1 1234/100', GPSLongitudeRef: 'E', GPSLongitude: '33/1 19/1 4321/100' } }
const EXIF = { IFD0: { Make: 'Apple', Model: 'iPhone 15', Software: 'ADA-test' }, ...GPS }
const XMP = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="35,20.2N" exif:GPSLongitude="33,19.7E"/></rdf:RDF></x:xmpmeta>'
const iptcApp13 = (() => {
  const ds = Buffer.concat([[2, 5, 'IPTC-CAPTION-TEST'], [2, 80, 'IPTC-BYLINE-TEST']].map(([r, d, t]) => Buffer.concat([Buffer.from([0x1c, r, d, 0, t.length]), Buffer.from(t, 'latin1')])))
  const res = Buffer.concat([Buffer.from('8BIM'), Buffer.from([0x04, 0x04, 0, 0]), Buffer.from([0, 0, 0, ds.length]), ds, ...(ds.length % 2 ? [Buffer.alloc(1)] : [])])
  const body = Buffer.concat([Buffer.from('Photoshop 3.0\0', 'latin1'), res])
  return Buffer.concat([Buffer.from([0xff, 0xed, (body.length + 2) >> 8, (body.length + 2) & 255]), body])
})()
const withIptc = jpg => Buffer.concat([jpg.subarray(0, 2), iptcApp13, jpg.subarray(2)])
const phone = withIptc(await sharp(car).withExif(EXIF).withXmp(XMP).withIccProfile('p3').withMetadata({ orientation: 6 }).jpeg({ quality: 85 }).toBuffer())
const inM = await sharp(phone).metadata()
const BAD_TEXT = /IPTC-CAPTION|IPTC-BYLINE|Apple|iPhone|ADA-test|xmpmeta|GPSLatitude|GPSLongitude|35,20|33,19/
const verdict = async (bytes, inW, inH) => {   // inW/inH: the input's size AS DISPLAYED (orientation applied)
  const m = await sharp(bytes).metadata(), mf = metadataFound(bytes), text = Buffer.from(bytes).toString('latin1')
  const w = Math.min(SMALL_WIDTH, inW), h = Math.round(inH * w / inW)
  return { clean: mf.found.length === 0 && mf.gps === false, noExifXmp: !m.exif && !m.xmp && !m.icc && !m.iptc, noText: !BAD_TEXT.test(text) && !text.includes('Exif'),
    noOrientation: !m.orientation || m.orientation === 1, dims: m.width === w && Math.abs(m.height - h) <= 1, jpeg: m.format === 'jpeg', got: [m.width, m.height, m.orientation] }
}
const allOk = v => v.clean && v.noExifXmp && v.noText && v.noOrientation && v.dims && v.jpeg
const shownW = inM.height, shownH = inM.width   // orientation 6 swaps the axes
check('GPS: the input carries an ICC profile and IPTC (red first)', !!inM.icc && !!inM.iptc && phone.toString('latin1').includes('IPTC-CAPTION-TEST'), [!!inM.icc, !!inM.iptc])
check('GPS: the input carries GPS, Make/Model, XMP and orientation 6 (red first)', metadataFound(phone).gps === true && metadataFound(phone).found.length > 0 && !!inM.exif && !!inM.xmp && inM.orientation === 6 && BAD_TEXT.test(phone.toString('latin1')), metadataFound(phone))
const small = await makeSmallCopy(phone)
const v1 = await verdict(small.bytes, shownW, shownH)
{ const sm0 = await sharp(small.bytes).metadata(); check('GPS: the small copy has no ICC profile and no IPTC (sharp metadata)', !sm0.icc && !sm0.iptc && !small.bytes.toString('latin1').includes('IPTC-'), [!!sm0.icc, !!sm0.iptc]) }
check('GPS: the small copy is clean, JPEG, no Exif/XMP/orientation, no metadata text, width <= 720, rotated in the pixels', allOk(v1) && small.width === v1.got[0] && small.height === v1.got[1], v1)
check('GPS: the rotation is real (output is taller-than-wide only if the displayed input was)', (small.width < small.height) === (shownW < shownH), [small.width, small.height, shownW, shownH])
const bytesFromBad = await sharp(phone).rotate().resize({ width: SMALL_WIDTH, withoutEnlargement: true }).withMetadata().jpeg({ quality: SMALL_QUALITY, mozjpeg: true }).toBuffer()
check('GPS: red control, a pipeline that keeps metadata (withMetadata) FAILS the same checks', !allOk(await verdict(bytesFromBad, shownW, shownH)) && metadataFound(bytesFromBad).gps === true, metadataFound(bytesFromBad))
const noRotate = await sharp(phone).resize({ width: SMALL_WIDTH, withoutEnlargement: true }).jpeg({ quality: SMALL_QUALITY, mozjpeg: true }).toBuffer()
check('GPS: red control, a pipeline without rotate() FAILS the rotation check (sideways photo)', !(await verdict(noRotate, shownW, shownH)).dims, (await sharp(noRotate).metadata()).width)
// the production order: stripped original first (it keeps the orientation tag), then the copy
const stripped = Buffer.from(stripImageMetadata(phone).bytes)
const sm = await sharp(stripped).metadata()
const prod = await makeSmallCopy(stripped)
check('GPS: production order (strip, then copy): the stripped original still carries orientation 6 and no GPS; the copy is clean and rotated', sm.orientation === 6 && metadataFound(stripped).gps === false && allOk(await verdict(prod.bytes, shownW, shownH)), await verdict(prod.bytes, shownW, shownH))
check('GPS: stripped and unstripped inputs give the same copy', Buffer.compare(prod.bytes, small.bytes) === 0)
const tiny = await sharp(car).resize({ width: 300 }).withExif(EXIF).withXmp(XMP).withMetadata({ orientation: 6 }).jpeg().toBuffer()
const tm = await sharp(tiny).metadata()
const tinyOut = await makeSmallCopy(tiny)
check('GPS: a small input is never enlarged (displayed width kept), still clean and rotated', metadataFound(tiny).gps && tinyOut.width === tm.height && tinyOut.width < SMALL_WIDTH && allOk(await verdict(tinyOut.bytes, tm.height, tm.width)), [tinyOut.width, tinyOut.height, tm.width, tm.height])
for (const [label, buf] of [['PNG', await sharp(car).withExif(EXIF).png().toBuffer()], ['WebP', await sharp(car).withExif(EXIF).withXmp(XMP).webp().toBuffer()]]) {
  const o = await makeSmallCopy(Buffer.from(stripImageMetadata(buf).bytes))
  check(`${label} original: the copy is a clean JPEG`, metadataFound(o.bytes).found.length === 0 && (await sharp(o.bytes).metadata()).format === 'jpeg' && !BAD_TEXT.test(Buffer.from(o.bytes).toString('latin1')))
}
check('the copy refuses a file that is not an image', await makeSmallCopy(Buffer.from('not an image')).then(() => false, () => true))

// ── Sandbox: a REAL script with its imports pointed at a fake supabase-js ──
function sandbox(file, fakeSource, state, args, mutations = []) {
  const tmp = mkdtempSync(join(tmpdir(), 'rental-small-'))
  try {
    let src = readFileSync(resolve(ROOT, file), 'utf8')
    for (const [from, to] of mutations) { if (!src.includes(from)) throw new Error(`mutation anchor not found: ${from}`); src = src.replace(from, to) }
    src = src.replace(/(from|import\()\s*'(\.{1,2}\/[^']+)'/g, (_, kw, rel) => `${kw} '${pathToFileURL(resolve(dirname(resolve(ROOT, file)), rel)).href}'`)
    if (!src.includes("'@supabase/supabase-js'")) throw new Error(`${file} no longer imports supabase-js`)
    src = src.replace("'@supabase/supabase-js'", `'${pathToFileURL(join(tmp, 'fake-supabase.mjs')).href}'`)
    writeFileSync(join(tmp, 'script.mjs'), src)
    writeFileSync(join(tmp, 'fake-supabase.mjs'), fakeSource)
    writeFileSync(join(tmp, 'state.json'), JSON.stringify(state))
    const r = spawnSync(process.execPath, [join(tmp, 'script.mjs'), ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, NODE_NO_WARNINGS: '1', GITHUB_ACTIONS: 'true', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_fake', EXPO_PUBLIC_SUPABASE_URL: 'https://fake.invalid', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'anon-key', FAKE_STATE: join(tmp, 'state.json'), FAKE_LOG: join(tmp, 'log.json') } })
    const logPath = join(tmp, 'log.json')
    return { r, log: existsSync(logPath) ? JSON.parse(readFileSync(logPath, 'utf8')) : null }
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}
const U = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/
const b64 = b => Buffer.from(b).toString('base64')
const unb = s => Buffer.from(s, 'base64')
const hash32 = b => createHash('sha256').update(b).digest('hex').slice(0, 32)
const D = '6a1f3c5e-7b9d-4e2f-8a10-c3e5a7b9d100', V1 = U(11)
const photo = readFileSync(join(demoDir, '3c1e2f6a-6b7d-4f0e-9a51-0e7c2b8d4a01.jpg'))
const photo2 = readFileSync(join(demoDir, '8d0f2b4d-6a1c-4e3f-9b63-5a6b7c8d9e11.jpg'))

// ── The importer: REAL script, fake supabase ──
const fakeImporter = `
import { readFileSync, writeFileSync } from 'node:fs'
const S = JSON.parse(readFileSync(process.env.FAKE_STATE, 'utf8'))
const store = { 'dealer-intake': new Map(), 'vehicle-images': new Map() }
for (const [p, v] of Object.entries(S.staged)) store['dealer-intake'].set(p, { bytes: Buffer.from(v, 'base64'), id: 'id-' + p, updated_at: '2026-12-01T00:00:00Z' })
for (const [p, v] of Object.entries(S.live)) store['vehicle-images'].set(p, { bytes: Buffer.from(v, 'base64'), id: 'live-' + p })
let images = S.images.map(i => ({ ...i }))
const log = { removed: [], uploads: [], upserts: [], deleted: [] }
process.on('exit', () => writeFileSync(process.env.FAKE_LOG, JSON.stringify({ ...log, live: Object.fromEntries([...store['vehicle-images']].map(([p, f]) => [p, f.bytes.toString('base64')])), staged: [...store['dealer-intake'].keys()], images })))
const carsNow = () => S.cars.map(c => ({ ...c, vehicle_images: images.filter(i => i.vehicle_id === c.id).map(i => ({ id: i.id, storage_path: i.storage_path })) }))
export const createClient = (url, key) => {
  const isAnon = key === 'anon-key'
  const from = t => {
    let op = 'select', rows = null, inIds = []
    const c = { select: () => c, eq: () => c, not: () => c, order: () => c, limit: () => c, in: (col, ids) => { inIds = ids; return c },
      delete: () => { op = 'delete'; return c }, update: () => { op = 'update'; return c }, upsert: r => { op = 'upsert'; rows = r; return c },
      single: () => run().then(x => ({ data: Array.isArray(x.data) ? x.data[0] : x.data, error: x.error })), then: (res, rej) => run().then(res, rej) }
    const run = async () => {
      if (isAnon) return { data: [], error: null }
      if (t === 'dealers') return { data: [{ ...S.dealer }], error: null }
      if (t === 'vehicles') return { data: carsNow(), error: null }
      if (t === 'vehicle_images') {
        if (op === 'delete') { log.deleted.push(...inIds); images = images.filter(i => !inIds.includes(i.id)); return { data: null, error: null } }
        if (op === 'upsert') { for (const r of rows) { log.upserts.push(r); images = images.filter(i => !(i.vehicle_id === r.vehicle_id && i.storage_path === r.storage_path)); images.push({ id: 'new-' + images.length, ...r }) } return { data: null, error: null } }
        return { data: [], error: null }
      }
      throw new Error('unexpected table ' + t)
    }
    return c
  }
  const bucketApi = name => ({
    list: async prefix => { const base = prefix + '/', seen = new Map()
      for (const [p, f] of store[name]) { if (!p.startsWith(base)) continue; const rest = p.slice(base.length), first = rest.split('/')[0]
        seen.set(first, rest.includes('/') ? { name: first } : { name: first, id: f.id, updated_at: '2026-12-01T00:00:00Z' }) }
      return { data: [...seen.values()], error: null } },
    download: async p => { const f = store[name].get(p); return f ? { data: new Blob([f.bytes]), error: null } : { data: null, error: { code: '404' } } },
    upload: async (p, bytes, o) => { log.uploads.push({ bucket: name, path: p, upsert: o?.upsert, type: o?.contentType, cache: o?.cacheControl, at: log.deleted.length + '/' + log.upserts.length }); store[name].set(p, { bytes: Buffer.from(bytes), id: 'live-' + p }); return { error: null } },
    remove: async paths => { for (const p of paths) store[name].delete(p); log.removed.push(...paths.map(p => name + ':' + p)); return { error: null } },
  })
  return { rpc: async (fn, a) => ({ data: fn === 'rental_partner_dealer' && a.p_partner_no === 7 ? S.dealer.id : null, error: null }), from, storage: { from: bucketApi } }
}
`
const stripped1 = Buffer.from(stripImageMetadata(photo).bytes), stripped2 = Buffer.from(stripImageMetadata(photo2).bytes)
const new1 = livePhotoPath(D, V1, 1, hash32(stripped1), 'jpg'), new2 = livePhotoPath(D, V1, 2, hash32(stripped2), 'jpg')
const OLD = `partner/rental/${D}/${V1}/1-oldoldoldoldoldoldoldoldoldold12.jpg`
const FOREIGN = 'partner/dealer/sentinel-other/x.jpg'
const dealer = { id: D, is_active: false, is_rental_company: true, is_demo: false, logo_path: null }
const impBase = {
  dealer, cars: [{ id: V1, external_id: 'c1' }],
  staged: { [`rental-${D}/c1/1.jpg`]: b64(photo), [`rental-${D}/c1/2.jpg`]: b64(photo2) },
  // photo 1 is ALREADY stored and linked (a legacy set: original, no small copy); an old original WITH its small copy and a foreign path are linked too
  live: { [new1]: b64(Buffer.from('original-1')), [OLD]: b64(Buffer.from('old')), [smallPhotoPath(OLD)]: b64(Buffer.from('old-small')), [smallPhotoPath(FOREIGN)]: b64(Buffer.from('foreign-small')), [FOREIGN]: b64(Buffer.from('foreign')) },
  images: [new1, OLD, FOREIGN].map((storage_path, i) => ({ id: 'r' + i, vehicle_id: V1, storage_path, sort_order: i, is_primary: i === 0 })),
}
const expectSmall = async b => (await makeSmallCopy(b)).bytes
const exp1 = await expectSmall(stripped1), exp2 = await expectSmall(stripped2)
const importerVerdict = x => {
  const L = x.log
  if (!L || x.r.status !== 0) return { ok: false, why: ['exit', x.r.status, x.r.stderr.slice(0, 300)] }
  const up = p => L.uploads.filter(u => u.path === p)
  const s1 = smallPhotoPath(new1), s2 = smallPhotoPath(new2)
  const eqB = (p, exp) => p in L.live && unb(L.live[p]).equals(exp)
  const smallUps = L.uploads.filter(u => u.path.endsWith('.sm.jpg'))
  const checks = {
    bothSmallStored: smallUps.length === 2 && up(s1).length === 1 && up(s2).length === 1 && eqB(s1, exp1) && eqB(s2, exp2),
    smallOptions: smallUps.every(u => u.type === 'image/jpeg' && u.cache === '31536000' && u.upsert === true),
    legacyGotItsCopy: new1 in L.live && eqB(s1, exp1) && !L.uploads.some(u => u.path === new1),
    smallBeforeRows: smallUps.every(u => u.at === '0/0'),
    oldSmallRemoved: !(smallPhotoPath(OLD) in L.live) && !(OLD in L.live),
    foreignLeft: FOREIGN in L.live && smallPhotoPath(FOREIGN) in L.live,
    onlyPartner: L.uploads.every(u => u.path.startsWith('partner/')),
    noSmallRow: L.images.every(i => !i.storage_path.endsWith('.sm.jpg')) && L.upserts.every(r => !r.storage_path.endsWith('.sm.jpg')),
  }
  return { ok: Object.values(checks).every(Boolean), checks }
}
{
  const dry = sandbox('scripts/import-rental-photos.mjs', fakeImporter, impBase, ['--partner', '7'])
  const out = x => `${x.r.stdout}\n${x.r.stderr}`
  check('importer (dry): prints the small-copy totals, writes nothing', dry.r.status === 0 && /partner #7: small copies: 2 to store, \d+ KB originals -> \d+ KB small \(\d+% less\)/.test(out(dry)) && dry.log.uploads.length === 0 && dry.log.removed.length === 0, out(dry).slice(0, 400))
  const ap = sandbox('scripts/import-rental-photos.mjs', fakeImporter, impBase, ['--partner', '7', '--apply'])
  const verdict = importerVerdict(ap)
  check('importer (apply): both photos get a small copy (the already-stored one too), byte-identical to makeSmallCopy of the stripped original, image/jpeg, long cache, stored before any row is linked', verdict.ok, verdict.checks ?? verdict.why)
  check('importer (apply): the old original is removed together with its small copy; a foreign path and its file are left', verdict.checks?.oldSmallRemoved && verdict.checks?.foreignLeft, verdict.checks)
  check('importer (apply): every write is under partner/, no row for a small copy, log has no path, uuid or slug', verdict.checks?.onlyPartner && verdict.checks?.noSmallRow && !UUID_RE.test(out(ap)) && !/partner\/|sentinel|\.sm\.jpg/.test(out(ap)), out(ap).slice(0, 500))
  const mutants = [
    ['no small copy for a photo that is already stored', [["    const { error: sErr } = await bucket.upload(f.smallFile", "    if (have.some(h => h.storage_path === paths[i])) continue\n    const { error: sErr } = await bucket.upload(f.smallFile"]]],
    ['old small copies are not removed', [['[...owned, ...owned.map(smallPhotoPath).filter(Boolean)]', 'owned']]],
    ['the small copy is stored AFTER the rows', [['    const { error: sErr } = await bucket.upload(f.smallFile', '    if (false) await bucket.upload(f.smallFile'], ['  const { error } = await db.from(\'vehicle_images\')\n    .upsert(paths', '  for (const f of s.files) await bucket.upload(f.smallFile, f.small.bytes, { contentType: \'image/jpeg\', upsert: true, cacheControl: \'31536000\' })\n  const { error } = await db.from(\'vehicle_images\')\n    .upsert(paths']]],
  ]
  for (const [what, m] of mutants) {
    let red
    try { red = !importerVerdict(sandbox('scripts/import-rental-photos.mjs', fakeImporter, impBase, ['--partner', '7', '--apply'], m)).ok } catch (e) { red = `ANCHOR: ${e.message}` }
    check(`importer red control: when ${what}, the check goes red`, red === true, red)
  }
}

// ── The backfill: REAL script, fake supabase ──
const fakeBackfill = `
import { readFileSync, writeFileSync } from 'node:fs'
const S = JSON.parse(readFileSync(process.env.FAKE_STATE, 'utf8'))
const files = new Map(Object.entries(S.files).map(([p, v]) => [p, Buffer.from(v, 'base64')]))
const log = { uploads: [], removes: [], writes: [], lists: [] }
process.on('exit', () => writeFileSync(process.env.FAKE_LOG, JSON.stringify({ ...log, files: Object.fromEntries([...files].map(([p, b]) => [p, b.toString('base64')])) })))
const done = data => ({ then: r => r({ data, error: null }) })
export const createClient = () => {
  const from = t => { const c = { select: () => c, eq: () => c, in: () => c, order: () => c,
    range: (a, b) => done(t === 'vehicles' ? S.vehicles.slice(a, S.cap ? Math.min(b + 1, a + S.cap) : b + 1) : []),
    insert: () => { log.writes.push(t); return done(null) }, upsert: () => { log.writes.push(t); return done(null) }, update: () => { log.writes.push(t); return done(null) }, delete: () => { log.writes.push(t); return done(null) },
    then: r => r({ data: t === 'dealers' ? S.dealers : [], error: null }) }; return c }
  return { from, storage: { from: () => ({
    list: async (folder, o) => { log.lists.push(folder); const base = folder + '/'
      const all = [...files.keys()].filter(p => p.startsWith(base) && !p.slice(base.length).includes('/')).map(p => ({ name: p.slice(base.length), id: 'id-' + p }))
      return { data: all.slice(o.offset, o.offset + o.limit), error: null } },
    download: async p => { const b = files.get(p); return b ? { data: new Blob([b]), error: null } : { data: null, error: { code: '404' } } },
    upload: async (p, bytes, o) => { log.uploads.push({ path: p, upsert: o?.upsert, type: o?.contentType })
      if (S.race === p) return { error: { statusCode: '409', message: 'The resource already exists' } }
      if (files.has(p) && !o?.upsert) return { error: { statusCode: '409', message: 'The resource already exists' } }
      files.set(p, Buffer.from(bytes)); return { error: null } },
    remove: async paths => { log.removes.push(...paths); return { error: null } } }) } }
}
`
const demoIds = readdirSync(demoDir).filter(f => f.endsWith('.jpg')).map(f => f.slice(0, -4)).sort()
const demoPath = id => `partner/ada-test-oto/${id}.jpg`
const RENT = `partner/rental/${D}/${V1}/1-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg`
const RENT_WEBP = `partner/rental/${D}/${V1}/2-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.webp`
const PRIVATE = `${U(5)}/a.jpg`
const bfFiles = {}
for (const id of demoIds) bfFiles[demoPath(id)] = b64(readFileSync(join(demoDir, `${id}.jpg`)))
bfFiles[RENT] = b64(photo); bfFiles[RENT_WEBP] = b64(await sharp(photo2).webp().toBuffer()); bfFiles[PRIVATE] = b64(photo)
const EXISTING = smallPhotoPath(demoPath(demoIds[0])), RACE = smallPhotoPath(demoPath(demoIds[1]))
bfFiles[EXISTING] = b64(Buffer.from('EXISTING-SMALL-COPY'))
const bfState = {
  dealers: [{ id: D }, { id: U(2) }],
  vehicles: [
    { id: U(21), vehicle_images: demoIds.slice(0, 4).map(id => ({ storage_path: demoPath(id) })) },
    { id: U(22), vehicle_images: demoIds.slice(4).map(id => ({ storage_path: demoPath(id) })) },
    { id: V1, vehicle_images: [{ storage_path: RENT }, { storage_path: RENT_WEBP }, { storage_path: smallPhotoPath(RENT) }, { storage_path: PRIVATE }] },
  ],
  files: bfFiles,
}
const backfillVerdict = (x, { apply }) => {
  const L = x.log, out = `${x.r.stdout}\n${x.r.stderr}`
  if (!L) return { ok: false, why: ['no log', x.r.status, x.r.stderr.slice(0, 300)] }
  const want = [...demoIds.map(demoPath), RENT, RENT_WEBP].map(smallPhotoPath)
  const missing = want.filter(p => p !== EXISTING)
  const added = Object.keys(L.files).filter(p => p.endsWith('.sm.jpg') && !(p in bfState.files))
  const checks = {
    exit: x.r.status === 0,
    noWritesToTables: L.writes.length === 0,
    neverDeletes: L.removes.length === 0,
    existingKept: L.files[EXISTING] === bfState.files[EXISTING] && (!apply || L.uploads.every(u => u.path !== EXISTING)),
    summary: x.r.stdout.includes('3 car(s) of rental firms, 10 partner original(s): 1 already with a small copy, 9 to add'),
    sizes: /size: \d+ KB originals -> \d+ KB small \(\d+% less\)/.test(x.r.stdout),
    folders: x.r.stdout.includes('vehicle-images/partner/ada-test-oto/*.sm.jpg: 7 to add') && x.r.stdout.includes('vehicle-images/partner/rental/<firm>/<car>/*.sm.jpg: 2 to add'),
    noIds: !UUID_RE.test(out) && !out.includes(D) && !/aaaaaaaa|bbbbbbbb/.test(out),
    onlyPartner: L.uploads.every(u => u.path.startsWith('partner/')) && !added.some(p => !p.startsWith('partner/')),
    privateIgnored: !(smallPhotoPath(PRIVATE) in L.files) && !L.uploads.some(u => u.path.startsWith(U(5))),
    dryWritesNothing: apply ? true : L.uploads.length === 0 && added.length === 0,
    applyAddsMissing: !apply ? true : missing.filter(p => p !== RACE).every(p => p in L.files) && L.uploads.every(u => u.upsert === false && u.type === 'image/jpeg'),
    appliedClean: !apply ? true : added.every(p => metadataFound(unb(L.files[p])).found.length === 0),
  }
  return { ok: Object.values(checks).every(Boolean), checks, out: out.slice(0, 800) }
}
{
  const dry = sandbox('scripts/backfill-rental-small-photos.mjs', fakeBackfill, bfState, [])
  const dv = backfillVerdict(dry, { apply: false })
  check('backfill (dry): counts (1 already there, the rest to add), masked folders, sizes, nothing written, no uuid, private path ignored, non-partner never targeted', dv.ok, dv.checks ?? dv.why)
  check('backfill (dry): the paths seen are all partner/, a .sm.jpg row and a private listing are not originals', dry.log && dry.log.uploads.length === 0 && /10 partner original\(s\): 1 already with a small copy, 9 to add/.test(dry.r.stdout), dry.r.stdout)
  const racy = { ...bfState, race: RACE }
  const ap = sandbox('scripts/backfill-rental-small-photos.mjs', fakeBackfill, racy, ['--apply'])
  const av = backfillVerdict({ ...ap }, { apply: true })
  const L = ap.log
  check('backfill (apply): exit 0; adds every missing copy with upsert false; a copy that appeared meanwhile is skipped, not an error; existing copy untouched; no delete; no table write',
    ap.r.status === 0 && /applied: 8 added, 1 already there \(skipped, never overwritten\)/.test(ap.r.stdout) && L.removes.length === 0 && L.writes.length === 0 && L.uploads.every(u => u.upsert === false && u.path.startsWith('partner/') && u.type === 'image/jpeg')
    && L.files[EXISTING] === bfState.files[EXISTING] && !(RACE in L.files) && av.checks.noIds && av.checks.onlyPartner && av.checks.privateIgnored && av.checks.appliedClean, [ap.r.status, ap.r.stdout.slice(0, 500), ap.r.stderr.slice(0, 300)])
  const again = sandbox('scripts/backfill-rental-small-photos.mjs', fakeBackfill, { ...bfState, files: L.files }, ['--apply'])
  check('backfill (apply): a second run only adds the one copy the first run skipped (idempotent)', again.r.status === 0 && again.log.uploads.length === 1 && again.log.uploads[0].path === RACE && /1 car|10 partner original\(s\): 9 already with a small copy, 1 to add/.test(again.r.stdout), again.r.stdout)
  const mut = (what, m, args, pred) => {
    let r
    try { const x = sandbox('scripts/backfill-rental-small-photos.mjs', fakeBackfill, bfState, args, m); r = pred(x) } catch (e) { r = `ANCHOR: ${e.message}` }
    check(`backfill red control: when ${what}, the check goes red`, r === true, r)
  }
  const capped = sandbox('scripts/backfill-rental-small-photos.mjs', fakeBackfill, { ...bfState, cap: 2 }, [])
  check('backfill paging: a server that caps rows per page below PAGE (2 of 3 cars) still has every car seen', capped.r.status === 0 && /3 car\(s\) of rental firms, 10 partner original\(s\)/.test(capped.r.stdout), capped.r.stdout.slice(0, 300))
  try {
    const old = sandbox('scripts/backfill-rental-small-photos.mjs', fakeBackfill, { ...bfState, cap: 2 }, [], [['for (let from = 0; ;) {', 'for (let from = 0; ; from += 1000) {'], ['    from += data.length\n', '']])
    check('backfill paging red control: with the old from += PAGE a capped server skips a car', !/3 car\(s\) of rental firms/.test(old.r.stdout) && /2 car\(s\) of rental firms/.test(old.r.stdout), old.r.stdout.slice(0, 300))
  } catch (e) { check('backfill paging red control anchor', false, e.message) }
  mut('it overwrites (upsert true)', [['upsert: false', 'upsert: true']], ['--apply'], x => x.log.uploads.some(u => u.upsert === true))
  mut('it takes paths outside partner/', [["i.storage_path.startsWith('partner/') && ", '']], [], x => x.r.status !== 0 || /outside/.test(x.r.stdout) || x.r.stderr.length > 0)
  mut('it prints the real folder (unmasked)', [["return [BUCKET, 'partner', ...rest].join('/')", "return path.slice(0, path.lastIndexOf('/'))"]], [], x => UUID_RE.test(x.r.stdout))
  mut('it deletes after the upload', [['  added++', '  await bucket.remove([t.original]); added++']], ['--apply'], x => x.log.removes.length > 0)
}

// ── Code-level shape ──
const code = f => readFileSync(resolve(ROOT, f), 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
const BF = code('scripts/backfill-rental-small-photos.mjs')
check('backfill: guard first, add-only (no remove / delete / upsert / insert / update call at all), upsert false, partner/ only', BF.indexOf('prodWriteGuard(') < BF.indexOf('serviceRoleKey()') && !/\.(remove|delete|upsert|insert|update)\(/.test(BF) && BF.includes('upsert: false') && BF.includes("startsWith('partner/')") && BF.includes('smallTarget('))
const wf = readFileSync(resolve(ROOT, '.github/workflows/araclar-rental-small-photos.yml'), 'utf8')
check('workflow: dispatch only, dry by default, production environment, actor rule, pinned actions, self-test before the backfill, apply only from the input', /workflow_dispatch:/.test(wf) && !/\n\s*(schedule|push|pull_request):/.test(wf) && /apply:[\s\S]*?default: false/.test(wf) && /environment: production/.test(wf)
  && /github\.actor == 'ada-dispatcher\[bot\]'/.test(wf) && [...wf.matchAll(/uses: (\S+)/g)].every(m => /@[0-9a-f]{40}$/.test(m[1])) && wf.indexOf('test-rental-small-photo.mjs') < wf.indexOf('backfill-rental-small-photos.mjs') && !/\$\{\{\s*inputs\./.test(wf.replace('IN_APPLY: ${{ inputs.apply }}', '')))
const wfImp = readFileSync(resolve(ROOT, '.github/workflows/araclar-rental-photos.yml'), 'utf8')
const grp = t => (t.match(/^concurrency:.*group:\s*([\w-]+)/m) || [])[1]
check('workflows: the small-copy backfill and the rental photo importer share ONE concurrency group, never cancelling', !!grp(wf) && grp(wf) === grp(wfImp) && grp(wf) === 'prod-araclar-rental-photos' && /cancel-in-progress: false/.test(wf) && /cancel-in-progress: false/.test(wfImp), [grp(wf), grp(wfImp)])
check('workflows red control: a different group name is detected', grp(wf.replace('prod-araclar-rental-photos', 'prod-araclar-rental-small-photos')) !== grp(wfImp))
check('strip-vehicle-photo-metadata --apply removes the small copy of a replaced partner original', code('scripts/strip-vehicle-photo-metadata.mjs').includes("d.path.startsWith('partner/') ? smallPhotoPath(d.path)") && code('scripts/strip-vehicle-photo-metadata.mjs').includes('bucket.remove(small ? [d.path, small] : [d.path])'))
check('seed: uploads and verifies each demo photo\'s small copy', code('scripts/seed-araclar-preview.mjs').includes('makeSmallCopy(bytes.get(id))') && code('scripts/seed-araclar-preview.mjs').includes('verify small copy of'))
check('upload-dealer-photos.mjs is unchanged by this work (the copy is made in CI)', !/makeSmallCopy|smallPhotoPath|\.sm\.jpg/.test(code('scripts/upload-dealer-photos.mjs')))

// ── Sizes of the 8 demo photos ──
let tO = 0, tS = 0
console.log('\ndemo photos, original -> small (bytes):')
for (const id of demoIds) {
  const o = readFileSync(join(demoDir, `${id}.jpg`)), s = await makeSmallCopy(o)
  tO += o.length; tS += s.bytes.length
  console.log(`  ${id.slice(0, 8)}  ${String(o.length).padStart(8)} -> ${String(s.bytes.length).padStart(8)}  (${s.width}x${s.height})`)
}
console.log(`  total     ${String(tO).padStart(8)} -> ${String(tS).padStart(8)}  (${(100 - 100 * tS / tO).toFixed(1)}% less)`)
check('demo photos: the copies are smaller in total', tS < tO && demoIds.length === 8, [demoIds.length, tO, tS])

console.log(bad ? `rental small photo: ${bad} FAILED` : 'rental small photo: OK')
process.exit(bad ? 1 : 0)
