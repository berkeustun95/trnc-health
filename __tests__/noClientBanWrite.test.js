// A ban is written only by the server (admin_moderate_report / admin_set_user_blocked); since 20261284 the database refuses a direct
// write too (BAN_VIA_RPC, every API role). This test is the client-side half of that. No client file may carry a write patch
// with ugc_banned_until: reads (select lists, field copies) are fine, an object-literal key `ugc_banned_until: <value>` handed to .update() is not.
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => {
  const p = path.join(d, e.name)
  return e.isDirectory() ? walk(p) : /\.(js|jsx)$/.test(e.name) ? [p] : []
})
// `{ ugc_banned_until: x }` as a patch, or .update( ... ugc_banned_until ... ) within one call
const WRITE = /\.update\(\s*\{[^}]*\bugc_banned_until\s*:|['"]profiles['"]\s*,\s*\{\s*ugc_banned_until\s*:/
const files = [path.join(ROOT, 'App.js'), ...['screens', 'components', 'utils'].flatMap(d => walk(path.join(ROOT, d)))]

describe('no client write of ugc_banned_until', () => {
  test('the detector catches the old applyBan call (positive control)', () => {
    const old = "const banned = await updateOrAlert(\n      'profiles', { ugc_banned_until: until.toISOString() }, authorId, 'Ban')"
    expect(WRITE.test(old)).toBe(true)
    expect(WRITE.test("supabase.from('profiles').update({ ugc_banned_until: null }).eq('id', id)")).toBe(true)
  })
  test('no client file writes it', () => {
    const bad = files.filter(f => WRITE.test(fs.readFileSync(f, 'utf8'))).map(f => path.relative(ROOT, f))
    expect(bad).toEqual([])
  })
})
