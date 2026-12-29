// eatery-order-send — sends ONE automatic WhatsApp order (a row of eatery_order_sends) to the restaurant as a Meta template
// message (ada_siparis_<n>, n = item lines, at most 6), after reading the template live and finding it APPROVED + UTILITY + the right shape.
// Called by the database only: the AFTER INSERT wake on eatery_order_sends and the 1-minute cron (20261321), both with the Vault key,
// body {"send_id": n}. verify_jwt stays TRUE (deploy-config.json): the gateway checks the signature, serviceCaller checks the role.
// Order of events: caller, body, Data jobs switch 'eatery-order-send' (fail closed), claim (compare-and-swap in SQL), secrets,
// template gate, params, send, record. The recipient number, the customer phone, the address and the note exist only in memory here;
// logs carry send ids, states and Meta error codes only. Secrets: WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_WABA_ID.
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { handleSend } from './handler.ts'

serve((req) => handleSend(req, {
  env: (n) => Deno.env.get(n),
  fetchFn: fetch,
  log: (m) => console.error(`eatery-order-send: ${m}`),
}))
