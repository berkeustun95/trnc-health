// hidden_at / hidden_reason are written only by the server (admin_moderate_report / admin_set_listing_hidden / the report auto-hide);
// since 20261286 the database refuses a direct write too (HIDE_VIA_RPC, every API role). This test is the client-side half of that.
// No client file may carry a write call (.update / .upsert / .insert / updateOrAlert) whose patch has a hidden_at / hidden_reason key:
// reads (select lists, property access) are fine. The only object-literal `hidden_at:` / `hidden_reason:` keys left in client code are the
// sample-data (fixture) branches of utils/marketplaceApi.js, whitelisted by file below and pinned by a count so a new one is a decision.
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => {
  const p = path.join(d, e.name)
  return e.isDirectory() ? walk(p) : /\.(js|jsx)$/.test(e.name) ? [p] : []
})
// a supabase write call carrying the key: .update( { ... hidden_x: ... } ), .upsert / .insert the same, or updateOrAlert('table', { ... hidden_x: ... }, ...)
const WRITE = /\.(update|upsert|insert)\(\s*(\[\s*)?\{[^}]*\bhidden_(at|reason)\s*:|updateOrAlert\(\s*['"][\w]+['"]\s*,\s*\{[^}]*\bhidden_(at|reason)\s*:/
const KEY = /\bhidden_(at|reason)\s*:/g
const files = [path.join(ROOT, 'App.js'), ...['screens', 'components', 'utils', 'constants', 'lib'].flatMap(d => walk(path.join(ROOT, d)))]
const rel = f => path.relative(ROOT, f)

// the sample-data (fixture) branches: utils/marketplaceApi.js lines that build or reset fixture rows in memory, never a supabase call
const FIXTURE_FILE = 'utils/marketplaceApi.js'
const FIXTURE_KEY_COUNT = 9

describe('no client write of hidden_at / hidden_reason', () => {
  test('the detector catches a direct write (positive control)', () => {
    expect(WRITE.test("supabase.from('reviews').update({ hidden_at: new Date().toISOString(), hidden_reason: 'admin_removed' }).eq('id', id)")).toBe(true)
    expect(WRITE.test("await supabase.from('places').update({ status: 'active', hidden_at: null }).eq('id', id)")).toBe(true)
    expect(WRITE.test("const ok = await updateOrAlert('vehicles', { hidden_reason: null }, car.id, 'Restore')")).toBe(true)
    expect(WRITE.test("supabase.from('questions').upsert([{ id, hidden_at: null }])")).toBe(true)
  })
  test('the detector does not flag reads or the sample-data rows (negative control)', () => {
    expect(WRITE.test("supabase.from('reviews').select('id, hidden_at, hidden_reason').eq('id', id)")).toBe(false)
    expect(WRITE.test("supabase.from('marketplace_listings').select('id, title, hidden_at').in('id', ids)")).toBe(false)
    expect(WRITE.test("Object.assign(l, hidden ? { hidden_at: x, hidden_reason: 'admin_removed' } : { hidden_at: null })")).toBe(false)
    expect(WRITE.test("await supabase.rpc('admin_set_listing_hidden', { p_listing_id: id, p_hidden: hidden })")).toBe(false)
  })
  test('no client file writes them through a supabase call', () => {
    const bad = files.filter(f => WRITE.test(fs.readFileSync(f, 'utf8'))).map(rel)
    expect(bad).toEqual([])
  })
  test('the only object-literal hidden_x keys are the whitelisted sample-data branches (a new one is a decision)', () => {
    const found = {}
    for (const f of files) {
      const n = (fs.readFileSync(f, 'utf8').match(KEY) || []).length
      if (n) found[rel(f)] = n
    }
    expect(found).toEqual({ [FIXTURE_FILE]: FIXTURE_KEY_COUNT })
  })
  test('the real listing hide goes through the RPC', () => {
    const src = fs.readFileSync(path.join(ROOT, FIXTURE_FILE), 'utf8')
    expect(src).toMatch(/supabase\.rpc\('admin_set_listing_hidden'/)
  })
})
