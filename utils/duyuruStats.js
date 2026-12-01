import { supabase } from '../lib/supabase'

// Daily totals only (bump_announcement_stat, 20261252): no user id, no await in the UI path, errors swallowed.
export function bumpAnnouncementStat(id, event) {
  try {
    Promise.resolve(supabase.rpc('bump_announcement_stat', { p_id: id, p_event: event })).then(() => {}, () => {})
  } catch {}
}
