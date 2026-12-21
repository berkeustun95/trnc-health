describe('utils/orgAgePreview gating', () => {
  const load = enabled => {
    jest.resetModules()
    jest.doMock('../constants/redesign', () => ({ IS_PREVIEW_BUILD: enabled }))
    return require('../utils/orgAgePreview')
  }
  afterEach(() => jest.dontMock('../constants/redesign'))

  test('store app (IS_PREVIEW_BUILD false): flag false, listener never fires, unsubscribe is a function', () => {
    const m = load(false)
    const f = jest.fn()
    const off = m.onAgeSheetRequest(f)
    m.requestAgeSheet('adult'); m.requestAgeSheet('nodob')
    expect(m.AGE_PREVIEW_ENABLED).toBe(false)
    expect(f).not.toHaveBeenCalled()
    expect(typeof off).toBe('function')
    off()
  })

  test('Preview: adult and nodob reach listeners, anything else is ignored, unsubscribe stops delivery', () => {
    const m = load(true)
    const f = jest.fn()
    const off = m.onAgeSheetRequest(f)
    m.requestAgeSheet('adult'); m.requestAgeSheet('nodob'); m.requestAgeSheet('bogus'); m.requestAgeSheet(undefined)
    expect(m.AGE_PREVIEW_ENABLED).toBe(true)
    expect(f.mock.calls).toEqual([['adult'], ['nodob']])
    off()
    m.requestAgeSheet('adult')
    expect(f).toHaveBeenCalledTimes(2)
  })
})
