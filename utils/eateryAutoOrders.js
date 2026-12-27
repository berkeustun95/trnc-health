import { AUTO_SEND_CONFIRM_MS } from '../constants/eatery'

// The answers of this app run's automatic orders, in memory ONLY (lines, note, delivery): the WhatsApp fallback rebuilds its
// message from them. Never persisted; gone when the app is closed.
const MAX = 10
const copies = new Map()

export function rememberAutoOrder(copy) {
  copies.set(copy.code, copy)
  if (copies.size > MAX) copies.delete(copies.keys().next().value)
}

export const autoOrderCopy = code => copies.get(code) || null

// Just-sent orders the server list does not have yet (slow or lost connection), in its row shape.
export const pendingAutoOrders = (orders, partnerId, nowMs) => [...copies.values()]
  .filter(c => (!partnerId || c.partnerId === partnerId) && c.sentAt && nowMs - c.sentAt < AUTO_SEND_CONFIRM_MS && !orders.some(o => o.code === c.code))
  .map(c => ({ code: c.code, partner_id: c.partnerId, partner_name: c.partnerName, created_at: new Date(c.sentAt).toISOString(), fulfilment: c.fulfilment,
    order_status: 'sent', send_state: 'sending', delivered_at: null, confirmed_at: null, status_open: true }))
