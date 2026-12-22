// The rule behind daily-health's "eatery:auto-orders" step (scripts/check-eatery-auto-orders.mjs). Pure: rows in, a verdict out.
//   RED when an eatery_order_contacts row is older than 2 hours: the contact details (phone, address, note) of an automatic order are
//   erased on delivery, on failure, on expiry and on fallback, and by cron at 2 hours at the latest. One that is still there means the
//   purge is not running, and personal data is being kept longer than the policy says.
//   ATTENTION (not red) when a send of the last 24 hours ended failed / expired / fallback: the order itself was not lost (the customer
//   was sent to WhatsApp), so this is "look at the admin screen", never a number, id or code in this public log.
// Output contract: every line is a fixed phrase. No counts, no ids, no codes, no row content.
export const CONTACT_MAX_AGE_MS = 2 * 36e5
export const SENDS_WINDOW_MS = 24 * 36e5
export const ATTENTION_STATES = ['failed', 'expired', 'fallback']

const at = r => Date.parse(r?.created_at)

// A row whose time cannot be read counts as stale: a broken read must not pass.
export function staleContacts(rows, now) {
  return rows.filter(r => { const t = at(r); return !Number.isFinite(t) || now - t > CONTACT_MAX_AGE_MS })
}

export function attentionSends(rows, now) {
  return rows.filter(r => { const t = at(r); return ATTENTION_STATES.includes(r?.state) && (!Number.isFinite(t) || now - t <= SENDS_WINDOW_MS) })
}

export function judge({ contacts, sends, now }) {
  const stale = staleContacts(contacts, now).length > 0
  const attention = attentionSends(sends, now).length > 0
  return {
    red: stale,
    attention,
    lines: [
      stale ? 'eatery auto-order contacts: RED: a contact row is older than 2 h (the purge is not running)' : 'eatery auto-order contacts: OK',
      attention ? 'eatery auto-order sends: attention: see admin' : 'eatery auto-order sends: OK',
    ],
  }
}
