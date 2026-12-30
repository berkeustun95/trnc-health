const fs = require('fs')
const path = require('path')
jest.mock('../lib/supabase', () => ({ supabase: {} }))
const E = require('../constants/eatery')
const { t, LANGUAGES, hasOwnTranslation } = require('../constants/i18n')

const root = path.join(__dirname, '..')
const src = f => fs.readFileSync(path.join(root, f), 'utf8')
const TAB = 'components/admin/RestaurantAutoOrdersTab.js'

const row = x => ({ partner_id: 'p', name: 'Test Diner', is_active: true, order_method: 'whatsapp', enabled: false, has_recipient: true,
  wa_masked: '+90 ••• •• 67', fail_streak: 0, can_switch_on: true, ...x })

describe('autoOrderRowView', () => {
  test('a non-owner can never switch on or edit the number, with or without one stored', () => {
    for (const has_recipient of [true, false]) {
      for (const typed of [true, false]) {
        const v = E.autoOrderRowView(row({ can_switch_on: false, has_recipient }), typed)
        expect(v).toEqual({ canOn: false, canOff: false, canEditNumber: false, reasonKey: 'adminAutoOrderOwnerOnly' })
      }
    }
  })
  test('can_switch_on must be exactly true', () => {
    for (const can_switch_on of [undefined, null, 'true', 1]) expect(E.autoOrderRowView(row({ can_switch_on }), true).canOn).toBe(false)
  })
  test('the owner needs a stored number or a valid typed one to switch on', () => {
    expect(E.autoOrderRowView(row({ has_recipient: false }), false)).toEqual({ canOn: false, canOff: false, canEditNumber: true, reasonKey: 'adminAutoOrderNeedNumber' })
    expect(E.autoOrderRowView(row({ has_recipient: false }), true)).toEqual({ canOn: true, canOff: false, canEditNumber: true, reasonKey: null })
    expect(E.autoOrderRowView(row({}), false)).toEqual({ canOn: true, canOff: false, canEditNumber: true, reasonKey: null })
  })
  test('switching off is open to any admin whenever the row is on', () => {
    for (const can_switch_on of [true, false]) {
      for (const has_recipient of [true, false]) {
        const v = E.autoOrderRowView(row({ enabled: true, can_switch_on, has_recipient }), false)
        expect(v.canOff).toBe(true)
        expect(v.canOn).toBe(false)
        expect(v.canEditNumber).toBe(can_switch_on)
      }
    }
  })
})

describe('admin number input', () => {
  test.each([['+905331234567', true], ['+90 (533) 123-45.67', true], ['05331234567', false], ['905331234567', false], ['+0533123456', false],
    ['+1234567', false], ['+1234567890123456', false], ['', false], [null, false]])('%p → %p', (input, ok) => expect(E.autoOrderNumberValid(input)).toBe(ok))

  test('the mask has the server shape and hides the middle', () => {
    expect(E.maskAutoOrderNumber('+90 533 123 45 67')).toBe('+90 ••• •• 67')
  })
})

const ERRORS = {
  owner_only: 'adminAutoOrderErrOwner', BAD_NUMBER: 'adminAutoOrderErrBadNumber', NO_RECIPIENT: 'adminAutoOrderErrNoRecipient',
  NOT_ADMIN: 'adminAutoOrderErrNotAdmin', NOT_FOUND: 'adminAutoOrderErrNotFound', BAD_ARGS: 'adminAutoOrderErrBadArgs',
}

describe('autoOrderErrorKey', () => {
  test.each(Object.entries(ERRORS))('%s', (message, key) => expect(E.autoOrderErrorKey({ message })).toBe(key))
  test('unknown, network and empty fall back to the generic text', () => {
    for (const e of [{ message: 'Network request failed' }, { message: 'toString' }, {}, null, undefined]) {
      expect(E.autoOrderErrorKey(e)).toBe('adminAutoOrderErrGeneric')
    }
  })
  test('the map names exactly what the server raises', () => {
    const sql = src('supabase/migrations/20261321_eatery_auto_orders.sql')
    const fn = sql.slice(sql.indexOf('FUNCTION public.admin_set_eatery_auto_order'), sql.indexOf('FUNCTION public.admin_eatery_auto_orders'))
    const raised = [...new Set([...fn.matchAll(/RAISE EXCEPTION '(\w+)'/g)].map(m => m[1]))].sort()
    expect(raised).toEqual(Object.keys(ERRORS).sort())
  })
})

describe('admin texts', () => {
  test('every adminAutoOrder key the code uses exists in all languages', () => {
    const used = [...new Set([...(src(TAB) + src('constants/eatery.js') + src('screens/AdminScreen.js')).matchAll(/'(adminAutoOrder\w+)'/g)].map(m => m[1]))]
    expect(used.length).toBeGreaterThan(20)
    const langs = LANGUAGES.map(l => l.key)
    expect(langs.length).toBe(9)
    for (const lang of langs) {
      expect([lang, used.filter(k => !hasOwnTranslation(k, lang) || !t(k, lang))]).toEqual([lang, []])
    }
  })
})

describe('source pins', () => {
  const files = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true })
    .flatMap(d => (d.isDirectory() ? files(`${dir}/${d.name}`) : /\.(js|jsx|ts|tsx)$/.test(d.name) ? [`${dir}/${d.name}`] : []))

  test('no app code reads the stored number', () => {
    const app = ['App.js', ...['screens', 'components', 'constants', 'utils', 'lib'].flatMap(files)]
    expect(app).toContain(TAB)
    expect(app.filter(f => src(f).includes('wa_e164'))).toEqual([])
  })
  test('the tab shows the masked number only, logs nothing and calls only its two RPCs', () => {
    const code = src(TAB)
    expect(code).toContain('wa_masked')
    expect(code).not.toContain('console.')
    expect(code).not.toContain('Alert')
    expect(code).not.toContain('.from(')
    const calls = [...code.matchAll(/\.rpc\(\s*([^,)]+)/g)].map(m => m[1].trim()).sort()
    expect([...new Set(calls)]).toEqual(["'admin_eatery_auto_orders'", "'admin_set_eatery_auto_order'"])
  })
  test('the tab is registered beside the other restaurant tools', () => {
    const admin = src('screens/AdminScreen.js')
    expect(admin).toMatch(/<OrdersTab [^>]*lang=\{adminLang\}[^>]*busy=\{pinBusy\} onBusyChange=\{setPinBusy\} \/>/)
    expect(src('components/admin/OrdersTab.js')).toContain('<RestaurantAutoOrdersTab lang={lang} onBusyChange={onBusyChange} />')
    expect(require('../utils/adminPartners').GROUPS.find(g => g.key === 'eatery').tools.map(x => x.tab)).toContain('Orders')
  })
})
