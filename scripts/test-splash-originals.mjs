#!/usr/bin/env node
// The permanent originals (Berke 2026-12-04: "KEEP THE ORIGINAL"): every file under assets/brand/v2 and
// assets/splash is byte-identical to main at 831a90de, and none was added or removed. The list is a
// committed copy (scripts/fixtures/splash-originals-sha256.txt, `shasum -a 256` format).
//   node scripts/test-splash-originals.mjs
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { resolve, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = process.env.SPLASH_ORIGINALS_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/splash-originals-sha256.txt')
const DIRS = ['assets/brand/v2', 'assets/splash']

const walk = dir => readdirSync(join(ROOT, dir)).flatMap(n => {
  const rel = `${dir}/${n}`
  return statSync(join(ROOT, rel)).isDirectory() ? walk(rel) : [rel]
})

const want = new Map(readFileSync(FIXTURE, 'utf8').trim().split('\n').map(l => {
  const [sha, ...rest] = l.trim().split(/\s+/)
  return [rest.join(' '), sha]
}))
const have = DIRS.flatMap(walk).sort()
const problems = []
for (const [file, sha] of want) {
  let got
  try { got = createHash('sha256').update(readFileSync(join(ROOT, file))).digest('hex') } catch { problems.push(`${file}: MISSING`); continue }
  if (got !== sha) problems.push(`${file}: CHANGED (sha256 ${got}, expected ${sha})`)
}
for (const f of have) if (!want.has(f)) problems.push(`${f}: ADDED under an originals folder`)
console.log(`original files checked: ${want.size} listed, ${have.length} on disk`)
if (problems.length) { console.error('splash originals: FAILED\n  ' + problems.join('\n  ')); process.exit(1) }
console.log('splash originals: OK, all unchanged')
