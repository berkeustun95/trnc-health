import { AUTO_SEND_CONFIRM_MS } from '../constants/eatery'

// The answers of this app run's automatic orders, in memory ONLY (lines, note, delivery): the WhatsApp fallback rebuilds its
// message from them. Never persisted; gone when the app is closed.
// Each copy belongs to the account that sent it; sign-out forgets them all (utils/signOut.js).
const MAX = 10
const copies = new Map()
const hidden = new Set()   // orders the server made but nobody sent (autoOrderBlocked): no card for them

export function rememberAutoOrder(copy) {
  copies.set(copy.code, copy)
  if (copies.size > MAX) copies.delete(copies.keys().next().value)
}

export const autoOrderCopy = (code, userId) => {
  const c = copies.get(code)
  return userId && c?.userId === userId ? c : null
}
export function markWhatsAppOpened(code, userId) {
  const c = autoOrderCopy(code, userId)
  if (c) c.whatsappOpenedAt = Date.now()
}
export const hideAutoOrder = code => { hidden.add(code) }
export const autoOrderHidden = code => hidden.has(code)
export function clearAutoOrders() {
  copies.clear()
  hidden.clear()
}

// Just-sent orders the server list does not have yet (slow or lost connection), in its row shape.
export const pendingAutoOrders = (orders, partnerId, nowMs, userId) => [...copies.values()]
  .filter(c => !!userId && c.userId === userId && (!partnerId || c.partnerId === partnerId) && c.sentAt && nowMs - c.sentAt < AUTO_SEND_CONFIRM_MS && !orders.some(o => o.code === c.code))
  .map(c => ({ code: c.code, partner_id: c.partnerId, partner_name: c.partnerName, created_at: new Date(c.sentAt).toISOString(), fulfilment: c.fulfilment,
    order_status: 'sent', send_state: 'sending', delivered_at: null, confirmed_at: null, status_open: true }))
