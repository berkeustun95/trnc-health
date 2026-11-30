const fs = require('fs')
const path = require('path')
const { dutyTickKey } = require('../utils/dutyAlertsTick')

const src = fs.readFileSync(path.join(__dirname, '..', 'screens', 'DutyAlertsScreen.js'), 'utf8')
const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')

test('tick 2 follows what DutyListScreen will really do', () => {
  expect(dutyTickKey({ city: 'girne', located: false })).toBe('dutyAlertsTickCity')
  expect(dutyTickKey({ city: 'girne', located: true })).toBe('dutyAlertsTickNear')
  expect(dutyTickKey({ city: null, located: true })).toBe('dutyAlertsTickNear')
  expect(dutyTickKey({ city: null, located: false })).toBe('dutyAlertsTickList')
})

test('the footer is pinned outside the ScrollView and holds both actions', () => {
  const scrollEnd = src.indexOf('</ScrollView>')
  const footer = src.indexOf('<View style={s.footer}>')
  expect(scrollEnd).toBeGreaterThan(-1)
  expect(footer).toBeGreaterThan(scrollEnd)
  const body = src.slice(footer, src.indexOf('</SafeAreaView>'))
  expect(body).toContain("t('dutyAlertsEnable', lang)")
  expect(body).toContain("t('dutyAlertsNotNow', lang)")
  expect(src).toMatch(/footer:\s*\{ flexShrink: 0/)
  expect(src).toMatch(/scrollView: \{ flex: 1 \}/)
  expect(src).toMatch(/later:\s*\{[^}]*minHeight: 44/)
})

test('App passes the existing fix and the screen tracks a new one', () => {
  expect(app).toMatch(/<DutyAlertsScreen [^>]*hasLocation=\{!!userLocation\}/)
  expect(src).toMatch(/setLocatedHere\(true\)/)
  expect(src).toMatch(/located: locatedHere \|\| hasLocation === true/)
})

test('the sample lock screen box is always teal and its background fills the padding box', () => {
  const { colors } = require('../constants/theme')
  const lock = src.match(/lock:\s*\{[^}]*\}/)[0]
  expect(colors.primaryDark).toBeTruthy()
  expect(lock).toContain('backgroundColor: colors.primaryDark')
  expect(src).toMatch(/lockBgWrap:\s*\{ \.\.\.StyleSheet\.absoluteFillObject \}/)
  expect(src).toMatch(/lockBg:\s*\{ width: '100%', height: '100%' \}/)
  const open = src.indexOf('<View style={s.lock} ')
  const afterOpen = src.slice(src.indexOf('>', open) + 1).trimStart()
  expect(afterOpen.startsWith('<View style={s.lockBgWrap} pointerEvents="none">')).toBe(true)
  const wrap = afterOpen.slice(0, afterOpen.indexOf('</View>'))
  expect(wrap).toContain('<Image source={LOCKSCREEN} resizeMode="stretch" style={s.lockBg} />')
})
