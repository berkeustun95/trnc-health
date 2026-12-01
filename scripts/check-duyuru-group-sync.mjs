#!/usr/bin/env node
// The announcement grouping (groupDuyurular) is copied word for word into the web page
// (ada-web app/_lib/duyuru-group.js). This compares the marked block in both files and the shared
// fixture, byte for byte; a drifted copy would show a different card than the app.
//   ADA_WEB_DIR=<ada-web checkout> npm run duyuru-group:check    (default ~/ada-web)
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const webDir = process.env.ADA_WEB_DIR || join(homedir(), 'ada-web')
const appFile = process.env.ADA_APP_DIR ? join(process.env.ADA_APP_DIR, 'constants/duyurular.js') : join(root, 'constants/duyurular.js')
const appFixture = process.env.ADA_APP_DIR ? join(process.env.ADA_APP_DIR, 'scripts/fixtures/duyuru-group.json') : join(root, 'scripts/fixtures/duyuru-group.json')
const webFile = join(webDir, 'app/_lib/duyuru-group.js')
const webFixture = join(webDir, 'app/_lib/duyuru-group.fixture.json')

if (!existsSync(webDir)) {
  console.log('SKIPPED: ada-web not found — this check answered nothing')
  process.exit(0)
}

for (const f of [webFile, webFixture]) {
  if (!existsSync(f)) { console.error(`duyuru-group sync: ${f} does not exist yet`); process.exit(1) }
}

const BEGIN = '// @sync-begin duyuru-group'
const END = '// @sync-end duyuru-group'
function block(file) {
  const src = readFileSync(file, 'utf8')
  const b = src.indexOf(BEGIN), e = src.indexOf(END)
  if (b === -1 || e === -1 || e < b) {
    console.error(`duyuru-group sync: markers missing or out of order in ${file}`)
    process.exit(1)
  }
  return src.slice(b, e + END.length)
}

function firstDiff(a, b) {
  const x = a.split('\n'), y = b.split('\n')
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] !== y[i]) return { line: i + 1, app: x[i] ?? '(missing)', web: y[i] ?? '(missing)' }
  }
  return null
}

let bad = 0
for (const [name, a, b, fa, fb] of [
  ['block', block(appFile), block(webFile), appFile, webFile],
  ['fixture', readFileSync(appFixture, 'utf8'), readFileSync(webFixture, 'utf8'), appFixture, webFixture],
]) {
  if (a === b) continue
  bad++
  const d = firstDiff(a, b)
  console.error(`duyuru-group sync: ${name} differs at line ${d.line}\n  app (${fa}): ${d.app}\n  web (${fb}): ${d.web}`)
}
if (bad) process.exit(1)
console.log('duyuru-group sync OK: block and fixture are byte-identical in app and web')
