// ADA's own module icons: every module on Home and in Tüm hizmetler has a drawing, its picture is up to date, and
// the tile draws it. A picture that does not load shows the Ionicon the app had before, never an empty tile.
import React, { Profiler } from 'react'
import fs from 'fs'
import path from 'path'
import { createHash } from 'crypto'
import { StyleSheet } from 'react-native'
import { render, screen, fireEvent, act } from '@testing-library/react-native'
import { HOME_GROUPS, moduleById } from '../constants/homeGroups'
import { category, colors, contrastRatio } from '../constants/theme'
import images from '../constants/moduleIconImages'
import built from '../assets/icons/modules/built.json'
import ModuleIcon from '../components/ui/ModuleIcon'
import { DutyTile, EmergencyTile } from '../components/home/redesign/Widgets'
import { RESULT_META } from '../components/OliSearchSheet'
import { DUTY_FRESH } from '../utils/dutyStatus'

jest.mock('@expo/vector-icons', () => {
  const { Text } = require('react-native')
  return { Ionicons: ({ name, size }) => <Text>{`ion:${name}:${size}`}</Text> }
})
// Every picture is the same stub under jest, so each gets its own name here.
jest.mock('../constants/moduleIconImages', () => {
  const real = jest.requireActual('../constants/moduleIconImages').default
  return { __esModule: true, default: Object.fromEntries(Object.keys(real).map(k => [k, { uri: k }])) }
})

let mockFiles = null
jest.mock('expo', () => ({ requireOptionalNativeModule: () => mockFiles }))
jest.mock('../components/ui', () => ({ Bone: () => null, IconButton: () => null, RemoteImage: () => null }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('../components/SplashStatusBar', () => () => null)
jest.mock('../lib/supabase', () => ({ supabase: {} }))
jest.mock('../components/OliGuide', () => ({ CHIPS: [] }))
jest.mock('../components/OliMic', () => ({ useVoiceInput: () => ({}), MicButton: () => null }))
jest.mock('../components/EateryBits', () => ({ PlaceholderTag: () => null, eateryImageUrl: () => null }))
jest.mock('../utils/homeStripResolver', () => ({ rememberStripKind: () => {} }))
jest.mock('../utils/eateryBasket', () => ({ EATERY_DEMO: false }))

const root = path.join(__dirname, '..')
const ids = HOME_GROUPS.flatMap(g => g.ids)

const sha = f => createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const DIR = path.join(root, 'assets/icons/modules')

test('every module in the four groups has a drawing, and its picture was built from that drawing', () => {
  expect(ids).toHaveLength(25)
  // The two -bold drawings are for Home's two big cards only.
  const names = [...ids, 'duty-bold', 'emergency-bold'].sort()
  // The tow truck's second, larger picture comes from the same drawing.
  const pictures = [...names, 'towing-big'].sort()
  const files = (dir, ext) => fs.readdirSync(dir).filter(f => f.endsWith(ext)).map(f => f.slice(0, -4)).sort()
  expect(Object.keys(images).sort()).toEqual(pictures)
  expect(files(DIR, '.svg')).toEqual(names)
  expect(files(path.join(DIR, 'png'), '.png')).toEqual(pictures)
  const map = fs.readFileSync(path.join(root, 'constants/moduleIconImages.js'), 'utf8')
  for (const id of pictures) {
    const big = id.endsWith('-big')
    const px = big ? 256 : 96
    // Out of date? Run: node scripts/build-module-icons.mjs
    const png = path.join(DIR, `png/${id}.png`)
    expect({ id, svg: sha(path.join(DIR, `${big ? id.slice(0, -4) : id}.svg`)), png: sha(png) }).toEqual({ id, ...built[id] })
    const b = fs.readFileSync(png)
    expect({ id, type: b.toString('latin1', 1, 4), w: b.readUInt32BE(16), h: b.readUInt32BE(20) }).toEqual({ id, type: 'PNG', w: px, h: px })
    expect(map).toContain(`'${id}': require('../assets/icons/modules/png/${id}.png')`)
  }
})

test('every module in Oli\'s search shows the icon of its tile', () => {
  const mods = Object.values(RESULT_META).map(m => m.mod).filter(Boolean)
  expect(mods).toHaveLength(6)
  for (const id of mods) expect(Object.hasOwn(images, moduleById(id)?.id)).toBe(true)
  expect(Object.keys(RESULT_META).filter(k => !RESULT_META[k].mod)).toEqual(['beach', 'landmark'])
})

// Module pictures only (the duty card also has a photo behind it).
const pictures = () => screen.container.queryAll(e => e.type === 'Image' && Object.hasOwn(images, [e.props.source].flat()[0]?.uri))
const drawnUris = () => screen.container.queryAll(e => e.type === 'Image').map(e => [e.props.source].flat()[0].uri)
const nameOf = e => [e.props.source].flat()[0].uri
const drawn = () => pictures().map(nameOf)
const fail = name => fireEvent(pictures().find(e => nameOf(e) === name), 'error')

test('a drawn module uses ADA\'s icon, any other keeps its Ionicon', async () => {
  await render(<><ModuleIcon mod={moduleById('hotels')} color="#123456" /><ModuleIcon mod={moduleById('garages')} /></>)
  expect(drawn()).toEqual(['hotels'])
  expect(pictures()[0].props).toMatchObject({ tintColor: '#123456', fadeDuration: 0 })
  expect(screen.getByText(`ion:${moduleById('garages').icon}:24`)).toBeTruthy()
})

test('a picture that does not load shows the icon the app had before, for that module only and from then on', async () => {
  const two = <><ModuleIcon mod={moduleById('pets')} /><ModuleIcon mod={moduleById('events')} /></>
  await render(two)
  expect(drawn()).toEqual(['pets', 'events'])
  await fail('pets')
  expect(drawn()).toEqual(['events'])
  expect(screen.getByText(`ion:${moduleById('pets').icon}:24`)).toBeTruthy()
  await render(two)
  expect(drawn()).toEqual(['events'])
})

test('a detail page without a photo draws the module large and small, and any other page keeps its Ionicon', async () => {
  const DetailScaffold = require('../components/ui/DetailScaffold').default
  const tag = { label: 'Çekici', category: 'homeLife', icon: 'car-outline' }
  await render(<DetailScaffold mod={moduleById('towing')} tag={tag} title="x" lang="Turkish" onBack={() => {}} />)
  expect(pictures().map(e => [nameOf(e), StyleSheet.flatten(e.props.style).width])).toEqual([['towing-big', 64], ['towing', 13]])
  expect(screen.queryByText(/ion:car-outline/)).toBeNull()
  await screen.unmount()
  await render(<DetailScaffold icon="car-outline" tag={tag} title="x" lang="Turkish" onBack={() => {}} />)
  expect(drawn()).toEqual([])
  expect(screen.getByText('ion:car-outline:64')).toBeTruthy()
  expect(screen.getByText('ion:car-outline:13')).toBeTruthy()
})

test('the directory, the help sheet and the towing page draw their modules; a missing roster keeps the alert sign', () => {
  const read = f => fs.readFileSync(path.join(root, 'screens', f), 'utf8')
  const home = read('HomeScreen.js')
  expect(home.match(/<ModuleIcon mod=\{moduleById\('duty'\)\}/g)).toHaveLength(2)
  expect(home).toMatch(/\{rosterOk\s*\? <ModuleIcon mod=\{moduleById\('duty'\)\}[^\n]*\s*: <Ionicons name="alert-circle-outline"/)
  expect(read('ProfileSetupScreen.js')).toContain("HELP_ROW_LABEL_KEY.duty, mod: moduleById('duty')")
  expect(read('ProfileSetupScreen.js')).toMatch(/\{row\.mod\s*\? <ModuleIcon mod=\{row\.mod\} size=\{19\}/)
  expect(read('TowingDetailScreen.js')).toContain("mod={moduleById('towing')}")
  expect(read('ProfileSetupScreen.js')).not.toContain('medkit')
  expect(read('TowingDetailScreen.js')).not.toContain('car-outline')
})

test('every group ink is at least 3:1 on the tile well', () => {
  for (const g of HOME_GROUPS) expect(contrastRatio(category[g.key].ink, colors.soft)).toBeGreaterThanOrEqual(3)
})

test('Home\'s two big cards draw the thicker version of their icons, and a missing roster still shows the alert', async () => {
  const card = (module, el) => render(el).then(() => expect(drawn()).toEqual([`${module}-bold`]))
  await card('emergency', <EmergencyTile lang="Turkish" onPress={() => {}} height={104} />)
  await card('duty', <DutyTile lang="Turkish" onPress={() => {}} height={104} summary={{ loaded: true, status: DUTY_FRESH, count: 3 }} />)
  await render(<DutyTile lang="Turkish" onPress={() => {}} height={128} summary={{ loaded: true, status: 'absent', count: 0 }} />)
  expect(screen.getByText('ion:alert-circle:15')).toBeTruthy()
  expect(drawn()).toEqual([])
})

test('only a complete picture file counts as intact', async () => {
  const { pngComplete, pictureIntact } = require('../utils/pictureIntact')
  for (const id of Object.keys(images)) {
    const s = fs.readFileSync(path.join(DIR, `png/${id}.png`)).toString('latin1')
    const flipped = s.slice(0, 200) + String.fromCharCode(s.charCodeAt(200) ^ 1) + s.slice(201)
    expect({ id, whole: pngComplete(s), half: pngComplete(s.slice(0, s.length >> 1)), noEnd: pngComplete(s.slice(0, -1)), flipped: pngComplete(flipped) })
      .toEqual({ id, whole: true, half: false, noEnd: false, flipped: false })
  }
  expect(pngComplete('')).toBe(false)
  expect(pngComplete('this is not a real file')).toBe(false)
  expect(await pictureIntact({ uri: 'http://dev/x.png' })).toBe(true)
})

test('a damaged file on the phone shows the icon the app had before, with no error from the picture', async () => {
  const read = jest.fn(async uri => {
    const b = fs.readFileSync(path.join(DIR, `png/${uri.slice(8)}.png`))
    return (uri.endsWith('cars') ? b.subarray(0, b.length >> 1) : b).toString('base64')
  })
  mockFiles = { readAsStringAsync: read }
  images.cars = { uri: 'file:///cars' }; images.insurance = { uri: 'file:///insurance' }
  await render(<><ModuleIcon mod={moduleById('cars')} /><ModuleIcon mod={moduleById('insurance')} /><ModuleIcon mod={moduleById('cars')} /></>)
  await screen.findAllByText(`ion:${moduleById('cars').icon}:24`)
  expect(screen.getAllByText(`ion:${moduleById('cars').icon}:24`)).toHaveLength(2)
  expect(drawnUris()).toEqual(['file:///insurance'])
  expect(read).toHaveBeenCalledTimes(2)
  mockFiles = null
})

test('a file that cannot be read shows the old icon; a picture from the network is not read at all', async () => {
  const read = jest.fn(async () => { throw new Error('unreadable') })
  mockFiles = { readAsStringAsync: read }
  images.games = { uri: 'file:///games' }; images.esim = { uri: 'http://dev/esim.png' }
  await render(<><ModuleIcon mod={moduleById('games')} /><ModuleIcon mod={moduleById('esim')} /></>)
  await screen.findByText(`ion:${moduleById('games').icon}:24`)
  expect(drawnUris()).toEqual(['http://dev/esim.png'])
  expect(read.mock.calls.map(c => c[0])).toEqual(['file:///games'])
  mockFiles = null
})

test('a damaged file found after its tile has left the screen is remembered for the next tile', async () => {
  let answer
  mockFiles = { readAsStringAsync: () => new Promise(done => { answer = done }) }
  images.transport = { uri: 'file:///transport' }
  await render(<ModuleIcon mod={moduleById('transport')} />)
  await screen.unmount()
  await act(async () => { answer('') })
  const draws = []
  await render(<Profiler id="tile" onRender={(_, phase) => draws.push(phase)}><ModuleIcon mod={moduleById('transport')} /></Profiler>)
  expect(draws).toEqual(['mount'])   // the old icon from the first frame, no flash of the damaged one
  expect(drawnUris()).toEqual([])
  expect(screen.getByText(`ion:${moduleById('transport').icon}:24`)).toBeTruthy()
  mockFiles = null
})
