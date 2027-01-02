// notifyUser: the optional params fill {event} / {n} in the recipient's language; without params nothing changes.
const mockPush = jest.fn()
jest.mock('../lib/supabase', () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { push_token: 'ExponentPushToken[x]', preferred_language: 'English' } }) }) }) }),
    rpc: jest.fn(async () => ({ error: null })),
  },
}))
const { supabase } = require('../lib/supabase')
const { notifyUser, fillParams } = require('../utils/adminNotify')

beforeEach(() => {
  mockPush.mockClear(); supabase.rpc.mockClear()
  global.fetch = jest.fn(async (url, init) => { mockPush(JSON.parse(init.body)); return {} })
})

test('fillParams replaces every placeholder and leaves text alone without params', () => {
  expect(fillParams('{event}: {n} things, {event}', { event: 'Jazz', n: 3 })).toBe('Jazz: 3 things, Jazz')
  expect(fillParams('Hello {event}', undefined)).toBe('Hello {event}')
})
test('an event name that looks like a placeholder or a replace pattern arrives unchanged', () => {
  for (const event of ['Jazz {n} Live', '{event}', 'A $& B $1']) {
    expect(fillParams('{event}: {n} things', { event, n: 3 })).toBe(`${event}: 3 things`)
    expect(fillParams('{event} is live', { event, n: undefined })).toBe(`${event} is live`)
  }
})
test('notifyUser fills {event} and {n} in the push and the inbox row', async () => {
  await notifyUser('u1', 'evOrgPushFixTitle', 'evOrgPushFixBodyMany', { event: 'Jazz Night', n: 3 })
  expect(mockPush.mock.calls[0][0]).toMatchObject({ title: 'Fix needed', body: 'Jazz Night: there are 3 things to fix.' })
  expect(supabase.rpc).toHaveBeenCalledWith('insert_notification', { p_user_id: 'u1', p_title: 'Fix needed', p_body: 'Jazz Night: there are 3 things to fix.' })
})
test('without params the text is exactly what t() gives (backwards compatible)', async () => {
  await notifyUser('u1', 'plain title', 'plain body')
  expect(mockPush.mock.calls[0][0]).toMatchObject({ title: 'plain title', body: 'plain body' })
})

const { sendPushNotification } = require('../utils/adminNotify')
describe('what the push helpers report (the admin screens warn when nobody was told)', () => {
  test('sendPushNotification: true for an accepted ticket and for a bare 200; false for an error ticket, a failed status and a throw', async () => {
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: { status: 'ok', id: 'x' } }) }))
    expect(await sendPushNotification('t', 'a', 'b')).toBe(true)
    global.fetch = jest.fn(async () => ({}))
    expect(await sendPushNotification('t', 'a', 'b')).toBe(true)
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: { status: 'error', message: 'DeviceNotRegistered' } }) }))
    expect(await sendPushNotification('t', 'a', 'b')).toBe(false)
    global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({}) }))
    expect(await sendPushNotification('t', 'a', 'b')).toBe(false)
    global.fetch = jest.fn(async () => { throw new Error('offline') })
    expect(await sendPushNotification('t', 'a', 'b')).toBe(false)
  })
  test('notifyUser: true when the inbox row was written even if the push ticket failed; false when neither worked; false without a user', async () => {
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: { status: 'error' } }) }))
    expect(await notifyUser('u1', 'a', 'b')).toBe(true)
    supabase.rpc.mockImplementationOnce(async () => ({ error: { message: 'x' } }))
    expect(await notifyUser('u1', 'a', 'b')).toBe(false)
    expect(await notifyUser(null, 'a', 'b')).toBe(false)
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: { status: 'ok' } }) }))
    supabase.rpc.mockImplementationOnce(async () => ({ error: { message: 'x' } }))
    expect(await notifyUser('u1', 'a', 'b')).toBe(true)
  })
})
