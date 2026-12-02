import fs from 'fs'
import path from 'path'

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
const detail = read('screens/DuyuruDetailScreen.js')
const list = read('screens/DuyurularScreen.js')

describe('Duyurular share entry points sit behind DUYURU_SHARE', () => {
  it('the flag is on in flags.js (Berke, 2026-12-02) and the screens read the composite from redesign.js', () => {
    expect(read('constants/flags.js')).toMatch(/export const DUYURU_SHARE_LIVE = true\b/)
    expect(read('constants/redesign.js')).toMatch(/export const DUYURU_SHARE = DUYURU_SHARE_LIVE \|\| .*__DEV__.*\|\| IS_PREVIEW_BUILD/)
    expect(detail).toMatch(/import \{ DUYURU_SHARE \} from '..\/constants\/redesign'/)
    expect(list).toMatch(/import \{ DUYURU_SHARE \} from '..\/constants\/redesign'/)
  })
  it('detail: header icon, Paylaş button and ShareSheet are all gated', () => {
    expect(detail).toMatch(/headerRight=\{DUYURU_SHARE \? <IconButton[^\n]*: undefined\}/)
    expect(detail).toMatch(/\{DUYURU_SHARE && <Button title=\{t\('duyShare', lang\)\}/)
    expect(detail).toMatch(/\{DUYURU_SHARE && <ShareSheet /)
  })
  it('list: the trailing share icon is not passed and the ShareSheet is not mounted when off', () => {
    expect(list).toMatch(/trailingAction=\{DUYURU_SHARE \? \{[^\n]*\} : undefined\}/)
    expect(list).toMatch(/\{DUYURU_SHARE && <ShareSheet /)
  })
  it('no ungated ShareSheet or share trailingAction remains', () => {
    for (const src of [detail, list]) {
      expect(src.match(/<ShareSheet /g)).toHaveLength(1)
    }
    expect(list.match(/trailingAction=/g)).toHaveLength(1)
    expect(detail.match(/share-outline/g)).toHaveLength(2)
  })
})

describe('a production build shows sharing', () => {
  it('DUYURU_SHARE is true with appVariant production and __DEV__ false', () => {
    let mod
    const prev = global.__DEV__
    global.__DEV__ = false
    jest.isolateModules(() => {
      jest.doMock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: { appVariant: 'production' } } } }))
      mod = require('../constants/redesign')
    })
    global.__DEV__ = prev
    expect(mod.IS_PREVIEW_BUILD).toBe(false)
    expect(mod.DUYURU_SHARE).toBe(true)
  })
})
