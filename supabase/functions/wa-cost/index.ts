// wa-cost — what Meta says the WhatsApp account cost in one month, for the admin's order summary. Nothing is stored.
//
// POST { month: 'YYYY-MM' } with the admin's own user JWT. Signed in, not a guest, profiles.role = 'admin' (read with the
// service key, never a claim); anything else is refused before the body is read. verify_jwt stays true (deploy-config.json).
// Answer: { currency: string|null, days: [{ day, cost, volume, utility_cost, utility_volume, tr_utility_cost,
// tr_utility_volume }] (Famagusta days, newest first; null = Meta sent no figure), total_cost, fetched_at }.
// Errors: 401 / 403 / 503 (gate), 400 bad_month (malformed, future, or over 24 months old), 502 meta_unavailable.
// Logs: HTTP status and Meta error code numbers only. Secrets: WHATSAPP_TOKEN, WHATSAPP_WABA_ID.
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { handleCost } from './handler.ts'

const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})

serve((req) => handleCost(req, {
  getUser: (jwt) => service.auth.getUser(jwt),
  getRole: (id) => service.from('profiles').select('role').eq('id', id).maybeSingle(),
  env: (n) => Deno.env.get(n),
  fetchFn: fetch,
  now: () => Date.now(),
  log: (line) => console.error(`wa-cost: ${line}`),
}))
