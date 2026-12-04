#!/usr/bin/env node
// ─── No Supabase Storage image transforms in app code ───────────────────────
//
//   npm run storage-transforms:check      (this scan + its --self fixtures)
//
// Supabase is on the FREE plan with the spend cap ON: going over the image-transform quota can make the whole project
// unresponsive (Berke, 2026-12-04). So no app code may build a Storage transform URL. A resized copy is made once, in CI
// (constants/cars.js smallPhotoPath), and served as a plain public file.
//
// App code = what Metro bundles: App.js, index.js and every .js/.jsx/.ts/.tsx under the top-level source folders (all
// folders except the tool/data ones in SKIP_DIRS, derived from the repo, not listed). It prints the folders and file count
// so a future empty scan is visible, and fails on an empty scan.
//
// Flags (comments are ignored, strings are not):
//   1. the text `render/image` (the transform endpoint) anywhere in code;
//   2. a `transform` key (bare, 'single' or "double" quoted) whose value is not an array literal, anywhere: `transform: {`,
//      `transform: opts`, `'transform': {` (a React Native style transform is always an array, `transform: [`); `text-transform:` is not a key);
//   3. the identifier `transform` as a key (`{ transform }`, `transform: size`) inside the arguments of a Storage call:
//      getPublicUrl( createSignedUrl( createSignedUrls( download( — an options object built in a variable is caught by 2
//      whatever it holds (bar an array), and by the call-argument rule when the variable is named transform.
// Blind spot: an options object built elsewhere and spread (`...opts`) into a call, with `transform` set by a variable.
//
//   node scripts/check-no-storage-transforms.mjs --self    fixtures: every pattern must trip, every look-alike must not

import { readFileSync, readdirSync } from 'node:fs'
import { resolve, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SKIP_DIRS = new Set(['node_modules', 'scripts', 'supabase', '__tests__', 'web', 'docs', 'ops', 'data', 'assets',
  'android', 'ios', 'fastlane', 'worker'])
const CODE = /\.(js|jsx|ts|tsx)$/
const STORAGE_CALL = /\b(getPublicUrl|createSignedUrls?|download)\s*\(/g

// Blank out comments, keep strings and line numbers. A tiny scanner: `//` inside a string is not a comment.
export function stripComments(src) {
  let out = '', i = 0, q = null
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (q) {
      out += c
      if (c === '\\') { out += src[i + 1] ?? ''; i += 2; continue }
      if (c === q) q = null
      i++
    } else if (c === '"' || c === "'" || c === '`') { q = c; out += c; i++ }
    else if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') { out += ' '; i++ } }
    else if (c === '/' && n === '*') {
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i++ }
      out += '  '; i += 2
    } else { out += c; i++ }
  }
  return out
}

const lineOf = (text, idx) => text.slice(0, idx).split('\n').length

// The text between the parens of a call starting at `open` (index of "("), or to the end if unbalanced.
function callArgs(text, open) {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return [open + 1, i]
  }
  return [open + 1, text.length]
}

export function scanSource(src) {
  const text = stripComments(src)
  const found = new Map()   // line -> reason
  const add = (idx, why) => { const l = lineOf(text, idx); if (!found.has(l)) found.set(l, why) }
  for (const m of text.matchAll(/render\/image/g)) add(m.index, 'a /render/image URL')
  for (const m of text.matchAll(/(?<![\w-])['"]?transform['"]?\s*:\s*(?!\[|\s)/g)) add(m.index, 'a transform key that is not an array')
  for (const m of text.matchAll(STORAGE_CALL)) {
    const [a, b] = callArgs(text, m.index + m[0].length - 1)
    const args = text.slice(a, b)
    for (const k of args.matchAll(/\btransform\b(?!\s*:\s*\[)\s*(?=[:,}]|$)/g)) add(a + k.index, `a transform option in ${m[1]}(`)
  }
  return [...found].map(([line, why]) => ({ line, why })).sort((x, y) => x.line - y.line)
}

if (process.argv.includes('--self')) {
  const POS = {
    'getPublicUrl with a transform object': "supabase.storage.from('b').getPublicUrl(p, { transform: { width: 720 } })",
    'getPublicUrl with shorthand { transform }': "const u = bucket.getPublicUrl(path, { transform })",
    'getPublicUrl with transform: size': "bucket.getPublicUrl(path, { transform: size })",
    'createSignedUrl 3rd argument': "bucket.createSignedUrl(path, 60, { transform: { width: 100 } })",
    'createSignedUrls shorthand': "bucket.createSignedUrls(paths, 60, { transform })",
    'download with transform': "const r = await bucket.download(p, { transform: { width: 50, resize: 'cover' } })",
    'options built in a variable': "const opts = {\n  transform: { width: 720 },\n}\nbucket.getPublicUrl(p, opts)",
    'multi-line call': "bucket.getPublicUrl(\n  path,\n  {\n    transform,\n  },\n)",
    'variable value in a variable-built options': "const opts = { transform: COVER }\nbucket.getPublicUrl(p, opts)",
    'single-quoted key': "const o = { 'transform': { width: 1 } }",
    'double-quoted key': 'const o = { "transform": { width: 1 } }',
    'identifier value, no call': "const o = { transform: X }",
    'key then newline value': "const o = { transform:\n  { width: 1 } }",
    'a /render/image/public/ string': "const u = `${base}/storage/v1/render/image/public/cars/a.jpg?width=100`",
  }
  const NEG = {
    'RN style transform array': "<View style={{ transform: [{ scale: 0.9 }] }} />",
    'RN style transform array, multi-line': "const s = { transform: [\n  { rotate: '5deg' },\n] }",
    'RN style shorthand outside a Storage call': "const x = { opacity: 1 }\nconst y = 1 // transform, not here",
    'text-transform in a string': "const css = 'text-transform: uppercase'",
    'textTransform style': "const s = { textTransform: 'uppercase' }",
    'plain getPublicUrl': "bucket.getPublicUrl(path).data.publicUrl",
    'getPublicUrl with download option': "bucket.getPublicUrl(path, { download: true })",
    'a line comment about transformation': "// the old transform: { width } and /render/image calls are gone\nconst a = 1",
    'a block comment about transformation': "/* transform: { width: 1 }\n   bucket.getPublicUrl(p, { transform }) */\nconst a = 1",
    '// inside a string is not a comment': "const u = 'https://x.co/a'; const t = { transform: [{ scale: 1 }] }",
  }
  let bad = 0
  for (const [name, src] of Object.entries(POS)) {
    const r = scanSource(src)
    if (r.length) console.log(`  ok   trips: ${name}`)
    else { bad++; console.error(`  FAIL should trip, did not: ${name}`) }
  }
  for (const [name, src] of Object.entries(NEG)) {
    const r = scanSource(src)
    if (!r.length) console.log(`  ok   quiet: ${name}`)
    else { bad++; console.error(`  FAIL should stay quiet, tripped (line ${r[0].line}, ${r[0].why}): ${name}`) }
  }
  const n = Object.keys(POS).length + Object.keys(NEG).length
  if (bad) { console.error(`storage-transforms --self: ${bad} of ${n} fixtures wrong`); process.exit(1) }
  console.log(`storage-transforms --self: ${n} fixtures behave`)
  process.exit(0)
}

const dirs = readdirSync(root, { withFileTypes: true })
  .filter(d => d.isDirectory() && !d.name.startsWith('.') && !SKIP_DIRS.has(d.name)).map(d => d.name).sort()
const files = ['App.js', 'index.js'].map(f => join(root, f))
const walk = d => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue
    const p = join(d, e.name)
    if (e.isDirectory()) walk(p)
    else if (CODE.test(e.name)) files.push(p)
  }
}
for (const d of dirs) walk(join(root, d))

console.log(`storage transforms: scanned ${files.length} files in App.js, index.js + ${dirs.map(d => d + '/').join(' ')}`)
if (files.length < 100) { console.error('✗ storage transforms: the scan found suspiciously few files — the folder list is wrong.'); process.exit(1) }

let hits = 0
for (const f of files) {
  for (const { line, why } of scanSource(readFileSync(f, 'utf8'))) {
    hits++
    console.error(`✗ ${relative(root, f)}:${line}  ${why}`)
  }
}
if (hits) {
  console.error(`✗ storage transforms: ${hits} finding(s). No Supabase Storage image transforms in app code (free plan, spend cap on): serve a plain public file, e.g. smallPhotoPath().`)
  process.exit(1)
}
console.log('storage transforms: 0 findings')
