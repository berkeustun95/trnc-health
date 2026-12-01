import fs from 'fs'
import path from 'path'
import { groupDuyurular } from '../constants/duyurular'

// The same fixture is checked byte for byte against ada-web's copy (npm run duyuru-group:check),
// so the page groups exactly as the app does.
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'fixtures', 'duyuru-group.json'), 'utf8'))

describe('groupDuyurular on the shared fixture', () => {
  it('matches the expected cards', () => {
    const got = groupDuyurular(fixture.rows).map(c => ({ id: c.id, earlier: c.earlier.map(e => e.id) }))
    expect(got).toEqual(fixture.expected)
  })
  it('is independent of the input order', () => {
    const got = groupDuyurular([...fixture.rows].reverse()).map(c => ({ id: c.id, earlier: c.earlier.map(e => e.id) }))
    expect(got).toEqual(fixture.expected)
  })
})
