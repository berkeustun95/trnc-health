const fs = require('fs')
const path = require('path')
const { dutyTickKey } = require('../utils/dutyAlertsTick')

const src = fs.readFileSync(path.join(__dirname, '..', 'screens', 'DutyAlertsScreen.js'), 'utf8')
const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')

test('tick 2 follows what DutyListScreen will really do', () => {
  expect(dutyTickKey({ city: 'kyrenia', located: false })).toBe('dutyAlertsTickCity_kyrenia')
  expect(dutyTickKey({ city: 'kyrenia', located: true })).toBe('dutyAlertsTickNear')
  expect(dutyTickKey({ city: null, located: true })).toBe('dutyAlertsTickNear')
  expect(dutyTickKey({ city: null, located: false })).toBe('dutyAlertsTickList')
  expect(dutyTickKey({ city: 'girne', located: false })).toBe('dutyAlertsTickList')   // not a slug
})

test('every district has its own tick sentence in all 9 languages, with no placeholder left', () => {
  const { REGIONS } = require('../constants/regions')
  const { LANGUAGES, t } = require('../constants/i18n')
  const langs = LANGUAGES.map(l => l.key)
  expect(langs).toHaveLength(9)
  const keys = ['dutyAlertsTickNear', 'dutyAlertsTickList', ...REGIONS.map(r => `dutyAlertsTickCity_${r}`)]
  expect(keys).toHaveLength(9)
  for (const lang of langs) {
    for (const key of keys) {
      const text = t(key, lang)
      expect([lang, key, text]).toEqual([lang, key, expect.not.stringMatching(/^dutyAlerts|\{/)])
      // t() falls back to English silently: a non-English language must have its own sentence
      if (lang !== 'English') expect([lang, key, text]).not.toEqual([lang, key, t(key, 'English')])
    }
  }
  const cityLines = REGIONS.map(r => t(`dutyAlertsTickCity_${r}`, 'Turkish'))
  expect(new Set(cityLines).size).toBe(7)
})

test('Turkish (Set 2): exact lines, suffix right for all 7 districts', () => {
  const { t } = require('../constants/i18n')
  expect(t('dutyAlertsTickNear', 'Turkish')).toBe('Sana en yakın nöbetçi eczaneyi tek dokunuşla bul')
  expect(t('dutyAlertsTickList', 'Turkish')).toBe('Bugünkü nöbetçi eczaneleri tek dokunuşla bul')
  const want = {
    nicosia: "Lefkoşa'daki", kyrenia: "Girne'deki", famagusta: "Gazimağusa'daki", morphou: "Güzelyurt'taki",
    iskele: "İskele'deki", lefke: "Lefke'deki", karpaz: "Karpaz'daki",
  }
  for (const [slug, loc] of Object.entries(want)) {
    expect(t(`dutyAlertsTickCity_${slug}`, 'Turkish')).toBe(`${loc} nöbetçi eczaneleri tek dokunuşla bul`)
  }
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

// --- direct mode (Android 13+): the phone's own question, one "Devam" button ---

test('dutyAlertsSettingsNoteOff: its own text in all 9 languages, the exact Turkish line', () => {
  const { LANGUAGES, t, hasOwnTranslation } = require('../constants/i18n')
  for (const { key } of LANGUAGES) {
    expect([key, hasOwnTranslation('dutyAlertsSettingsNoteOff', key)]).toEqual([key, true])
    expect(t('dutyAlertsSettingsNoteOff', key)).not.toBe(t('dutyAlertsSettingsNote', key))
  }
  expect(t('dutyAlertsSettingsNoteOff', 'Turkish')).toBe('Telefonunun ayarlarından istediğin zaman açabilirsin.')
})

describe('DutyAlertsScreen direct mode (source)', () => {
  const direct = src.slice(src.indexOf('{direct ? ('), src.indexOf(') : (', src.indexOf('{direct ? (')))
  const legacy = src.slice(src.indexOf(') : (', src.indexOf('{direct ? (')), src.indexOf('</SafeAreaView>'))

  test('the legacy footer is untouched: two buttons, offer events, onEnableNotifications', () => {
    expect(legacy).toContain("t('dutyAlertsEnable', lang)")
    expect(legacy).toContain("t('dutyAlertsNotNow', lang)")
    expect(src).toMatch(/if \(!direct\) logOnboardingEvent\(OFFER_EVENTS\.shown\)/)
    expect(src).toContain('try { granted = (await onEnableNotifications()) === true } catch {}')
  })
  test('direct footer: one Devam, the note, no second button, no offer_* event', () => {
    expect(direct).toContain("t('pgContinue', lang)")
    expect(direct).not.toContain('dutyAlertsNotNow')
    expect(direct).not.toContain('Pressable')
    expect((direct.match(/<Button\b/g) || []).length).toBe(1)
    const fd = src.slice(src.indexOf('async function finishDirect'), src.indexOf('const noteKey'))
    expect(fd).not.toContain('logOnboardingEvent')
    expect(fd).toContain('outcome: granted ? OFFER_GRANTED : OFFER_DENIED')
    expect(fd).toContain("answer === 'granted' || answer === 'already'")
  })
  test('the note: granted/already -> the on note, any other answer -> the off note, none before; live region, capped, two lines reserved', () => {
    expect(src).toContain("const noteKey = dAnswer === 'granted' || dAnswer === 'already' ? 'dutyAlertsSettingsNote' : dAnswer ? 'dutyAlertsSettingsNoteOff' : null")
    expect(direct).toContain("{noteKey ? t(noteKey, lang) : ''}")
    expect(direct).toContain('accessibilityLiveRegion="polite"')
    expect(direct).toContain('maxFontSizeMultiplier={1.3}')
    expect(direct).toContain('minHeight: (fontScale > 1.15 ? 3 : 2) * s.note.lineHeight * Math.min(fontScale, 1.3)')
    expect(src).toMatch(/note:\s+\{[^}]*lineHeight: 16,/)
  })
  test('the location button is off while the question is pending, and a location tap is ignored then', () => {
    expect(src).toContain('disabled={!!busy || dAsking}')
    expect(src).toContain('if (locating || busy || askRef.current) return')
  })
  test('timing goes through the gate: backgrounded cancels, active pokes, the end of a location flow pokes, unmount stops', () => {
    expect(src).toContain("isActive: () => AppState.currentState === 'active'")
    expect(src).toContain('isLocating: () => locatingRef.current')
    expect(src).toContain("if (next === 'active') { gate.poke(); rereadAnswer() } else gate.cancel()")
    expect(src).toContain('useEffect(() => { if (!locating) gateRef.current?.poke() }, [locating])')
    expect(src).toContain('return () => { aliveRef.current = false; gate.stop(); stuck.stop(); sub.remove() }')
  })
  test('the question waits for the boot splash (covered), starts its 500 ms when it ends; a lost answer is recovered after 3 s in front', () => {
    expect(src).toContain('isCovered: () => coveredRef.current')
    expect(src).toContain('if (!coveredRef.current) gate.poke()')
    expect(src).toContain('useEffect(() => { if (covered) gateRef.current?.cancel(); else gateRef.current?.poke() }, [covered])')
    expect(src).toContain('createStuckWatch({ onStuck: () => { direct.recover().catch(() => {}) } })')
    expect(src).toContain('stuckRef.current?.start()')
    expect(src).toContain('stuck.setActive(next === \'active\')')
    expect(src).toContain('gate.stop(); stuck.stop(); sub.remove()')
  })
  test('no animation was added', () => {
    expect(src).not.toMatch(/Animated|LayoutAnimation|withTiming|withSpring/)
  })
})
