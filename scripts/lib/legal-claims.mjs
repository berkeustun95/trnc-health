import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// ─── The retracted claims, and the version, with ONE owner each ─────────────
//
// Two guards ask about the same three sentences from different sides:
//
//   check-privacy-parity.mjs   do the FILES in this repo still carry them?
//   check-legal-live.mjs       do the PUBLISHED URLS still carry them?
//
// They were going to hold a copy of the list each. That is the failure this repo has
// removed three times in a week — a hardcoded set that cannot fail correctly, and two
// copies of it that drift until the pair reports something neither of them means. A
// sentence deleted from one list and not the other produces a live check that passes on
// a page the file check would reject, which is worse than having only one of them.
//
// So the list lives here and neither guard retypes it. Adding a fourth retraction is one
// edit in one place and both sides pick it up.
//
// ⚠ THE REGEXES MATCH PROSE. Keep them to the shortest phrase that cannot appear in a
//   sentence which is still TRUE — these are searched for in copy that has deliberately
//   been rewritten around them, so a loose pattern re-flags the replacement.
export const GOLIVE_STALE = [
  { key: 'never visible to other customers',
    en: /never visible to other customers/i,
    tr: /diğer müşterilere hiçbir zaman görünmez/i,
    why: 'the student list shows one customer to another' },
  { key: 'no student list yet',
    en: /there is no student list in the app yet/i,
    tr: /henüz bir öğrenci listesi yoktur/i,
    why: 'there is one now, and opting in shows you to people' },
  { key: 'nothing reads the study fields',
    en: /nothing in the app reads them/i,
    tr: /uygulamada bu veriler hiçbir yerde kullanılmıyor/i,
    why: 'get_student_list reads four of them (20261026)' },
]

// docs/ is public the moment main changes, and web/ on the next web:deploy, whatever that deploy was for. A new text that must
// wait for its release sits in legal-pending/ under the same path (not published); the checks compare THAT file with the app copy.
// Release day: move the files over docs/ and web/ in one PR, and nothing is waiting.
export const PUBLIC_COPIES = ['docs/privacy.html', 'docs/terms.html', 'web/privacy.html']
export const publicCopy = (root, path) => (existsSync(join(root, 'legal-pending', path)) ? `legal-pending/${path}` : path)
export const waitingCopies = root => PUBLIC_COPIES.map(p => publicCopy(root, p)).filter(p => p.startsWith('legal-pending/'))

const versionLine = s => /Version\s+(\d{4}-\d{2}(?:-\d{2})?(?:\.\d+)?)/.exec(s)?.[1] ?? null
// A waiting copy left behind after its release would be checked in place of the public one, so the same version in both is an error.
export const pendingProblem = (path, pending, live) =>
  pending !== null && versionLine(pending) === versionLine(live)
    ? `legal-pending/${path} has the same version (${versionLine(live)}) as ${path}: it is published, delete the waiting file` : null
// The public file is not compared with the app while its new text waits, so base.json pins what it was when the waiting copy was
// made: an edit to it would go live unchecked and be overwritten on release day.
export const sha256 = s => createHash('sha256').update(s).digest('hex')
export const baseProblem = (path, pending, live, base) =>
  pending !== null && sha256(live) !== base
    ? `${path} changed while its new text waits in legal-pending/: make the same edit there, then update its hash in legal-pending/base.json (now ${sha256(live)}, pinned ${base ?? 'nothing'})` : null
export function pendingProblems(root) {
  const read = p => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : null)
  const base = JSON.parse(read('legal-pending/base.json') ?? '{}')
  return PUBLIC_COPIES.flatMap(p => {
    const pending = read(`legal-pending/${p}`), live = read(p) ?? ''
    return [pendingProblem(p, pending, live), baseProblem(p, pending, live, base[p])]
  }).filter(Boolean)
}
// The app must not ship a text whose public pages are still waiting: they would stay behind with every other check green.
export const releaseProblems = waiting =>
  waiting.map(p => `${p} is still waiting: move it to ${p.replace('legal-pending/', '')} (release-day PR) before the app update`)

// DERIVED from the constant the app actually writes to profiles.terms_version, never
// retyped. A guard that carries its own copy of the version is a guard that goes green on
// the day the two disagree, which is the one day it matters.
export function readLegalVersion(src) {
  const m = src.match(/export const LEGAL_VERSION\s*=\s*'([^']+)'/)
  if (!m) throw new Error('could not read LEGAL_VERSION from constants/legal/index.js')
  return m[1]
}
