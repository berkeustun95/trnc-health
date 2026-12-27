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
  attempts.clear()
  lostAnswers.clear()
}

// An attempt the server has not answered, kept here because the basket outlives the restaurant page. Per account and restaurant,
// for as long as the server holds an unconfirmed order open (unconfirmed_open, 20261321).
const UNANSWERED_MS = 30 * 60 * 1000
const attempts = new Map()      // { key, id, at }: the same order sent again keeps its request id
const lostAnswers = new Map()   // { at }: the last attempt ended without an answer
const who = (userId, partnerId) => `${userId}:${partnerId}`
const fresh = (map, k, now) => {
  const v = map.get(k)
  return v && now - v.at < UNANSWERED_MS ? v : null
}
export function autoRequestId(userId, partnerId, key, newId, now = Date.now()) {
  const k = who(userId, partnerId)
  const last = fresh(attempts, k, now)
  const id = last?.key === key ? last.id : newId()
  attempts.set(k, { key, id, at: now })
  return id
}
export const autoAnswerWasLost = (userId, partnerId, now = Date.now()) => !!fresh(lostAnswers, who(userId, partnerId), now)
// answered = the reply carried data. A thrown refusal is raised before the server looks for a waiting order: it sets and clears
// nothing. kind 'lost' = no answer at all (autoErrorKind).
// A blocked reply ('waiting') keeps the lost flag until it expires: the next tap must not reach WhatsApp either.
export function settleAutoAttempt(userId, partnerId, answered, kind, now = Date.now()) {
  const k = who(userId, partnerId)
  if (answered) {
    attempts.delete(k)
    if (kind !== 'waiting') lostAnswers.delete(k)
  } else if (kind === 'lost') lostAnswers.set(k, { at: now })
}

// Just-sent orders the server list does not have yet (slow or lost connection), in its row shape.
export const pendingAutoOrders = (orders, partnerId, nowMs, userId) => [...copies.values()]
  .filter(c => !!userId && c.userId === userId && (!partnerId || c.partnerId === partnerId) && c.sentAt && nowMs - c.sentAt < AUTO_SEND_CONFIRM_MS && !orders.some(o => o.code === c.code))
  .map(c => ({ code: c.code, partner_id: c.partnerId, partner_name: c.partnerName, created_at: new Date(c.sentAt).toISOString(), fulfilment: c.fulfilment,
    order_status: 'sent', send_state: 'sending', delivered_at: null, confirmed_at: null, status_open: true }))
