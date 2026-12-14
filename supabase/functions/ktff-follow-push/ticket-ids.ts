// Keeps the ok Expo ticket ids of a run on its ktff_follow_runs row (20261289), for ktff-follow-receipts. No remote imports, so `deno test` runs offline.
//
// A SEPARATE update, made after the finish update: finished_at and the counts are already written whatever happens here, and a database
// that does not have the column yet (function deployed before the migration) can only lose this one write, never the finish.
// Ticket ids are secrets (an error receipt can embed a push token): the only thing ever logged is a fixed code, and a failure here changes
// nothing else: not the outcome, not the Data jobs record, not the response.
export const MAX_TICKET_IDS = 10_000   // = the CHECK ktff_follow_runs_ticket_ids_check and push.ts MAX_TICKET_IDS

export interface UpdateResult { error: unknown | null }

export async function storeTicketIds(
  update: (patch: { ticket_ids: string[] }) => PromiseLike<UpdateResult>,
  ids: string[],
  log: (code: string) => void,
): Promise<void> {
  if (ids.length === 0) return
  try {
    const { error } = await update({ ticket_ids: ids.slice(0, MAX_TICKET_IDS) })
    if (error) log('ktff_follow_ticket_ids_failed')
  } catch (_e) {
    log('ktff_follow_ticket_ids_failed')
  }
}
