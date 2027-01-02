import AsyncStorage from '@react-native-async-storage/async-storage'
import { PICKUP_PHONE_KEY, pickupPhoneValue, pickupPhoneEntry, loadPickupPhoneFrom, emptyBook, enterBooks, endGuestBooks, sweepMoving, loadBookFor, changeBook, clearAccount, bookAdd, bookUpdate, bookDelete, bookSetLastUsed } from './eateryAddressCore'

// The delivery address books stay on THIS phone, one per account: up to 10 addresses (name, text, optional map pin), never sent anywhere.
// This file must not import supabase or logContactEvent (test-eatery-order.mjs). Pure logic: eateryAddressCore.js.
export { ADDRESS_BOOK_MAX } from './eateryAddressCore'

// Every read-modify-write takes its turn: they all share one stored document.
let queue = Promise.resolve()
function inTurn(job) {
  const done = queue.then(job)
  queue = done.catch(() => {})
  return done
}

// App.js reports who is signed in (the Supabase user). Nobody = nothing claimed, nothing deleted: a failed token refresh
// at launch looks the same and is not a sign-out.
let current = null
export function setAddressUser(user) {
  const u = user?.id ? { id: user.id, guest: user.is_anonymous === true } : null
  current = u
  if (u) inTurn(() => enterBooks(AsyncStorage, u)).catch(() => {})   // tried again by the next read or write
  sweep()
}
// What a guest left for the account it was signing up for is deleted after an hour: while the app runs, or at its next start.
let sweepTimer = null
function sweep() {
  clearTimeout(sweepTimer)
  return inTurn(() => sweepMoving(AsyncStorage)).then(ms => {
    clearTimeout(sweepTimer)
    sweepTimer = ms == null ? null : setTimeout(sweep, ms)
  }).catch(() => {})
}
// On SIGNED_OUT: a guest never comes back, so its book goes, or moves on when it left to sign up. Real accounts' books stay.
export const endGuestAddresses = ({ signingUp = false } = {}) => inTurn(() => endGuestBooks(AsyncStorage, signingUp)).catch(() => {}).then(sweep)

// Asked when the job runs, not when it was queued: nobody reads or writes the book of a person who has left.
const signedIn = userId => (userId && userId === current?.id ? current : null)

// { v, lastUsedId, items } — the empty book when nothing is saved, malformed, not this user's, or storage failed. Never throws.
export const loadBook = userId => inTurn(() => {
  const u = signedIn(userId)
  return u ? loadBookFor(AsyncStorage, u) : emptyBook()
}).catch(() => emptyBook())

const refused = () => ({ ok: false, reason: 'storage' })
const change = (userId, fn) => inTurn(() => {
  const u = signedIn(userId)
  return u ? changeBook(AsyncStorage, u, fn) : refused()
}).catch(refused)

// { ok:true, item } | { ok:false, reason:'full'|'invalid'|'storage' }. The new address becomes the last used one.
export const addAddress = (userId, entry) => change(userId, b => bookAdd(b, entry))
export const updateAddress = (userId, id, patch) => change(userId, b => bookUpdate(b, id, patch))
export const deleteAddress = (userId, id) => change(userId, b => ({ ok: true, book: bookDelete(b, id) }))
export const setLastUsed = (userId, id) => change(userId, b => ({ ok: true, book: bookSetLastUsed(b, id) }))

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

// Account deletion: pass the deleted account's id.
export const clearBook = userId => (userId ? inTurn(() => clearAccount(AsyncStorage, userId)).catch(() => {}) : Promise.resolve())
export { emptyBook }
