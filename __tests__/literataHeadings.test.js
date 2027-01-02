// ADA's own headings are Literata when the optional font loaded, Inter otherwise (utils/optionalFonts.js,
// utils/headingFace.js). The loader keeps one frozen answer per app session, so every case starts from a
// fresh module registry (and takes React from that same registry).
jest.mock('expo-font', () => ({ loadAsync: jest.fn() }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => new Proxy({}, { get: () => () => null }))
jest.mock('../components/SplashStatusBar', () => () => null)
jest.mock('../components/ui/IconButton', () => () => null)

const fs = require('fs')
const path = require('path')
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8')

const LITERATA = 'Literata_600SemiBold'
const SEVEN = ['Turkish', 'English', 'Russian', 'Greek', 'German', 'French', 'Spanish']

function fresh() {
  jest.resetModules()
  return {
    React: require('react'),
    rtl: require('@testing-library/react-native/pure'),
    RN: require('react-native'),
    loadAsync: require('expo-font').loadAsync,
    fonts: require('../utils/optionalFonts'),
    headingFace: require('../utils/headingFace').headingFace,
  }
}

async function start(map, load) {
  const env = fresh()
  env.loadAsync.mockImplementation(load)
  env.hook = await env.rtl.renderHook(() => env.fonts.useOptionalFonts(map))
  return env
}
const tick = (env, ms) => env.rtl.act(async () => { await jest.advanceTimersByTimeAsync(ms) })

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

test('a rejected load settles without waiting, and no heading face is used', async () => {
  const env = await start({ [LITERATA]: 1 }, () => Promise.reject(new Error('bad file')))
  await tick(env, 0)
  expect(env.hook.result.current).toBe(true)
  expect(env.headingFace('Turkish')).toBeNull()
})

test('a load that throws synchronously is treated the same way', async () => {
  const env = await start({ [LITERATA]: 1 }, () => { throw new Error('native module') })
  await tick(env, 0)
  expect(env.hook.result.current).toBe(true)
  expect(env.headingFace('Turkish')).toBeNull()
})

test('a load that never answers settles at the timeout, and a late arrival changes nothing', async () => {
  let arrive
  const env = await start({ [LITERATA]: 1 }, () => new Promise(res => { arrive = res }))
  await tick(env, 1999)
  expect(env.hook.result.current).toBe(false)
  await tick(env, 1)
  expect(env.hook.result.current).toBe(true)
  await env.rtl.act(async () => { arrive() })
  expect(env.headingFace('Turkish')).toBeNull()
  // A second mount in the same session starts settled.
  const again = await env.rtl.renderHook(() => env.fonts.useOptionalFonts({ [LITERATA]: 1 }))
  expect(again.result.current).toBe(true)
})

test('a loaded font is used for the seven languages only, and the timer is cleared', async () => {
  const env = await start({ [LITERATA]: 1 }, () => Promise.resolve())
  await tick(env, 0)
  expect(env.hook.result.current).toBe(true)
  expect(jest.getTimerCount()).toBe(0)
  for (const lang of SEVEN) expect(env.headingFace(lang)).toEqual({ fontFamily: LITERATA })
  for (const lang of ['Arabic', 'Persian', 'tr', undefined]) expect(env.headingFace(lang)).toBeNull()
})

test('a damaged file is not used, even when the phone loads it without an error', async () => {
  const run = async info => {
    jest.doMock('@react-native/assets-registry/registry', () => ({ getAssetByID: () => ({ fileHashes: ['abc'] }) }))
    jest.doMock('expo', () => ({ requireOptionalNativeModule: () => ({ getInfoAsync: info }) }))
    const env = fresh()
    env.RN.Image.resolveAssetSource = () => ({ uri: 'file:///x.ttf' })
    env.loadAsync.mockResolvedValue()
    await env.rtl.renderHook(() => env.fonts.useOptionalFonts({ [LITERATA]: 1 }))
    await tick(env, 0)
    return env.headingFace('Turkish')
  }
  try {
    expect(await run(async () => ({ exists: true, md5: 'abc' }))).toEqual({ fontFamily: LITERATA })
    expect(await run(async () => ({ exists: true, md5: 'cut' }))).toBeNull()
    expect(await run(async () => ({ exists: false }))).toBeNull()
    expect(await run(() => Promise.reject(new Error('unreadable')))).toBeNull()
  } finally {
    jest.dontMock('expo'); jest.dontMock('@react-native/assets-registry/registry')
  }
})

test('one failed font does not disqualify another', async () => {
  const env = await start({ Broken_400Regular: 1, [LITERATA]: 2 },
    map => (map.Broken_400Regular ? Promise.reject(new Error('x')) : Promise.resolve()))
  await tick(env, 0)
  expect(env.fonts.isOptionalFontUsable(LITERATA)).toBe(true)
  expect(env.fonts.isOptionalFontUsable('Broken_400Regular')).toBe(false)
})

test('the shared headers change only when adaHeading asks for it', async () => {
  const env = await start({ [LITERATA]: 1 }, () => Promise.resolve())
  await tick(env, 0)
  const ScreenHeader = require('../components/ui/ScreenHeader').default
  const SectionHeader = require('../components/ui/SectionHeader').default
  const { type, colors } = require('../constants/theme')
  const { createElement: h } = env.React
  const styleOf = async el => {
    const view = await env.rtl.render(el)
    return env.RN.StyleSheet.flatten(view.getByText('Title').props.style)
  }
  expect(await styleOf(h(ScreenHeader, { title: 'Title', lang: 'Turkish' })))
    .toEqual({ ...type.sheetTitle, color: colors.textPrimary })
  expect(await styleOf(h(SectionHeader, { title: 'Title', lang: 'Turkish' })))
    .toEqual({ ...type.sectionHeading, color: colors.textPrimary, flexShrink: 1 })
  const heading = { fontSize: 20, lineHeight: 26, fontFamily: LITERATA }
  expect(await styleOf(h(ScreenHeader, { title: 'Title', lang: 'Turkish', adaHeading: true })))
    .toEqual({ ...heading, color: colors.textPrimary })
  expect(await styleOf(h(SectionHeader, { title: 'Title', lang: 'Turkish', adaHeading: true })))
    .toEqual({ ...heading, color: colors.textPrimary, flexShrink: 1 })
  expect(await styleOf(h(SectionHeader, { title: 'Title', lang: 'Arabic', adaHeading: true })))
    .toMatchObject({ fontSize: 20, fontFamily: 'Inter_700Bold' })
})

test('BottomSheet keeps its title unless adaHeading asks, and Arabic and Persian stay Inter', async () => {
  const env = await start({ [LITERATA]: 1 }, () => Promise.resolve())
  await tick(env, 0)
  const BottomSheet = require('../components/ui/BottomSheet').default
  const { type, scale, colors } = require('../constants/theme')
  const styleOf = async props => {
    const view = await env.rtl.render(env.React.createElement(BottomSheet, { visible: true, title: 'Title', ...props }))
    return env.RN.StyleSheet.flatten(view.getByText('Title').props.style)
  }
  const today = { ...type.sheetTitle, color: colors.textPrimary, flex: 1 }
  expect(await styleOf({ lang: 'Turkish' })).toEqual(today)
  expect(await styleOf({ lang: 'Turkish', adaHeading: false })).toEqual(today)
  expect(await styleOf({ lang: 'Turkish', adaHeading: true })).toEqual({ ...today, ...scale.heading, fontFamily: LITERATA })
  for (const lang of ['Arabic', 'Persian']) expect(await styleOf({ lang, adaHeading: true })).toEqual({ ...today, ...scale.heading })
})

test('Profile section titles change for customer accounts only', () => {
  const src = read('screens/ProfileScreen.js')
  expect(src).toContain("const elegant = profile?.role === 'customer'")
  expect(src).toContain('const sx = elegant ? customerStyles : s\n')
  expect(src).toContain('const sectionTitle = elegant ? [sx.sectionTitle, headingFace(lang)] : sx.sectionTitle\n')
  expect(src).toMatch(/^const customerStyles = \{[^}]*?sectionTitle:\s+\{ \.\.\.s\.sectionTitle, \.\.\.scale\.name, color: colors\.textPrimary \},/m)
  // The drop-downs exist for customers only; every other role keeps the open sections and the plain "Kişisel bilgiler" row.
  expect(src).toContain('const drop = elegant ? { who: session?.user?.id, titleStyle: [sx.accordionTitle, headingFace(lang)] } : null')
  expect(src).toContain("<Text style={sx.accordionTitle}>{t('personalInfo', lang)}")
  expect(src.match(/titleStyle=\{sectionTitle\}/g)).toHaveLength(10)
  expect(src.match(/ drop=\{drop\}/g)).toHaveLength(10)
  // Section labels, clearly under the page title (Berke, 2026-12-30: 20 was as big as the title).
  const { scale, type } = require('../constants/theme')
  const sizes = src.match(/^const customerStyles = \{[\s\S]*?^\}/m)[0].match(/(?:sectionTitle|accordionTitle):[^\n]*?\.\.\.scale\.(\w+)/g).map(m => m.match(/scale\.(\w+)/)[1])
  expect(sizes).toEqual(['name', 'name'])
  expect(scale.name.fontSize).toBeLessThanOrEqual(type.pageTitle.fontSize - 4)
  // The provider look is the base style, unchanged, and no section title reaches for it directly.
  expect(src).toMatch(/^ {2}sectionTitle: +\{ \.\.\.type\.meta, fontFamily: font\.semibold, color: colors\.textSecondaryOnPage, marginBottom: 14, marginTop: 4 \},$/m)
  expect(src).not.toMatch(/(style|titleStyle)=\{s\.sectionTitle\}/)
  expect(src.match(/(<Text style|titleStyle)=\{sectionTitle\}/g)).toHaveLength(10)
})

test('the event detail heading keeps the space above the text, so the ticket button does not move', () => {
  const { scale } = require('../constants/theme')
  const src = read('screens/EventsScreen.js')
  const title = src.match(/^\s*descTitle:\s*\{ \.\.\.scale\.(\w+), color: C\.textPrimary, marginBottom: (\d+) \}/m)
  const block = src.match(/^\s*descBlock:\s*\{ marginTop: 16 - StyleSheet\.hairlineWidth, paddingTop: (\d+), paddingBottom: 16,/m)
  expect(title).not.toBeNull()
  expect(block).not.toBeNull()
  // Before Literata: 16 of padding + a 20 row + 6 under it.
  expect(Number(block[1]) + scale[title[1]].lineHeight + Number(title[2])).toBe(42)
  // A second line would push the button down too: the title keeps the full width and shrinks to one line.
  expect(src).toMatch(/<Text style=\{\[rd\.descTitle, headingFace\(lang\)\]\} numberOfLines=\{1\} adjustsFontSizeToFit minimumFontScale=\{0\.5\}/)
  expect(src.match(/^  descBlock:\s*\{ marginTop: 16 - [^}]*\}/m)[0]).not.toContain('paddingRight')
  expect(src).toMatch(/^  descText:\s*\{ \.\.\.type\.body, color: C\.textPrimary, paddingRight: 32 \}/m)
})

// Every element that asks for the heading face, with its text or title.
const HEADING_FILES = ['screens', 'components'].flatMap(dir =>
  fs.readdirSync(path.join(__dirname, '..', dir), { recursive: true })
    .filter(f => f.endsWith('.js')).map(f => `${dir}/${f}`))
const DROP_FILE = 'components/ProfileSection.js'   // draws the title its callers pass; the callers are the ones checked
const headings = HEADING_FILES.flatMap(file => {
  const src = read(file)
  return [
    ...src.matchAll(/<(Text|OnPhotoLabel)\b[^\n]*headingFace\([^\n]*?>(?:\{|\n\s*\{)(.*?)\}\s*<\/\1>/gs),
    ...src.matchAll(/<\w*Header\b(?=(?:(?!\/>)[\s\S])*?\badaHeading\b)(?:(?!\/>)[\s\S])*?\btitle=\{([^\n]*?)\}(?=\s)/g),
    ...src.matchAll(/<BottomSheet\b(?=(?:(?!>\n)[\s\S])*?\badaHeading\b)(?:(?!>\n)[\s\S])*?\btitle=\{([^\n]*?)\}(?=\s)/g),
    // Profil keeps its section-title style in one const (customers only).
    ...src.matchAll(/<Text style=\{sectionTitle\}[^\n]*?>\{([^\n]*?)\}<\/Text>/g),
    ...(file === DROP_FILE ? [] : src.matchAll(/<(?:DropRow|ProfileSection)\b[^\n]*? title=\{([^\n]*?)\}(?=\s)/g)),
  ].map(m => ({ file, text: m[2] ?? m[1] }))
})

test('only ADA words wear the heading face, never a partner, pharmacy, event or person name', () => {
  const uses = HEADING_FILES.reduce((n, file) => n +
    (read(file).match(/headingFace\(lang\)|<\w*Header\b(?:(?!\/>)[\s\S])*?\badaHeading\b|<BottomSheet\b(?:(?!>\n)[\s\S])*?\badaHeading\b|<Text style=\{sectionTitle\}/g) || []).length
    + (file === DROP_FILE ? 0 : (read(file).match(/<(DropRow|ProfileSection)\b/g) || []).length), 0)
    - (read('screens/ProfileScreen.js').match(/^ *const (sectionTitle|drop) = .*headingFace\(lang\)/gm) || []).length
  expect(headings.length).toBe(uses)
  const shared = ['components/ui/ScreenHeader.js', 'components/ui/BottomSheet.js', 'components/ui/SectionHeader.js', 'components/ExploreSections.js']
  const own = headings.filter(h => !/\b(t|regionLabel|categoryLabel|groupLabel)\(/.test(h.text))
  expect(own.map(h => [h.file, h.text]).sort()).toEqual(shared.map(f => [f, 'title']).sort())
  const rows = [...read('components/ExploreSections.js').matchAll(/<Row\b[^\n]*?title=\{([^\n]*?)\}(?=[\s>])/g)].map(m => m[1])
  expect(rows.length).toBeGreaterThan(0)
  for (const title of rows) expect(title).toMatch(/^t\(/)
})

test('Profil: only a customer account gets the new faces and sizes', () => {
  const src = read('screens/ProfileScreen.js')
  expect(src).toContain("const elegant = profile?.role === 'customer'\n")
  expect(src).toContain('const sx = elegant ? customerStyles : s\n')
  const faces = src.match(/<Text[^\n]*headingFace\(lang\)[^\n]*/g)
  expect(faces).toHaveLength(2)
  for (const line of faces) expect(line).toMatch(/style=\{elegant \? \[[^\n]*headingFace\(lang\)\] : sx?\.\w+\}/)
  // Outside customerStyles itself, the only other scale use sits behind the same check.
  const body = src.replace(/^const customerStyles = \{[\s\S]*?^\}/m, '')
  const rest = body.split('\n').filter(l => /\bscale\./.test(l) && !/elegant \?/.test(l))
  expect(rest).toEqual([])
})

// Code points the font maps to a glyph (cmap formats 4 and 12), and its table tags.
function parseFont(file) {
  const b = fs.readFileSync(path.join(__dirname, '..', file))
  const tables = {}
  for (let i = 0; i < b.readUInt16BE(4); i++) {
    const o = 12 + i * 16
    tables[b.toString('ascii', o, o + 4)] = b.readUInt32BE(o + 8)
  }
  const points = new Set()
  const glyphOf = {}
  for (let i = 0; i < b.readUInt16BE(tables.cmap + 2); i++) {
    const o = tables.cmap + b.readUInt32BE(tables.cmap + 8 + i * 8)
    const format = b.readUInt16BE(o)
    if (format === 4) {
      const n = b.readUInt16BE(o + 6) / 2
      for (let s = 0; s < n; s++) {
        const end = b.readUInt16BE(o + 14 + s * 2)
        const from = b.readUInt16BE(o + 16 + n * 2 + s * 2)
        const delta = b.readInt16BE(o + 16 + n * 4 + s * 2)
        const at = o + 16 + n * 6 + s * 2
        const range = b.readUInt16BE(at)
        for (let c = from; c <= end && c !== 0xFFFF; c++) {
          const g = range ? b.readUInt16BE(at + range + (c - from) * 2) : (c + delta) & 0xFFFF
          if (g) { points.add(c); glyphOf[c] = g }
        }
      }
    }
    if (format === 12) {
      for (let k = 0; k < b.readUInt32BE(o + 12); k++) {
        const q = o + 16 + k * 12
        for (let c = b.readUInt32BE(q); c <= b.readUInt32BE(q + 4); c++) points.add(c)
      }
    }
  }
  const metrics = b.readUInt16BE(tables.hhea + 34)
  const leftBearing = ch => {
    const g = glyphOf[ch.codePointAt(0)]
    return b.readInt16BE(tables.hmtx + (g < metrics ? g * 4 + 2 : metrics * 4 + (g - metrics) * 2))
  }
  return { points, tags: Object.keys(tables), leftBearing }
}

test('the vendored Literata is a static cut that covers every heading in the seven languages', () => {
  const { points, tags } = parseFont('assets/fonts/Literata-SemiBold.ttf')
  expect(tags).not.toContain('fvar')
  const { t } = require('../constants/i18n')
  const { REGION_LABEL_KEY } = require('../constants/regions')
  const { GROUP_META, CATEGORY_LABEL_KEY } = require('../constants/exploreCategories')
  const keys = [
    'homeServicesTitle', 'hrGroupHealth', 'hrGroupExplore', 'hrGroupHome', 'hrGroupCity', 'hrAllServices',
    'dutyPharmacies', 'dutyUnavailableTitle', 'eventsTitle', 'aboutThisEvent', 'menuEatery', 'menuAccomTile',
    'accomFilterPriceRange', 'accomKeyFacts', 'accomDescription', 'accomFeatures', 'accomFilterArea',
    'exploreSavedTitle', 'exploreMySubmissions', 'exploreTitle', 'ovFilter', 'dateThisWeek', 'exploreSecNear', 'exploreSecMuseums',
    'blFilterBeaches', 'routesChip', 'exploreSecCategories', 'tabProfile', 'hrGuestTitle', 'chooseAvatar',
    'dutyRegionSheetTitle', 'accomFilters', 'badgesTitle', 'myPlans', 'evOrgEvents', 'checkinMineTitle', 'passportTitle',
    'personalInfo', 'menuMarketplace', 'menuStudentHub', 'blockedPeople', 'marketingSectionTitle', 'eateryQuizCardTitle',
    'eateryQuizQ1', 'eateryQuizQ2', 'eateryQuizQ3', 'eateryQuizQ4', 'eateryQuizBiddaQ1', 'eateryQuizBiddaQ2',
    'eateryQuizResultTitle', 'eateryQuizSidesTitle', 'eateryOptRemoveTitle', 'eateryOptFreeTitle', 'eateryOptExtraTitle',
    'eateryHandoffTitle', 'eateryListEmpty', 'eateryBasketEmpty', 'eateryListTitle', 'eateryBasketTitle', 'eateryOsTitle',
    'medIntroTitle', 'homeWeatherTitle', 'favEditTitle', 'heroCreditTitle', 'drawTitle',
    // The History question card. The sheet titles come through questionSheet.js, which the scan above cannot see.
    'checkinQCloseAsk', 'checkinQHere', 'checkinQHave', 'checkinQRight', 'checkinQRightDraw', 'checkinQWrong', 'checkinQTimeUp', 'checkinQLeft',
    ...Object.values(REGION_LABEL_KEY), ...Object.values(GROUP_META).map(g => g.labelKey), ...Object.values(CATEGORY_LABEL_KEY),
  ]
  const used = headings.flatMap(h => [...h.text.matchAll(/\bt\('(\w+)'/g)].map(m => m[1]))
  expect(used.length).toBeGreaterThan(10)
  expect(used.filter(k => !keys.includes(k))).toEqual([])
  const missing = []
  for (const lang of SEVEN) {
    for (const key of keys) {
      const text = t(key, lang)
      expect([key, text]).not.toEqual([key, key])
      // Colour emoji are never in a text font: the phone draws them from its own.
      for (const ch of text) if (ch !== ' ' && !/\p{Emoji_Presentation}/u.test(ch) && !points.has(ch.codePointAt(0))) missing.push(`${lang} ${key} ${ch}`)
    }
  }
  // District names printed raw, and the region header's "name · count".
  for (const ch of 'LefkoşaGazimağusaGirneGüzelyurtİskeleLefkeKarpazÜstMesaryaAltMesarya·0123456789') {
    if (!points.has(ch.codePointAt(0))) missing.push(`district ${ch}`)
  }
  expect(missing).toEqual([])
})

// Android clips ink left of a line's start: "Όλες" lost its accent (test phone, 2026-12-25).
test('no accented Greek capital starts left of its box', () => {
  const { leftBearing } = parseFont('assets/fonts/Literata-SemiBold.ttf')
  const clipped = [...'ΆΈΉΊΌΎΏ'].map(ch => [ch, leftBearing(ch)]).filter(([, lsb]) => !(lsb >= 0))
  expect(clipped).toEqual([])
})

test('boot waits for the optional fonts, and Literata is not a font the app cannot start without', () => {
  const app = read('App.js')
  expect(app.match(/const bootReady = .*/)[0]).toContain('!optionalFontsSettled')
  const required = app.match(/useFonts\(\{[\s\S]*?\n {2}\}\)/)[0]
  expect(required).toContain('Inter_400Regular')
  expect(required).not.toContain('Literata')
  expect(app).toMatch(/useOptionalFonts\(\{ Literata_600SemiBold: require\('\.\/assets\/fonts\/Literata-SemiBold\.ttf'\) \}\)/)
})

// Measured at the largest text size on a 360pt phone: these words are wider than their column at 2x (2026-12-26).
test('headings whose longest word would break inside have a growth cap', () => {
  // Every drop-down title on Profil, "Заблокированные" and "Bilgilendirmeler" included.
  expect(read('components/ProfileSection.js')).toMatch(/const TITLE_MAX_GROWTH = 1\.6\n[\s\S]*maxFontSizeMultiplier=\{TITLE_MAX_GROWTH\}>\{title\}/)
  expect(read('components/EateryQuiz.js')).toMatch(/st\.sidesTitle, scale\.heading, headingFace\(lang\)\]\} maxFontSizeMultiplier=\{1\.6\}/)
  expect(read('components/home/FavouritesEditSheet.js')).toMatch(/maxFontSizeMultiplier=\{HOME_TEXT_CAP\}>\{t\('favEditTitle', lang\)\}/)
  expect(read('screens/HomeScreen.js')).toMatch(/headingFace\(lang\)\]\} numberOfLines=\{0\} maxFontSizeMultiplier=\{1\.25\} accessibilityRole="header">\{t\('medIntroTitle', lang\)\}/)
})

test('group titles on the all-services page are a clear step smaller than the page title', () => {
  const { scale } = require('../constants/theme')
  const role = read('components/home/redesign/ServicePanels.js').match(/^\s*title:\s*\{ \.\.\.scale\.(\w+),/m)[1]
  expect(read('components/ui/ScreenHeader.js')).toContain('adaHeading ? [s.title, scale.heading, headingFace(lang)')
  expect(scale.heading.fontSize - scale[role].fontSize).toBeGreaterThanOrEqual(4)
})

test('a towing company without a logo, and an empty towing list, show the towing icon, not a car', () => {
  const src = read('screens/TowingScreen.js')
  expect(src).toContain("item.logo_url ? { uri: item.logo_url } : { mod: moduleById('towing'), category: 'homeLife' }")
  expect(src).toContain("<EmptyState mod={moduleById('towing')} category=\"homeLife\"")
  expect(read('components/ui/ListCard.js')).toContain('mod={leading.mod}')
  expect(read('components/ui/EmptyState.js')).toContain('mod={mod}')
  expect(require('../constants/homeGroups').moduleById('towing')).toMatchObject({ id: 'towing' })
})
