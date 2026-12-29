/** @jest-environment node */
const { spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const LOGO = 'components/dovec/DovecLogo.js'
const NAVY = 'assets/partners/dovec/dovec-logo-navy.png'
const WHITE = 'assets/partners/dovec/dovec-logo-white.png'
let dir

const at = f => path.join(dir, f)
const run = () => {
  const r = spawnSync(process.execPath, [at('scripts/check-partner-assets.mjs')], { encoding: 'utf8' })
  return { code: r.status, out: r.stdout + r.stderr }
}
const edit = (f, from, to) => {
  const s = fs.readFileSync(at(f), 'utf8')
  expect(s).toMatch(from)
  fs.writeFileSync(at(f), s.replace(from, to))
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'partners-check-')))
  for (const d of ['scripts', 'components/dovec']) fs.mkdirSync(at(d), { recursive: true })
  for (const f of ['scripts/check-partner-assets.mjs', LOGO]) fs.copyFileSync(path.join(ROOT, f), at(f))
  fs.symlinkSync(path.join(ROOT, 'constants'), at('constants'))
  // Stand-in files built from the map, not the real folder: photos that have landed but are not wired yet
  // must turn partners:check red, never the whole test suite.
  const map = fs.readFileSync(path.join(ROOT, 'constants/partnerAssets.js'), 'utf8')
  const wired = [...map.matchAll(/^\s*'[^']+'\s*:\s*require\('\.\.\/([^']+)'\)/gm)].map(m => m[1])
  expect(wired.length).toBeGreaterThan(0)
  for (const f of [...wired, NAVY, WHITE]) {
    fs.mkdirSync(path.dirname(at(f)), { recursive: true })
    fs.writeFileSync(at(f), '')
  }
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

test('passes with the map and the logo component as they are', () => {
  const r = run()
  expect(r.out).toContain('OK — every file on disk is wired')
  expect(r.code).toBe(0)
})

test('a partner picture nothing uses still fails, and only that one', () => {
  fs.copyFileSync(at(NAVY), at('assets/partners/dovec/unused.png'))
  const r = run()
  expect(r.code).toBe(1)
  expect(r.out.match(/✗ .*/g)).toEqual([expect.stringContaining('assets/partners/dovec/unused.png is on disk')])
})

test.each([
  ['a line comment', '// $&'],
  ['a block comment', '/* $& */'],
  ['a block comment over several lines', '/*\n$&\n*/'],
  ['a comment after code', 'white: null, // $&'],
])('a logo the component no longer loads fails: %s', (_, to) => {
  edit(LOGO, /white: require\(.*$/m, to)
  const r = run()
  expect(r.code).toBe(1)
  expect(r.out).toContain(`${WHITE} is on disk`)
  expect(r.out).not.toContain(`${NAVY} is on disk`)
})

test('a logo file that is missing fails', () => {
  fs.rmSync(at(NAVY))
  const r = run()
  expect(r.code).toBe(1)
  expect(r.out).toContain(`${NAVY}, which does not exist`)
})

test('a listed component that is gone fails instead of passing on nothing', () => {
  fs.rmSync(at(LOGO))
  const r = run()
  expect(r.code).toBe(1)
  expect(r.out).toContain('no require() of one was found')
})
