describe('utils/orgStatePreview gating', () => {
  const load = enabled => {
    jest.resetModules()
    jest.doMock('../constants/redesign', () => ({ IS_PREVIEW_BUILD: enabled }))
    return require('../utils/orgStatePreview')
  }
  afterEach(() => jest.dontMock('../constants/redesign'))

  test('store app (IS_PREVIEW_BUILD false): nothing is set, no listener fires, no sample rows', () => {
    const m = load(false)
    const f = jest.fn()
    const off = m.onOrgStatePreview(f)
    m.setOrgStatePreview('zero'); m.setOrgStatePreview('fix')
    expect(m.ORG_STATE_PREVIEW_ENABLED).toBe(false)
    expect(m.getOrgStatePreview()).toBeNull()
    expect(f).not.toHaveBeenCalled()
    expect(m.previewRows('fix')).toEqual([])
    expect(m.previewRows('editlive')).toEqual([])
    expect(typeof off).toBe('function')
    off()
  })

  test('Preview: a known kind is set and announced, the same kind again clears it, unknown kinds are ignored', () => {
    const m = load(true)
    const f = jest.fn()
    const off = m.onOrgStatePreview(f)
    m.setOrgStatePreview('zero')
    expect(m.getOrgStatePreview()).toBe('zero')
    m.setOrgStatePreview('bogus')
    expect(m.getOrgStatePreview()).toBeNull()
    m.setOrgStatePreview('fix'); m.setOrgStatePreview('fix')
    expect(f.mock.calls.map(c => c[0])).toEqual(['zero', null, 'fix', null])
    off()
    m.setOrgStatePreview('brake')
    expect(f).toHaveBeenCalledTimes(4)
  })

  test('Preview sample rows carry the preview mark and never an id a real RPC could find', () => {
    const m = load(true)
    const fix = m.previewRows('fix')
    expect(fix).toHaveLength(1)
    expect(fix[0].state).toBe('needs_fix')
    expect(fix[0].preview).toBe('fix')
    const live = m.previewRows('editlive')
    expect(live.map(r => r.type)).toEqual(['event', 'submission'])
    expect(live.every(r => r.preview === 'editlive' && /^preview-/.test(r.id))).toBe(true)
    expect(m.previewRows('zero')).toEqual([])
    const multi = m.previewRows('fixmulti')[0]
    expect(multi.fix_items.map(i => i.field)).toEqual(['poster', 'title', 'price', 'other'])
    expect(m.previewRows('hidden')[0].status).toBe('hidden')
    expect(m.previewRows('removed')[0].status).toBe('removed')
  })
})
