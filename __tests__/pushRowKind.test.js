import { pushRowKind, isEventOnly, KEY_EVENT_PUSH_ON } from '../utils/eventAsk'

const on = { status: 'granted', canAskAgain: true }
const off = { status: 'denied', canAskAgain: true }
const blocked = { status: 'denied', canAskAgain: false }

test.each([
  ['not read yet', { perm: null, offerLater: true, eventOnly: true }, null],
  ['everything on', { perm: on, offerLater: false, eventOnly: false }, null],
  ['general yes wins over a left-over event yes', { perm: on, offerLater: false, eventOnly: true }, null],
  ['event reminders only', { perm: on, offerLater: true, eventOnly: true }, 'eventOnly'],
  ['allowed on the phone, said later', { perm: on, offerLater: true, eventOnly: false }, 'off'],
  ['said yes to events, then switched off on the phone', { perm: off, offerLater: true, eventOnly: true }, 'off'],
  ['blocked on the phone, event yes stored', { perm: blocked, offerLater: true, eventOnly: true }, 'settings'],
])('%s', (_, input, want) => expect(pushRowKind(input)).toBe(want))

test('event-only belongs to the account that said yes', async () => {
  const storage = { getItem: async k => (k === KEY_EVENT_PUSH_ON ? 'a' : null) }
  expect(await isEventOnly(storage, 'a')).toBe(true)
  expect(await isEventOnly(storage, 'b')).toBe(false)
  expect(await isEventOnly(storage, undefined)).toBe(false)
  expect(await isEventOnly({ getItem: async () => { throw new Error('x') } }, 'a')).toBe(false)
})
