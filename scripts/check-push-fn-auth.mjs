#!/usr/bin/env node
// send-duty-notification, send-weekend-digest, send-event-reminders, ktff-follow-push (+ its testers.ts body, secret-probe.ts), duty-push-receipts and ktff-follow-receipts caller gate, offline: verify_jwt true, the serviceCaller check
// (ktff-follow-push: serviceCaller || secretKeyCaller, so the ktff-test-push workflow's sb_secret_ key is accepted; its probe and the table it reads are pinned below)
// as the first statements of the handler, and every HTTP response body limited to an identifier allow-list (no user counts, no spreads).
// The pure decision (_shared/caller-auth.mjs) is tested in check-sync-novest-auth.mjs; here it only has to exist.
import { readFileSync, readdirSync } from 'node:fs'
import { serviceCaller } from '../supabase/functions/_shared/caller-auth.mjs'

const problems = []
const check = (ok, msg) => { if (!ok) problems.push(msg) }
check(typeof serviceCaller === 'function', '_shared/caller-auth.mjs must export serviceCaller')

// ONE constant: switching to exact-only = change this line and the `if (...)` line in both handlers.
const ACCEPT_RULE = 'if (!caller) {'

const IMPORT = "import { serviceCaller } from '../_shared/caller-auth.mjs'"
const KTFF = 'ktff-follow-push'
const KTFF_IMPORT = "import { serviceCaller, secretKeyCaller } from '../_shared/caller-auth.mjs'"
const KTFF_CALLER = "const caller = await serviceCaller(authz, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')) || await secretKeyCaller(authz, holdsServiceKey)"
const NO_COUNTS = new Set(['true', 'false', 'ok', 'caller', 'date', 'today', 'outcome', 'error', 'pushFailed'])
const DIGEST_BODY = new Set(['true', 'false', 'ok', 'caller', 'mode', 'testersOnly', 'events', 'length', 'outcome', 'message', 'error', 'from', 'to', 'w'])
const EVENT_REMINDERS_BODY = new Set(['true', 'false', 'ok', 'caller', 'outcome', 'error'])
const COUNT_KEYS = ['notified', 'pushed', 'pushOk', 'pushErrorCount', 'pushRetries', 'errorKinds', 'pharmacies']
const FNS = [
  { name: 'send-duty-notification', finalBody: /JSON\.stringify\(\{ ok: !pushFailed, caller, date: today, outcome \}\)/, allow: NO_COUNTS },
  { name: 'duty-push-receipts', finalBody: /JSON\.stringify\(\{ ok: !failed, caller \}\)/, allow: new Set(['true', 'false', 'ok', 'caller', 'error', 'failed']) },
  { name: 'ktff-follow-receipts', finalBody: /JSON\.stringify\(\{ ok: !failed, caller \}\)/, allow: new Set(['true', 'false', 'ok', 'caller', 'error', 'failed']) },
  { name: 'send-weekend-digest', finalBody: /JSON\.stringify\(\{ ok: outcome !== 'push_failed', caller,/, allow: DIGEST_BODY },
  { name: 'send-event-reminders', finalBody: /JSON\.stringify\(\{ ok: outcome !== 'push_failed', caller, outcome \}\)/, allow: EVENT_REMINDERS_BODY },
  { name: 'ktff-follow-push', finalBody: /JSON\.stringify\(\{ ok: outcome !== 'push_failed', caller, outcome \}\)/, allow: EVENT_REMINDERS_BODY },
]
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Balanced argument text of every `JSON.stringify(`, skipping string literals.
function stringifyArgs(src) {
  const out = []
  for (let at = src.indexOf('JSON.stringify('); at !== -1; at = src.indexOf('JSON.stringify(', at + 1)) {
    let i = at + 'JSON.stringify('.length, depth = 1
    const start = i
    while (i < src.length && depth > 0) {
      const c = src[i]
      if (c === "'" || c === '"' || c === '`') { for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++ }
      else if (c === '(') depth++
      else if (c === ')') depth--
      i++
    }
    out.push(src.slice(start, i - 1))
  }
  return out
}

const cfg = JSON.parse(readFileSync(new URL('../supabase/functions/deploy-config.json', import.meta.url), 'utf8'))
// event-maintenance moves and deletes files; its serviceCaller call (run.ts) has the same "role" branch. Its deno test holds the caller check.
check(cfg.functions?.['event-maintenance']?.verify_jwt === true, 'deploy-config.json: event-maintenance verify_jwt must be true')
for (const fn of FNS) {
  const n = fn.name
  check(cfg.functions?.[n]?.verify_jwt === true,
    `deploy-config.json: ${n} verify_jwt must be true; the "role" branch trusts a signature only the gateway checks`)
  const raw = readFileSync(new URL(`../supabase/functions/${n}/index.ts`, import.meta.url), 'utf8')
  const src = raw.replace(/('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, s) => s ?? ' ')
  const isK = n === KTFF
  check(src.includes(isK ? KTFF_IMPORT : IMPORT), `${n} must contain exactly: ${isK ? KTFF_IMPORT : IMPORT}`)
  const idents = src.match(/\bserviceCaller\b/g)?.length ?? 0
  check(idents === 2, `${n}: serviceCaller must occur exactly twice (the import and the call), found ${idents}`)
  const secretIdents = src.match(/\bsecretKeyCaller\b/g)?.length ?? 0
  check(secretIdents === (isK ? 2 : 0), `${n}: secretKeyCaller must occur ${isK ? 'exactly twice (the import and the call)' : 'nowhere (only ktff-follow-push may accept an sb_secret_ key)'}, found ${secretIdents}`)
  const serves = src.split('serve(').length - 1
  check(serves === 1, `${n} must contain exactly one serve( (found ${serves})`)
  const open = /\bserve\(\s*async\s*\(req\)\s*=>\s*\{/.exec(src)
  check(open !== null, `${n} handler must be serve(async (req) => {`)
  const body = open ? src.slice(open.index + open[0].length) : ''
  const GATE = new RegExp([
    isK
      ? new RegExp("^\\s*const authz = req\\.headers\\.get\\('Authorization'\\)\\s*;?\\s*" + esc(KTFF_CALLER) + '\\s*;?')
      : /^\s*const caller = await serviceCaller\(\s*req\.headers\.get\('Authorization'\),\s*Deno\.env\.get\('SUPABASE_SERVICE_ROLE_KEY'\)\s*\)\s*;?/,
    new RegExp('\\s*' + esc(ACCEPT_RULE) + `\\s*console\\.error\\('${n}: caller refused'\\)\\s*;?\\s*`),
    /return new Response\(\s*JSON\.stringify\(\{ ok: false, error: 'unauthorized' \}\),\s*/,
    /\{ status: 401, headers: \{ 'Content-Type': 'application\/json' \} \}\s*\)\s*;?\s*\}/,
  ].map(r => r.source).join(''))
  const m = GATE.exec(body)
  check(m !== null, `${n}: the first statements of the handler must be the serviceCaller gate (${ACCEPT_RULE}) returning 401, exactly as pinned in scripts/check-push-fn-auth.mjs`)
  const after = m ? body.slice(m[0].length) : body
  check(body.trimStart().startsWith(isK ? "const authz = req.headers.get('Authorization')" : 'const caller = await serviceCaller('),
    `${n}: the handler's first token must be the gate, before any createClient( / req.json( / .from( / fetch(`)
  check(fn.finalBody.test(after), `${n}: the final response must carry caller as the second key`)

  const responseWords = src.match(/\bResponse\b/g)?.length ?? 0
  check(responseWords === src.split('new Response(').length - 1, `${n}: every Response must be built as new Response( with a JSON.stringify( body (no Response.json, no aliasing)`)
  const bodies = stringifyArgs(src)
  const responses = src.split('new Response(').length - 1
  check(bodies.length === responses, `${n}: every new Response( must carry a JSON.stringify( body (${responses} responses, ${bodies.length} bodies)`)
  {
    for (const b of bodies) {
      const ids = b.replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, ' ').match(/[A-Za-z_$][\w$]*/g) ?? []
      const bad = ids.filter(x => !fn.allow.has(x))
      check(bad.length === 0, `${n}: a response body uses ${[...new Set(bad)].join(', ')}; only ${[...fn.allow].join(', ')} are allowed (no user counts, ${COUNT_KEYS.join('/')} stay in duty_push_runs)`)
      check(!/\.\.\./.test(b), `${n}: a response body must not spread an object`)
    }
  }
  if (n === 'ktff-follow-push') {
    check(src.includes("import { holdsServiceKey as probeServiceKey } from './secret-probe.ts'"), `${n}: must import the probe as: import { holdsServiceKey as probeServiceKey } from './secret-probe.ts'`)
    check(src.includes("const holdsServiceKey = (k: string) => probeServiceKey(Deno.env.get('SUPABASE_URL'), k)"),
      `${n}: holdsServiceKey must be exactly: const holdsServiceKey = (k: string) => probeServiceKey(Deno.env.get('SUPABASE_URL'), k)`)
    check((src.match(/\bholdsServiceKey\b/g) ?? []).length === 3, `${n}: holdsServiceKey must occur exactly three times (import alias, definition, the gate)`)
    check(src.indexOf('const holdsServiceKey') < src.indexOf('serve('), `${n}: holdsServiceKey must be defined outside the handler`)
    // Testers mode builds its HTTP answer only in testers.ts: index.ts may name exactly `testersResponse` (the import and ONE call, pinned),
    // and no other *Response helper (a wrapper could carry a body past the allow-list above).
    const names = (src.match(/\b\w*Response\b/g) ?? []).filter(x => x !== 'Response')
    check(names.length === 2 && names.every(x => x === 'testersResponse'), `${n}: only testersResponse may be a *Response name, exactly twice (import + one call); found ${names.join(', ')}`)
    const calls = src.match(/\btestersResponse\(/g) ?? []
    check(calls.length === 1 && /return testersResponse\(out, caller\)/.test(src), `${n}: expected exactly one call, pinned as: return testersResponse(out, caller)`)
    check(/const out = 'bad' in parsed \? badDryAnswer\(\) : await runTesters\(\{/.test(src), `${n}: out must be built as: 'bad' in parsed ? badDryAnswer() : await runTesters({ (index.ts builds no testers body)`)
  }
}

// ktff-follow-push/testers.ts holds the testers-mode HTTP body, so the same allow-list rule applies there: every JSON.stringify(
// argument uses only these identifiers (the one spread is `...a.body`), and every `body: {` literal of runTesters (and `counts`)
// carries only these keys. A key outside the set (a user count, an id) fails here.
const TESTERS_STRINGIFY = new Set(['a', 'body', 'caller'])
const TESTERS_KEYS = new Set(['ok', 'outcome', 'send_window', 'quiet_now', 'testers_listed', 'testers_matched', 'tokens', 'fixture', 'home', 'away',
  'kickoff_local', 'previews', 'push_attempted', 'push_ok', 'push_errors', 'error_kinds'])
{
  const n = 'ktff-follow-push/testers.ts'
  const raw = readFileSync(new URL(`../supabase/functions/${n}`, import.meta.url), 'utf8')
  const src = raw.replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ' ')
  const sb = stringifyArgs(raw)
  check(sb.length === 1, `${n}: expected exactly one JSON.stringify( (testersResponse), found ${sb.length}`)
  for (const b of sb) {
    const bad = (b.match(/[A-Za-z_$][\w$]*/g) ?? []).filter(x => !TESTERS_STRINGIFY.has(x))
    check(bad.length === 0, `${n}: a response body uses ${[...new Set(bad)].join(', ')}; only ${[...TESTERS_STRINGIFY].join(', ')} are allowed`)
    check(!/\.\.\.(?!\s*a\.body\b)/.test(b), `${n}: a response body may spread only a.body`)
  }
  // The two literals that carry preview text / the push message, pinned exactly (whitespace-normalised, string values blanked): the preview
  // list is the only user-derived text in an HTTP answer, so it may hold label, language, title, body and nothing else.
  const norm = s => s.replace(/\s+/g, ' ').trim()
  const pushLit = (re, what) => {
    const hits = [...src.matchAll(re)]
    check(hits.length === 1, `${n}: expected exactly one ${what}, found ${hits.length}`)
    return hits[0] ? norm(hits[0][0]) : ''
  }
  const previewLit = pushLit(/\bpreviews\.push\(\{[^}]*\}\)/g, 'previews.push({ ... })')
  check(previewLit === 'previews.push({ label: labelOf(i), language: langOf(p.preferred_language), title, body: m.body })',
    `${n}: the previews.push literal must be exactly label, language, title, body (found: ${previewLit})`)
  const msgLit = pushLit(/\bmessages\.push\(\{[^}]*\}\)/g, 'messages.push({ ... })')
  check(msgLit === "messages.push({ to: p.push_token, title, body: m.body, data, sound: , channelId: })",
    `${n}: the messages.push literal must be exactly to, title, body, data, sound, channelId (found: ${msgLit})`)
  const methods = [...src.matchAll(/\bpreviews\.(\w+)/g)].map(x => x[1])
  check(methods.length === 1 && methods[0] === 'push', `${n}: previews may only be touched by its one .push( (found .${methods.join(', .')})`)
  // Every other `body:` must be an object literal (or the TestersAnswer type), never a variable or call.
  const rest = src.replace(/\b(?:previews|messages)\.push\(\{[^}]*\}\)/g, ' ')
  const loose = [...rest.matchAll(/\bbody:\s*([^\s{]\S*)/g)].map(x => x[1]).filter(v => !/^(string;?|Record<string,)$/.test(v))
  check(loose.length === 0, `${n}: every body: must be an object literal, found body: ${loose.join(', body: ')}`)
  const literals = []
  for (const m of src.matchAll(/(?:\bbody:|\bcounts =)\s*\{/g)) {
    let i = m.index + m[0].length, depth = 1
    const start = i - 1
    while (i < src.length && depth > 0) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; i++ }
    literals.push(src.slice(start, i))
  }
  check(literals.length >= 6, `${n}: expected the runTesters body literals, found ${literals.length}`)
  for (const lit of literals) {
    const keys = [...lit.matchAll(/(?<![?.\w])([A-Za-z_]\w*)\s*:(?!:)/g)].map(x => x[1])
      .concat([...lit.matchAll(/[{,]\s*([A-Za-z_]\w*)\s*(?=[,}])/g)].map(x => x[1]))
    const bad = keys.filter(k => !TESTERS_KEYS.has(k))
    check(bad.length === 0, `${n}: a body literal has key ${[...new Set(bad)].join(', ')}; only ${[...TESTERS_KEYS].join(', ')} are allowed (no user counts or ids)`)
    const spreads = [...lit.matchAll(/\.\.\.\s*(\w+|\()/g)].map(x => x[1]).filter(x => x !== 'counts' && x !== '(')
    check(spreads.length === 0, `${n}: a body literal spreads ${spreads.join(', ')}; only counts and the quiet_now conditional are allowed`)
  }
}

// ktff-follow-push/secret-probe.ts: the one place an sb_secret_ key is asked "does the database map you to service_role?".
{
  const n = 'ktff-follow-push/secret-probe.ts'
  const raw = readFileSync(new URL(`../supabase/functions/${n}`, import.meta.url), 'utf8')
  const src = raw.replace(/('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, s) => s ?? ' ')
  check(src.includes('`${url}/rest/v1/ktff_follow_runs?select=id&limit=0`'), `${n}: probe URL must be ` + '`${url}/rest/v1/ktff_follow_runs?select=id&limit=0`')
  check(src.includes('headers: { apikey: k }'), `${n}: probe headers must be { apikey: k }`)
  check(!/authorization/i.test(src), `${n}: probe must send no Authorization header`)
  check(src.includes('return r.status === 200'), `${n}: probe must return r.status === 200`)
  check(!/\br\.ok\b/.test(src), `${n}: probe must not use r.ok`)
  check(src.includes('AbortSignal.timeout(10000)'), `${n}: probe must carry AbortSignal.timeout(10000)`)
  check(src.includes('await r.body?.cancel()'), `${n}: probe must cancel the body`)
  check(!/catch/.test(src), `${n}: probe must not catch (a throw fails closed in secretKeyCaller)`)
  // Only a key the database maps to service_role may read ktff_follow_runs: RLS on, no policy, no grant to anon/authenticated/public, anywhere.
  const mdir = new URL('../supabase/migrations/', import.meta.url)
  const sqls = readdirSync(mdir).filter(f => f.endsWith('.sql')).map(f => [f, readFileSync(new URL(f, mdir), 'utf8')])
  check(sqls.some(([, x]) => /ALTER TABLE public\.ktff_follow_runs\s+ENABLE ROW LEVEL SECURITY;/.test(x)), `${n}: no migration enables RLS on ktff_follow_runs`)
  // Supabase default privileges give anon/authenticated ALL on every new public table, so "no GRANT" alone proves nothing: a REVOKE must remove it.
  const revokes = sqls.flatMap(([f, x]) => [...x.matchAll(/\bREVOKE\s+ALL(?:\s+PRIVILEGES)?\s+ON\s+(?:TABLE\s+)?([^;]*?)\s+FROM\s+([^;]*);/gi)].map(m => ({ f, on: m[1], from: m[2] })))
  const revokeOk = revokes.filter(r => /\bpublic\.ktff_follow_runs\b/i.test(r.on) && /\banon\b/i.test(r.from) && /\bauthenticated\b/i.test(r.from))
  check(revokeOk.length > 0, `${n}: no migration has REVOKE ALL ON public.ktff_follow_runs FROM anon, authenticated; REVOKE statements found: ${revokes.length ? revokes.map(r => `${r.f}: ON ${r.on.replace(/\s+/g, ' ')} FROM ${r.from.replace(/\s+/g, ' ')}`).join(' | ') : 'none'}`)
  const grants = sqls.flatMap(([f, x]) => [...x.matchAll(/\bGRANT\b[^;]*?\bON\s+(?:TABLE\s+)?[^;]*?\bpublic\.ktff_follow_runs\b[^;]*?\bTO\s+([^;]*);/gi)].filter(g => /\b(anon|authenticated|public)\b/i.test(g[1])).map(g => f))
  check(grants.length === 0, `ktff_follow_runs is granted to anon/authenticated/public in ${grants.join(', ')}`)
  const pols = sqls.filter(([, x]) => /CREATE\s+POLICY[^;]*ON\s+(?:ONLY\s+)?(?:public\.)?ktff_follow_runs\b/i.test(x)).map(([f]) => f)
  check(pols.length === 0, `ktff_follow_runs has a CREATE POLICY in ${pols.join(', ')}`)
}

if (problems.length) {
  console.error('push function auth check FAILED:')
  for (const p of problems) console.error('  ✗ ' + p)
  process.exit(1)
}
console.log(`push function auth check: OK (${FNS.length} functions: verify_jwt, gate pinned first in handler, response bodies on an allow-list, no counts; ktff-follow-push also accepts an sb_secret_ key via its pinned probe on a service_role-only table)`)
