// A name used without an import parses, bundles and passes refs:check (JSX tags only), then blanks the
// screen: `headingFace` in HomeScreen took down Sağlık Tesisleri on Preview, 2026-12-30.
const { readFileSync, readdirSync, statSync } = require('fs')
const { join, relative } = require('path')
const { parse } = require('@babel/parser')
const traverse = require('@babel/traverse').default

const ROOT = join(__dirname, '..')
const RUNTIME = new Set(['__DEV__', 'require', 'module', 'exports', 'arguments', 'fetch', 'FormData', 'FileReader',
  'XMLHttpRequest', 'alert', 'window', 'document', 'navigator', 'requestAnimationFrame', 'cancelAnimationFrame',
  'ErrorUtils', 'HermesInternal', 'process', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'setImmediate', 'clearImmediate', 'queueMicrotask', 'URL', 'URLSearchParams', 'Blob', 'AbortController',
  'TextEncoder', 'TextDecoder', 'Buffer', 'btoa', 'atob', 'crypto', 'performance', 'Response', 'Request', 'Headers', 'global',
  'globalThis', 'Intl', ...Object.getOwnPropertyNames(globalThis).filter((n) => /^[A-Z]/.test(n)),
  'undefined', 'NaN', 'Infinity', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'escape', 'unescape'])

// Already broken on main before this test existed (admin "Pending changes"). Fix it, then delete this line.
const KNOWN = ['screens/AdminScreen.js CHANGE_FIELD_LABELS']

const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n)
  return statSync(p).isDirectory() ? walk(p) : /\.jsx?$/.test(n) ? [p] : []
})

function undefinedNames(src) {
  const out = []
  traverse(parse(src, { sourceType: 'unambiguous', plugins: ['jsx'] }), {
    Program(path) {
      for (const [name, node] of Object.entries(path.scope.globals)) if (!RUNTIME.has(name)) out.push(`${node.loc.start.line} ${name}`)
      path.stop()
    },
  })
  return out
}

test('every name the app code uses is declared or imported', () => {
  const files = [join(ROOT, 'App.js'), ...['screens', 'components', 'utils', 'constants', 'lib', 'hooks']
    .map((d) => join(ROOT, d)).filter((d) => { try { return statSync(d).isDirectory() } catch { return false } }).flatMap(walk)]
  expect(files.length).toBeGreaterThan(400)
  const bad = files.flatMap((f) => undefinedNames(readFileSync(f, 'utf8')).map((n) => `${relative(ROOT, f)}:${n}`))
  const key = (b) => b.replace(/:\d+ /, ' ')
  expect(bad.filter((b) => !KNOWN.includes(key(b)))).toEqual([])
  expect(KNOWN.filter((k) => !bad.map(key).includes(k))).toEqual([])
}, 60000)

test('it notices a removed import', () => {
  const src = readFileSync(join(ROOT, 'screens/HomeScreen.js'), 'utf8')
  const line = "import { headingFace } from '../utils/headingFace'\n"
  expect(src).toContain(line)
  expect(undefinedNames(src.replace(line, '')).join()).toContain('headingFace')
}, 60000)
