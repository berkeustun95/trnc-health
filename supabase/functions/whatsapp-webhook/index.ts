// whatsapp-webhook — Meta's webhook for the ADA order number. verify_jwt is FALSE (deploy-config.json): Meta sends no JWT. The gate
// is the HMAC: every POST must carry X-Hub-Signature-256 = sha256(raw body, WHATSAPP_APP_SECRET), checked in constant time on the raw
// bytes BEFORE the JSON is parsed (a bad or missing signature is a 401 and nothing is read). GET is Meta's one-time subscribe check
// (hub.verify_token against WHATSAPP_VERIFY_TOKEN, constant time). After a valid signature the answer is always 200.
// It does three things: delivery statuses of OUR sends (sent / delivered / read / failed) go to eatery_order_send_result; the
// "Siparişi aldık" quick-reply button goes to eatery_order_confirm (SQL checks the sender is the restaurant's own number); every other
// inbound message is dropped: nothing stored, only a count by message type is logged, never a sender, text or id.
// Only changes for WHATSAPP_PHONE_NUMBER_ID are looked at. Secrets: WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN, WHATSAPP_PHONE_NUMBER_ID.
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { handleWebhook } from './handler.ts'

serve((req) => handleWebhook(req, {
  env: (n) => Deno.env.get(n),
  fetchFn: fetch,
  log: (m) => console.error(`whatsapp-webhook: ${m}`),
}))
