// Prints what a migration will DO, for the supabase-migrate dry run, so Berke sees real output before he approves.
//   node scripts/migration-preview.mjs <file.sql> [<file.sql> ...]
// For each name: runs scripts/migration-preview/<stem>.mjs when it exists, else prints "no preview for <file>".
// A preview that exits non-zero fails this script. A previewer uses fixtures only and never touches production
// (no secrets, no network): the workflow job has no environment and no secrets.
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'migration-preview')
const names = process.argv.slice(2)
if (!names.length) { console.error('usage: node scripts/migration-preview.mjs <file.sql> [...]'); process.exit(1) }
let bad = 0
for (const f of names) {
  if (!/^[0-9]+_[a-z0-9_]+\.sql$/.test(f)) { console.error(`not a migration file name: ${f}`); process.exit(1) }
  const script = join(DIR, f.replace(/\.sql$/, '.mjs'))
  if (!existsSync(script)) { console.log(`no preview for ${f}`); continue }
  console.log(`=== preview: ${f} ===`)
  const r = spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', script], { stdio: 'inherit' })
  if (r.status !== 0) { bad++; console.error(`preview FAILED: ${f} (exit ${r.status})`) }
}
process.exit(bad ? 1 : 0)
