// Does the database map this sb_secret_ key to service_role? ktff_follow_runs (20261275) has RLS on, no policy and no grant to
// anon/authenticated, so only service_role reads it: 200 = yes. Only the apikey header goes out (no Authorization), so the answer is
// about that key alone. Anything else, and any throw (the caller turns a throw into a refusal), means no.
export async function holdsServiceKey(supabaseUrl: string | undefined, k: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  if (!supabaseUrl) throw new Error('SUPABASE_URL missing')
  const url = supabaseUrl
  const r = await fetchFn(`${url}/rest/v1/ktff_follow_runs?select=id&limit=0`, { headers: { apikey: k }, signal: AbortSignal.timeout(10000) })
  await r.body?.cancel()
  return r.status === 200
}
