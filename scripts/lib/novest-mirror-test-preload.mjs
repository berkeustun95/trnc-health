// Test double for scripts/check-novest-mirror.mjs, loaded with `node --import`: a fake Novest, a fake Supabase (REST
// and storage) and a fake clock. Any other host throws. State comes from and returns to the JSON file MIRROR_WORLD.

import { readFileSync, writeFileSync } from 'node:fs'

const file = process.env.MIRROR_WORLD
const world = JSON.parse(readFileSync(file, 'utf8'))
world.log = []
world.writes = []
process.on('exit', () => writeFileSync(file, JSON.stringify(world)))

let clock = Date.UTC(2026, 11, 24, 8, 0, 0)
const started = clock
let timers = [], seq = 0, pumping = false
const pump = () => {
  pumping = false
  if (!timers.length) return
  timers.sort((a, b) => a.at - b.at || a.id - b.id)
  const next = timers.shift()
  clock = Math.max(clock, next.at)
  next.fn(...next.args)
  arm()
}
const arm = () => { if (!pumping && timers.length) { pumping = true; setImmediate(pump) } }
Date.now = () => clock
globalThis.setTimeout = (fn, ms = 0, ...args) => { const id = ++seq; timers.push({ id, at: clock + ms, fn, args }); arm(); return id }
globalThis.clearTimeout = id => { timers = timers.filter(t => t.id !== id) }

const NOVEST = 'coldwellbankernovest.com'
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

// The first rule whose regex matches "METHOD path?search" and still has uses left.
function faultFor(line) {
  const f = (world.faults ?? []).find(r => new RegExp(r.match).test(line) && r.times !== 0)
  if (f && f.times > 0) f.times--
  return f
}

function novest(url) {
  if (url.pathname === '/wp-json/wp/v2/properties') {
    const include = url.searchParams.get('include')?.split(',')
    const list = world.feed.filter(l => !include || include.includes(String(l.id)))
      .map(l => ({ id: l.id, featured_media: l.ids[0], property_meta: { fave_property_images: l.ids.slice(1) } }))
    return json(list, 200, { 'x-wp-total': String(list.length), 'x-wp-totalpages': '1' })
  }
  if (url.pathname === '/wp-json/wp/v2/media') {
    const list = url.searchParams.get('include').split(',').map(Number).filter(id => !(world.notServed ?? []).includes(id))
      .map(id => ({ id, source_url: `https://${NOVEST}/wp-content/uploads/${id}.jpg` }))
    return json(list, 200, { 'x-wp-totalpages': '1' })
  }
  return new Response(Buffer.from(`jpeg ${url.pathname}`), { status: 200, headers: { 'content-type': 'image/jpeg' } })
}

const eq = (url, k) => url.searchParams.get(k)?.replace(/^eq\./, '')

function rest(url, method, body) {
  const table = url.pathname.split('/').pop()
  if (method === 'GET') {
    let rows = world[table === 'properties' ? 'properties' : 'images']
    const inList = url.searchParams.get('property_id')?.match(/^in\.\((.*)\)$/)?.[1].split(',').map(s => s.replace(/"/g, ''))
    if (inList) rows = rows.filter(r => inList.includes(r.property_id))
    const from = Number(url.searchParams.get('offset') ?? 0)
    // Only the selected columns come back, so a column the script forgot to ask for is missing here too.
    const cols = url.searchParams.get('select').split(',')
    const page = rows.slice(from, from + Number(url.searchParams.get('limit') ?? 1000)).map(r => Object.fromEntries(cols.map(c => [c, r[c]])))
    return json(page, 200, { 'content-range': `${page.length ? `${from}-${from + page.length - 1}` : '*'}/${rows.length}` })
  }
  const primaryTaken = (prop, id) => world.images.some(r => r.property_id === prop && r.is_primary && r.id !== id)
  const conflict = () => json({ message: 'duplicate key value violates unique constraint "property_images_primary_unique"' }, 409)
  if (method === 'POST') {
    const row = JSON.parse(body)
    if (row.is_primary && primaryTaken(row.property_id)) return conflict()
    world.images.push({ id: `i${String(world.images.length + 1).padStart(4, '0')}`, ...row })
    world.writes.push({ op: 'insert', ...row })
    return new Response(null, { status: 201 })
  }
  const row = world.images.find(r => r.id === eq(url, 'id'))
  if (method === 'PATCH') {
    if (JSON.parse(body).is_primary && primaryTaken(row.property_id, row.id)) return conflict()
    Object.assign(row, JSON.parse(body))
    world.writes.push({ op: 'primary', property_id: row.property_id, sort_order: row.sort_order })
    return new Response(null, { status: 204 })
  }
  world.images = world.images.filter(r => r !== row)
  world.writes.push({ op: 'delete', property_id: row.property_id, sort_order: row.sort_order })
  return json([{ id: row.id }])
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input?.url ?? input))
  const method = (init.method ?? 'GET').toUpperCase()
  const line = `${method} ${url.pathname}${url.search}`
  world.log.push({ at: (clock - started) / 1000, host: url.hostname, line })
  if (url.hostname !== NOVEST && url.hostname !== 'x.invalid') throw new Error(`test double: unexpected host ${url.hostname}`)
  const f = faultFor(line)
  if (f?.delayMs) clock += f.delayMs
  if (f?.status) return new Response(f.body ?? '{"message":"planted failure"}', { status: f.status, headers: { 'content-type': f.contentType ?? 'application/json', ...f.headers } })
  if (url.hostname === NOVEST) return novest(url)
  if (url.pathname.startsWith('/storage/v1/object/')) {
    world.writes.push({ op: method === 'DELETE' ? 'object-delete' : 'upload', path: url.pathname })
    return json(method === 'DELETE' ? [] : { Key: url.pathname })
  }
  return rest(url, method, init.body)
}
