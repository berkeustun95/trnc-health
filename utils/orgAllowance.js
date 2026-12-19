// Events organiser: the monthly allowance of an account WITHOUT a linked place. No read RPC exists for it yet (a place's hub reads my_places()).
// When the migration that adds one is applied, wiring it is a one-line change here. Until then this answers null: no line, never an error.
// → { left, limit } or null (unknown / no limit / the RPC is missing).
export async function readPersonalAllowance() {
  // TODO(allowance RPC, name not final): const { data, error } = await supabase.rpc('<name>'); return error ? null : { left: data?.left ?? null, limit: data?.limit ?? null }
  return null
}
