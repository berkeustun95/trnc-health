// The weekly draw's Bildirimler rows. CHECKIN_DRAW is forced on or off, never read from the repo.
const load = draw => {
  jest.resetModules()
  jest.doMock('../constants/redesign', () => ({ MARKETPLACE: false, CHECKIN_DRAW: draw }))
  return require('../utils/notificationRoute').notificationRoute
}
const TYPES = ['draw_win', 'guardian_request', 'guardian_ended']

test('on: each type has its destination', () => {
  const route = load(true)
  expect(TYPES.map(type => route({ type }))).toEqual(['draw_prize', 'draw_guardian', 'draw_ended'])
  expect(route({ type: 'duty' })).toBe('duty')
  expect(route({ type: 'toString' })).toBeNull()
})

test('off: the rows are inert, even with a duty word in the title', () => {
  const route = load(false)
  for (const type of TYPES) expect(route({ type, title: 'duty' })).toBeNull()
})
