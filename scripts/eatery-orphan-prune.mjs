#!/usr/bin/env node
// ─── Eatery images: delete the one folder whose partner is gone ───────────────
//
//   node scripts/eatery-orphan-prune.mjs                                  # DRY: list orphan folders (numbers and counts)
//   node scripts/eatery-orphan-prune.mjs --index=1 --expected=N           # DRY: check that folder, hand on its plan digest
//   node scripts/eatery-orphan-prune.mjs --index=1 --expected=N --apply   # delete (CI, main, PRUNE_DIGEST from the dry)
//
// Workflow: eatery-orphan-prune (dry -> production-db approval -> apply). NOT the --prune of eatery-images.mjs, which
// clears old files inside a folder a partner still uses. THE RISK HERE IS DELETING A LIVE PARTNER'S IMAGES, so every
// doubt refuses; the rules are in lib/eatery-images-lib.mjs (planOrphans, orphanTarget). The public log gets counts and
// "folder #N" / "partner #N" only: never a path, a folder name, a slug or Supabase error text.

import { readFileSync, readdirSync, statSync, existsSync, appendFileSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import { prodWriteGuard, serviceRoleKey } from './lib/prod-write-guard.mjs'
import { BUCKET, LIST_LIMIT, ORPHAN_REF_TABLES, ORPHAN_APP_ROOTS, queryRefusal, listingRefusal, removeRefusal, collectEateryRefs, planOrphans, orphanTarget, orphanDigest, afterPruneRefusal } from './lib/eatery-images-lib.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const apply = args.includes('--apply')
prodWriteGuard({ wouldWrite: apply, workflow: 'eatery-orphan-prune', dryHint: 'node scripts/eatery-orphan-prune.mjs' })

// An uncaught error's message or stack can carry a path: fixed text only.
const crashed = () => { console.error('FAILED: unexpected error (details withheld from the public log)'); process.exit(1) }
process.on('uncaughtException', crashed)
process.on('unhandledRejection', crashed)

const PAGE = 1000
const summary = l => { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${l}\n`) }
const say = l => { console.log(l); summary(l) }
const refuse = problems => {
  console.error(`\nREFUSED: ${problems.length} problem(s), nothing was deleted:`)
  for (const p of problems) console.error(`  - ${p}`)
  summary(`eatery orphan prune: refused, ${problems.length} problem(s)`)
  process.exit(1)
}
const fail = what => {
  console.error(`FAILED: ${what}`)
  summary(`eatery orphan prune: FAILED, ${what}`)
  process.exit(1)
}
const code = e => [e?.statusCode, e?.status, e?.code].map(String).find(c => /^[A-Za-z0-9_-]{1,20}$/.test(c) && c !== 'undefined') ?? 'unknown'

async function readAll(sb, { table, order }) {
  const rows = []
  let count = null
  for (;;) {
    const r = await sb.from(table).select('*', { count: 'exact' }).order(order, { ascending: true }).range(rows.length, rows.length + PAGE - 1)
    if (r.error) refuse([`read of ${table} failed (code ${code(r.error)}, status ${code({ status: r.status })})`])
    if (!Number.isInteger(r.count) || !Array.isArray(r.data)) refuse([`read of ${table} returned no exact count`])
    if (count !== null && r.count !== count) refuse([`${table} changed between pages`])
    count = r.count
    rows.push(...r.data)
    if (rows.length >= count || r.data.length === 0) break
  }
  // Fixed text: a row count of these tables can be a user total, and the log is public.
  if (queryRefusal(`read of ${table}`, { count, received: rows.length })) refuse([`read of ${table} was truncated`])
  if (rows.some(x => x[order] == null) || new Set(rows.map(x => x[order])).size !== rows.length) refuse([`${table}: pages overlap or a row has no ${order}`])
  return rows
}

async function list(sb, folder) {
  const r = await sb.storage.from(BUCKET).list(folder, { limit: LIST_LIMIT })
  if (r.error) refuse([`bucket listing failed (code ${code(r.error)})`])
  const m = listingRefusal({ received: r.data?.length })
  if (m) refuse([m])
  if (!Array.isArray(r.data)) refuse(['bucket listing returned no list'])
  return r.data
}

async function listBucket(sb) {
  const root = await list(sb, '')
  const listings = new Map()
  for (const e of root) if (!e.id) listings.set(String(e.name), await list(sb, String(e.name)))
  return { root, listings }
}

const counts = listings => new Map([...listings].map(([name, entries]) => [name, entries.filter(e => e.id).length]))

// Every file of the app's own source: a hardcoded `<folder>/` path counts as a reference.
function appSource() {
  const texts = []
  const walk = p => {
    if (!statSync(p).isDirectory()) { texts.push(readFileSync(p, 'utf8')); return }
    for (const e of readdirSync(p, { withFileTypes: true })) if (e.name !== 'node_modules' && !e.isSymbolicLink()) walk(join(p, e.name))
  }
  for (const r of ORPHAN_APP_ROOTS) {
    if (!existsSync(resolve(ROOT, r))) refuse([`app source ${r} is missing from the checkout`])
    walk(resolve(ROOT, r))
  }
  return texts
}

function number(name) {
  const given = args.filter(a => a.startsWith(`--${name}=`))
  if (!given.length) return null
  const v = given[0].slice(name.length + 3)
  if (given.length > 1 || !/^[1-9]\d{0,2}$/.test(v)) refuse([`--${name} must be one positive integer`])
  return Number(v)
}

async function main() {
  if (args.some(a => a !== '--apply' && !/^--(index|expected)=/.test(a))) refuse(['unknown argument'])
  const index = number('index'), expected = number('expected')
  if ((index === null) !== (expected === null)) refuse(['--index and --expected go together'])
  if (apply && index === null) refuse(['--apply needs --index and --expected'])
  if (apply && process.env.GITHUB_REF !== 'refs/heads/main') refuse(['apply runs from refs/heads/main only'])
  const dryDigest = (process.env.PRUNE_DIGEST || '').trim()
  if (apply && !/^[0-9a-f]{64}$/.test(dryDigest)) refuse(['apply needs the plan digest of the dry run (PRUNE_DIGEST)'])

  const url = process.env.EXPO_PUBLIC_SUPABASE_URL
  if (!url) refuse(['EXPO_PUBLIC_SUPABASE_URL is empty'])
  const key = serviceRoleKey()
  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })

  // Listing BEFORE the rows: an object uploaded after the listing is not in the plan, a row written after it is still seen.
  const { root, listings } = await listBucket(sb)
  const tables = {}
  for (const t of ORPHAN_REF_TABLES) tables[t.table] = await readAll(sb, t)
  const partners = tables.eatery_partners
  const refs = collectEateryRefs({ partners, photos: tables.eatery_photos, items: tables.eatery_menu_items })
  const dataDir = resolve(ROOT, 'data/eatery')
  const dataFolders = existsSync(dataDir) ? readdirSync(dataDir) : []
  const pl = planOrphans({ root, listings, rows: Object.values(tables), refs, partners, appTexts: appSource(), dataFolders })
  if (pl.problems.length) refuse(pl.problems)

  say(`eatery orphan prune (${apply ? 'APPLY' : 'DRY - nothing is deleted'})`)
  pl.orphans.forEach((f, i) => say(`folder #${i + 1}: ${f.objects.length} object(s), no reference`))
  say(`totals: ${pl.folders.length} folder(s), ${pl.folders.length - pl.orphans.length} referenced, ${pl.orphans.length} without a reference`)
  if (index === null) return

  const t = orphanTarget({ orphans: pl.orphans, index, expected, now: new Date() })
  if (t.problems.length) refuse(t.problems)
  const digest = orphanDigest(key, { folders: pl.folders, index, paths: t.paths })
  if (!apply) {
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `digest=${digest}\n`)
    say(`DRY: folder #${index} would be deleted, ${t.paths.length} object(s). No write of any kind was made.`)
    return
  }
  if (digest !== dryDigest) refuse(['the plan differs from the dry run that was approved: run the dry again'])

  // Exactly the planned paths, never a prefix or a folder.
  const rm = await sb.storage.from(BUCKET).remove(t.paths)
  const rmMsg = removeRefusal({ error: rm.error, confirmed: rm.data?.length }, t.paths.length)
  if (rmMsg) fail(rm.error ? `remove failed (code ${code(rm.error)})` : rmMsg)
  const after = await listBucket(sb)
  const bad = afterPruneRefusal(counts(listings), counts(after.listings), pl.orphans[index - 1].name)
  if (bad) fail(`check after the delete: ${bad}`)
  say(`DELETED ${t.paths.length} object(s) of folder #${index}; 0 left there, other folders unchanged.`)
}

await main().catch(crashed)
