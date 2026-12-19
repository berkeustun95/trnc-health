// QA #835: orgAllowance null paths + AllowanceBar boundaries (used == limit, used > limit, limit 0, null limit) + no stale words.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))
const mockRpc = { current: null }
jest.mock('../lib/supabase', () => ({ supabase: { rpc: jest.fn(() => mockRpc.current()), from: jest.fn(), storage: { from: jest.fn() } } }))
const React = require('react')
const TestRenderer = require('react-test-renderer')
const fs = require('fs')
const { readPersonalAllowance } = require('../utils/orgAllowance')
const { AllowanceBar } = require('../components/events/OrganiserEventList')
const { t, LANGUAGES } = require('../constants/i18n')

const ask = async r => { mockRpc.current = typeof r === 'function' ? r : () => Promise.resolve(r); return readPersonalAllowance() }

describe('readPersonalAllowance', () => {
  test.each([
    ['missing RPC error', { data: null, error: { code: 'PGRST202', message: 'missing' } }, null],
    ['null data', { data: null, error: null }, null],
    ['undefined data', { data: undefined, error: null }, null],
    ['empty array', { data: [], error: null }, null],
    ['array row', { data: [{ used: 2, limit: 8 }], error: null }, { used: 2, limit: 8 }],
    ['object row', { data: { used: 2, limit: 8 }, error: null }, { used: 2, limit: 8 }],
    ['strings', { data: { used: '3', limit: '8' }, error: null }, { used: 3, limit: 8 }],
    ['limit null', { data: { used: 2, limit: null }, error: null }, null],
    ['used null', { data: { used: null, limit: 8 }, error: null }, null],
    ['limit missing', { data: { used: 1 }, error: null }, null],
    ['NaN text', { data: { used: 'x', limit: 'y' }, error: null }, null],
    ['string data', { data: 'oops', error: null }, null],
    ['number data', { data: 5, error: null }, null],
    ['limit 0', { data: { used: 0, limit: 0 }, error: null }, { used: 0, limit: 0 }],
    ['limit empty string', { data: { used: 0, limit: '' }, error: null }, null],
    ['limit boolean', { data: { used: 0, limit: true }, error: null }, null],
    ['negative / fraction', { data: { used: -1, limit: 8.5 }, error: null }, null],
  ])('%s', async (_n, r, want) => { const got = await ask(r); console.log(_n, JSON.stringify(got)); expect(got).toEqual(want) })
  test('rpc rejects', async () => { expect(await ask(() => Promise.reject(new Error('net')))).toBeNull() })
  test('rpc throws synchronously', async () => { expect(await ask(() => { throw new Error('boom') })).toBeNull() })
})

const render = props => {
  let r; TestRenderer.act(() => { r = TestRenderer.create(React.createElement(AllowanceBar, { lang: 'Turkish', ...props }, props.children === undefined ? React.createElement('Add', { testID: 'add' }) : props.children)) })
  if (!r) return null
  const j = JSON.stringify(r.toJSON())
  return { json: j, hasAdd: j.includes('"Add"'), text: j }
}
describe('AllowanceBar', () => {
  const active = (n, l) => t('evOrgActive', 'Turkish').replace('{n}', n).replace('{limit}', l)
  const atl = l => t('evOrgAtLimit', 'Turkish').replace('{limit}', l)
  test('used 7 / 8: active line, add shown', () => { const r = render({ used: 7, limit: 8 }); console.log(r.json); expect(r.json).toContain(active(7, 8)); expect(r.hasAdd).toBe(true) })
  test('used == limit: at-limit line, add hidden', () => { const r = render({ used: 8, limit: 8 }); expect(r.json).toContain(atl(8)); expect(r.hasAdd).toBe(false); expect(r.json).not.toContain(active(8, 8)) })
  test('used > limit (lowered): at-limit, add hidden', () => { const r = render({ used: 10, limit: 8 }); expect(r.json).toContain(atl(8)); expect(r.hasAdd).toBe(false) })
  test('limit 0: at-limit, add hidden', () => { const r = render({ used: 0, limit: 0 }); console.log(r.json); expect(r.json).toContain(atl(0)); expect(r.hasAdd).toBe(false) })
  test('limit null: add shown, no line', () => { const r = render({ used: 3, limit: null }); expect(r.hasAdd).toBe(true); expect(r.json).not.toContain('etkinli') })
  test('limit null, no children: no bar', () => { const r = render({ used: 3, limit: null, children: null }); expect(r.json).toBe('null') })
  test('limit set, used null: add shown, no line', () => { const r = render({ used: null, limit: 8 }); expect(r.hasAdd).toBe(true); expect(r.json).not.toContain('/8') })
})

describe('no stale text', () => {
  const src = fs.readFileSync(require.resolve('../constants/i18n.js'), 'utf8')
  test('removed keys and hasMonthlyLimit gone', () => {
    const files = ['screens/EventFormScreen.js', 'screens/MyEventsScreen.js', 'screens/OrganiserHubScreen.js', 'components/events/OrganiserEventList.js', 'components/events/OrganiserRowActions.js', 'utils/orgSend.js', 'utils/orgAllowance.js', 'constants/i18n.js']
    for (const f of files) {
      const s = fs.readFileSync(require('path').join(__dirname, '..', f), 'utf8')
      expect(s).not.toMatch(/hasMonthlyLimit/)
    }
  })
  test('organiser strings (evOrg*) carry no month/payment words in any language', () => {
    const lines = src.split('\n').filter(l => /^\s*evOrg\w+:/.test(l))
    console.log('evOrg lines', lines.length)
    const bad = lines.filter(l => /ayl[ıi]k|monthly|per month|this month|\bmonth|ödeme|payment|billing|premium|upgrade|subscription|abonelik|₺|\$|€|\bmois\b|este mes|al mes|por mes|\bMonat|месяц|μήνα|شهر|ماه/i.test(l))
    console.log(bad.join('\n'))
    expect(bad).toEqual([])
  })
})
