// Preview-only sample of bar C ("a live event whose photos are hidden") on the admin organiser list. a) every Preview switch is closed outside the Preview build,
// even with __DEV__ true; b) the production list shows nothing of it; c) on Preview the sample bar shows and its button sends nothing; d) also when the list fails to load.
let mockClient
jest.mock('@expo/vector-icons', () => ({ Ionicons: props => require('react').createElement('Icon', props) }))
jest.mock('../lib/supabase', () => ({ supabase: new Proxy({}, { get: (_, k) => mockClient?.[k] }) }))
const mockNotify = jest.fn(async () => true)
jest.mock('../utils/adminNotify', () => ({ notifyUser: (...a) => mockNotify(...a) }))
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }) => children, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
jest.mock('../components/ui/BottomSheet', () => ({
  __esModule: true,
  default: ({ visible, children }) => (visible === true ? require('react').createElement('Sheet', null, children) : null),
}))
jest.mock('../components/ui/Button', () => ({ __esModule: true, default: props => require('react').createElement('Button', props) }))

const { makeFake } = require('./helpers/organiserFake')

const BAR = '“Sample Night (test)” is live, but its photos are hidden.'
const SWITCH = 'Sample: hidden photos bar (test)'
const constants = appVariant => ({ __esModule: true, default: { expoConfig: appVariant === null ? null : { extra: appVariant === undefined ? {} : { appVariant } } } })

// every module is loaded fresh, against the REAL constants/redesign, with only expo-constants answering
const fresh = appVariant => {
  jest.resetModules()
  jest.doMock('expo-constants', () => constants(appVariant))
}
afterEach(() => { jest.dontMock('expo-constants'); mockClient = undefined; mockNotify.mockClear() })

describe('a: the gate, at the root, for every Preview switch', () => {
  const flags = () => ({
    build: require('../constants/redesign').IS_PREVIEW_BUILD,
    age: require('../utils/orgAgePreview').AGE_PREVIEW_ENABLED,
    org: require('../utils/orgStatePreview').ORG_STATE_PREVIEW_ENABLED,
    sample: require('../utils/sampleLiveEvent').SAMPLE_ENABLED,
    hiddenLive: require('../utils/hiddenLivePreview').HIDDEN_LIVE_PREVIEW_ENABLED,
    row: require('../utils/hiddenLivePreview').sampleHiddenLive(),
  })
  test.each([['absent', undefined], ['production', 'production'], ['expoConfig null', null]])('%s: every switch is closed even with __DEV__ true', (_n, variant) => {
    expect(global.__DEV__).toBe(true)
    fresh(variant)
    expect(flags()).toEqual({ build: false, age: false, org: false, sample: false, hiddenLive: false, row: null })
  })
  test('preview: every switch is open and the sample row is frozen, in memory', () => {
    fresh('preview')
    const f = flags()
    expect(f).toMatchObject({ build: true, age: true, org: true, sample: true, hiddenLive: true })
    expect(f.row).toEqual({ id: 'preview-hidden-live', title: 'Sample Night (test)', preview: true })
    expect(Object.isFrozen(f.row)).toBe(true)
  })
})

// a client that logs every property read and every call, on the fake and on everything it hands out
function recording(target) {
  const log = []
  const wrap = (obj, path) => new Proxy(obj, {
    get(t, k, recv) {
      const v = Reflect.get(t, k, recv)
      if (typeof k === 'symbol') return v
      const p = `${path}.${String(k)}`
      log.push(`get ${p}`)
      return v !== null && (typeof v === 'object' || typeof v === 'function') ? wrap(v, p) : v
    },
    apply(t, thisArg, args) {
      log.push(`call ${path}(${JSON.stringify(args)})`)
      const out = Reflect.apply(t, thisArg, args)
      return out !== null && typeof out === 'object' && !(out instanceof Promise) ? wrap(out, `${path}()`) : out
    },
  })
  return { client: wrap(target, 'client'), log }
}

const load = (appVariant) => {
  fresh(appVariant)
  const React = require('react')
  const TestRenderer = require('react-test-renderer')
  const Review = require('../components/admin/OrganiserReviewList').default
  const Notice = require('../components/admin/OrganiserNotice').default
  const List = () => {   // the parent (EventsTab) shows the result line
    const [notice, setNotice] = React.useState(null)
    return React.createElement(React.Fragment, null, React.createElement(Notice, { notice, onDismiss: () => setNotice(null) }), React.createElement(Review, { onNotice: setNotice }))
  }
  return { React, TestRenderer, List }
}
const text = r => r.root.findAll(n => n.type === 'Text').map(n => [].concat(n.props.children).join('')).join('|')
const buttonOf = (r, title) => r.root.findAll(n => n.type === 'Button' && n.props.title === title)[0]
const switchOf = r => r.root.findAll(n => n.props.accessibilityLabel === SWITCH && n.props.onValueChange)[0]
const settings = { admin_event_settings: async () => ({ data: { settings: { approvals_open: true } }, error: null }) }
const okRpc = { ...settings, admin_event_review_queue: async () => ({ data: [], error: null }), admin_hidden_events: async () => ({ data: [], error: null }) }
const badRpc = { ...settings, admin_event_review_queue: async () => ({ data: null, error: { message: 'x' } }), admin_hidden_events: async () => ({ data: null, error: { message: 'x' } }) }

const mounted = []
const flush = async act => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve() }) }
async function render(appVariant, rpc) {
  const { React, TestRenderer, List } = load(appVariant)
  const { act } = TestRenderer
  const rec = recording(makeFake({ rpc }))
  mockClient = rec.client
  let r
  await act(async () => { r = TestRenderer.create(React.createElement(List)) })
  mounted.push([r, act])
  await flush(act)
  return { r, act, rec }
}
afterEach(() => { mounted.splice(0).forEach(([r, act]) => act(() => { r.unmount() })) })

describe('b: production gate, rendered', () => {
  test.each([['absent', undefined], ['production', 'production']])('%s: no switch row, no sample bar, nothing that says Sample', async (_n, variant) => {
    const { r } = await render(variant, okRpc)
    expect(switchOf(r)).toBeUndefined()
    expect(text(r)).not.toContain('Sample')
    expect(text(r)).not.toContain('is live, but its photos are hidden.')
  })
})

describe.each([['loaded', okRpc], ['the RPCs return an error', badRpc]])('c/d: Preview gate, list %s', (_name, rpc) => {
  test('switch off by default; on: the exact bar; the button sends nothing, says the photos are back and switches off', async () => {
    const { r, act, rec } = await render('preview', rpc)
    expect(switchOf(r)).toBeTruthy()
    expect(switchOf(r).props.value).toBe(false)
    expect(text(r)).toContain(SWITCH)
    expect(text(r)).toContain('Shows the bar with a made-up event. Sends nothing.')
    expect(text(r)).not.toContain('is live, but its photos are hidden.')
    const before = [...rec.log]
    expect(before.some(x => x.startsWith('call client.rpc'))).toBe(true)   // the recorder sees the list's own load
    await act(async () => { switchOf(r).props.onValueChange(true) })
    await flush(act)
    expect(text(r)).toContain(BAR)
    expect(switchOf(r).props.value).toBe(true)
    expect(buttonOf(r, 'Bring photos back')).toBeTruthy()
    await act(async () => { buttonOf(r, 'Bring photos back').props.onPress() })
    await flush(act)
    expect(text(r)).toContain('The photos are back.')
    expect(text(r)).not.toContain('is live, but its photos are hidden.')
    expect(switchOf(r).props.value).toBe(false)
    expect(rec.log).toEqual(before)
    expect(mockNotify).not.toHaveBeenCalled()
  })
})
