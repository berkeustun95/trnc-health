// duty_push_runs finish update with a ticket_ids fallback, kept free of remote imports so `deno test` runs it offline.
//
// ticket_ids (20261251) is a new column. If this function is deployed before the migration is applied (or PostgREST's schema
// cache is stale right after it), the update fails on the unknown column. Without a fallback that would lose the whole finish
// patch (outcome, counts), so: on an unknown-column error, retry ONCE without ticket_ids and log `ticket_ids_dropped`.
// 42703 = Postgres undefined_column; PGRST204 = PostgREST "column not found in the schema cache".
export const UNKNOWN_COLUMN_CODES: readonly string[] = ['42703', 'PGRST204']

export interface UpdateResult { error: { code?: string; message?: string } | null }

export async function finishWithTicketFallback(
  update: (patch: Record<string, unknown>) => Promise<UpdateResult>,
  patch: Record<string, unknown>,
  log: (...a: unknown[]) => void,
): Promise<void> {
  let { error } = await update(patch)
  if (error && 'ticket_ids' in patch && typeof error.code === 'string' && UNKNOWN_COLUMN_CODES.includes(error.code)) {
    log('ticket_ids_dropped')
    const { ticket_ids: _dropped, ...rest } = patch
    ;({ error } = await update(rest))
  }
  if (error) log('duty_push_runs finish failed', error.message)
}
