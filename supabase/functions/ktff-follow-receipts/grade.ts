// How a ktff-follow-receipts run is recorded in Data jobs. Pure, no remote imports, so `deno test` runs offline.
//
// failed  = the run could not do its job: the run rows could not be read (read_failed), or a row's receipts could not be read or its
//           result could not be written (receipts_incomplete). Red; the rows keep their ids and are tried again until the 24 h cleanup.
// warning = the run did its job and Expo / FCM / APNs reported something worth a look: receipt errors (receipt_errors) or tickets Expo
//           returned no receipt for (receipts_missing). Amber, no admin alert. No detail call: the closed detail key list is not widened here.
// ok      = every receipt read was ok.
// Counts are never part of the record (public logs): only the grade and a fixed class word.
export type Outcome = 'ok' | 'failed' | 'warning'
export interface RunFacts { readFailed: boolean; incomplete: boolean; errors: number; missing: number }
export interface Grade { outcome: Outcome; errorClass: string | null }

export function gradeRun(f: RunFacts): Grade {
  if (f.readFailed) return { outcome: 'failed', errorClass: 'read_failed' }
  if (f.incomplete) return { outcome: 'failed', errorClass: 'receipts_incomplete' }
  if (f.errors > 0) return { outcome: 'warning', errorClass: 'receipt_errors' }
  if (f.missing > 0) return { outcome: 'warning', errorClass: 'receipts_missing' }
  return { outcome: 'ok', errorClass: null }
}
