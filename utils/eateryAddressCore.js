// Delivery address book: one per signed-in account, all in ONE stored document, so a claim is one atomic write. No AsyncStorage
// here (storage is passed in), so plain Node can test it; utils/eateryAddress.js is the storage half.
// This file must not import supabase or logContactEvent (test-eatery-order.mjs).
import { oneLine, normalizePhone, normalizeOrderPhone, formatPhone, sanitizeAddressField, addressKind, addressComplete, ADDRESS_BOOK_MAX, ADDRESS_NAME_MAX, ADDRESS_UNIT_MAX, ADDRESS_DIRECTIONS_MAX } from '../constants/eatery.js'

export { ADDRESS_BOOK_MAX, ADDRESS_NAME_MAX, ADDRESS_UNIT_MAX, ADDRESS_DIRECTIONS_MAX }
export const BOOKS_KEY = 'ada.eateryAddressBooks.v2'
// The two ownerless keys of older builds: read once, into an account's book.
export const BOOK_KEY = 'ada.eateryAddresses.v1'
export const OLD_KEY = 'ada.eateryAddress.v1'
export const PICKUP_PHONE_KEY = 'ada.eateryPickupPhone.v1'

export const emptyBook = () => ({ v: 1, lastUsedId: null, items: [] })
export const makeId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

// Both numbers valid or both null; 5 dp (~1 m).
export function normalizePin(lat, lng) {
  const ok = typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
  return ok ? { lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5 } : { lat: null, lng: null }
}

// One entry, every text field through the sanitizer; null when it has no id or no text at all.
export function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id.trim()) return null
  const pin = normalizePin(raw.lat, raw.lng)
  const e = {
    id: raw.id.trim().slice(0, 40),
    kind: addressKind(raw.kind),
    name: oneLine(raw.name, ADDRESS_NAME_MAX),
    district: sanitizeAddressField(raw.district),
    street: sanitizeAddressField(raw.street),
    building: sanitizeAddressField(raw.building),
    floor: oneLine(raw.floor, ADDRESS_UNIT_MAX),
    flat: oneLine(raw.flat, ADDRESS_UNIT_MAX),
    directions: oneLine(raw.directions, ADDRESS_DIRECTIONS_MAX),
    callPhone: normalizePhone(raw.callPhone).value ?? null,   // malformed stored value -> null
    lat: pin.lat,
    lng: pin.lng,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  }
  return e.district || e.street || e.building || e.name ? e : null
}

const fixLastUsed = (items, id) => (items.some(i => i.id === id) ? id : items[0]?.id ?? null)

// raw: a JSON string or the parsed value. Anything malformed = the empty book; never throws.
export function normalizeBook(raw, max = ADDRESS_BOOK_MAX) {
  try {
    const o = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!o || typeof o !== 'object' || o.v !== 1 || !Array.isArray(o.items)) return emptyBook()
    const seen = new Set()
    const items = []
    for (const r of o.items) {
      const e = normalizeEntry(r)
      if (!e || seen.has(e.id)) continue
      seen.add(e.id)
      items.push(e)
      if (items.length >= max) break
    }
    return { v: 1, lastUsedId: fixLastUsed(items, o.lastUsedId), items }
  } catch { return emptyBook() }
}

// ─── Pure book operations: each returns { book, ok, item?, reason? } and never mutates ───
export function bookAdd(book, entry, now = Date.now(), id = makeId()) {
  if (book.items.length >= ADDRESS_BOOK_MAX) return { book, ok: false, reason: 'full' }
  const item = normalizeEntry({ ...entry, id, updatedAt: now })
  if (!item || !addressComplete(item)) return { book, ok: false, reason: 'invalid' }
  return { book: { v: 1, lastUsedId: item.id, items: [...book.items, item] }, ok: true, item }
}
export function bookUpdate(book, id, patch, now = Date.now()) {
  const cur = book.items.find(i => i.id === id)
  if (!cur) return { book, ok: false, reason: 'missing' }
  const item = normalizeEntry({ ...cur, ...patch, id, updatedAt: now })
  if (!item) return { book, ok: false, reason: 'invalid' }
  return { book: { ...book, items: book.items.map(i => (i.id === id ? item : i)) }, ok: true, item }
}
export function bookDelete(book, id) {
  const items = book.items.filter(i => i.id !== id)
  return { v: 1, lastUsedId: fixLastUsed(items, book.lastUsedId), items }
}
export const bookSetLastUsed = (book, id) => (book.items.some(i => i.id === id) ? { ...book, lastUsedId: id } : book)

// The last phone number sent with a pick-up order: ONE value, on this phone only, stored with the account it belongs to.
// Another account's value, or anything that is not a valid order phone, reads as null.
export const pickupPhoneValue = raw => normalizeOrderPhone(raw).value ?? null
export const pickupPhoneEntry = (value, userId) => JSON.stringify({ u: userId, p: value })
export async function loadPickupPhoneFrom(storage, userId) {
  if (!userId) return null
  try {
    const raw = await storage.getItem(PICKUP_PHONE_KEY)
    if (raw == null) return null
    let e = null
    try { e = JSON.parse(raw) } catch { /* not ours */ }
    const v = e?.u === userId ? pickupPhoneValue(e.p) : null
    if (!v) await storage.removeItem(PICKUP_PHONE_KEY)
    return v
  } catch { return null }
}
// The basket's phone field: what was typed ('' counts), else for a pick-up the remembered number, else the address's number.
export const basketPhoneText = ({ typed, mode, saved, addressPhone }) =>
  typed ?? ((mode === 'pickup' && saved ? formatPhone(saved) || saved : '') || formatPhone(addressPhone))

// The one-address book of the first version: street / building / district only, no pin.
export function bookFromOld(raw) {
  try {
    const o = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!o || typeof o !== 'object') return emptyBook()
    const e = normalizeEntry({ id: makeId(), kind: 'other', name: '', street: o.street, building: o.building, district: o.district, updatedAt: Date.now() })
    return e ? { v: 1, lastUsedId: e.id, items: [e] } : emptyBook()
  } catch { return emptyBook() }
}

// ─── One book per account: { v: 2, books: { userId: book }, guest: { id, old } | null, kept: book | null, moving: [{ at, book }], stale } ───
// guest: the guest whose book is in books now; old = the entries it took from the phone's ownerless book, as they were then. kept: the ownerless
// book after its guest left, shown to nobody until a real account takes it. moving: what a guest had when it tapped sign-up, for the account that
// signs in within the hour. stale: the old keys are taken and only await removal. user: { id, guest }.
// The rules (Berke, 2027-01-01): the ownerless book goes to whoever is signed in first after the update, a guest included. A guest's own addresses
// and edits are deleted when it signs out, or move for an hour when it goes on to sign up; untouched old ones wait in kept either way.
export const MOVE_MS = 60 * 60 * 1000

const emptyDoc = (stale = false) => ({ v: 2, books: {}, guest: null, kept: null, moving: [], stale })
const isObject = o => !!o && typeof o === 'object' && !Array.isArray(o)
export const bookOf = (doc, userId) => (Object.prototype.hasOwnProperty.call(doc.books, userId) ? doc.books[userId] : emptyBook())
// Not spread / computed keys: the app's Babel turns those into plain assignment, where an id like '__proto__' is not a key.
const without = (books, userId) => Object.fromEntries(Object.entries(books).filter(([id]) => id !== userId))
const withBook = (books, userId, book) => Object.fromEntries([...Object.entries(without(books, userId)), [userId, book]])

// Nothing is ever cut from a merged book, so it may pass the limit; bookAdd still refuses a new one there.
export function mergeBooks(mine, other) {
  const have = new Set(mine.items.map(i => i.id))
  const items = [...mine.items, ...other.items.filter(i => !have.has(i.id))]
  return { v: 1, lastUsedId: fixLastUsed(items, have.has(mine.lastUsedId) ? mine.lastUsedId : other.lastUsedId), items }
}

// raw: the stored string. A malformed document reads as empty AND stale: a claim had happened, so the old keys are not claimed twice.
export function readDoc(raw) {
  if (raw == null) return emptyDoc()
  try {
    const o = JSON.parse(raw)
    const g = o.guest
    const guestOk = g === null || (isObject(g) && typeof g.id === 'string' && Array.isArray(g.old))
    if (o.v !== 2 || !isObject(o.books) || typeof o.stale !== 'boolean' || !guestOk || !(o.kept === null || isObject(o.kept))) return emptyDoc(true)
    return {
      v: 2,
      books: Object.fromEntries(Object.entries(o.books).map(([id, b]) => [id, normalizeBook(b, Infinity)])),
      guest: g && { id: g.id, old: g.old.map(normalizeEntry).filter(Boolean) },
      kept: o.kept && normalizeBook(o.kept, Infinity),
      moving: (Array.isArray(o.moving) ? o.moving : []).filter(m => isObject(m) && Number.isFinite(m.at)).map(m => ({ at: m.at, book: normalizeBook(m.book, Infinity) })),
      stale: o.stale,
    }
  } catch { return emptyDoc(true) }
}

// A clock that went back counts as over: never longer than the hour.
const stillMoving = (m, now) => now >= m.at && now - m.at < MOVE_MS
export function dropExpired(doc, now) {
  const moving = doc.moving.filter(m => stillMoving(m, now))
  return moving.length === doc.moving.length ? doc : { ...doc, moving }
}

// signingUp: the guest left through ADA's own sign-up. A plain sign-out also drops what an earlier guest had moving.
export function endGuest(doc, signingUp = false, now = Date.now()) {
  if (!doc.guest) return signingUp || doc.moving.length === 0 ? doc : { ...doc, moving: [] }
  const { id, old } = doc.guest
  const book = bookOf(doc, id)
  const items = book.items.map(e => old.find(o => o.id === e.id)).filter(Boolean)
  const left = { v: 1, lastUsedId: fixLastUsed(items, book.lastUsedId), items }
  const moving = !signingUp ? [] : book.items.length === 0 ? doc.moving : [...doc.moving, { at: now, book }]
  return { ...doc, books: without(doc.books, id), guest: null, moving, kept: items.length === 0 ? doc.kept : doc.kept ? mergeBooks(doc.kept, left) : left }
}

// oldBook: the ownerless book, when the old keys hold one.
export function enterUser(doc, user, oldBook = null, now = Date.now()) {
  // A switch without SIGNED_OUT (an e-mail link) is not a plain sign-out: what an earlier guest has moving keeps its hour.
  const d = dropExpired(doc.guest && doc.guest.id !== user.id ? { ...endGuest(doc), moving: doc.moving } : doc, now)
  const claim = !!oldBook
  const takesMoving = !user.guest && d.moving.length > 0
  const takesKept = !user.guest && !!d.kept
  let book = bookOf(d, user.id)
  // The newest first: the address typed just before signing up stays the chosen one, and an edit wins over the original in kept.
  if (takesMoving) book = mergeBooks([...d.moving].reverse().map(m => m.book).reduce(mergeBooks), book)
  if (takesKept) book = mergeBooks(book, d.kept)
  if (claim) book = mergeBooks(book, oldBook)
  const old = [...(d.guest?.old ?? []), ...(claim ? oldBook.items : [])].filter((e, i, all) => all.findIndex(o => o.id === e.id) === i)   // the first original wins
  return {
    ...d,
    books: (takesKept || takesMoving || claim) && book.items.length > 0 ? withBook(d.books, user.id, book) : d.books,
    guest: user.guest ? { id: user.id, old } : null,
    kept: takesKept ? null : d.kept,
    moving: takesMoving ? [] : d.moving,
    stale: d.stale || claim,
  }
}

// ─── Storage steps. storage: { getItem, setItem, removeItem } (AsyncStorage's shape). The caller runs them one at a time. ───
const readStored = async storage => readDoc(await storage.getItem(BOOKS_KEY))
const writeDoc = (storage, doc) => storage.setItem(BOOKS_KEY, JSON.stringify(doc))
const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b)

async function removeOldKeys(storage) {
  let gone = true
  for (const k of [BOOK_KEY, OLD_KEY]) { try { await storage.removeItem(k) } catch { gone = false } }
  return gone
}
// Only after a document that says `stale` is stored. Never throws.
async function settleStale(storage, doc) {
  if (!(await removeOldKeys(storage))) return doc
  const clean = { ...doc, stale: false }
  try { await writeDoc(storage, clean) } catch { return doc }
  return clean
}

async function readOldBook(storage) {
  try {
    const raw = await storage.getItem(BOOK_KEY)
    if (raw != null) return normalizeBook(raw)
    const old = await storage.getItem(OLD_KEY)
    return old == null ? null : bookFromOld(old)
  } catch { return null }   // unreadable now: claimed another time
}

// The stored document once this user is in it. Throws when it cannot be read or written, and then nothing has changed.
export async function enterBooks(storage, user) {
  const stored = await readStored(storage)
  const doc = enterUser(stored, user, stored.stale ? null : await readOldBook(storage))
  if (changed(stored, doc)) await writeDoc(storage, doc)
  return doc.stale ? settleStale(storage, doc) : doc
}

export async function endGuestBooks(storage, signingUp = false) {
  const stored = await readStored(storage)
  const doc = endGuest(stored, signingUp)
  if (changed(stored, doc)) await writeDoc(storage, doc)
}

// Deletes what has been moving for an hour. Returns the ms until the next one is due, or null. Throws on a storage failure.
export async function sweepMoving(storage, now = Date.now()) {
  const stored = await readStored(storage)
  const doc = dropExpired(stored, now)
  if (changed(stored, doc)) await writeDoc(storage, doc)
  return doc.moving.length === 0 ? null : Math.min(...doc.moving.map(m => m.at)) + MOVE_MS - now
}

// A failed write shows what is durably stored. Never throws.
export async function loadBookFor(storage, user) {
  try { return bookOf(await enterBooks(storage, user), user.id) } catch { /* below */ }
  try { return bookOf(await readStored(storage), user.id) } catch { return emptyBook() }
}

// fn: book → { book, ok }. Throws on a storage failure.
export async function changeBook(storage, user, fn) {
  const doc = await enterBooks(storage, user)
  const book = bookOf(doc, user.id)
  const r = fn(book)
  if (r.ok !== false && changed(book, r.book)) await writeDoc(storage, { ...doc, books: withBook(doc.books, user.id, r.book) })
  return r
}

// Account deletion: this account's book, the ownerless ones, and this account's pick-up phone. Each part on its own; never throws.
// The book gets three tries: a deleted id never signs in again, so nothing would come back for it.
export async function clearAccount(storage, userId) {
  let doc = null
  for (let tries = 0; tries < 3 && !doc; tries++) {
    try {
      const stored = await readStored(storage)
      const next = { ...stored, books: without(stored.books, userId), guest: stored.guest?.id === userId ? null : stored.guest, kept: null, moving: [], stale: true }
      await writeDoc(storage, next)
      doc = next
    } catch { /* tried again; the old keys and the phone go either way */ }
  }
  if (doc) await settleStale(storage, doc)
  else await removeOldKeys(storage)
  try {
    let phone = null
    try { phone = JSON.parse(await storage.getItem(PICKUP_PHONE_KEY)) } catch { /* unreadable */ }
    if (!phone?.u || phone.u === userId) await storage.removeItem(PICKUP_PHONE_KEY)
  } catch { /* nothing to clear */ }
}
