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

jest.mock('@expo/vector-icons', () => {
  const { Text } = require('react-native')
  return { Ionicons: ({ name }) => <Text>{`ion:${name}`}</Text> }
})
jest.mock('@expo/vector-icons/createIconSet', () => (map, family) => {
  const { Text } = require('react-native')
  return ({ name }) => <Text>{`${family}:${name}:${map[name]}`}</Text>
})

const root = path.join(__dirname, '..')
const ids = HOME_GROUPS.flatMap(g => g.ids)

// Reads the font's own character map (format 4) instead of trusting the generated json.
function fontCodepoints() {
  const b = fs.readFileSync(path.join(root, 'assets/fonts/AdaModules.ttf'))
  const tables = {}
  for (let i = 0, p = 12; i < b.readUInt16BE(4); i++, p += 16) tables[b.toString('latin1', p, p + 4)] = b.readUInt32BE(p + 8)
  const cmap = tables.cmap
  for (let i = 0; i < b.readUInt16BE(cmap + 2); i++) {
    const t = cmap + b.readUInt32BE(cmap + 4 + i * 8 + 4)
    if (b.readUInt16BE(t) !== 4) continue
    const n = b.readUInt16BE(t + 6) / 2, out = new Set()
    for (let k = 0; k < n; k++) {
      const end = b.readUInt16BE(t + 14 + k * 2), start = b.readUInt16BE(t + 16 + n * 2 + k * 2)
      for (let c = start; c <= end && c !== 0xffff; c++) out.add(c)
    }
    return out
  }
  throw new Error('no format 4 cmap')
}

test('every module in the four groups has a drawing, a codepoint and a glyph in the font', () => {
  expect(ids).toHaveLength(25)
  const inFont = fontCodepoints()
  for (const id of ids) {
    expect({ id, svg: fs.existsSync(path.join(root, `assets/icons/modules/${id}.svg`)) }).toEqual({ id, svg: true })
    expect({ id, inFont: inFont.has(glyphs[id]) }).toEqual({ id, inFont: true })
  }
  expect(new Set(Object.values(glyphs)).size).toBe(Object.keys(glyphs).length)
  expect(Object.keys(glyphs).sort()).toEqual([...ids].sort())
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
