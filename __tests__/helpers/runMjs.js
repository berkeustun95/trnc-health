// Jest (babel, CommonJS) cannot import the repo's .mjs scripts, so tests run a snippet in a plain
// Node ESM process and read back what it prints as JSON on its last stdout line.
const { spawnSync } = require('child_process')
const path = require('path')
const ROOT = path.resolve(__dirname, '..', '..')

function runEsm(code, env = {}) {
  const r = spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--input-type=module', '-e', code], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, HEALTH_VERDICT_DIR: '', ...env },
  })
  if (r.status !== 0) throw new Error(`node failed (${r.status}): ${r.stderr}`)
  const lines = r.stdout.trim().split('\n')
  return JSON.parse(lines[lines.length - 1])
}

function runScript(script, args = [], env = {}) {
  const r = spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', path.join(ROOT, script), ...args], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env },
  })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

module.exports = { runEsm, runScript, ROOT }
