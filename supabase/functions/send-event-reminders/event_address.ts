// send-event-reminders: the event-only push address (event_push_tokens, migration 20261318).
// A person who said yes to EVENT REMINDERS ONLY has no profiles.push_token; their address and language sit in event_push_tokens. This file
// overlays those rows on the profiles map the function already built, so reminders and cancel notices reach them. An event row WINS over the
// general token (address and language); no row = the profile exactly as it was.
// CONSENT BOUNDARY: only send-event-reminders may reference that table (scripts/check-event-token-scope.mjs, wired in package.json, pre-push and the oli-tests CI job). It is used here for messages ABOUT EVENTS the
// person said they are going to (reminders and cancel notices). Never for organiser/admin messages or any other push.
// The service role can only SELECT the table: nothing here deletes a row (a dead token is only counted, as with general tokens).
// A null count is a failed read too: with count:'exact' PostgREST always sends one.
// Failure rules: table missing (migration not applied) = no rows, silent. Any other failed or short read = a named error kind, no row used for that
// chunk, so those people keep their general token. Kinds carry no token and no user id; only the Postgres/PostgREST code is logged.
// Pure apart from the supabase client it is handed, and no remote imports, so event_address_test.ts runs offline.
import type { Recipient } from './organiser.ts'

export const EVENT_ADDRESS_CHUNK = 100   // the .limit(100) literals below must match (check-unpaged-reads wants a literal)
// Only these roles may hold an event-only address; a leftover row on a partner/provider account is ignored.
export const EVENT_ADDRESS_ROLES: readonly string[] = ['customer', 'admin']
// PostgREST "table not in schema cache" and Postgres "undefined_table": the migration is not applied yet.
const MISSING_TABLE_CODES = ['PGRST205', '42P01']

export const ERR_READ = 'event_tokens_read_failed'
export const ERR_SHORT = 'event_tokens_truncated'
export const ERR_ROLE = 'event_tokens_role_read_failed'

interface EventRow { user_id: string; push_token: string; lang: string | null }

export async function overlayEventAddresses(
  supabase: any, userIds: string[], profiles: Map<string, Recipient>,
): Promise<{ overlaid: number; errors: string[] }> {
  const errors: string[] = []
  let overlaid = 0
  const ids = [...new Set(userIds)].filter(id => profiles.has(id))
  for (let i = 0; i < ids.length; i += EVENT_ADDRESS_CHUNK) {
    const chunk = ids.slice(i, i + EVENT_ADDRESS_CHUNK)
    let rows: EventRow[]
    try {
      const { data, error, count } = await supabase.from('event_push_tokens').select('user_id, push_token, lang', { count: 'exact' })
        .in('user_id', chunk).limit(100)
      if (error) {
        if (MISSING_TABLE_CODES.includes(error.code)) continue
        errors.push(ERR_READ); console.error('event_push_tokens read failed', error.code ?? 'unknown'); continue
      }
      rows = (data ?? []) as EventRow[]
      if (count == null || count > rows.length) { errors.push(ERR_SHORT); console.error('event_push_tokens read short'); continue }
    } catch { errors.push(ERR_READ); console.error('event_push_tokens read threw'); continue }
    rows = rows.filter(r => typeof r.push_token === 'string' && r.push_token !== '' && profiles.has(r.user_id))
    if (!rows.length) continue

    const allowed = new Set<string>()
    try {
      const { data, error } = await supabase.from('profiles').select('id, role').in('id', rows.map(r => r.user_id)).limit(100)
      if (error) { errors.push(ERR_ROLE); console.error('event address role read failed', error.code ?? 'unknown'); continue }
      for (const p of (data ?? []) as { id: string; role: string | null }[]) if (p.role != null && EVENT_ADDRESS_ROLES.includes(p.role)) allowed.add(p.id)
    } catch { errors.push(ERR_ROLE); console.error('event address role read threw'); continue }

    for (const r of rows) {
      if (!allowed.has(r.user_id)) continue
      const p = profiles.get(r.user_id)!
      profiles.set(r.user_id, { ...p, push_token: r.push_token, preferred_language: r.lang ?? p.preferred_language })
      overlaid++
    }
  }
  return { overlaid, errors }
}
