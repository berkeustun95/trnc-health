// Runs the basket's own phone-field lines (cut out of EateryPartnerScreen.js) as a hook, with the real basketPhoneText.
const fs = require('fs')
const path = require('path')
const { useState, useEffect } = require('react')
const { renderHook, act } = require('@testing-library/react-native')
const { basketPhoneText } = require('../utils/eateryAddressCore')

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
const screen = read('screens/EateryPartnerScreen.js')
const from = screen.indexOf('  const phoneText = basketPhoneText(')
const to = screen.indexOf('  // 18+ partners', from)
const body = screen.slice(from, to)

const SAVED = '+905330000000', ADDRESS = '+905330000001'
const setup = (clears = true) => renderHook(({ mode }) => {
  const [typedPhone, setTypedPhone] = useState(null)
  const [savedPhone, setSavedPhone] = useState(SAVED)
  const env = { basketPhoneText, useEffect, typedPhone, setTypedPhone, savedPhone, setSavedPhone, setOrderError: () => {}, clearPickupPhone: async () => clears, delivery: { mode, callPhone: ADDRESS } }
  return new Function(...Object.keys(env), `${body}\nreturn { phoneText, onTypedPhone, forgetPhone }`)(...Object.values(env))
}, { initialProps: { mode: 'pickup' } })

test('the slice holds the clear and the field text', () => {
  expect(from).toBeGreaterThan(-1)
  expect(to).toBeGreaterThan(from)
  for (const part of ['forgetPhone', 'clearPickupPhone', 'delivery.mode']) expect(body).toContain(part)
})

test('clearing empties the pick-up field, and delivery still fills in the address\'s own number', async () => {
  const h = await setup()
  expect(h.result.current.phoneText).toBe('+90 533 000 00 00')
  await act(async () => { expect(await h.result.current.forgetPhone()).toBe(true) })
  expect(h.result.current.phoneText).toBe('')
  await h.rerender({ mode: 'delivery' })
  expect(h.result.current.phoneText).toBe('+90 533 000 00 01')
})

test('a typed number survives the switch', async () => {
  const h = await setup()
  await act(async () => { h.result.current.onTypedPhone('0533 999') })
  await h.rerender({ mode: 'delivery' })
  expect(h.result.current.phoneText).toBe('0533 999')
})

test('a clear that failed keeps the number on screen', async () => {
  const h = await setup(false)
  await act(async () => { expect(await h.result.current.forgetPhone()).toBe(false) })
  expect(h.result.current.phoneText).toBe('+90 533 000 00 00')
})
