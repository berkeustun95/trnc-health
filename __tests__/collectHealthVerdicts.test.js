const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const { runEsm, runScript, ROOT } = require('./helpers/runMjs')

const C = "import * as c from './scripts/collect-health-verdicts.mjs'\n"
const go = body => runEsm(`${C}const out = await (async () => { ${body} })(); console.log(JSON.stringify(out))`)

describe('collect-health-verdicts --selftest', () => {
  it('passes: every `success() || failure()` step of daily-health.yml has a mapping', () => {
    const r = runScript('scripts/collect-health-verdicts.mjs', ['--selftest'])
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/every check step has a mapping/)
  })
  it('goes red for a check step with no mapping (a new step without one)', () => {
    expect(go(`
      const fs = await import('node:fs')
      const text = fs.readFileSync('.github/workflows/daily-health.yml', 'utf8') + '\\n      - name: brand new check\\n        if: success() || failure()\\n        run: true\\n'
      return c.checkStepNames(text).filter(n => !Object.hasOwn(c.STEP_CHECK, n))`)).toEqual(['brand new check'])
  })
})

describe('collectItems', () => {
  const ada = code => ({ code, kind: 'ada' })
  const run = (steps, files) => go(`
    const files = ${JSON.stringify(files)}
    return c.collectItems({ steps: ${JSON.stringify(steps)}, readFile: k => files[k] ?? null }).items`)
  const fail = name => ({ name, conclusion: 'failure' })

  it('a failed check step with no file -> <check>_could_not_run', () => {
    expect(run([fail('notify:health')], {})).toEqual([{ check: 'notify', ...ada('notify_could_not_run') }])
  })
  it('an empty verdict on a FAILED step reads as could not run', () => {
    expect(run([fail('hotels:health')], { hotels: JSON.stringify({ check: 'hotels', items: [] }) })).toEqual([{ check: 'hotels', ...ada('hotels_could_not_run') }])
  })
  it('a failed setup step -> health_setup_failed', () => {
    expect(run([fail('Secrets present'), fail('Run npm ci')], {})).toEqual([{ check: 'setup', ...ada('health_setup_failed') }])
  })
  it('an unknown code -> unlisted_check', () => {
    expect(run([fail('hotels:health')], { hotels: JSON.stringify({ check: 'hotels', items: [ada('made_up')] }) })).toEqual([{ check: 'hotels', ...ada('unlisted_check') }])
  })
  it('items of a step that did not fail are not read', () => {
    expect(run([{ name: 'hotels:health', conclusion: 'success' }], { hotels: JSON.stringify({ check: 'hotels', items: [ada('hotels_list_old')] }) })).toEqual([])
  })
  it('a failed check keeps its own items', () => {
    expect(run([fail('hotels:health')], { hotels: JSON.stringify({ check: 'hotels', items: [ada('hotels_list_old')] }) })).toEqual([{ check: 'hotels', ...ada('hotels_list_old') }])
  })
})

describe('carryForward', () => {
  const o = (code, since) => ({ code, kind: 'outside', since })
  const cf = (items, prev) => go(`return c.carryForward(${JSON.stringify(items)}, ${JSON.stringify(prev)})`)
  it('keeps the older since of the same code', () => {
    expect(cf([o('eatery_site_down', '2026-11-29')], [o('eatery_site_down', '2026-11-25')])).toEqual([o('eatery_site_down', '2026-11-25')])
  })
  it('keeps the DB-derived since when it is older than the carried one', () => {
    expect(cf([o('duyurular_many_down', '2026-11-05')].map(i => ({ ...i, n: 7 })), [o('duyurular_many_down', '2026-11-20')])[0].since).toBe('2026-11-05')
  })
  it('does not carry across codes, nor from an ada item', () => {
    expect(cf([o('eatery_site_down', '2026-11-29')], [o('feed_unreadable', '2026-11-20'), { code: 'eatery_site_down', kind: 'ada' }])).toEqual([o('eatery_site_down', '2026-11-29')])
  })
})

describe('run (the collector step)', () => {
  const NOW = Date.parse('2026-11-29T05:10:00Z')
  const exec = ({ stepsFor, files, prevMode }) => go(`
    const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-'))
    for (const [k, v] of Object.entries(${JSON.stringify(files)})) fs.writeFileSync(path.join(dir, k + '.json'), JSON.stringify(v))
    const logs = []
    const fetchImpl = async url => {
      const j = d => ({ ok: true, status: 200, json: async () => d, arrayBuffer: async () => new ArrayBuffer(1) })
      if (url.includes('/jobs')) return j({ jobs: [{ steps: ${JSON.stringify(stepsFor)} }] })
      if (${JSON.stringify(prevMode)} === 'error') return { ok: false, status: 500 }
      if (url.includes('/workflows/')) {
        if (/[?&](status|event|branch)=/.test(url)) throw new Error('GitHub-side run filter in ' + url)
        return j({ workflow_runs: [{ id: 99, event: 'schedule', status: 'in_progress', head_branch: 'main', created_at: '2026-11-30T05:07:00Z' }, { id: 8, event: 'workflow_dispatch', status: 'completed', head_branch: 'main', created_at: '2026-11-29T09:00:00Z', display_title: 'daily-health' }, { id: 6, event: 'schedule', status: 'in_progress', head_branch: 'main', created_at: '2026-11-29T05:07:00Z' }, { id: 7, event: 'schedule', status: 'completed', head_branch: 'main', created_at: '2026-11-28T05:07:00Z' }] })
      }
      if (url.includes('/runs/8/') || url.includes('/runs/6/')) throw new Error('picked a manual or unfinished run: ' + url)
      if (url.includes('/artifacts?name')) return j({ artifacts: ${JSON.stringify(prevMode === 'none' ? [] : [{ id: 5, expired: false }])} })
      return j({})
    }
    const unzip = () => JSON.stringify({ date: '2026-11-28', items: [{ check: 'eatery_partner_ids', code: 'eatery_site_down', kind: 'outside', since: '2026-11-26' }] })
    const res = await c.run({ env: { HEALTH_VERDICT_DIR: dir, GH_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '99' }, fetchImpl, unzip, now: ${NOW}, log: l => logs.push(l) })
    return { items: res?.items, lines: res?.lines, logs, files: fs.readdirSync(dir).sort(), txt: fs.readFileSync(path.join(dir, 'what-failed.txt'), 'utf8') }`)
  const steps = [{ name: 'eatery:partner-ids', conclusion: 'failure' }, { name: 'hotels:health', conclusion: 'failure' }]
  const files = { eatery_partner_ids: { check: 'eatery_partner_ids', items: [{ code: 'eatery_site_down', kind: 'outside', since: '2026-11-29' }] } }

  it('carries the older since forward from the previous scheduled artifact; hotels without a file -> could_not_run', () => {
    const r = exec({ stepsFor: steps, files })
    expect(r.items).toEqual([
      { check: 'eatery_partner_ids', code: 'eatery_site_down', kind: 'outside', since: '2026-11-26' },
      { check: 'hotels', code: 'hotels_could_not_run', kind: 'ada' },
    ])
    expect(r.lines).toEqual(['• outside: Eatery: partner site unreadable, 3 days, needs action', '• ADA: Hotels: check could not run'])
    expect(r.files).toEqual(['eatery_partner_ids.json', 'verdicts.json', 'what-failed.txt'])
  })
  it('artifact read failure -> today\'s since, one fixed warning, still writes the files', () => {
    const r = exec({ stepsFor: steps, files, prevMode: 'error' })
    expect(r.items[0].since).toBe('2026-11-29')
    expect(r.logs.filter(l => l.startsWith('::warning'))).toEqual(['::warning title=health verdicts::previous verdicts not read, outside since dates restart today'])
  })
  it('no previous artifact is silent', () => {
    const r = exec({ stepsFor: steps, files, prevMode: 'none' })
    expect(r.items[0].since).toBe('2026-11-29')
    expect(r.logs.some(l => l.startsWith('::warning'))).toBe(false)
  })
  it('public log lines carry codes, kinds and dates only', () => {
    const r = exec({ stepsFor: steps, files })
    expect(r.logs.filter(l => l.startsWith('verdict:'))).toEqual(['verdict: eatery_partner_ids eatery_site_down outside since 2026-11-26', 'verdict: hotels hotels_could_not_run ada'])
  })
  describe('partner names (names.json, public partners only)', () => {
    const menuSteps = [{ name: 'eatery:menu-staleness', conclusion: 'failure' }]
    const NOW_BIDDA = Date.parse('2026-12-01T05:10:00Z')
    const menu = items => ({ eatery_menu: { check: 'eatery_menu', items } })
    const bidda = { code: 'eatery_menu_old', kind: 'ada', item: 'bidda-badadez', at: '2026-10-30' }
    const at = (files) => go(`
      const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path')
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-'))
      for (const [k, v] of Object.entries(${JSON.stringify(files)})) fs.writeFileSync(path.join(dir, k + '.json'), JSON.stringify(v))
      const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ jobs: [{ steps: ${JSON.stringify(menuSteps)} }] }) })
      const res = await c.run({ env: { HEALTH_VERDICT_DIR: dir, GH_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '99' }, fetchImpl, now: ${NOW_BIDDA}, log: () => {} })
      return { items: res.items, lines: res.lines, artifact: fs.readFileSync(path.join(dir, 'verdicts.json'), 'utf8'), txt: fs.readFileSync(path.join(dir, 'what-failed.txt'), 'utf8') }`)

    it('a public partner is named in the issue line: "Eatery: Bidda Badadez menu 32 days old"', () => {
      const r = at({ ...menu([bidda]), names: { 'bidda-badadez': 'Bidda Badadez' } })
      expect(r.lines).toEqual(['• ADA: Eatery: Bidda Badadez menu 32 days old'])
      expect(r.items).toEqual([{ check: 'eatery_menu', ...bidda }])
    })
    it('no name in names.json (not public): generic line, and the item loses its partner (artifact too)', () => {
      const r = at({ ...menu([bidda]), names: { 'someone-else': 'Someone Else' } })
      expect(r.lines).toEqual(['• ADA: Eatery: menu check overdue'])
      expect(r.items).toEqual([{ check: 'eatery_menu', code: 'eatery_menu_old', kind: 'ada', at: '2026-10-30' }])
      expect(r.artifact).not.toMatch(/bidda|someone/i)
    })
    it('no names.json at all: generic, as today', () => {
      expect(at(menu([bidda])).lines).toEqual(['• ADA: Eatery: menu check overdue'])
    })
    it('two partners, one public: one named line, one generic line; the name is never in the artifact', () => {
      const r = at({ ...menu([bidda, { ...bidda, item: 'shut-partner' }]), names: { 'bidda-badadez': 'Bidda Badadez' } })
      expect(r.lines).toEqual(['• ADA: Eatery: Bidda Badadez menu 32 days old', '• ADA: Eatery: menu check overdue'])
      expect(r.artifact).not.toMatch(/Bidda Badadez/)
    })
  })

  it('a green run writes an empty what-failed.txt', () => {
    expect(exec({ stepsFor: [{ name: 'hotels:health', conclusion: 'success' }], files: {} }).txt).toBe('')
  })
  it('the real unzip reads verdicts.json from a zip', () => {
    if (spawnSync('which', ['zip']).status !== 0) return
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hvz-'))
    fs.writeFileSync(path.join(dir, 'verdicts.json'), '{"items":[]}')
    spawnSync('zip', ['-q', 'a.zip', 'verdicts.json'], { cwd: dir })
    const b64 = fs.readFileSync(path.join(dir, 'a.zip')).toString('base64')
    expect(JSON.parse(go(`return c.unzipVerdicts(Buffer.from('${b64}', 'base64'))`))).toEqual({ items: [] })
  })
})

describe('Alert Berke step keeps its change-detection', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/daily-health.yml'), 'utf8')
  it('"failing" is still "- <step name>" lines and the comparison still reads ^- lines', () => {
    expect(wf).toContain(`"- " + .name`)
    expect(wf).toContain(`sed -n '/^- /p'`)
  })
  it('rendered lines start with "• ", never "- "', () => {
    const lines = go(`return (await import('./scripts/lib/health-verdict.mjs')).renderItems([{ code: 'hotels_list_old', kind: 'ada' }, { code: 'eatery_site_down', kind: 'outside', since: '2026-11-20' }], '2026-11-29')`)
    for (const l of lines) expect(`• ${l}`).not.toMatch(/^- /)
  })
  it('the collector runs before Alert Berke, the record step is untouched', () => {
    expect(wf.indexOf('name: Collect verdicts')).toBeLessThan(wf.indexOf('name: Alert Berke'))
    expect(wf).toContain('node scripts/record-data-job-run.mjs --status="$JOB_STATUS" --real-run="$REAL_RUN"')
  })
})
