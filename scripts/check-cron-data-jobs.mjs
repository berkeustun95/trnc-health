#!/usr/bin/env node
// ─── A scheduled job without a Data jobs row fails HERE, not in production ───────────────────────
//
// WHY. 20261275 rolled back in production on its LAST check, "every pg_cron job is covered by exactly one data_jobs row", because
// 20261262 had scheduled event-reminders and purge-event-going and registered neither. Nothing in the repo replays the whole chain
// against a real cron.job: the PGlite harness tests seed only the jobs their own file knows, and 20261205's own check ran once, at
// ITS apply. So the rule is derived here, offline, from the migration files themselves.
//
// WHAT IT DOES. Replays supabase/migrations/*.sql in NAME order, statements in file order, keeping two sets:
//   • the cron jobnames:  cron.schedule('name', …) adds, cron.unschedule('name') removes (a job body is skipped, so a
//     one-shot job that unschedules itself is not read as the migration doing it);
//   • the data_jobs registry:  INSERT INTO public.data_jobs … VALUES (key, … cron_jobnames …) rows (ON CONFLICT DO NOTHING keeps the
//     first, DO UPDATE replaces), DELETE FROM public.data_jobs WHERE key = '…', and any UPDATE of cron_jobnames.
// Then it demands what 20261275 and 20261205 demand of production: every live jobname is named by EXACTLY ONE key, and every name a
// key lists is a live job. A violation names the job and the file that last scheduled it. Exit 1.
//
// WHAT IT SKIPS, AND SAYS SO.
//   • UNDO files (header `-- ledger:undo-of …`, scripts/lib/undo-directive.mjs): applied only on Berke's go, so the repo's end state
//     is the one WITHOUT them. If one touches cron or data_jobs it is printed as a warning.
//   • Keys / jobnames starting `probe-` or `zz-`: the rolled-back behaviour probes inside the migrations' own assertions.
//   • Comments. A `cron.schedule` in a comment (a rollback hint, a "to stop it" note) is not a job.
// CRON JOBS CREATED OUTSIDE supabase/migrations: supabase/functions/*/*.sql (sync-novest's rotate-cron-to-vault.sql re-creates
// sync-novest-morning / -evening by hand, no migration does). They are read FIRST, as hand-applied bootstrap, and each name that
// comes from one is printed as such. Any other place that schedules a job must be added here: a scheduler this does not read is a
// blind spot, so --selftest has a case for it (and `grep -rn "cron.schedule"` outside supabase/migrations is the way to look).
//
// WHAT IT DOES NOT SEE (stated, so it is not mistaken for more): production's actual cron.job (a job somebody made on the
// dashboard), a function body that schedules at runtime, whether a file was ever APPLIED. Those are verify_schema QUERY 1/2 and the
// ledger. A green run answers "the repo's migrations, applied in order, leave every job covered once" — nothing about prod today.
//
//   node scripts/check-cron-data-jobs.mjs              the check (offline, well under 2 s; wired into .githooks/pre-push)
//   node scripts/check-cron-data-jobs.mjs --list       also print the derived final sets (names only)
//   node scripts/check-cron-data-jobs.mjs --compare F  F = one jobname per line (e.g. read from production): print the differences
//   node scripts/check-cron-data-jobs.mjs --selftest   mutants: the check must go red on each
import { readFileSync, readdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { undoTargets } from './lib/undo-directive.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const IGNORED = /^(probe-|zz-)/
const PREFILTER = /cron\s*\.\s*(?:schedule|unschedule)|public\.data_jobs\b/i

class NotUnderstood extends Error {}

// ── a tiny SQL reader: comments and string literals are skipped, DO blocks are read, every other $$ body is opaque ──
const TOKEN = new RegExp([
  String.raw`--[^\n]*`,
  String.raw`/\*[\s\S]*?\*\/`,
  String.raw`(?<![A-Za-z0-9_])[Ee]'(?:[^'\\]|\\[\s\S]|'')*'`,
  String.raw`'(?:[^']|'')*'`,
  String.raw`\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$`,
  String.raw`\bcron\s*\.\s*(?:schedule|unschedule)\s*\(`,
  String.raw`\bINSERT\s+INTO\s+public\.data_jobs\b`,
  String.raw`\bUPDATE\s+public\.data_jobs\b`,
  String.raw`\bDELETE\s+FROM\s+public\.data_jobs\b`,
].join('|'), 'gi')

// the end of a literal / dollar body starting at i, or -1
function skipQuoted(text, i) {
  const c = text[i]
  if (c === "'") { const m = /'(?:[^']|'')*'/y; m.lastIndex = i; const r = m.exec(text); return r ? m.lastIndex : -1 }
  if ((c === 'E' || c === 'e') && text[i + 1] === "'") { const m = /[Ee]'(?:[^'\\]|\\[\s\S]|'')*'/y; m.lastIndex = i; const r = m.exec(text); return r ? m.lastIndex : -1 }
  if (c === '$') {
    const m = /\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/y; m.lastIndex = i
    const r = m.exec(text)
    if (!r) return -1
    const j = text.indexOf(r[0], m.lastIndex)
    return j < 0 ? -1 : j + r[0].length
  }
  return -1
}

// "(a, b, (c, d))" starting at the "(" at i: the raw top-level arguments and the index after the ")"
function parseGroup(text, i, where) {
  if (text[i] !== '(') throw new NotUnderstood(`${where}: expected "("`)
  const args = []
  let depth = 0, start = i + 1, k = i
  while (k < text.length) {
    const c = text[k]
    if (c === "'" || c === '$' || ((c === 'E' || c === 'e') && text[k + 1] === "'" && !/[A-Za-z0-9_]/.test(text[k - 1] ?? ' '))) {
      const e = skipQuoted(text, k)
      if (e < 0) { k++; continue }
      k = e; continue
    }
    if (c === '-' && text[k + 1] === '-') { const e = text.indexOf('\n', k); k = e < 0 ? text.length : e; continue }
    if (c === '/' && text[k + 1] === '*') { const e = text.indexOf('*/', k + 2); k = e < 0 ? text.length : e + 2; continue }
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') {
      depth--
      if (depth === 0) { args.push(text.slice(start, k).trim()); return { args, end: k + 1 } }
    } else if (c === ',' && depth === 1) { args.push(text.slice(start, k).trim()); start = k + 1 }
    k++
  }
  throw new NotUnderstood(`${where}: unbalanced parenthesis`)
}

function statementEnd(text, i) {
  let k = i
  while (k < text.length) {
    const c = text[k]
    if (c === "'" || c === '$') { const e = skipQuoted(text, k); if (e > 0) { k = e; continue } }
    if (c === '-' && text[k + 1] === '-') { const e = text.indexOf('\n', k); k = e < 0 ? text.length : e; continue }
    if (c === ';') return k
    k++
  }
  return text.length
}

const literal = raw => { const m = /^'([^']*)'$/.exec(raw.trim()); return m ? m[1] : null }
const stripComments = s => s.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')

function namesOf(raw, where) {
  const r = raw.trim()
  if (/^'\{\s*\}'(::text\[\])?$/.test(r) || /^ARRAY\s*\[\s*\]/i.test(r)) return []
  const m = /^ARRAY\s*\[([\s\S]*)\]$/i.exec(r)
  if (!m) throw new NotUnderstood(`${where}: cron_jobnames value is not an ARRAY[...] of literals: ${r.slice(0, 60)}`)
  const out = []
  for (const part of m[1].split(',')) { const l = literal(part); if (l == null) throw new NotUnderstood(`${where}: a cron_jobnames element is not a literal: ${part.trim().slice(0, 40)}`); out.push(l) }
  return out
}

// Events of one file, in order: { op, ... }
export function readEvents(text, label) {
  const events = []
  const dollar = []   // open DO bodies: tags
  TOKEN.lastIndex = 0
  let m
  while ((m = TOKEN.exec(text))) {
    const tok = m[0]
    if (tok.startsWith('--') || tok.startsWith('/*') || tok[0] === "'" || /^[Ee]'/.test(tok)) continue
    if (tok[0] === '$') {
      if (dollar.length && dollar[dollar.length - 1] === tok) { dollar.pop(); continue }
      const before = text.slice(Math.max(0, m.index - 80), m.index)
      if (/\bDO\s*(?:LANGUAGE\s+\w+\s*)?$/i.test(before)) { dollar.push(tok); continue }
      const e = text.indexOf(tok, TOKEN.lastIndex)
      if (e < 0) throw new NotUnderstood(`${label}: a ${tok} body is never closed`)
      TOKEN.lastIndex = e + tok.length
      continue
    }
    const here = `${label} @${text.slice(0, m.index).split('\n').length}`
    if (/^cron/i.test(tok)) {
      const sched = /schedule\s*\($/i.test(tok) && !/unschedule/i.test(tok)
      const g = parseGroup(text, m.index + tok.length - 1, here)
      TOKEN.lastIndex = g.end
      if (sched) {
        if (g.args.length < 3) throw new NotUnderstood(`${here}: cron.schedule with ${g.args.length} argument(s) is an unnamed job`)
        const name = literal(g.args[0])
        if (name == null) throw new NotUnderstood(`${here}: cron.schedule with a non-literal jobname (${g.args[0].slice(0, 30)})`)
        events.push({ op: 'schedule', name, here })
      } else {
        const name = literal(g.args[0] ?? '')
        if (name != null) events.push({ op: 'unschedule', name, here })
        else {
          // the loop idiom: FOREACH j IN ARRAY ARRAY['a','b'] LOOP … cron.unschedule(j)  /  FOR r IN SELECT … FROM (VALUES ('a', …), ('b', …)) v(jobname, …) LOOP … cron.unschedule(r.jobname)
          const arg = (g.args[0] ?? '').trim()
          const v = /^([A-Za-z_][A-Za-z0-9_]*)(?:\.([A-Za-z_][A-Za-z0-9_]*))?$/.exec(arg)
          if (!v) throw new NotUnderstood(`${here}: cron.unschedule with a jobname this reader cannot follow (${arg.slice(0, 30)})`)
          const back = text.slice(Math.max(0, m.index - 4000), m.index)
          const fe = [...back.matchAll(new RegExp(String.raw`FOREACH\s+${v[1]}\s+IN\s+ARRAY\s+ARRAY\s*\[([^\]]*)\]`, 'gi'))].pop()
          const vl = [...back.matchAll(/\(\s*VALUES\s*([\s\S]*?)\)\s*\)?\s*v\s*\(\s*jobname\b/gi)].pop()
          const names = fe ? [...fe[1].matchAll(/'([^']+)'/g)].map(x => x[1])
            : vl ? [...vl[1].matchAll(/\(\s*'([^']+)'/g)].map(x => x[1]) : []
          if (!names.length) throw new NotUnderstood(`${here}: cron.unschedule(${arg}) with no FOREACH ARRAY / VALUES list in front of it`)
          for (const n of names) events.push({ op: 'unschedule', name: n, here })
        }
      }
      continue
    }
    if (/^INSERT/i.test(tok)) {
      let k = TOKEN.lastIndex
      while (/\s/.test(text[k])) k++
      const cols = parseGroup(text, k, here)
      k = cols.end
      const v = /\s*VALUES\s*/iy; v.lastIndex = k
      if (!v.exec(text)) {
        // INSERT … SELECT: only the rolled-back probes use it (keys probe-… / zz-…); anything else is not understood
        const end = statementEnd(text, k)
        if (/'(?:probe-|zz-)/.test(text.slice(k, end))) { TOKEN.lastIndex = end; continue }
        throw new NotUnderstood(`${here}: INSERT INTO public.data_jobs without a VALUES list`)
      }
      k = v.lastIndex
      const names = cols.args.map(c => c.trim().toLowerCase())
      const ki = names.indexOf('key'), ci = names.indexOf('cron_jobnames')
      if (ki < 0) throw new NotUnderstood(`${here}: data_jobs insert without a key column`)
      const rows = []
      for (;;) {
        const row = parseGroup(text, k, here)
        const key = literal(row.args[ki] ?? '')
        if (key == null) throw new NotUnderstood(`${here}: a data_jobs row whose key is not a literal (${(row.args[ki] ?? '').slice(0, 30)})`)
        rows.push({ key, names: ci < 0 ? [] : namesOf(row.args[ci], `${here} (${key})`) })
        k = row.end
        const comma = /\s*,\s*/y; comma.lastIndex = k
        if (comma.exec(text)) { k = comma.lastIndex; continue }
        break
      }
      const oc = /\s*ON\s+CONFLICT\s*(?:\([^)]*\))?\s*DO\s+(NOTHING|UPDATE)/iy; oc.lastIndex = k
      const o = oc.exec(text)
      const mode = o ? o[1].toUpperCase() : 'NONE'
      if (o && mode === 'UPDATE') {
        const end = statementEnd(text, oc.lastIndex)
        const sets = stripComments(text.slice(oc.lastIndex, end))
        if (ci >= 0 && !/cron_jobnames\s*=\s*excluded\.cron_jobnames/i.test(sets)) {
          // DO UPDATE that leaves cron_jobnames alone: an existing row keeps its names
          for (const r of rows) r.keepNames = true
        }
      }
      for (const r of rows) events.push({ op: 'insert', ...r, mode, here })
      TOKEN.lastIndex = k
      continue
    }
    if (/^UPDATE/i.test(tok)) {
      const end = statementEnd(text, TOKEN.lastIndex)
      const stmt = stripComments(text.slice(TOKEN.lastIndex, end))
      if (/\bcron_jobnames\s*=/i.test(stmt)) {
        const km = /\bWHERE\s+key\s*=\s*'([^']+)'/i.exec(stmt)
        if (km && IGNORED.test(km[1])) { TOKEN.lastIndex = end; continue }
        const em = /\bcron_jobnames\s*=\s*(ARRAY\s*\[[^\]]*\]|'\{[^}]*\}')/i.exec(stmt)
        if (!km || !em) throw new NotUnderstood(`${here}: an UPDATE of data_jobs.cron_jobnames this reader cannot follow`)
        events.push({ op: 'setnames', key: km[1], names: namesOf(em[1], here), here })
      }
      TOKEN.lastIndex = end
      continue
    }
    if (/^DELETE/i.test(tok)) {
      const end = statementEnd(text, TOKEN.lastIndex)
      const stmt = stripComments(text.slice(TOKEN.lastIndex, end))
      const km = /^\s*WHERE\s+key\s*=\s*'([^']+)'\s*$/i.exec(stmt)
      if (km) events.push({ op: 'delete', key: km[1], here })
      else if (!/\bWHERE\b[\s\S]*(probe|zz-)/i.test(stmt)) throw new NotUnderstood(`${here}: a DELETE FROM public.data_jobs this reader cannot follow`)
      TOKEN.lastIndex = end
      continue
    }
  }
  return events
}

// ── replay ──────────────────────────────────────────────────────────────────────────────────────
export function replay(files) {
  // files: [{ label, text, outside? }] in apply order
  const cron = new Map()       // jobname -> label of the file that last scheduled it
  const reg = new Map()        // key -> { names, label }
  const notes = []
  for (const f of files) {
    if (!PREFILTER.test(f.text)) continue
    let events
    try { events = readEvents(f.text, f.label) } catch (e) { if (e instanceof NotUnderstood) { notes.push({ fatal: e.message }); continue } throw e }
    for (const ev of events) {
      if (ev.op === 'schedule') { if (!IGNORED.test(ev.name)) cron.set(ev.name, { label: f.label, outside: !!f.outside }) }
      else if (ev.op === 'unschedule') cron.delete(ev.name)
      else if (ev.op === 'insert') {
        if (IGNORED.test(ev.key)) continue
        const had = reg.get(ev.key)
        if (had && ev.mode === 'NOTHING') continue
        if (had && ev.keepNames) continue
        reg.set(ev.key, { names: ev.names, label: f.label })
      } else if (ev.op === 'setnames') { const r = reg.get(ev.key); if (r) r.names = ev.names }
      else if (ev.op === 'delete') reg.delete(ev.key)
    }
  }
  const owners = new Map()    // jobname -> [keys]
  for (const [key, r] of reg) for (const n of r.names) owners.set(n, [...(owners.get(n) ?? []), key])
  const problems = []
  for (const [name, info] of [...cron].sort()) {
    const o = owners.get(name) ?? []
    if (o.length !== 1) problems.push(`cron job "${name}" (last scheduled in ${info.label}) is covered by ${o.length} data_jobs rows${o.length ? ` (${o.join(', ')})` : ''}, expected exactly 1`)
  }
  for (const [name, keys] of [...owners].sort()) if (!cron.has(name)) problems.push(`data_jobs row ${keys.join(', ')} lists "${name}", which no migration schedules (or one unschedules)`)
  for (const n of notes) if (n.fatal) problems.push(`not understood: ${n.fatal}`)
  return { cron, reg, owners, problems }
}

export function loadFiles(root = ROOT) {
  const mdir = resolve(root, 'supabase/migrations')
  const names = readdirSync(mdir).filter(f => f.endsWith('.sql')).sort()
  const files = []
  const skipped = []
  // hand-applied scripts next to the Edge Functions (no migration creates these jobs): first
  const fdir = resolve(root, 'supabase/functions')
  for (const d of readdirSync(fdir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort()) {
    for (const f of readdirSync(resolve(fdir, d)).filter(x => x.endsWith('.sql')).sort()) {
      files.push({ label: `supabase/functions/${d}/${f}`, text: readFileSync(resolve(fdir, d, f), 'utf8'), outside: true })
    }
  }
  for (const f of names) {
    const text = readFileSync(resolve(mdir, f), 'utf8')
    if (undoTargets(text, f, names)) { skipped.push(f); continue }
    files.push({ label: `supabase/migrations/${f}`, text })
  }
  return { files, skipped }
}

// ── selftest: mutants ─────────────────────────────────────────────────────────────────────────────
function selftest() {
  let bad = 0
  const ok = (name, cond, extra = '') => { if (!cond) bad++; console.log(`  ${cond ? '✓' : '✗'} ${name}${cond ? '' : '  ' + extra}`) }
  const run = (...texts) => replay(texts.map((text, i) => ({ label: `f${i + 1}`, text })))
  const reg = (k, names = [k], extra = '') => `INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, expected_every, sort) VALUES ('${k}', 'cron_sql', 'retention', ARRAY[${names.map(n => `'${n}'`).join(',')}], NULL, 1)${extra};`
  const sch = n => `SELECT cron.schedule('${n}', '0 3 * * *', $job$ DELETE FROM t $job$);`
  console.log('— mutants of the rule')
  ok('a job and its row: green', run(sch('a') + reg('a')).problems.length === 0)
  ok('a job with no row: red, named', run(sch('a')).problems.join('|').includes('"a"'))
  ok('a row for a job nobody schedules: red', run(reg('a')).problems.length === 1)
  ok('two rows claiming one job: red', run(sch('a') + reg('a') + reg('b', ['a'])).problems.length === 1)
  ok('one row, two jobs, both live: green', run(sch('a') + sch('b') + reg('ab', ['a', 'b'])).problems.length === 0)
  ok('a job unscheduled later, its row left behind: red', run(sch('a') + reg('a'), `SELECT cron.unschedule('a');`).problems.length === 1)
  ok('a job unscheduled and its row deleted: green', run(sch('a') + reg('a'), `SELECT cron.unschedule('a'); DELETE FROM public.data_jobs WHERE key = 'a';`).problems.length === 0)
  ok('unschedule + schedule again (the re-create pattern), row kept: green', run(sch('a') + reg('a'), `SELECT cron.unschedule('a') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'a'); ${sch('a')}`).problems.length === 0)
  ok('a row deleted, its job left running: red', run(sch('a') + reg('a'), `DELETE FROM public.data_jobs WHERE key = 'a';`).problems.length === 1)
  ok('ON CONFLICT DO NOTHING keeps the first row', run(sch('a') + sch('b') + reg('x', ['a']), reg('x', ['b'], ' ON CONFLICT (key) DO NOTHING')).problems.join('|').includes('"b"'))
  ok('ON CONFLICT DO UPDATE SET cron_jobnames = excluded replaces it', run(sch('a') + sch('b') + reg('x', ['a']), reg('x', ['b'], ' ON CONFLICT (key) DO UPDATE SET cron_jobnames = excluded.cron_jobnames')).problems.join('|').includes('"a"'))
  ok('UPDATE of cron_jobnames is followed (x takes b as well: b now has two rows)', run(sch('a') + sch('b') + reg('x', ['a']) + reg('y', ['b']), `UPDATE public.data_jobs SET cron_jobnames = ARRAY['a','b'] WHERE key = 'x';`).problems.join('|').includes('"b"'))
  ok('a job scheduled inside a DO block is read', run(`DO $$ BEGIN PERFORM cron.schedule('a', '0 3 * * *', 'SELECT 1'); END $$;`).problems.length === 1)
  ok('a job scheduled inside a function body is NOT read (runtime, not migration time)', run(`CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $f$ BEGIN PERFORM cron.schedule('a', '0 3 * * *', 'SELECT 1'); END $f$;`).problems.length === 0)
  ok('an unschedule INSIDE a job body (a one-shot job removing itself) is not the migration unscheduling', run(sch('a') + reg('a'), `SELECT cron.schedule('b', '0 3 * * *', $job$ SELECT cron.unschedule('a'); $job$); ${reg('b')}`).problems.length === 0)
  ok('a commented-out schedule is not a job', run(`-- SELECT cron.schedule('a', '0 3 * * *', 'x');\n/* SELECT cron.schedule('b', '0 3 * * *', 'x'); */`).problems.length === 0)
  ok('a schedule named inside a string literal is not a job', run(`SELECT 'cron.schedule(''a'', ''0 3 * * *'', ''x'')';`).problems.length === 0)
  ok('probe keys / names are ignored', run(sch('zz-probe-1') + reg('probe-x', ['zz-probe-1'])).problems.length === 0)
  ok('a non-literal jobname is "not understood", never silently green', run(`SELECT cron.schedule(v_name, '0 3 * * *', 'x');`).problems.some(p => p.startsWith('not understood')))
  ok('an unnamed (2-argument) job is "not understood"', run(`SELECT cron.schedule('0 3 * * *', 'x');`).problems.some(p => p.startsWith('not understood')))
  ok('a data_jobs row with a non-literal key is "not understood"', run(`INSERT INTO public.data_jobs (key, runner, kind) VALUES (v_key, 'github', 'feed');`).problems.some(p => p.startsWith('not understood')))
  ok('a github row (no cron names) is fine', run(`INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note) VALUES ('g', 'github', 'feed', '{}', '0 3 * * *');`).problems.length === 0)
  ok('a hand-applied script outside migrations counts as a scheduler', replay([{ label: 'fn.sql', text: sch('a'), outside: true }]).problems.length === 1)
  console.log('— the repo as it is')
  const { files, skipped } = loadFiles()
  const base = replay(files)
  ok('the repo itself is green (see the real run for its output)', base.problems.length === 0, base.problems.join(' | '))
  if (base.problems.length === 0) {
    // take the registration out of each migration that makes one (the INSERT no longer reads as one): the check must go red exactly
    // when a job that registration covered is still running at the end of the chain
    const live = new Set(base.cron.keys())
    let caught = 0, total = 0
    const odd = []
    for (const f of files.filter(x => !x.outside && /INSERT\s+INTO\s+public\.data_jobs/i.test(x.text) && /cron_jobnames/.test(x.text))) {
      let names = []
      try { names = readEvents(f.text, f.label).filter(e => e.op === 'insert' && !IGNORED.test(e.key)).flatMap(e => e.names) } catch { continue }
      if (!names.length) continue
      total++
      const stripped = f.text.replace(/INSERT\s+INTO\s+public\.data_jobs\b/gi, 'INSERT INTO public.data_jobs_x')
      const red = replay(files.map(x => x === f ? { ...x, text: stripped } : x)).problems.length > 0
      const wantRed = names.some(n => live.has(n))
      if (red === wantRed) caught++; else odd.push(f.label.split('/').pop())
    }
    ok(`removing a migration's registration turns the check red exactly when one of its jobs is still live (${caught}/${total} behave so)`, caught === total && total > 5, odd.join(', '))
    const addUnreg = replay([...files, { label: 'new.sql', text: sch('brand-new-job') }])
    ok('a new, unregistered job on top of the real chain is named', addUnreg.problems.length === 1 && addUnreg.problems[0].includes('brand-new-job'))
  }
  console.log(`  (undo files skipped: ${skipped.join(', ') || 'none'})`)
  if (bad) { console.log(`\n✗ ${bad} self-test case(s) failed`); process.exit(1) }
  console.log('\n✓ cron/data_jobs guard self-test: every mutant noticed')
}

// ── main ────────────────────────────────────────────────────────────────────────────────────────
if (process.argv.includes('--selftest')) selftest()
else if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { files, skipped } = loadFiles()
  const r = replay(files)
  const outside = [...r.cron].filter(([, v]) => v.outside).map(([n, v]) => `${n} (${v.label})`)
  if (process.argv.includes('--list')) {
    console.log(`cron jobs (${r.cron.size}): ${[...r.cron.keys()].sort().join(', ')}`)
    console.log(`data_jobs keys with cron names (${[...r.reg].filter(([, v]) => v.names.length).length}); all keys: ${r.reg.size}`)
  }
  const ci = process.argv.indexOf('--compare')
  if (ci > 0) {
    const theirs = readFileSync(process.argv[ci + 1], 'utf8').split('\n').map(s => s.trim()).filter(Boolean)
    const mine = [...r.cron.keys()]
    console.log(`compare: derived ${mine.length}, given ${theirs.length}`)
    console.log(`  derived but not in the given list: ${mine.filter(n => !theirs.includes(n)).sort().join(', ') || '(none)'}`)
    console.log(`  in the given list but not derived: ${theirs.filter(n => !mine.includes(n)).sort().join(', ') || '(none)'}`)
  }
  if (outside.length) console.log(`  (created outside migrations, read as hand-applied: ${outside.join('; ')})`)
  if (skipped.length) console.log(`  (undo files left out of the replay: ${skipped.join(', ')})`)
  if (r.problems.length) {
    console.error(`✗ ${r.problems.length} cron job / data_jobs mismatch(es) in the migrations (a job must be covered by exactly one data_jobs row):`)
    for (const p of r.problems) console.error(`  ✗ ${p}`)
    console.error('  Fix: register the job in the migration that schedules it (INSERT INTO public.data_jobs … cron_jobnames), or in a new one.')
    process.exit(1)
  }
  console.log(`✓ every one of the ${r.cron.size} cron jobs the migrations leave is covered by exactly one data_jobs row, and every listed name is a job`)
}
