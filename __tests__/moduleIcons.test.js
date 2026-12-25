// ADA's own module icons: every module on Home and in Tüm hizmetler has a drawing, the font really holds it, and the
// tile draws it. A missing glyph shows as an empty tile with no error, so it is checked here.
import React from 'react'
import fs from 'fs'
import path from 'path'
import { render, screen } from '@testing-library/react-native'
import { HOME_GROUPS, moduleById } from '../constants/homeGroups'
import { category, colors, contrastRatio } from '../constants/theme'
import glyphs from '../constants/moduleIconGlyphs.json'
import ModuleIcon from '../components/ui/ModuleIcon'
import { DutyTile, EmergencyTile } from '../components/home/redesign/Widgets'
import { RESULT_META } from '../components/OliSearchSheet'
import { DUTY_FRESH } from '../utils/dutyStatus'

jest.mock('@expo/vector-icons', () => {
  const { Text } = require('react-native')
  return { Ionicons: ({ name }) => <Text>{`ion:${name}`}</Text> }
})
jest.mock('@expo/vector-icons/createIconSet', () => (map, family) => {
  const { Text } = require('react-native')
  return ({ name }) => <Text>{`${family}:${name}:${map[name]}`}</Text>
})

jest.mock('../components/ui', () => ({ Bone: () => null, IconButton: () => null, RemoteImage: () => null }))
jest.mock('../lib/supabase', () => ({ supabase: {} }))
jest.mock('../components/OliGuide', () => ({ CHIPS: [] }))
jest.mock('../components/OliMic', () => ({ useVoiceInput: () => ({}), MicButton: () => null }))
jest.mock('../components/EateryBits', () => ({ PlaceholderTag: () => null, eateryImageUrl: () => null }))
jest.mock('../utils/homeStripResolver', () => ({ rememberStripKind: () => {} }))
jest.mock('../utils/eateryBasket', () => ({ EATERY_DEMO: false }))

const root = path.join(__dirname, '..')
const ids = HOME_GROUPS.flatMap(g => g.ids)

// Reads the font itself (cmap format 4, post format 2, short loca) instead of trusting the generated json:
// codepoint → the glyph's name and how many outlines it has.
function fontGlyphs() {
  const b = fs.readFileSync(path.join(root, 'assets/fonts/AdaModules.ttf'))
  const u16 = p => b.readUInt16BE(p)
  const tables = {}
  for (let i = 0, p = 12; i < u16(4); i++, p += 16) tables[b.toString('latin1', p, p + 4)] = b.readUInt32BE(p + 8)
  const { cmap, post, loca, glyf, head } = tables
  expect([b.readUInt32BE(post), u16(head + 50)]).toEqual([0x20000, 0])

  const count = u16(post + 32), custom = []
  for (let p = post + 34 + count * 2; custom.length < count - 1; p += 1 + b[p]) custom.push(b.toString('latin1', p + 1, p + 1 + b[p]))
  const describe = g => {
    const at = u16(loca + g * 2) * 2, end = u16(loca + g * 2 + 2) * 2
    return { name: custom[u16(post + 34 + g * 2) - 258], outlines: end > at ? b.readInt16BE(glyf + at) : 0 }
  }

  for (let i = 0; i < u16(cmap + 2); i++) {
    const t = cmap + b.readUInt32BE(cmap + 4 + i * 8 + 4)
    if (u16(t) !== 4) continue
    const n = u16(t + 6) / 2, out = new Map()
    for (let k = 0; k < n; k++) {
      const end = u16(t + 14 + k * 2), start = u16(t + 16 + n * 2 + k * 2)
      const delta = u16(t + 16 + n * 4 + k * 2), rangeAt = t + 16 + n * 6 + k * 2, range = u16(rangeAt)
      for (let c = start; c <= end && c !== 0xffff; c++) {
        out.set(c, describe(range ? u16(rangeAt + range + (c - start) * 2) : (c + delta) & 0xffff))
      }
    }
    return out
  }
  throw new Error('no format 4 cmap')
}

test('every module in the four groups has a drawing, and its codepoint is that drawing in the font', () => {
  expect(ids).toHaveLength(25)
  const font = fontGlyphs()
  for (const id of ids) {
    expect({ id, svg: fs.existsSync(path.join(root, `assets/icons/modules/${id}.svg`)) }).toEqual({ id, svg: true })
    expect({ id, glyph: font.get(glyphs[id])?.name }).toEqual({ id, glyph: id })
    expect({ id, drawn: font.get(glyphs[id]).outlines > 0 }).toEqual({ id, drawn: true })
  }
  expect(new Set(Object.values(glyphs)).size).toBe(Object.keys(glyphs).length)
  // The two -bold drawings are for Home's two big cards only.
  const bold = ['duty-bold', 'emergency-bold']
  expect(Object.keys(glyphs).sort()).toEqual([...ids, ...bold].sort())
  for (const id of bold) expect(font.get(glyphs[id])).toEqual({ name: id, outlines: font.get(glyphs[id.replace('-bold', '')]).outlines })
})

test('every module in Oli\'s search shows the icon of its tile', () => {
  const mods = Object.values(RESULT_META).map(m => m.mod).filter(Boolean)
  expect(mods).toHaveLength(6)
  for (const id of mods) expect(Object.hasOwn(glyphs, moduleById(id)?.id)).toBe(true)
  expect(Object.keys(RESULT_META).filter(k => !RESULT_META[k].mod)).toEqual(['beach', 'landmark'])
})

test('a drawn module uses ADA\'s icon, any other keeps its Ionicon', async () => {
  await render(<><ModuleIcon mod={moduleById('hotels')} /><ModuleIcon mod={moduleById('garages')} /></>)
  expect(screen.getByText(`AdaModules:hotels:${glyphs.hotels}`)).toBeTruthy()
  expect(screen.getByText(`ion:${moduleById('garages').icon}`)).toBeTruthy()
})

test('every group ink is at least 3:1 on the tile well', () => {
  for (const g of HOME_GROUPS) expect(contrastRatio(category[g.key].ink, colors.soft)).toBeGreaterThanOrEqual(3)
})

test('App registers the font under the name the icon set uses', () => {
  expect(fs.readFileSync(path.join(root, 'App.js'), 'utf8')).toContain("AdaModules: require('./assets/fonts/AdaModules.ttf')")
})

test('Home\'s two big cards draw the thicker version of their icons, and a missing roster still shows the alert', async () => {
  const card = (module, el) => render(el).then(() => expect(screen.getByText(`AdaModules:${module}-bold:${glyphs[`${module}-bold`]}`)).toBeTruthy())
  await card('emergency', <EmergencyTile lang="Turkish" onPress={() => {}} height={104} />)
  await card('duty', <DutyTile lang="Turkish" onPress={() => {}} height={104} summary={{ loaded: true, status: DUTY_FRESH, count: 3 }} />)
  await render(<DutyTile lang="Turkish" onPress={() => {}} height={128} summary={{ loaded: true, status: 'absent', count: 0 }} />)
  expect(screen.getByText('ion:alert-circle')).toBeTruthy()
  expect(screen.queryByText(/AdaModules/)).toBeNull()
})
