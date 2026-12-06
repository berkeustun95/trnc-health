import { supabase } from '../lib/supabase'

// Daily totals only (bump_event_stat, 20261260): no user id, no await in the UI path, errors swallowed.
export function bumpEventStat(id, event) {
  try {
    Promise.resolve(supabase.rpc('bump_event_stat', { p_id: id, p_event: event })).then(() => {}, () => {})
  } catch {}
}
