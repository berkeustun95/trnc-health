// ─── Quarantine orphan photos: MOVE (never delete) unreferenced public-bucket objects into photo-quarantine ─────────
//
// place-photos `<uuid>/…` and event-images `events/<uuid>/…` are public buckets any signed-in person could write to
// before 20261264/20261266. An object no events / places row (any status) references, older than 24 h, is moved to the
// PRIVATE photo-quarantine bucket (no storage policy: service role only) as `<bucket>/<path>`, so it stops being
// public and can be moved back. Nothing is deleted.
//
//   node scripts/quarantine-orphan-photos.mjs             # dry (reads only)
//   node scripts/quarantine-orphan-photos.mjs --apply     # moves (CI only; workflow photo-quarantine)
//   node scripts/quarantine-orphan-photos.mjs --selftest  # offline proofs
//
// Actions logs are public: object names, uids and counts are NEVER printed. The whole result (plan, moved, failed)
// is sealed with scripts/lib/readonly-results.pub and opened on Berke's Mac with `node scripts/readonly-results.mjs <run-id>`.
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import { prodWriteGuard, serviceRoleKey } from './lib/prod-write-guard.mjs'
import { seal } from './lib/readonly-seal.mjs'
import { SCOPES, QUARANTINE, GRACE_HOURS, plan, inScope, isReferenced, UUID_RE } from './lib/photo-quarantine.mjs'
import { readAllRows } from './lib/read-all-rows.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const apply = process.argv.includes('--apply')
const selftest = process.argv.includes('--selftest')
prodWriteGuard({ wouldWrite: apply, workflow: 'photo-quarantine', dryHint: 'node scripts/quarantine-orphan-photos.mjs --selftest' })

const code = e => `code=${[e?.statusCode, e?.status, e?.code].map(String).find(c => /^[A-Za-z0-9_-]{1,20}$/.test(c) && c !== 'undefined') ?? 'unknown'}`
const sealed = result => {
  console.log(seal(JSON.stringify(result, null, 2), readFileSync(resolve(ROOT, 'scripts/lib/readonly-results.pub'), 'utf8')))
}

if (selftest) {
  let bad = 0
  const t = (n, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(`  ${ok ? 'ok ' : 'BAD'} ${n} got ${JSON.stringify(got)}${ok ? '' : ` want ${JSON.stringify(want)}`}`) }
  const U = '11111111-1111-4111-8111-111111111111', now = Date.parse('2026-12-08T12:00:00Z'), old = '2026-12-01T00:00:00Z', fresh = '2026-12-08T06:00:00Z'
  const o = (bucket, path, created_at = old) => ({ bucket, path, created_at })
  const refs = [`https://x/storage/v1/object/public/place-photos/${U}/1/ref.jpg?v=2`, `https://x/storage/v1/object/public/event-images/events/${U}/ref%20a.jpg`]
  const p = plan([
    o('place-photos', `${U}/1/ref.jpg`), o('place-photos', `${U}/1/orphan.jpg`), o('place-photos', `${U}/1/young.jpg`, fresh), o('place-photos', `${U}/1/nodate.jpg`, null),
    o('place-photos', 'places/seed.jpg'), o('place-photos', 'root.jpg'), o('event-images', 'events/gisekibris/a.jpg'), o('event-images', `events/${U}/ref a.jpg`),
    o('event-images', `events/${U}/orphan.png`), o('marketplace-photos', `${U}/x.jpg`),
  ], refs, now)
  t('orphans (old, unreferenced, in scope)', p.candidates.map(x => x.path), [`${U}/1/orphan.jpg`, `events/${U}/orphan.png`])
  t('referenced kept (query string, percent-encoded)', p.referenced.map(x => x.path), [`${U}/1/ref.jpg`, `events/${U}/ref a.jpg`])
  t('younger than 24 h kept', p.young.map(x => x.path), [`${U}/1/young.jpg`])
  t('undated kept', p.undated.map(x => x.path), [`${U}/1/nodate.jpg`])
  t('out of scope untouched (places/, root, gisekibris, other bucket)', p.outOfScope.map(x => x.path), ['places/seed.jpg', 'root.jpg', 'events/gisekibris/a.jpg', `${U}/x.jpg`])
  t('a uuid folder is required', [inScope('place-photos', 'abc/1.jpg'), inScope('place-photos', `${U}/1.jpg`), inScope('event-images', `${U}/1.jpg`)], [false, true, false])
  t('empty reference list references nothing', isReferenced('place-photos', 'a/b.jpg', []), false)
  console.log(bad ? `\n${bad} FAILED` : '\nselftest clean')
  process.exit(bad ? 1 : 0)
}

const url = process.env.EXPO_PUBLIC_SUPABASE_URL
if (!url) { console.error('EXPO_PUBLIC_SUPABASE_URL is not set'); process.exit(1) }
const sb = createClient(url, serviceRoleKey(), { auth: { persistSession: false, autoRefreshToken: false } })
const result = { mode: apply ? 'apply' : 'dry', grace_hours: GRACE_HOURS, at: new Date().toISOString(), errors: [] }

async function list(bucket, prefix) {
  const files = [], folders = []
  for (let offset = 0; ;) {
    const { data, error } = await sb.storage.from(bucket).list(prefix, { limit: 100, offset, sortBy: { column: 'name', order: 'asc' } })
    if (error) throw new Error(`list ${bucket}: ${code(error)}`)
    for (const it of data) (it.id === null ? folders : files).push(it)
    if (data.length < 100) break
    offset += data.length
  }
  return { files, folders }
}
async function walk(bucket, prefix, out) {
  const { files, folders } = await list(bucket, prefix)
  for (const f of files) if (f.name !== '.emptyFolderPlaceholder') out.push({ bucket, path: prefix ? `${prefix}/${f.name}` : f.name, created_at: f.created_at ?? null })
  for (const d of folders) await walk(bucket, prefix ? `${prefix}/${d.name}` : d.name, out)
}

try {
  const q = tbl => cols => readAllRows((a, b) => sb.from(tbl).select(cols, { count: 'exact' }).order('id').range(a, b))
  const events = (await q('events')('id, images, source_image_url')).rows
  const places = (await q('places')('id, photos, cover_image_url')).rows
  const refs = [...events.flatMap(e => [...(e.images ?? []), e.source_image_url]), ...places.flatMap(p => [...(p.photos ?? []), p.cover_image_url])].filter(Boolean)
  result.rows_read = { events: events.length, places: places.length, refs: refs.length }

  const objects = []
  for (const [bucket, scope] of Object.entries(SCOPES)) {
    const top = await list(bucket, scope.root)
    for (const d of top.folders.filter(f => scope.isUserFolder(f.name))) await walk(bucket, scope.root ? `${scope.root}/${d.name}` : d.name, objects)
  }
  const p = plan(objects, refs)
  // Fail safe: a read that found no references while user folders hold objects is a broken read, not "everything is an orphan".
  if (objects.length > 0 && refs.length === 0) throw new Error('no photo reference was read although the buckets hold objects: refusing')
  if (p.outOfScope.length > 0) throw new Error('an out-of-scope object entered the plan: refusing')
  result.scanned = objects.length
  result.referenced = p.referenced.length; result.young = p.young.length; result.undated = p.undated.length
  result.candidates = p.candidates

  if (apply) {
    const { error } = await sb.storage.getBucket(QUARANTINE)
    if (error) throw new Error(`bucket ${QUARANTINE} is missing (apply migration 20261264 first)`)
    result.moved = []; result.failed = []
    for (const c of p.candidates) {
      const { error: e } = await sb.storage.from(c.bucket).move(c.path, `${c.bucket}/${c.path}`, { destinationBucket: QUARANTINE })
      if (e) result.failed.push({ ...c, why: code(e) }); else result.moved.push(c)
    }
  }
} catch (e) {
  result.errors.push(String(e?.message ?? e).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>'))
}
sealed(result)
const failed = result.errors.length > 0 || (result.failed?.length ?? 0) > 0
console.log(failed ? `photo-quarantine ${result.mode} finished with problems, result sealed` : `photo-quarantine ${result.mode} done, result sealed`)
process.exit(failed ? 1 : 0)
