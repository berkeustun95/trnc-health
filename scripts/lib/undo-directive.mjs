// An UNDO migration (a file written to reverse earlier migrations, applied only on Berke's go) declares what it undoes in its header:
//
//   -- ledger:undo-of <file.sql> [<file.sql> …]
//
// The line counts only inside the file header (the first 5 lines); the same text lower down (a comment, a quoted string) is ignored.
// Two generators read this one line and nothing else:
//   • scripts/migration-ledger.mjs  — an undo file that is not applied is not "never applied" (L1): applying it is a decision, not a debt.
//   • scripts/audit-schema-drift.mjs — an undo file is left out of the replay: its DROPs would otherwise erase the objects the repo claims.
// An undo file that does not name existing, earlier files is a typo that would hide a real never-applied file, so it throws.
export const UNDO_HEADER_LINES = 5
export const UNDO_RE = /^-- ledger:undo-of (.+)$/m

export function undoTargets(text, filename, allFiles) {
  const m = UNDO_RE.exec(text.split('\n').slice(0, UNDO_HEADER_LINES).join('\n'))
  if (!m) return null
  const targets = m[1].trim().split(/\s+/)
  for (const t of targets) {
    if (!allFiles.includes(t)) throw new Error(`${filename}: ledger:undo-of names ${t}, which is not in supabase/migrations/`)
    if (t >= filename) throw new Error(`${filename}: ledger:undo-of names ${t}, which does not sort before the undo file`)
  }
  return targets
}
