#!/usr/bin/env node
// ─── getadaapp.com deploy guard ──────────────────────────────────────────────
//
//   npm run web:check           # exit 1 if a deploy would break a store URL
//   npm run web:check -- --self # prove every failure path is reachable
//
// ─── THE OUTAGE THIS EXISTS TO PREVENT ──────────────────────────────────────
//
// `wrangler deploy` uploads the ENTIRE assets directory as the Worker's manifest.
// It is not a merge — the manifest is REPLACED. So a deploy from a ./web that is
// missing support.html silently removes that page from the manifest, and because
// `not_found_handling` is "none" the /support route then falls THROUGH to Vercel,
// which answers with a Next.js 404.
//
// getadaapp.com/support is the App Store SUPPORT URL and getadaapp.com/privacy is
// the PRIVACY URL, registered with both stores. So the failure is a store-listing
// outage that presents as an ordinary 404 page — nothing about it looks like a
// deploy problem, and nobody is watching that URL.
//
// Same shape and same reason as the `npm run ota` wrapper: `wrangler deploy`, like
// `eas update`, bundles the WORKING TREE and has no lifecycle hook, so a wrapper is
// the only place a guard can stand.
//
// ─── WHY IT ALSO READS wrangler.jsonc ───────────────────────────────────────
//
// Dropping a ROUTE takes the same page down as deleting the file, and so does
// flipping not_found_handling. All three asset settings were measured against the
// live site by curl on 2026-08-30 before this project moved into the repo:
//
//   exact page routes, no catch-all →  /privacyzz falls through to Vercel, and
//                                     /logo.png is served by Vercel, not by us
//   not_found_handling: "none"     →  that fall-through happens at all
//   html_handling: auto-trailing-slash → /privacy/ 308s to /privacy
//
// A changed setting is invisible until production, which is exactly the kind of
// thing this repo insists on asserting rather than remembering.

import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// Every page the Worker must keep serving, and what it is registered as.
const REQUIRED_PAGES = [
  { file: 'privacy.html', route: 'getadaapp.com/privacy', role: 'App Store + Play PRIVACY URL' },
  { file: 'support.html', route: 'getadaapp.com/support', role: 'App Store SUPPORT URL' },
  { file: 'delete-account.html', route: 'getadaapp.com/delete-account', role: 'Play DELETE-ACCOUNT URL' },
]

// The only wildcards the Worker may own (worker/index.js): /o/<code> order verification and /r/<code> rental-firm QR.
const ORDER_ROUTE = 'getadaapp.com/o/*'
const RENTAL_ROUTE = 'getadaapp.com/r/*'

// Cloudflare route patterns are LITERAL host+path with `*` as the only wildcard: getadaapp.com/r/* matches paths that start with
// "/r/" and nothing else — not /ru, not /ro/x, and not a bare /r (that one falls through to Vercel, which is fine).
function routeMatches(pattern, host, path) {
  const re = new RegExp('^' + pattern.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')
  return re.test(host + path)
}

// Two patterns overlap when some URL matches both. Only trailing-`*` or exact patterns are supported (anything else is reported).
function routeOverlap(a, b) {
  const stem = p => (p.endsWith('*') ? p.slice(0, -1) : p)
  const wild = p => p.endsWith('*')
  if (!wild(a) && !wild(b)) return a === b
  if (wild(a) && wild(b)) return stem(a).startsWith(stem(b)) || stem(b).startsWith(stem(a))
  const [w, e] = wild(a) ? [a, b] : [b, a]
  return e.startsWith(stem(w))
}

// ada-web (Vercel) is the site behind every path the Worker does not own. It must serve NOTHING under /r/, or a clash would be
// resolved silently by whichever one wins. Facts are read here; check() judges them. Absent on this Mac (CI) = skip, not pass.
const ADA_WEB_DIR = process.env.ADA_WEB_DIR || join(homedir(), 'ada-web')
function readAdaWeb(dir) {
  if (!existsSync(dir)) return { present: false, dir }
  const app = join(dir, 'app')
  const dirs = p => (existsSync(p) ? readdirSync(p, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name) : [])
  const topDirs = dirs(app)
  const groupDirs = topDirs.filter(d => /^\(.+\)$/.test(d))
  const rFolders = []
  if (topDirs.includes('r')) rFolders.push('app/r')
  for (const g of groupDirs) if (dirs(join(app, g)).includes('r')) rFolders.push(`app/${g}/r`)
  const publicR = existsSync(join(dir, 'public', 'r'))
  const cfgFiles = readdirSync(dir).filter(f => /^next\.config\./.test(f))
  const cfgText = cfgFiles.map(f => readFileSync(join(dir, f), 'utf8')).join('\n')
  const cfgMentions = /['"`]\/r(?:\/|['"`:*])/.test(cfgText)
  const dynamicTop = topDirs.filter(d => /^\[.+\]$/.test(d))
  const localesPath = join(app, '_lib', 'locales.ts')
  const localesSrc = existsSync(localesPath) ? readFileSync(localesPath, 'utf8') : null
  const arr = localesSrc?.match(/LOCALES\s*=\s*\[([^\]]*)\]/)?.[1]
  const locales = arr === undefined ? null : [...arr.matchAll(/['"]([^'"]+)['"]/g)].map(m => m[1])
  return { present: true, dir, topDirs, groupDirs, rFolders, publicR, cfgFiles, cfgMentions, dynamicTop, locales }
}

const EXPECTED_ASSETS = {
  directory:           './web',
  html_handling:       'auto-trailing-slash',
  not_found_handling:  'none',
}

// jsonc → json. String-aware, so a `//` inside a value is not treated as a comment.
function stripJsonComments(text) {
  let out = '', i = 0, inStr = false
  while (i < text.length) {
    const c = text[i]
    if (inStr) {
      out += c
      if (c === '\\') { out += text[i + 1] ?? ''; i += 2; continue }
      if (c === '"') inStr = false
      i++; continue
    }
    if (c === '"') { inStr = true; out += c; i++; continue }
    if (text.startsWith('//', i)) { while (i < text.length && text[i] !== '\n') i++; continue }
    if (text.startsWith('/*', i)) { i = text.indexOf('*/', i); i = i < 0 ? text.length : i + 2; continue }
    out += c; i++
  }
  return out
}

// The world the checks run against. Real mode reads disk; --self injects mutations,
// which is what makes every failure path provably reachable rather than assumed.
function readWorld() {
  const cfgRaw = readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8')
  const cfg = JSON.parse(stripJsonComments(cfgRaw))
  const dir = cfg.assets?.directory ?? './web'
  const pages = {}
  for (const { file } of REQUIRED_PAGES) {
    const p = join(ROOT, dir, file)
    pages[file] = existsSync(p) && statSync(p).isFile()
      ? readFileSync(p, 'utf8')
      : null
  }
  const mainPath = cfg.main ? join(ROOT, cfg.main) : null
  const worker = mainPath && existsSync(mainPath) && statSync(mainPath).isFile() ? readFileSync(mainPath, 'utf8') : null
  return { cfg, pages, worker, adaWeb: readAdaWeb(ADA_WEB_DIR), match: routeMatches }
}

function check(world, log = console.log) {
  const { cfg, pages } = world
  const problems = []

  // ── the pages themselves ──
  for (const { file, route, role } of REQUIRED_PAGES) {
    const body = pages[file]
    if (body === null) {
      problems.push(`${file} is MISSING from the assets directory — ${route} would 404 (${role})`)
      log(`    ✗ ${file.padEnd(14)} MISSING`)
      continue
    }
    if (body.trim().length === 0) {
      problems.push(`${file} is EMPTY — ${route} would serve a blank page (${role})`)
      log(`    ✗ ${file.padEnd(14)} EMPTY`)
      continue
    }
    // A file can exist and be non-empty and still not be a page — a truncated write,
    // a stray editor swap file, a merge conflict marker.
    if (!/<html[\s>]/i.test(body) || !/<\/html>/i.test(body)) {
      problems.push(`${file} does not look like a complete HTML document (no <html>…</html>)`)
      log(`    ✗ ${file.padEnd(14)} NOT A COMPLETE HTML DOCUMENT (${body.length} chars)`)
      continue
    }
    if (/^<{7}|^>{7}|^={7}/m.test(body)) {
      problems.push(`${file} contains a merge conflict marker`)
      log(`    ✗ ${file.padEnd(14)} MERGE CONFLICT MARKER`)
      continue
    }
    log(`    ✓ ${file.padEnd(14)} ${String(body.length).padStart(6)} chars  → ${route}`)
  }

  // ── the three asset settings, each with a measured production consequence ──
  for (const [k, want] of Object.entries(EXPECTED_ASSETS)) {
    const got = cfg.assets?.[k]
    if (got !== want) {
      problems.push(`assets.${k} is ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`)
      log(`    ✗ assets.${k} = ${JSON.stringify(got)}  (expected ${JSON.stringify(want)})`)
    } else {
      log(`    ✓ assets.${k} = ${JSON.stringify(want)}`)
    }
  }

  // ── routes: DERIVED, not a name lookup. Print what is there and count it, so a
  //    THIRD route (a wildcard, say) fails just as loudly as a missing one: a
  //    wildcard pulls every Vercel-served path on the zone into the Worker, and the
  //    Worker would answer 404 for each one it has no asset for.
  const routes = (cfg.routes ?? []).map(r => (typeof r === 'string' ? r : r.pattern))
  log(`    · routes declared (${routes.length}): ${routes.join(', ') || '(none)'}`)
  const wanted = [...REQUIRED_PAGES.map(p => p.route), ORDER_ROUTE, RENTAL_ROUTE]
  const missing = wanted.filter(r => !routes.includes(r))
  const extra   = routes.filter(r => !wanted.includes(r))
  if (routes.length !== wanted.length || missing.length || extra.length) {
    if (missing.length) problems.push(`route(s) missing from wrangler.jsonc: ${missing.join(', ')}`)
    if (extra.length)   problems.push(`unexpected route(s): ${extra.join(', ')} — a wildcard would shadow Vercel-served paths like /logo.png (only ${ORDER_ROUTE} and ${RENTAL_ROUTE} are allowed)`)
    log(`    ✗ expected exactly ${wanted.length}: ${wanted.join(', ')}`)
  } else {
    log(`    ✓ exactly the ${wanted.length} expected routes (3 pages + ${ORDER_ROUTE} + ${RENTAL_ROUTE}, no other wildcard)`)
  }

  // ── route clashes: no two Worker routes may match the same URL ──
  const unsupported = routes.filter(r => r.split('*').length > 2 || (r.includes('*') && !r.endsWith('*')))
  if (unsupported.length) {
    problems.push(`route pattern(s) with a non-trailing or repeated * are not supported by the clash check: ${unsupported.join(', ')}`)
    log(`    ✗ unsupported route pattern(s): ${unsupported.join(', ')}`)
  }
  const clashes = []
  for (let i = 0; i < routes.length; i++) for (let j = i + 1; j < routes.length; j++) if (routeOverlap(routes[i], routes[j])) clashes.push(`${routes[i]} <-> ${routes[j]}`)
  if (clashes.length) {
    problems.push(`overlapping Worker routes: ${clashes.join('; ')}`)
    log(`    ✗ overlapping routes: ${clashes.join('; ')}`)
  } else {
    log(`    ✓ no two of the ${routes.length} routes overlap: ${routes.join(' | ')}`)
  }

  // ── the matcher itself: a literal prefix, so /r/* must not swallow /ru or /ro (positive control first) ──
  const match = world.match ?? routeMatches
  const controls = [
    ['/r/X', true], ['/r/ABCD2345XY', true], ['/r/ABCD2345XY.png', true],
    ['/ru', false], ['/ru/X', false], ['/ro/x', false], ['/r', false], ['/rental/X', false],
  ]
  const bad = controls.filter(([p, want]) => match(RENTAL_ROUTE, 'getadaapp.com', p) !== want)
  if (bad.length) {
    problems.push(`route matcher disagrees with Cloudflare's literal patterns for ${RENTAL_ROUTE}: ${bad.map(([p, w]) => `${p} should ${w ? '' : 'not '}match`).join(', ')}`)
    log(`    ✗ matcher controls: ${bad.map(([p]) => p).join(', ')}`)
  } else {
    log(`    ✓ matcher: ${RENTAL_ROUTE} matches ${controls.filter(c => c[1]).map(c => c[0]).join(', ')}; does not match ${controls.filter(c => !c[1]).map(c => c[0]).join(', ')}`)
  }

  // ── ada-web must serve nothing under /r/ ──
  const aw = world.adaWeb
  if (!aw || !aw.present) {
    log(`    · ada-web not present at ${aw?.dir ?? ADA_WEB_DIR}: /r/ clash check SKIPPED (not a pass; run on the Mac that has ~/ada-web)`)
  } else {
    const found = []
    if (aw.rFolders.length) found.push(`route folder ${aw.rFolders.join(', ')}`)
    if (aw.publicR) found.push('public/r')
    if (aw.cfgMentions) found.push(`${aw.cfgFiles.join(', ')} mentions /r/ (rewrite or redirect)`)
    if (aw.locales === null) found.push('cannot read LOCALES from app/_lib/locales.ts (the [lang] segment could take "r")')
    else if (aw.locales.includes('r')) found.push('[lang] accepts "r"')
    if (found.length) {
      problems.push(`ada-web would serve /r/: ${found.join('; ')} (${aw.dir})`)
      log(`    ✗ ada-web serves /r/: ${found.join('; ')}`)
    } else {
      log(`    ✓ ada-web (${aw.dir}) serves nothing under /r/: top-level app dirs [${aw.topDirs.join(', ')}] (route groups: ${aw.groupDirs.join(', ') || 'none'}) have no r folder; public/r absent; ${aw.cfgFiles.join(', ') || 'no next.config'} has no /r/ rewrite or redirect; [lang] values = [${aw.locales.join(', ')}] (no "r"); dynamic top-level segments: ${aw.dynamicTop.join(', ') || 'none'}`)
    }
  }

  // ── the order-verify Worker script (static checks on its source) ──
  const w = world.worker
  if (!cfg.main || w === null) {
    problems.push(`wrangler.jsonc "main" is ${JSON.stringify(cfg.main)} / script file missing — /o/* would have no handler`)
    log('    ✗ main script MISSING')
  } else {
    log(`    ✓ main script ${cfg.main} (${w.length} chars)`)
    const asserts = [
      ['assets binding ASSETS in wrangler.jsonc', cfg.assets?.binding === 'ASSETS',
        'assets.binding must be "ASSETS" — without it the script cannot fall through to the static pages'],
      ['run_worker_first absent (assets-first keeps the store pages off the Worker)', cfg.assets?.run_worker_first === undefined,
        'assets.run_worker_first must not be set — it would route /privacy, /support through the Worker script'],
      ['falls through to env.ASSETS.fetch(request) for non-/o paths',
        /if\s*\(\s*!m\s*\)\s*return\s+env\.ASSETS\.fetch\(request\)/.test(w),
        'worker must hand every non-/o/ request to env.ASSETS.fetch(request) unchanged'],
      ['sets X-Robots-Tag noindex', /'X-Robots-Tag'\s*:\s*'noindex, nofollow'/.test(w), "worker must send X-Robots-Tag: noindex, nofollow"],
      ['sets Cache-Control no-store', /'Cache-Control'\s*:\s*'no-store'/.test(w), 'worker must send Cache-Control: no-store (order data, per-view counter)'],
      ['escapes RPC fields (partner_name, line name)',
        /esc\(\s*r\.partner_name\s*\)/.test(w) && /esc\(\s*l\.l\s*\)/.test(w),
        'partner_name and line text from the RPC must go through esc() — HTML injection'],
      ['no innerHTML/outerHTML/insertAdjacentHTML/document.write (client renders RPC data via textContent)',
        !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(w) && /textContent/.test(w),
        'worker must never use innerHTML-style sinks; the inline script builds DOM with textContent'],
      ['CSP: nonce script-src, no unsafe-inline for scripts, connect-src self',
        /script-src 'nonce-\$\{nonce\}'/.test(w) && /connect-src 'self'/.test(w) && !/script-src[^`"]*unsafe-inline/.test(w),
        "CSP must allow scripts only by per-response nonce and connect only to 'self'"],
      ['/r/ handler is wired before the /o/ match and never counts HEAD or bots',
        /startsWith\('\/r\/'\)\)\s*return\s+handleRental/.test(w) && /method\s*!==\s*'GET'\s*\|\|[^\n]*BOT_UA\.test\(ua\)/.test(w),
        'worker must route /r/ to handleRental and skip the scan RPC for non-GET and bot requests'],
      ['ratelimit namespace ids are unique',
        new Set((cfg.ratelimits ?? []).map(r => r.namespace_id)).size === (cfg.ratelimits ?? []).length && (cfg.ratelimits ?? []).some(r => r.name === 'QR_RATE_LIMITER'),
        'each ratelimits entry needs its own namespace_id, and QR_RATE_LIMITER (scans) must exist separately from PIN_RATE_LIMITER'],
      ['bot user-agents refused on the /check endpoint (no RPC)',
        /BOT_UA\.test/.test(w) && /whatsapp/i.test(w) && /status:\s*'bot'/.test(w),
        'the /check endpoint must refuse link-preview/crawler UAs (WhatsApp etc.) before calling the RPC'],
    ]
    for (const [name, ok, why] of asserts) {
      if (ok) log(`    ✓ ${name}`)
      else { problems.push(why); log(`    ✗ ${name}`) }
    }
  }

  return problems
}

// ─── --self: prove each failure path is REACHABLE ────────────────────────────
// A guard nobody has watched fail is a decoration. Each case below mutates a copy
// of the REAL world and asserts (a) the mutation actually landed, and (b) the check
// noticed. Assertion (a) is not ceremony: a "break" that silently fails to apply
// produces a green run that reads exactly like a dead check — this repo has already
// lost an afternoon to precisely that.
function self() {
  const real = readWorld()
  const quiet = () => {}
  const base = check(real, quiet)
  if (base.length) {
    console.error('  --self cannot run: the REAL world is already failing.')
    for (const p of base) console.error('    • ' + p)
    return 1
  }
  console.log('  baseline: the real world PASSES, so any red below is caused by the mutation\n')

  const clone = () => ({ cfg: JSON.parse(JSON.stringify(real.cfg)), pages: { ...real.pages }, worker: real.worker, adaWeb: real.adaWeb, match: real.match })
  const cases = [
    ['support.html deleted', w => { w.pages['support.html'] = null },
                             w => w.pages['support.html'] === null],
    ['privacy.html deleted', w => { w.pages['privacy.html'] = null },
                             w => w.pages['privacy.html'] === null],
    ['support.html emptied', w => { w.pages['support.html'] = '' },
                             w => w.pages['support.html'] === ''],
    ['privacy.html truncated mid-document', w => { w.pages['privacy.html'] = real.pages['privacy.html'].slice(0, 400) },
                             w => w.pages['privacy.html'].length === 400],
    ['merge conflict marker in privacy.html', w => { w.pages['privacy.html'] = '<html>\n<<<<<<< HEAD\n</html>' },
                             w => w.pages['privacy.html'].includes('<<<<<<<')],
    ['not_found_handling flipped to 404-page', w => { w.cfg.assets.not_found_handling = '404-page' },
                             w => w.cfg.assets.not_found_handling === '404-page'],
    ['html_handling flipped', w => { w.cfg.assets.html_handling = 'none' },
                             w => w.cfg.assets.html_handling === 'none'],
    ['assets.directory repointed', w => { w.cfg.assets.directory = './public' },
                             w => w.cfg.assets.directory === './public'],
    ['/support route dropped', w => { w.cfg.routes = w.cfg.routes.filter(r => !r.pattern.endsWith('/support')) },
                             w => !w.cfg.routes.some(r => r.pattern.endsWith('/support'))],
    ['/o/* route dropped', w => { w.cfg.routes = w.cfg.routes.filter(r => r.pattern !== ORDER_ROUTE) },
                             w => !w.cfg.routes.some(r => r.pattern === ORDER_ROUTE)],
    ['main script removed from config', w => { delete w.cfg.main; w.worker = null },
                             w => w.cfg.main === undefined && w.worker === null],
    ['assets binding removed', w => { delete w.cfg.assets.binding },
                             w => w.cfg.assets.binding === undefined],
    ['run_worker_first enabled', w => { w.cfg.assets.run_worker_first = true },
                             w => w.cfg.assets.run_worker_first === true],
    ['worker no longer falls through to ASSETS', w => { w.worker = real.worker.replace('return env.ASSETS.fetch(request)', "return new Response('x')") },
                             w => !w.worker.includes('env.ASSETS.fetch(request)')],
    ['worker drops noindex header', w => { w.worker = real.worker.replaceAll('noindex, nofollow', 'all') },
                             w => !w.worker.includes('noindex, nofollow')],
    ['worker drops no-store', w => { w.worker = real.worker.replaceAll("'no-store'", "'max-age=60'") },
                             w => !w.worker.includes("'no-store'")],
    ['worker stops escaping partner_name', w => { w.worker = real.worker.replace('esc(r.partner_name)', 'r.partner_name') },
                             w => !w.worker.includes('esc(r.partner_name)')],
    ['worker stops escaping dish name', w => { w.worker = real.worker.replace('esc(l.l)', 'l.l') },
                             w => !w.worker.includes('esc(l.l)')],
    ['worker uses innerHTML', w => { w.worker = real.worker.replace("box.textContent=''", "box.innerHTML=''") },
                             w => w.worker.includes('innerHTML')],
    ['CSP allows unsafe-inline scripts', w => { w.worker = real.worker.replace("script-src 'nonce-${nonce}'", "script-src 'unsafe-inline'") },
                             w => !w.worker.includes("script-src 'nonce-${nonce}'")],
    ['bot check removed', w => { w.worker = real.worker.replaceAll('BOT_UA.test', 'NOBOT.test') },
                             w => !w.worker.includes('BOT_UA.test')],
    ['/r/* route dropped', w => { w.cfg.routes = w.cfg.routes.filter(r => r.pattern !== RENTAL_ROUTE) },
                             w => !w.cfg.routes.some(r => r.pattern === RENTAL_ROUTE)],
    ['overlapping route /r/ABC* added', w => { w.cfg.routes.push({ pattern: 'getadaapp.com/r/ABC*', zone_name: 'getadaapp.com' }) },
                             w => w.cfg.routes.some(r => r.pattern === 'getadaapp.com/r/ABC*'), /overlapping Worker routes: getadaapp\.com\/r\/\* <-> getadaapp\.com\/r\/ABC\*/],
    ['matcher treats /r/* as a bare prefix (/ru matches)', w => { w.match = (p, h, path) => (h + path).startsWith(p.replace(/\*$/, '').replace(/\/$/, '')) },
                             w => w.match(RENTAL_ROUTE, 'getadaapp.com', '/ru') === true],
    ['ada-web gains app/r', w => { w.adaWeb = { ...real.adaWeb, present: true, dir: '(mutation)', topDirs: ['r'], groupDirs: [], rFolders: ['app/r'], publicR: false, cfgFiles: [], cfgMentions: false, dynamicTop: [], locales: ['tr', 'en'] } },
                             w => w.adaWeb.rFolders.length === 1],
    ['ada-web [lang] accepts "r"', w => { w.adaWeb = { present: true, dir: '(mutation)', topDirs: [], groupDirs: [], rFolders: [], publicR: false, cfgFiles: [], cfgMentions: false, dynamicTop: ['[lang]'], locales: ['tr', 'r'] } },
                             w => w.adaWeb.locales.includes('r')],
    ['worker stops excluding bots from the count', w => { w.worker = real.worker.replace(' || BOT_UA.test(ua) ||', ' ||') },
                             w => !w.worker.includes('BOT_UA.test(ua)')],
    ['other wildcard route added', w => { w.cfg.routes.push({ pattern: 'getadaapp.com/*', zone_name: 'getadaapp.com' }) },
                             w => w.cfg.routes.some(r => r.pattern.endsWith('/*'))],
  ]

  let bad = 0
  for (const [name, mutate, landed, mustSay] of cases) {
    const w = clone()
    mutate(w)
    if (!landed(w)) {                       // (a) did the break actually happen?
      console.error(`    ✗ ${name.padEnd(40)} MUTATION DID NOT LAND — the test is broken, not the guard`)
      bad++; continue
    }
    const found = check(w, quiet)           // (b) did the guard notice?
    if (!found.length) {
      console.error(`    ✗ ${name.padEnd(40)} mutation landed but the guard stayed GREEN`)
      bad++; continue
    }
    if (mustSay && !found.some(f => mustSay.test(f))) {
      console.error(`    ✗ ${name.padEnd(40)} red, but not for the expected reason: ${found.join(' | ')}`)
      bad++; continue
    }
    console.log(`    ✓ ${name.padEnd(40)} red: ${mustSay ? found.find(f => mustSay.test(f)) : found[0]}`)
  }
  console.log(`\n  ${cases.length - bad}/${cases.length} failure paths reachable`)
  return bad === 0 ? 0 : 1
}

// ─── main ────────────────────────────────────────────────────────────────────
const isSelf = process.argv.includes('--self')
console.log('getadaapp.com deploy guard')
console.log('  scope: the WORKING TREE that `wrangler deploy` would upload — not git HEAD\n')

if (isSelf) {
  const code = self()
  console.log(code === 0
    ? '\n  --self PASS — every failure path goes red.'
    : '\n  --self FAIL — a failure path is unreachable. Fix the guard.')
  process.exit(code)
}

const problems = check(readWorld())
if (!problems.length) {
  console.log('\n  PASS — both store-registered pages would be served, settings unchanged.')
  console.log('  REMINDER: this checks the FILES, not the deploy. Verify both URLs after `wrangler deploy`.')
  process.exit(0)
}
console.error('\n  FAIL — this deploy would break a store-registered URL.')
for (const p of problems) console.error('    • ' + p)
console.error('\n  wrangler deploy REPLACES the asset manifest; it does not merge.')
console.error('  Fix ./web or wrangler.jsonc. Do not deploy past this.')
process.exit(1)
