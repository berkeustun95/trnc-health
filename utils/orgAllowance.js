// Events organiser: how many events an account WITHOUT a linked place has active at once (live, in review, sent back, hidden) and its limit.
// A place's hub reads the same numbers from my_places(). my_event_allowance() comes with its own migration: until that is applied the call fails,
// and every failure answers null (no line, never an error).
// → { used, limit } or null (unknown / no limit / the RPC is missing).
import { supabase } from '../lib/supabase'

export async function readPersonalAllowance() {
  try {
    const { data, error } = await supabase.rpc('my_event_allowance')
    if (error) return null
    const row = Array.isArray(data) ? data[0] : data
    const limit = row?.limit
    const used = row?.used
    if (!Number.isFinite(Number(limit)) || limit == null || !Number.isFinite(Number(used)) || used == null) return null
    return { used: Number(used), limit: Number(limit) }
  } catch { return null }
}
