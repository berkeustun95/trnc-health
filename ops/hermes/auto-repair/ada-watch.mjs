#!/usr/bin/env node
// ─── ADA auto-repair watcher (runs on Hermes as root, from ada-watch.service every 15 min) ────
//
//   ada-watch.mjs tick               one pass (only under systemd: the token comes from the unit's credential)
//   ada-watch.mjs fake [<check>]     root only: sends the four message types to Berke's phone, each marked TEST;
//                                    the repair is stubbed (no ada-team, no claude, no re-run, no GitHub write, no state)
//   ada-watch.mjs status             root only: state summary, no secrets
//   ada-watch.mjs selftest           offline
//
// Installed root-owned 0644 under /usr/local/lib/ada-watch/ with its own copies of the checker and libs: root never executes
// or reads config from /home/adateam or /home/hermes except the three things named below (the job output of its own repair
// call, the usage JSON that call wrote, Telegram's allowlist line). Decisions live in watch-core.mjs.
//   * GitHub: node fetch, the token only in an Authorization header to api.github.com (never argv, never the journal; a
//     redirect to the log host is followed by hand WITHOUT the header).
//   * Repair: `/usr/sbin/runuser -u adateam -- /usr/local/bin/ada-team repair "<fixed template>"` with a clean env.
//   * Telegram: `hermes send` as user hermes, to the single TELEGRAM_ALLOWED_USERS id of the gateway.
//   * Hourly pass (since 2026-12-03, moved off the Mac): feed freshness + missed Hermes timer slots + a heartbeat dispatch of
//     hermes-watch-heartbeat.yml (the only workflow it may dispatch, every 6 h at most), and the status note in LOG_DIR.
import { execFileSync, execFile } from 'node:child_process'
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, openSync, closeSync, fstatSync, readSync, constants,
  readdirSync, statSync, unlinkSync, chmodSync, appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  REPO, LOG_DIR, CHECKS, CHECK_NAMES, WORKFLOW_CHECKS, LIMITS, isCountedFailure, runUrl, buildRequest, parseRepairOutput, parsePrNumber,
  verifyPr, prUrl, parseUsage, usageLine, usageReport, classifyFreshness, newState, trimState, decideRepair, M, TEST_PREFIX, guard, field, selfTest,
  fmtFeed as fmtFeedRow, NOTE_FILE, NOTE_NAME, HEARTBEAT_PATH, HEARTBEAT_BODY, writeAllowed, noteText, slotWorkflows, slotRunsSince, slotSinceMs, loadSlotFile, missedPass,
} from './watch-core.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const STATE_DIR = '/var/lib/ada-watch'
const STATE_FILE = `${STATE_DIR}/state.json`
const USAGE_LOG = `${STATE_DIR}/usage.log`
const USAGE_REPORT_DIR = LOG_DIR   // root-owned, 0644 files: root never writes into /home/adateam
const CHECKER = join(HERE, 'check-feed-freshness.mjs')
const JOBS_DIR = '/home/adateam/ada-jobs'
const HERMES_ENV = '/home/hermes/.hermes/.env'
// Root spawns every child by ABSOLUTE path (Node resolves a bare name through options.env.PATH, and a PATH that reaches a
// directory hermes or adateam can write would be root code execution). No PATH given to a child contains /home.
const RUNUSER = '/usr/sbin/runuser', PGREP = '/usr/bin/pgrep'
const ROOT_PATH = '/usr/local/bin:/usr/bin:/bin'
const CLEAN_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
const iso = ms => new Date(ms).toISOString()
const sleep = ms => new Promise(ok => setTimeout(ok, ms))

// ═══ the engine: every effect goes through `d`, so the tests run it with fakes ═══
// d: now() sleep(ms) listRuns(check) getRun(id) rerunFailed(id) getPr(n) fetchLogs(check, runId) runFreshness() busy() send(text)
//    repair(request) recordUsage(entry) save(state) log(line) slots() slotRuns(workflow, sinceMs) heartbeat() writeNote(text)
export async function tick(d, st) {
  const now = () => d.now()
  const remove = (it) => { st.pending = st.pending.filter(x => x !== it) }
  const say = async (text) => { try { return await d.send(guard(text)) } catch (e) { d.log(`send failed: ${e.message}`); return false } }
  const once = (key) => { st.msg[key] = now() }
  st.feeds ??= { stale: {}, failed: null }; st.slots ??= { notified: {} }; st.heartbeat ??= { lastMs: 0 }; st.history ??= []
  const hist = (text) => { st.history.unshift(`${iso(now())} ${text}`); st.history = st.history.slice(0, LIMITS.historyKeep) }
  const tell = async (text) => { const ok = await say(text); st.sendFailedAt = ok ? null : iso(now()) }   // the note shows a send that failed and was not followed by a good one
  const addPending = (check, extra) => {
    const key = `${check}:${extra.runId ?? 'fresh'}`
    if (st.pending.some(p => p.key === key)) return
    st.pending.push({ key, check, runId: null, url: null, feeds: [], logPath: null, detectedAt: iso(now()), stage: 'wait', notBefore: now() + LIMITS.recheckWaitMs, rerun: null, investigatingSent: false, ...extra })
    d.log(`detected ${key}`)
  }

  // 1. detection: workflow runs. First sight of a workflow records every finished run as seen and handles none (no backlog burst).
  for (const check of WORKFLOW_CHECKS) {
    let runs
    try { runs = await d.listRuns(check) } catch (e) { d.log(`${check}: run list failed (${e.message})`); continue }
    const seen = (st.seen[check] ??= [])
    const first = !st.seeded[check]
    for (const r of runs) {
      if (!Number.isSafeInteger(r?.id) || r.status !== 'completed' || seen.includes(r.id)) continue
      seen.push(r.id)
      if (first || !isCountedFailure(r, check)) continue
      if (!(now() - Date.parse(r.created_at) <= LIMITS.maxRunAgeMs)) continue
      addPending(check, { runId: r.id, url: runUrl(r.id) })
    }
    st.seeded[check] = true
  }
  // 2. the hourly pass (about every 55 min; the tick is every 15): feed freshness, missed timer slots, the GitHub heartbeat.
  //    The Mac job's semantics, moved here: stale -> re-check in ~5 min (a stage, below) -> only a still-stale re-check alerts and
  //    starts the repair flow; a check that could not run is re-run once (in-tick, ~60 s: a stage would only delay the one
  //    message by 15 min) and only the second result is believed.
  const fr = st.freshness
  const lookAtFeeds = async () => {
    let res = await d.runFreshness()
    if (res.error) { await d.sleep(LIMITS.feedCheckWaitMs); res = await d.runFreshness() }
    return res
  }
  // Health of the checker, per-feed reminders and "back"; returns the stale feeds not alerted yet (they wait for their re-check).
  const noteFeeds = async (res) => {
    const fs = st.feeds, rows = res.rows ?? []
    const row = (n) => rows.find(r => r.name === n) ?? { name: n }
    if (res.error) {
      if (!fs.failed) {
        await tell(M.checkFailed({ error: res.error })); hist(`CHECK FAILED ${field(res.error)}`)
        fs.failed = { since: iso(now()), lastAlert: iso(now()), error: field(res.error) }
      } else if (now() - Date.parse(fs.failed.lastAlert) >= LIMITS.remindMs) {
        await tell(M.checkStillFailing({ since: fs.failed.since, error: res.error })); fs.failed.lastAlert = iso(now())
      }
    } else if (fs.failed) {
      await tell(M.checkRunning({ rows })); hist(`CHECK OK (failed since ${fs.failed.since})`); fs.failed = null
    }
    const staleNow = res.kind === 'stale' ? res.feeds : []
    for (const n of staleNow) {
      const prev = fs.stale[n]
      if (prev && now() - Date.parse(prev.lastAlert) >= LIMITS.remindMs) { await tell(M.feedStillStale({ row: row(n), since: prev.since })); prev.lastAlert = iso(now()) }
    }
    for (const n of Object.keys(fs.stale)) {
      if (staleNow.includes(n) || !(res.readable ?? []).includes(n)) continue   // an unreadable feed keeps its state
      await tell(M.feedBack({ row: row(n) })); hist(`BACK  ${fmtFeedRow(row(n))}`); delete fs.stale[n]
    }
    return staleNow.filter(n => !fs.stale[n])
  }
  const confirmStale = async (res, names) => {
    for (const n of names) {
      if (st.feeds.stale[n]) continue
      const row = (res.rows ?? []).find(r => r.name === n) ?? { name: n }
      await tell(M.feedStale({ row, maxAgeH: res.maxAgeH ?? 48 })); hist(`STALE ${fmtFeedRow(row)}`)
      st.feeds.stale[n] = { since: iso(now()), lastAlert: iso(now()) }
    }
  }
  if (now() - fr.lastMs >= LIMITS.freshEveryMs) {
    fr.lastMs = now()
    const res = await lookAtFeeds()
    const fresh = await noteFeeds(res)
    if (res.kind === 'ok') { fr.open = false; fr.seeded = true }
    else if (res.kind === 'stale' && fresh.length && !st.pending.some(p => p.check === 'feed-freshness')) {
      // noRepair: a feed already stale at install (or while an incident is open) is alerted but never starts a second repair.
      const noRepair = fr.open || !fr.seeded
      fr.open = true; fr.seeded = true
      addPending('feed-freshness', { feeds: res.feeds, noRepair })
    }
    let slotNote = 'not checked'
    try { slotNote = await slotPass() } catch (e) { d.log(`slot check failed (${e.message})`) }
    if (!res.error) await maybeHeartbeat()
    try { await d.writeNote(noteText({ nowMs: now(), res, failed: st.feeds.failed, slotNote, heartbeatMs: st.heartbeat.lastMs, history: st.history, sendFailedAt: st.sendFailedAt ?? null })) } catch (e) { d.log(`note not written (${e.message})`) }
  }
  d.save(st)
  async function slotPass() {
    const slots = await d.slots()
    if (!slots?.ok) return 'slots.json unreadable'
    if (!slots.active) return 'off (slots.json active: false)'
    const runsByWorkflow = {}
    for (const wf of slotWorkflows(slots.slots)) { try { runsByWorkflow[wf] = await d.slotRuns(wf, slotSinceMs(now())) } catch {} }   // unreadable list: that workflow is skipped
    const r = missedPass({ slots: slots.slots, runsByWorkflow, notified: st.slots.notified, nowMs: now() })
    st.slots.notified = r.notified
    for (const o of r.fresh) { await tell(M.timerMissed(o)); hist(`TIMER MISSED ${o.key}`) }
    return `${r.missed} missed`
  }
  // A small GitHub-side heartbeat for daily-health to read: only after a pass in which the checker could run, at most once per 6 h.
  async function maybeHeartbeat() {
    if (now() - st.heartbeat.lastMs < LIMITS.heartbeatEveryMs) return
    try { if ((await d.heartbeat()).ok) st.heartbeat.lastMs = now(); else d.log('heartbeat dispatch was not accepted') } catch (e) { d.log(`heartbeat failed (${e.message})`) }
  }

  // 3. a repair that was running when the unit died
  for (const it of [...st.pending].filter(p => p.stage === 'repairing')) {
    if (await d.busy()) continue
    await say(M.interrupted(it)); remove(it); d.save(st)
  }

  // 4. recheck / re-run progress (never blocks for minutes: waiting is a stage, the next tick continues)
  // A feed one-off alerted nobody, so it says nothing either (the Mac job's rule); the other checks announced nothing before, but their re-run is a visible step, so they report.
  const recovered = async (it) => { if (it.check !== 'feed-freshness') await say(M.recovered(it)); else d.log(`${it.key}: fresh again at the re-check, one-off`); remove(it); if (it.check === 'feed-freshness') fr.open = false; d.save(st) }
  for (const it of [...st.pending]) {
    try {
      if (['wait', 'rerunning'].includes(it.stage) && now() - Date.parse(it.detectedAt) > LIMITS.pendingMaxMs) {   // stuck (e.g. GitHub errors): reported by step 5, not kept forever
        if (it.noRepair) { remove(it); fr.open = false; d.save(st); continue }
        it.stage = 'ready'
      }
      const mode = CHECKS[it.check].recheck
      if (it.stage === 'wait' && now() >= it.notBefore) {
        if (mode === 'none') it.stage = 'ready'
        else if (mode === 'direct') {
          const res = await lookAtFeeds()
          const fresh = await noteFeeds(res)
          if (res.kind === 'ok') { await recovered(it); continue }
          if (res.kind === 'stale') {
            await confirmStale(res, fresh)   // the stale alert goes out BEFORE Investigating
            it.feeds = res.feeds
            if (it.noRepair) { remove(it); d.save(st); continue }
            it.stage = 'ready'
          } else { remove(it); fr.open = false }   // could not run twice: noteFeeds sent the one "could not run" message; nothing is repaired
        } else {
          let run = null
          try { run = await d.getRun(it.runId) } catch (e) { d.log(`${it.key}: run read failed (${e.message})`) }
          if (!run) it.stage = 'ready'
          else if (run.status === 'completed' && run.conclusion === 'success') { await recovered(it); continue }
          else if (run.status !== 'completed') it.notBefore = now() + LIMITS.recheckWaitMs
          else if ((await d.rerunFailed(it.runId)).ok) { it.stage = 'rerunning'; it.rerun = { attempt: Number(run.run_attempt) || 1, startedAt: now() }; d.log(`${it.key}: re-running failed jobs`) }
          else it.stage = 'ready'
        }
      } else if (it.stage === 'rerunning') {
        let run = null
        try { run = await d.getRun(it.runId) } catch (e) { d.log(`${it.key}: run read failed (${e.message})`) }
        if (run && Number(run.run_attempt) > it.rerun.attempt && run.status === 'completed') {
          if (run.conclusion === 'success') { await recovered(it); continue }
          it.stage = 'ready'
        } else if (now() - it.rerun.startedAt > LIMITS.rerunCapMs) it.stage = 'ready'
      }
    } catch (e) { d.log(`${it.key}: ${e.message}`) }
    d.save(st)
  }

  // 5. repairs: limits first, then at most ONE repair per tick, and none while another team job runs
  let repaired = false
  const ready = st.pending.filter(p => p.stage === 'ready' && !p.noRepair).sort((a, b) => a.detectedAt.localeCompare(b.detectedAt))
  for (const it of ready) {
    if (now() - Date.parse(it.detectedAt) > LIMITS.pendingMaxMs) { await say(M.expired(it)); remove(it); d.save(st); continue }
    const fx = st.fixed[it.check]
    let prOpen = false
    if (fx?.pr) {
      try { prOpen = (await d.getPr(fx.pr))?.state === 'open' } catch (e) { d.log(`${it.key}: PR read failed, deferred (${e.message})`); continue }
    }
    const dec = decideRepair({ check: it.check, repairs: st.repairs, fixed: fx, prOpen, msg: st.msg, nowMs: now() })
    if (dec.action !== 'repair') {
      const text = { pr_wait: () => M.prWait({ check: it.check, pr: fx?.pr }), came_back: () => M.cameBack(it), limit_check: () => M.limitCheck(it), limit_day: () => M.limitDay(it) }[dec.action]()
      const key = { pr_wait: `prwait:${it.check}`, came_back: `cameback:${it.check}`, limit_check: `limit:${it.check}` }[dec.action]
      if (!dec.quiet) { if (key) once(key); await say(text) }
      d.log(`${it.key}: ${dec.action}${dec.quiet ? ' (message already sent)' : ''}`)
      remove(it); d.save(st); continue
    }
    if (repaired) continue
    if (await d.busy()) { d.log(`${it.key}: another team job is running, deferred`); continue }
    repaired = true
    await doRepair(it)
  }
  trimState(st, now()); d.save(st)

  async function doRepair(it) {
    st.repairs.push({ check: it.check, at: iso(now()), runId: it.runId })
    it.stage = 'repairing'; d.save(st)
    if (!it.investigatingSent) { it.investigatingSent = true; d.save(st); await say(M.investigating(it)) }
    if (CHECKS[it.check].kind === 'workflow' && !it.logPath) { try { it.logPath = await d.fetchLogs(it.check, it.runId) } catch (e) { d.log(`${it.key}: no log copy (${e.message})`) } }
    const startMs = now()
    let res = { text: '', jobId: null, usage: null, failed: true }
    try { res = await d.repair(buildRequest({ check: it.check, runId: it.runId, logPath: it.logPath, feeds: it.feeds })) } catch (e) { d.log(`${it.key}: repair call failed (${e.message})`) }
    const out = parseRepairOutput(res.text)
    const jobId = res.jobId ?? out.jobId
    await d.recordUsage({ at: iso(now()), check: it.check, runId: it.runId, jobId, usage: res.usage })
    let ok = null
    const n = out.pr === null ? null : parsePrNumber(out.pr)
    if (n) {
      let pr = null
      try { pr = await d.getPr(n) } catch (e) { d.log(`${it.key}: PR #${n} read failed (${e.message})`) }
      const v = verifyPr(pr, n, startMs)
      if (v.ok) ok = n; else d.log(`${it.key}: claimed PR #${n} rejected (${v.reason})`)
    }
    if (ok) { st.fixed[it.check] = { at: iso(now()), pr: ok }; await say(M.fixed({ check: it.check, cause: out.cause, changed: out.changed, pr: prUrl(ok) })) }
    else await say(M.cantFix({ check: it.check, cause: out.cause || (res.failed ? 'the repair job did not finish' : ''), needed: out.needed || (n ? 'the PR the team named could not be verified; see the report' : ''), jobId }))
    remove(it)
    if (it.check === 'feed-freshness') fr.open = true
    d.save(st)
  }
  return st
}

// ═══ fake mode: the four message types, nothing else ═══
// Takes ONLY `send`: there is nothing here that could start a repair, a re-run or a GitHub write, and no state is read or written.
export async function fakeRun({ send }, check = 'daily-health') {
  if (!CHECK_NAMES.includes(check)) throw new Error('check is not on the allowlist')
  const url = CHECKS[check].kind === 'workflow' ? runUrl(1) : null
  const feeds = url ? [] : ['Duyurular']
  const msgs = [
    M.investigating({ check, url, feeds }),
    M.recovered({ check }),
    M.fixed({ check, cause: 'stub cause', changed: 'stub change', pr: '(stub, no real PR was opened)' }),
    M.cantFix({ check, cause: 'stub cause', needed: 'stub: nothing', jobId: '20000101-000000' }),
  ]
  for (const m of msgs) await send(TEST_PREFIX + m)
  return msgs.length
}

// ═══ real effects ═══
// Root reads files that adateam or hermes control only through this: O_NOFOLLOW (no link), O_NONBLOCK (a FIFO cannot hang the open),
// then fstat on the SAME fd: a regular file, within the cap. Returns the text, or throws.
export function readRegularFile(path, cap) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const s = fstatSync(fd)
    if (!s.isFile()) throw new Error('not a regular file')
    if (s.size > cap) throw new Error('file is larger than the cap')
    const buf = Buffer.alloc(s.size); let got = 0
    while (got < s.size) { const n = readSync(fd, buf, got, s.size - got, got); if (!n) break; got += n }
    return buf.subarray(0, got).toString('utf8')
  } finally { closeSync(fd) }
}

function credentialToken() {
  const dir = process.env.CREDENTIALS_DIRECTORY
  if (!dir) throw new Error('no systemd credential: run it as `systemctl start ada-watch.service`')
  const m = /^GITHUB_DISPATCH_TOKEN=(.+)$/m.exec(readFileSync(join(dir, 'github.env'), 'utf8'))
  if (!m) throw new Error('the credential has no GITHUB_DISPATCH_TOKEN')
  return m[1].trim()
}
function makeGithub(token) {
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }
  // redirect:'manual' everywhere: the token only ever goes to api.github.com.
  // Every call is checked against writeAllowed(): the only POSTs are rerun-failed-jobs and the fixed heartbeat dispatch.
  const call = async (method, path, body) => {
    if (!writeAllowed(method, path, body)) throw new Error(`refused: ${method} ${path.split('?')[0]} is not on the watcher's list`)
    const res = await fetch(`https://api.github.com/${path}`, { method, redirect: 'manual', signal: AbortSignal.timeout(30000),
      headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return res
  }
  const json = async (path) => {
    const res = await call('GET', path)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json()
  }
  return { call, json }
}
const LOG_HOSTS = ['githubusercontent.com', 'blob.core.windows.net']
async function readTail(res, cap) {
  const chunks = []; let size = 0
  for await (const c of res.body) {
    chunks.push(c); size += c.length
    while (chunks.length > 1 && size - chunks[0].length >= cap) size -= chunks.shift().length
  }
  return Buffer.concat(chunks).subarray(-cap)
}

function makeRealDeps(token) {
  const gh = makeGithub(token)
  const log = line => console.log(line)
  return {
    now: () => Date.now(),
    sleep,
    log,
    save(st) { mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 }); const tmp = `${STATE_FILE}.tmp`; writeFileSync(tmp, JSON.stringify(st, null, 2) + '\n', { mode: 0o600 }); renameSync(tmp, STATE_FILE) },
    listRuns: async (check) => { const j = await gh.json(`repos/${REPO}/actions/workflows/${CHECKS[check].file}/runs?per_page=100&page=1`); if (!Array.isArray(j.workflow_runs)) throw new Error('bad list'); return j.workflow_runs },
    slots: async () => loadSlotFile(join(HERE, 'slots.json')),   // the root-owned copy next to this file (setup.sh); the repo has none
    slotRuns: (workflow, sinceMs) => slotRunsSince(gh.json, workflow, sinceMs),
    async heartbeat() { const res = await gh.call('POST', HEARTBEAT_PATH, HEARTBEAT_BODY); return { ok: res.status === 204 } },
    async writeNote(text) {
      mkdirSync(LOG_DIR, { recursive: true, mode: 0o755 })
      const tmp = `${NOTE_FILE}.tmp`
      writeFileSync(tmp, text, { mode: 0o644 }); chmodSync(tmp, 0o644); renameSync(tmp, NOTE_FILE)
    },
    getRun: (id) => gh.json(`repos/${REPO}/actions/runs/${id}`),
    rerunFailed: async (id) => { const res = await gh.call('POST', `repos/${REPO}/actions/runs/${id}/rerun-failed-jobs`); return { ok: res.status === 201 } },
    async getPr(n) { const res = await gh.call('GET', `repos/${REPO}/pulls/${n}`); if (res.status === 404) return null; if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json() },
    async fetchLogs(check, runId) {
      const jobs = (await gh.json(`repos/${REPO}/actions/runs/${runId}/jobs?per_page=100&filter=latest`)).jobs ?? []
      const failed = jobs.filter(j => ['failure', 'timed_out'].includes(j.conclusion) && Number.isSafeInteger(j.id)).slice(0, 6)
      const parts = []
      for (const j of failed) {
        const res = await gh.call('GET', `repos/${REPO}/actions/jobs/${j.id}/logs`)
        let body = res
        if ([301, 302, 303, 307, 308].includes(res.status)) {
          const loc = new URL(res.headers.get('location') ?? '')
          if (loc.protocol !== 'https:' || !LOG_HOSTS.some(h => loc.hostname === h || loc.hostname.endsWith(`.${h}`))) throw new Error('log redirect to an unexpected host')
          body = await fetch(loc, { redirect: 'error', signal: AbortSignal.timeout(120000) })   // NO Authorization header here
        }
        if (!body.ok) throw new Error(`log HTTP ${body.status}`)
        parts.push(`===== failed job: ${field(j.name, 120)} (${j.id}) — the last 2 MB of its log =====\n${(await readTail(body, 2 * 1024 * 1024)).toString('utf8')}\n`)
      }
      if (!parts.length) return null
      mkdirSync(LOG_DIR, { recursive: true, mode: 0o755 })
      const path = `${LOG_DIR}/${check}-${runId}.log`
      writeFileSync(path, parts.join('\n'), { mode: 0o644 })
      return path
    },
    async runFreshness() {
      const dir = mkdtempSync(join(tmpdir(), 'ada-watch-')), out = join(dir, 'r.json')
      try {
        try { execFileSync(process.execPath, [CHECKER, '--json', out], { stdio: 'ignore', timeout: 150000, env: { PATH: CLEAN_PATH, GITHUB_TOKEN: token } }) } catch {}
        try { return classifyFreshness(JSON.parse(readFileSync(out, 'utf8'))) } catch { return classifyFreshness(null) }
      } finally { rmSync(dir, { recursive: true, force: true }) }
    },
    async busy() {
      try { execFileSync(PGREP, ['-u', 'adateam', '-f', '/usr/local/bin/(claude|ada-team)'], { stdio: 'ignore' }); return true } catch (e) { return e.status !== 1 }
    },
    async send(text) {
      const to = /^TELEGRAM_ALLOWED_USERS=([0-9]+)$/m.exec(readRegularFile(HERMES_ENV, 64 * 1024))?.[1]
      if (!to) throw new Error('no numeric TELEGRAM_ALLOWED_USERS')
      for (let i = 0; i < 3; i++) {
        try {
          execFileSync(RUNUSER, ['-u', 'hermes', '--', '/home/hermes/.local/bin/hermes', 'send', '--to', `telegram:${to}`, '--quiet', '--file', '-'],
            { input: guard(text), timeout: 60000, stdio: ['pipe', 'ignore', 'ignore'], env: { HOME: '/home/hermes', PATH: ROOT_PATH } })
          return true
        } catch { if (i < 2) await sleep(5000) }
      }
      return false
    },
    repair(request) {
      return new Promise((resolve) => {
        execFile(RUNUSER, ['-u', 'adateam', '--', '/usr/local/bin/ada-team', 'repair', request],
          { timeout: 100 * 60_000, maxBuffer: 16 * 1024 * 1024, env: { HOME: '/home/adateam', PATH: CLEAN_PATH } },
          (err, stdout) => {
            const text = String(stdout ?? '')
            const jobId = /^job (\d{8}-\d{6})$/m.exec(text)?.[1] ?? null
            resolve({ text, jobId, usage: jobId ? readUsage(jobId) : null, failed: !!err })
          })
      })
    },
    async recordUsage(entry) {
      try { appendFileSync(USAGE_LOG, usageLine(entry) + '\n', { mode: 0o600 }) } catch (e) { log(`usage log failed (${e.message})`) }
      if (!entry.jobId || !/^\d{8}-\d{6}$/.test(entry.jobId)) return
      try {
        const path = `${USAGE_REPORT_DIR}/repair-usage-${entry.jobId}.md`
        const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644)
        try { writeFileSync(fd, usageReport(entry)) } finally { closeSync(fd) }
      } catch (e) { log(`usage report not written (${e.message})`) }
    },
  }
}
// The JSON adateam's claude wrote: read through readRegularFile (no link, no FIFO, size-capped); numbers only come out of it.
function readUsage(jobId) {
  try { return parseUsage(readRegularFile(`${JOBS_DIR}/${jobId}.json`, 1024 * 1024)) } catch { return null }
}
// repair-usage-* files are tiny and are the per-repair token record: never pruned.
export function pruneLogsIn(dir, now = Date.now()) {
  try { for (const f of readdirSync(dir)) { if (f === NOTE_NAME || f.startsWith('repair-usage-')) continue; const p = join(dir, f); if (now - statSync(p).mtimeMs > 7 * 24 * 3_600_000) unlinkSync(p) } } catch {}
}
function pruneLogs() { pruneLogsIn(LOG_DIR) }
function loadState() {
  try { const st = JSON.parse(readFileSync(STATE_FILE, 'utf8')); return st?.v === 1 ? { ...newState(), ...st } : newState() } catch { return newState() }
}

// ═══ CLI ═══
async function main(argv) {
  const cmd = argv[0]
  if (cmd === 'selftest') {
    const r = selfTest(); for (const x of r) console.log(`${x.ok ? '✓' : '✗'} ${x.label}`)
    process.exit(r.every(x => x.ok) ? 0 : 1)
  }
  if (process.getuid?.() !== 0) { console.error('REFUSED: root only'); process.exit(1) }
  if (cmd === 'fake') {
    const check = argv[1] ?? 'daily-health'
    const d = makeRealDeps('unused')
    const n = await fakeRun({ send: async (t) => { if (!(await d.send(t))) throw new Error('Telegram send failed') } }, check)
    console.log(`fake: sent ${n} test messages for ${check}`); return
  }
  if (cmd === 'status') {
    const st = loadState(), now = Date.now()
    console.log(`state: ${existsSync(STATE_FILE) ? STATE_FILE : '(none yet)'} · seeded workflows: ${Object.keys(st.seeded).join(', ') || 'none'}`)
    console.log(`pending: ${st.pending.length}`); for (const p of st.pending) console.log(`  ${p.key} stage=${p.stage} since=${p.detectedAt}`)
    console.log(`repairs in 24 h: ${st.repairs.filter(r => now - Date.parse(r.at) < LIMITS.dayMs).length}/${LIMITS.dayMax}; in 6 h by check: ${st.repairs.filter(r => now - Date.parse(r.at) < LIMITS.perCheckMs).map(r => r.check).join(', ') || 'none'}`)
    console.log(`fixed (open fix PRs): ${Object.entries(st.fixed).map(([k, v]) => `${k} PR #${v.pr} at ${v.at}`).join('; ') || 'none'}`)
    console.log(`feed-freshness: last run ${st.freshness.lastMs ? iso(st.freshness.lastMs) : 'never'}, incident open: ${st.freshness.open}`)
    console.log(`stale feeds alerted: ${Object.keys(st.feeds?.stale ?? {}).join(', ') || 'none'}; feed check down: ${st.feeds?.failed ? `since ${st.feeds.failed.since}` : 'no'}; heartbeat sent: ${st.heartbeat?.lastMs ? iso(st.heartbeat.lastMs) : 'never'}`)
    console.log(existsSync(NOTE_FILE) ? `\n--- ${NOTE_FILE} ---\n${readFileSync(NOTE_FILE, 'utf8')}` : `\n(no status note yet: ${NOTE_FILE})`)
    return
  }
  if (cmd === 'tick') {
    const d = makeRealDeps(credentialToken())
    const st = loadState()
    pruneLogs()
    try { await tick(d, st) } finally { d.save(st) }
    console.log(`tick done: pending=${st.pending.length}`)
    return
  }
  console.error('usage: ada-watch.mjs tick | fake [<check>] | status | selftest'); process.exit(2)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
