// deno test --allow-read supabase/functions/ktff-follow-receipts/grade_test.ts   (by hand; --allow-read is for the static checks on index.ts)
import { gradeRun } from './grade.ts'

const eq = (a: unknown, b: unknown, m: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`) }
const clean = { readFailed: false, incomplete: false, errors: 0, missing: 0 }

Deno.test('nothing wrong: ok, no class', () => {
  eq(gradeRun(clean), { outcome: 'ok', errorClass: null }, 'ok')
})

Deno.test('receipt errors: a warning with class receipt_errors (never red)', () => {
  eq(gradeRun({ ...clean, errors: 2 }), { outcome: 'warning', errorClass: 'receipt_errors' }, 'errors')
})

Deno.test('missing receipts only: a warning with class receipts_missing', () => {
  eq(gradeRun({ ...clean, missing: 1 }), { outcome: 'warning', errorClass: 'receipts_missing' }, 'missing')
})

Deno.test('errors and missing together: receipt_errors wins', () => {
  eq(gradeRun({ ...clean, errors: 1, missing: 3 }), { outcome: 'warning', errorClass: 'receipt_errors' }, 'both')
})

Deno.test('the receipts read for the run rows failed: failed, class read_failed, whatever else is counted', () => {
  eq(gradeRun({ ...clean, readFailed: true }), { outcome: 'failed', errorClass: 'read_failed' }, 'read')
  eq(gradeRun({ readFailed: true, incomplete: true, errors: 5, missing: 5 }), { outcome: 'failed', errorClass: 'read_failed' }, 'read wins')
})

Deno.test('a row that could not be read or written: failed, class receipts_incomplete, never ok and never a warning', () => {
  eq(gradeRun({ ...clean, incomplete: true }), { outcome: 'failed', errorClass: 'receipts_incomplete' }, 'incomplete')
  eq(gradeRun({ ...clean, incomplete: true, errors: 4, missing: 1 }), { outcome: 'failed', errorClass: 'receipts_incomplete' }, 'incomplete beats counts')
})

Deno.test('every class is inside the data_jobs vocabulary (A-Za-z0-9_, 1..64)', () => {
  for (const i of [{ ...clean, readFailed: true }, { ...clean, incomplete: true }, { ...clean, errors: 1 }, { ...clean, missing: 1 }]) {
    eq(/^[A-Za-z0-9_]{1,64}$/.test(gradeRun(i).errorClass!), true, 'class shape')
  }
})

const code = async (f: string) => (await Deno.readTextFile(new URL(f, import.meta.url))).replace(/\/\/[^\n]*/g, '')

Deno.test('static: ktff-follow-receipts never touches the one-push-per-match ledger or the Expo send URL', async () => {
  for (const f of ['./index.ts', './grade.ts']) {
    const src = await code(f)
    eq(/ktff_follow_sends/.test(src), false, `${f} must not name ktff_follow_sends`)
    eq(/push\/send|sendGroups|sendBatch|--\/api\/v2\/push\/send/.test(src), false, `${f} must not send pushes`)
    eq(/ktff_follow_no_token|ktff_team_follows|ktff_match_follows|ktff_follow_settings|profiles/.test(src), false, `${f} must read no follower, token or profile table`)
  }
})

Deno.test('static: index.ts reads and writes ktff_follow_runs only, and reuses the duty checkRow instead of copying it', async () => {
  const src = await code('./index.ts')
  eq([...src.matchAll(/\.from\('([a-z_]+)'\)/g)].map(m => m[1]), ['ktff_follow_runs', 'ktff_follow_runs'], 'tables')
  eq(src.includes("import { checkRow } from '../duty-push-receipts/receipts.ts'"), true, 'imports checkRow')
  eq(/function checkRow|getReceipts/.test(src), false, 'no copy of the receipt reader')
  eq(src.includes("const JOB = 'ktff-follow-receipts'"), true, 'job key')
})

Deno.test('static: index.ts records only what gradeRun says (a read failure is graded readFailed; no literal outcome is passed)', async () => {
  const src = await code('./index.ts')
  const records = [...src.matchAll(/recordDataJobRun\(([^)]*)\)/g)].map(m => m[1])
  eq(records, ['cfg, JOB, g.outcome, g.errorClass, started', 'cfg, JOB, g.outcome, g.errorClass, started'], 'both records use the grade')
  eq(/readFailed: true/.test(src) && /if \(error\) \{[\s\S]*?readFailed: true[\s\S]*?status: 500/.test(src), true, 'the rows read error is graded readFailed and answers 500')
})
