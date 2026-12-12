// The old Reports tab decides through admin_moderate_report only: no direct content_reports / hidden_at write from ReportsTab.
const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, '..', 'screens', 'AdminScreen.js'), 'utf8')
const start = src.indexOf('function ReportsTab(')
const end = src.indexOf('// ─── Facilities Tab', start)
const body = start >= 0 && end > start ? src.slice(start, end) : ''

const BAD = [/\.from\(\s*['"]content_reports['"]\s*\)\s*\.update/, /\bhidden_at\s*:/, /setHiddenOrAlert/, /resolveReports/]

describe('ReportsTab goes through the server for every decision', () => {
  test('anchors exist and the slice is the whole tab', () => {
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    expect(body.length).toBeGreaterThan(3000)
    expect(body).toContain('const load = useCallback(async')
  })
  test('the detector catches the old code (positive control)', () => {
    const old = "await supabase.from('content_reports')\n      .update({ status })\n"
    expect(BAD[0].test(old)).toBe(true)
    expect(BAD[1].test("{ hidden_at: new Date().toISOString(), hidden_reason: 'admin_removed' }")).toBe(true)
    expect(BAD[2].test('await setHiddenOrAlert(g.contentType, g.contentId, true, "Remove")')).toBe(true)
  })
  test('no direct write and the decision helper is called', () => {
    BAD.forEach(re => expect(body).not.toMatch(re))
    expect(body).toContain('decideFromReport(')
    for (const a of ["'hide'", "'restore'", "'dismiss'", "'remove_ban'"]) expect(body).toContain(a)
  })
  test('decide() is guarded against a double tap (one call per group key)', () => {
    expect(body).toContain('useRef(new Set())')
    expect(body).toMatch(/if \(inFlight\.current\.has\(g\.key\)\) return/)
    expect(body).toMatch(/inFlight\.current\.add\(g\.key\)/)
    expect(body).toMatch(/finally \{\s*inFlight\.current\.delete\(g\.key\)/)
  })
  test('the ban dialog is guarded against a second pick while it fades', () => {
    expect(body).toMatch(/if \(banPicked\.current\) return/)
    expect(body).toContain('clearTimeout(banTimer.current)')
  })
  test('a new ban pick cancels a pending Permanent confirm, which is bound to its own item', () => {
    const confirmBan = body.slice(body.indexOf('function confirmBan('), body.indexOf('const pickBan'))
    expect(confirmBan).toContain('clearTimeout(banTimer.current)')
    expect(body).toContain('setPermTarget(g)')
    expect(body).toContain('applyBan(permTarget, null)')
    expect(body).not.toContain('applyBan(banTarget, null)')
  })
})
