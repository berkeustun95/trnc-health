import { supabase } from '../lib/supabase'
import { NOT_SENT } from '../constants/eatery'

// Sends a supabase.rpc(...) under the login of the person who tapped, or not at all. Without this the library picks the login
// by itself, after a wait: an account change in that moment would put one person's order on the next person's account.
// The library keeps an Authorization header that is already there (supabase-js fetchWithAuth); __tests__/sendAs.test.js runs the real one.
export async function sendAs(userId, request) {
  const notSent = { data: null, error: { code: NOT_SENT, message: NOT_SENT } }
  let login = null
  try { login = (await supabase.auth.getSession()).data.session } catch { return notSent }
  if (!userId || !login?.access_token || login.user?.id !== userId) return notSent
  return request.setHeader('Authorization', `Bearer ${login.access_token}`)
}
