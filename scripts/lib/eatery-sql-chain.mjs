// The eatery migration chain on the PGlite harness, shared by the hand-run eatery SQL tests. Fixture text is sliced out of
// the sibling tests and early migrations (never retyped): 1115 state + Crunchy seed, the real 1116, the 1120 policies, a
// pre-1123 contact_events + the real 1123, then the real 1125 / 1132 / 1134 / 1144 / 1151 and (optionally) 1157.
// Files are found by numeric prefix.
import { fileURLToPath } from 'node:url'
import { readFileSync, readdirSync } from 'node:fs'
import { freshDb, applyFile } from '../migration-harness.mjs'

const at = rel => fileURLToPath(new URL(rel, import.meta.url))
export const migration = prefix => {
  const hits = readdirSync(at('../../supabase/migrations')).filter(f => f.startsWith(`${prefix}_`))
  if (hits.length !== 1) throw new Error(`prefix ${prefix} names ${hits.length} migration files`)
  return at(`../../supabase/migrations/${hits[0]}`)
}
export const read = prefix => readFileSync(migration(prefix), 'utf8')
export const apply = async (d, prefix) => {
  const r = await applyFile(d, migration(prefix))
  if (!r.ok) throw new Error(`${prefix} did not apply: ${r.msg}`)
}
const slice = (text, from, to, what) => {
  const a = text.indexOf(from), b = text.indexOf(to, a)
  if (a < 0 || b < a) throw new Error(`fixture anchors missing: ${what}`)
  return text.slice(a, b)
}

const PRIOR = read('20261115')
const a = PRIOR.indexOf('CREATE TABLE IF NOT EXISTS public.eatery_partners'), b = PRIOR.indexOf('-- ─── Storage bucket')
if (a < 0 || b < a) throw new Error('fixture anchors missing: 20261115 tables')
const SEED_ROW = slice(PRIOR, '-- ─── Seed: Crunchy Express, INACTIVE', '-- ─── contact_events: module', '20261115 seed')
const SIB = readFileSync(at('../test-eatery-orders-sql.mjs'), 'utf8')
const fa = SIB.indexOf('const FIXTURE = `'), fb = SIB.indexOf('`\n\nlet bad', fa)
if (fa < 0 || fb < fa) throw new Error('fixture anchors missing: test-eatery-orders-sql.mjs')
const BASE = new Function('PRIOR', 'a', 'b', 'return ' + SIB.slice(fa + 'const FIXTURE = '.length, fb + 1))(PRIOR, a, b)
const POLICIES = slice(read('20261120'), 'DROP POLICY IF EXISTS eatery_partners_select_preview', '-- ─── Post-state + proof', '20261120 policies')
const W = readFileSync(at('../test-eatery-order-website-sql.mjs'), 'utf8')
const END = "checksum) VALUES ('20261123_eatery_dish_tags_order_whatsapp.sql', 'fixture');`"
const ca = W.indexOf('const CE = (acts = ACTS12) => `'), cb = W.indexOf(END, ca)
const xa = W.indexOf('const ACTS12 = ['), xb = W.indexOf('\n', xa)
if (ca < 0 || cb < ca || xa < 0) throw new Error('fixture anchors missing: test-eatery-order-website-sql.mjs')
const CE = new Function(W.slice(xa, xb) + '\nreturn ' + W.slice(ca + 'const CE = '.length, cb + END.length))()

export async function eateryChain({ with1157 = true, extraSeed = '' } = {}) {
  const d = await freshDb(BASE + '\n' + SEED_ROW + '\n' + extraSeed)
  await apply(d, '20261116')
  await d.exec(POLICIES)
  await d.exec(CE().replace(",'order_whatsapp'", '').replace(/INSERT INTO public\.schema_migrations_applied[^;]*;/, ''))
  for (const p of ['20261123', '20261125', '20261132', '20261134', '20261144', '20261151', ...(with1157 ? ['20261157'] : [])]) await apply(d, p)
  return d
}
export const activateCrunchy = d => d.exec(`UPDATE public.eatery_partners SET lat = 35.2, lng = 33.36, geocode_source = 'partner', logo_path = 'crunchy-express/logo.png', menu_verified_on = DATE '2026-11-01', is_active = true WHERE slug = 'crunchy-express'`)
