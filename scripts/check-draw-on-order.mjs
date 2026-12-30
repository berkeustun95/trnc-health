// Only a migration numbered AFTER 20261351 may turn the weekly draw on, and only while that file is in the repo.
// (20261351 closes two gaps and adds a database trigger refusing 'on' without them; this is the same rule, seen before an apply.)
//   npm run check:draw-on-order [-- --selftest]
//
// RED: a .sql file in supabase/migrations (undo files too) with a statement that writes checkin_part_settings (UPDATE, INSERT, MERGE,
// COPY) and carries the literal 'on', also inside a DO block or a function body. It does not ask which part: any 'on' in such a
// statement counts, a WHERE clause included.
//
// CANNOT SEE: SQL built at run time (format(), ||, a variable or parameter holding 'on'), a changed column default, and anything that is
// not a migration file (the dashboard SQL editor, scripts, other folders). For those the database trigger is the lock.
import { readdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const FIX = '20261351_checkin_draw_gaps.sql'
const FIX_NO = 20261351
const DIR = fileURLToPath(new URL('../supabase/migrations', import.meta.url))
const WRITES = /\b(update\s+(only\s+)?|insert\s+into\s+|merge\s+into\s+(only\s+)?|copy\s+)("?public"?\s*\.\s*)?"?checkin_part_settings\b/i

// statements without comments; a dollar-quoted body is read as SQL of its own
export function statements(sql, out = []) {
  let cur = '', i = 0
  const end = () => { if (cur.trim()) out.push(cur.trim()); cur = '' }
  while (i < sql.length) {
    const two = sql.slice(i, i + 2), ch = sql[i]
    if (two === '--') { const n = sql.indexOf('\n', i); i = n < 0 ? sql.length : n; continue }
    if (two === '/*') {
      let depth = 1; i += 2
      while (i < sql.length && depth) { const t = sql.slice(i, i + 2); if (t === '/*') { depth++; i += 2 } else if (t === '*/') { depth--; i += 2 } else i++ }
      cur += ' '; continue
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1
      while (j < sql.length) { if (sql[j] === ch) { if (sql[j + 1] === ch) { j += 2; continue } break } j++ }
      cur += sql.slice(i, j + 1); i = j + 1; continue
    }
    const tag = ch === '$' && !/[A-Za-z0-9_]/.test(sql[i - 1] ?? '') ? /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i))?.[0] : null
    if (tag) {
      const close = sql.indexOf(tag, i + tag.length)
      if (close >= 0) {
        const inner = sql.slice(i + tag.length, close)
        if (inner === 'on') cur += "'on'"
        else { statements(inner, out); cur += ' ' }
        i = close + tag.length; continue
      }
    }
    if (ch === ';') { end(); i++; continue }
    cur += ch; i++
  }
  end()
  return out
}

export const turnsOn = sql => statements(sql).some(s => WRITES.test(s) && s.includes("'on'"))

export function problems(dir = DIR) {
  const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
  const out = []
  for (const f of files) {
    if (!turnsOn(readFileSync(join(dir, f), 'utf8'))) continue
    const no = Number(/^\d+/.exec(f)?.[0] ?? 0)
    if (!(no > FIX_NO)) out.push(`${f} writes checkin_part_settings with 'on' and is not numbered after ${FIX_NO}`)
    else if (!files.includes(FIX)) out.push(`${f} writes checkin_part_settings with 'on' but ${FIX} is missing`)
  }
  return out
}

function selftest() {
  let bad = 0, n = 0
  const run = files => {
    const d = mkdtempSync(join(tmpdir(), 'draw-on-'))
    for (const [f, s] of Object.entries(files)) writeFileSync(join(d, f), s)
    try { return problems(d).length } finally { rmSync(d, { recursive: true, force: true }) }
  }
  const want = (name, got, exp) => { if (got === exp) n++; else { bad++; console.log('FAIL', name, { got, exp }) } }
  const UPD = "UPDATE public.checkin_part_settings SET mode = 'on' WHERE part = 'draw';"
  const fix = { [FIX]: '-- the fix' }
  want('a lower number', run({ ...fix, '20261346_x.sql': UPD }), 1)
  want('the same number', run({ ...fix, '20261351_x.sql': UPD }), 1)
  want('a later number with the fix (control)', run({ ...fix, '20261360_x.sql': UPD }), 0)
  want('a later number without the fix', run({ '20261360_x.sql': UPD }), 1)
  for (const [name, sql] of [
    ['no WHERE', "update checkin_part_settings set mode='on';"],
    ['INSERT form', "INSERT INTO public.checkin_part_settings (part, mode) VALUES ('draw', 'on') ON CONFLICT (part) DO UPDATE SET mode = excluded.mode;"],
    ['quoted names, over lines', 'UPDATE ONLY "public"."checkin_part_settings"\n   SET mode =\n \'on\';'],
    ['inside a DO block', `DO $x$ BEGIN ${UPD} END $x$;`],
    ['a dollar-quoted value', 'UPDATE public.checkin_part_settings SET mode = $$on$$;'],
    ['dynamic text kept whole', "DO $x$ BEGIN EXECUTE $q$UPDATE public.checkin_part_settings SET mode = 'on'$q$; END $x$;"],
    ['a semicolon in a string before it', "UPDATE public.checkin_part_settings SET note = 'a;b', mode = 'on';"],
    ['after a comment holding a quote', `-- it's here\n${UPD}`],
  ]) want(name, run({ ...fix, '20261346_x.sql': sql }), 1)
  for (const [name, sql] of [
    ['only in a line comment', `-- ${UPD}`],
    ['only in a block comment', `/* ${UPD} */ SELECT 1;`],
    ['a read, as in the held undo files', "DO $x$ BEGIN PERFORM 1 FROM public.checkin_part_settings s WHERE s.part = 'draw' FOR UPDATE; IF EXISTS (SELECT 1 FROM public.checkin_part_settings s WHERE s.mode = 'on') THEN RAISE EXCEPTION 'on'; END IF; END $x$;"],
    ['the CHECK and the default', "CREATE TABLE public.checkin_part_settings (mode text NOT NULL DEFAULT 'off' CHECK (mode IN ('off','testers','on')));"],
    ['the guard trigger', "CREATE OR REPLACE TRIGGER t BEFORE INSERT OR UPDATE ON public.checkin_part_settings FOR EACH ROW EXECUTE FUNCTION private.f();"],
    ['switching off', "UPDATE public.checkin_part_settings SET mode = 'off';"],
    ['another table', "UPDATE public.other SET mode = 'on';"],
  ]) want(name, run({ ...fix, '20261346_x.sql': sql }), 0)
  console.log(`${n} passed, ${bad} failed`)
  return bad
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--selftest')) process.exit(selftest() ? 1 : 0)
  const found = problems()
  if (found.length) { console.error(found.map(x => `✗ ${x}`).join('\n')); process.exit(1) }
  console.log('✓ no migration turns the draw on out of order')
}
