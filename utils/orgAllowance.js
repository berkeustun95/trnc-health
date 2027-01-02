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
    const num = v => (typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN)
    if (!Number.isInteger(num(limit)) || !Number.isInteger(num(used))) return null
    return { used: num(used), limit: num(limit) }
  } catch { return null }
}
