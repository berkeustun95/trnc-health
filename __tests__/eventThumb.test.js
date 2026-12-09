import { eventThumbPath, eventThumbUrl, EVENT_THUMB_WIDTH } from '../utils/eventThumb'

const BASE = 'https://abc.supabase.co'
const P = `${BASE}/storage/v1/object/public/event-images/`

describe('eventThumbPath', () => {
  test.each(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'PNG'])('gisekibris .%s gives .sm.jpg', ext => {
    expect(eventThumbPath(`events/gisekibris/gk-123_a-b.${ext}`)).toBe('events/gisekibris/gk-123_a-b.sm.jpg')
  })
  test('refuses everything else', () => {
    for (const p of [
      'events/gisekibris/x.sm.jpg', 'events/3f2a1b4c-0000-4000-8000-000000000000/x.jpg', 'events/gisekibris/a/b.jpg',
      'events/gisekibris/../x.jpg', 'events/gisekibris/x.txt', 'events/gisekibris/.jpg', 'places/x.jpg', '', null, undefined, 5,
    ]) expect(eventThumbPath(p)).toBeNull()
  })
  test('width', () => expect(EVENT_THUMB_WIDTH).toBe(384))
})

describe('eventThumbUrl', () => {
  test.each(['jpg', 'png', 'webp'])('poster .%s gives the .sm.jpg URL', ext => {
    expect(eventThumbUrl(`${P}events/gisekibris/gk-1.${ext}`, BASE)).toBe(`${P}events/gisekibris/gk-1.sm.jpg`)
  })
  test('trailing slash on the supabase url', () => {
    expect(eventThumbUrl(`${P}events/gisekibris/gk-1.jpg`, `${BASE}/`)).toBe(`${P}events/gisekibris/gk-1.sm.jpg`)
  })
  test('null means use the poster', () => {
    const u = 'events/3f2a1b4c-0000-4000-8000-000000000000/x.jpg'
    expect(eventThumbUrl(`${P}${u}`, BASE)).toBeNull()
    expect(eventThumbUrl('https://evil.example/storage/v1/object/public/event-images/events/gisekibris/a.jpg', BASE)).toBeNull()
    expect(eventThumbUrl(`${P}events/gisekibris/a.jpg?t=1`, BASE)).toBeNull()
    expect(eventThumbUrl(`${P}events/gisekibris/a.jpg#x`, BASE)).toBeNull()
    expect(eventThumbUrl(`${P}events/gisekibris/a.sm.jpg`, BASE)).toBeNull()
    expect(eventThumbUrl(`${BASE}/storage/v1/object/public/place-photos/events/gisekibris/a.jpg`, BASE)).toBeNull()
    expect(eventThumbUrl(`${P}events/gisekibris/a.jpg`, '')).toBeNull()
    expect(eventThumbUrl(`${P}events/gisekibris/a.jpg`, undefined)).toBeNull()
    expect(eventThumbUrl(null, BASE)).toBeNull()
    expect(eventThumbUrl(undefined, BASE)).toBeNull()
  })
})
