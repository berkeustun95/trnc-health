import AsyncStorage from '@react-native-async-storage/async-storage'
import { BOOK_KEY, OLD_KEY, PICKUP_PHONE_KEY, pickupPhoneValue, pickupPhoneEntry, loadPickupPhoneFrom, emptyBook, loadBookFrom, bookAdd, bookUpdate, bookDelete, bookSetLastUsed } from './eateryAddressCore'

// The delivery address book stays on THIS phone: up to 10 addresses (name, text, optional map pin), never sent anywhere.
// This file must not import supabase or logContactEvent (test-eatery-order.mjs). Pure logic: eateryAddressCore.js.
export { ADDRESS_BOOK_MAX } from './eateryAddressCore'

// { v, lastUsedId, items } — the empty book when nothing is saved, malformed, or storage failed. Never throws.
export const loadBook = () => loadBookFrom(AsyncStorage)

async function change(fn) {
  try {
    const book = await loadBook()
    const r = fn(book)
    if (r.ok === false) return r
    await AsyncStorage.setItem(BOOK_KEY, JSON.stringify(r.book))
    return r
  } catch { return { ok: false, reason: 'storage' } }
}

// { ok:true, item } | { ok:false, reason:'full'|'invalid'|'storage' }. The new address becomes the last used one.
export const addAddress = entry => change(b => bookAdd(b, entry))
export const updateAddress = (id, patch) => change(b => bookUpdate(b, id, patch))
export const deleteAddress = id => change(b => ({ ok: true, book: bookDelete(b, id) }))
export const setLastUsed = id => change(b => ({ ok: true, book: bookSetLastUsed(b, id) }))

// The last pick-up phone: written after a pick-up order was sent, removed by the basket's clear button and by every sign-out (App.js SIGNED_OUT). Same rules as the book. Never throws.
export const loadPickupPhone = userId => loadPickupPhoneFrom(AsyncStorage, userId)
// It belongs to one account: App.js reports who is signed in, a switch without a sign-out (an e-mail link) clears it too,
// and an order answered after its sender left is not remembered. A switch nobody saw (an offline start, a failed delete) is caught on read.
let phoneUser = null
export function setPickupPhoneUser(userId) {
  const before = phoneUser
  phoneUser = userId ?? null
  if (before && before !== phoneUser) clearPickupPhone()
}
// Taken when an order is sent, asked when its answer arrives: is its sender still the one signed in? Nobody reported both times
// (a start offline) counts as unchanged.
export function watchSender(userId) {
  const sender = userId ?? null
  const unknown = phoneUser === null
  return () => phoneUser === sender || (unknown && phoneUser === null)
}
// true = kept for this account.
export async function savePickupPhone(value, userId) {
  const v = pickupPhoneValue(value)
  if (!v || !userId || userId !== phoneUser) return false
  try { await AsyncStorage.setItem(PICKUP_PHONE_KEY, pickupPhoneEntry(v, userId)) } catch { return false /* typed again next time */ }
  if (userId === phoneUser) return true
  await clearPickupPhone()   // the sender left while it was being written
  return false
}
// false = the phone could not delete it, so the basket must not say it is gone.
export async function clearPickupPhone() {
  try { await AsyncStorage.removeItem(PICKUP_PHONE_KEY); return true } catch { return false }
}

// Account deletion: the book, the pre-book key and the pick-up phone.
export async function clearBook() {
  for (const k of [BOOK_KEY, OLD_KEY, PICKUP_PHONE_KEY]) { try { await AsyncStorage.removeItem(k) } catch { /* nothing to clear */ } }
}
export { emptyBook }
