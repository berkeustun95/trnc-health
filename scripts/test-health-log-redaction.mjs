// The three health checks print a status or a short fixed code on a failed request, never the reply
// text, the URL or e.message (Berke, 2026-12-01; same rule as #641). fetch is stubbed: no network.
// Each case: the check still fails (exit != 0), names the fixed code, and the planted marker never prints.
import { spawnSync } from 'node:child_process'
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = process.env.HEALTH_LOGS_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MARKER = 'LEAKMARKER_7f3a' // body starts with it, so even a cut-down echo shows
const PROD = 'https://jeihxnwqytnxtytgkzgf.supabase.co'

const dir = mkdtempSync(join(tmpdir(), 'health-logs-'))
const stub = join(dir, 'stub.mjs')
writeFileSync(stub, `
const M = ${JSON.stringify(MARKER)}, mode = process.env.STUB_MODE
globalThis.fetch = async (url) => {
  const u = String(url)
  const reply = (status, body, type = 'application/json') => new Response(body, { status, headers: { 'content-type': type } })
  if (u.includes('blocked_terms?select=term&limit=5')) return reply(200, '[{"term":"x"}]')
  // links-* modes: the operator reads succeed, so only connectivity_links fails (the inner catch)
  if (mode.startsWith('links-') && u.includes('/connectivity_operators')) return reply(200, '[{"id":1,"name":"Op"}]')
  if (mode.startsWith('links-') && !u.includes('/connectivity_links')) return reply(200, '[]')
  if (mode === 'links-http500') return reply(500, JSON.stringify({ message: M }))
  if (mode === 'http500') return reply(500, JSON.stringify({ message: M, hint: M }))
  if (mode === 'html200') return reply(200, M + '<html></html>', 'text/html')
  if (mode === 'network') throw new TypeError('fetch failed ' + M, { cause: Object.assign(new Error('connect ECONNREFUSED ' + M), { code: 'ECONNREFUSED' }) })
  throw new Error('stub: unknown mode')
}
`)

const run = (script, mode, url = PROD) => {
  const r = spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--import', pathToFileURL(stub).href, join(ROOT, 'scripts', script)], {
    env: { PATH: process.env.PATH, STUB_MODE: mode, EXPO_PUBLIC_SUPABASE_URL: url, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'stub-anon-key', QA_TEST_EMAIL: 'stub', QA_TEST_PASSWORD: 'stub' }, // non-empty, so moderation-log's .env read (fills only unset/empty vars) cannot swap in real creds; the stubbed sign-in fails
    encoding: 'utf8', timeout: 30000,
  })
  return { code: r.status, out: `${r.stdout}${r.stderr}` }
}

const CASES = [
  ['check-connectivity-content.mjs', 'http500', 'HTTP 500'],
  ['check-connectivity-content.mjs', 'html200', 'unreadable body: not JSON'],
  ['check-connectivity-content.mjs', 'network', 'network error: ECONNREFUSED'],
  ['check-connectivity-content.mjs', 'links-http500', 'could not read connectivity_links (HTTP 500'],
  ['check-moderation-log.mjs', 'http500', 'HTTP 500'],
  ['check-moderation-log.mjs', 'html200', 'unreadable body: not JSON'],
  ['check-moderation-log.mjs', 'network', 'network error: ECONNREFUSED'],
  ['check-required-columns.mjs', 'http500', 'HTTP 500'],
  ['check-required-columns.mjs', 'network', 'network error: ECONNREFUSED'],
  ['check-required-columns.mjs', 'http500', 'is not the production project', `https://${MARKER}.example.com`],
]

let bad = 0
for (const [script, mode, want, url] of CASES) {
  const { code, out } = run(script, mode, url)
  const fails = code !== 0, names = out.includes(want), leaks = out.includes(MARKER.slice(0, 8)) // V8 echoes only ~10 chars of a body in a JSON error
  const ok = fails && names && !leaks
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${script} ${url ? 'wrong-url' : mode}: exit ${code}${names ? '' : `, missing "${want}"`}${leaks ? ', LEAKS the reply/URL' : ''}`)
  if (!ok) console.log(out.split('\n').map(l => `      | ${l.replaceAll(MARKER, '<MARKER>')}`).join('\n'))
}
rmSync(dir, { recursive: true, force: true })
if (bad) { console.error(`✗ health log redaction: ${bad} of ${CASES.length} failed`); process.exit(1) }
console.log(`✓ health log redaction: ${CASES.length} cases`)
