// QA #835: Kopyala must not land a source photo that could not be read (an HTTP error body is not a picture).
jest.mock('../lib/supabase', () => ({
  supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'anon',
  supabase: {
    auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) },
    storage: { from: () => ({ getPublicUrl: p => ({ data: { publicUrl: `https://x.supabase.co/storage/v1/object/public/event-images/${p}` } }), createSignedUrl: async () => ({ data: null, error: { message: 'no' } }) }) },
    rpc: jest.fn(async () => ({ data: null, error: null })),
  },
}))
import { copyPhotosToDraft } from '../utils/copyEventPhotos'

const UID = '11111111-1111-4111-8111-111111111111'
const SID = '22222222-2222-4222-8222-222222222222'
let sent
beforeEach(() => {
  sent = []
  global.XMLHttpRequest = function () {
    this.upload = {}; this.setRequestHeader = () => {}; this.open = () => {}
    this.send = body => { sent.push(body); this.status = 200; this.onload() }
  }
})

test('a source photo that answers 404 is skipped, not uploaded as a picture', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 404, blob: async () => ({ size: 90 }) }))
  const landed = await copyPhotosToDraft({ uid: UID, submissionId: SID, sources: [{ bucket: 'event-images', path: 'abc/1.jpg' }] })
  console.log('landed =', JSON.stringify(landed), 'uploads sent =', sent.length, '(expected [] and 0)')
  expect(landed).toEqual([])
  expect(sent.length).toBe(0)
})

test('positive control: a readable source photo lands in the caller own folder', async () => {
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, blob: async () => ({ size: 5000 }) }))
  const landed = await copyPhotosToDraft({ uid: UID, submissionId: SID, sources: [{ bucket: 'event-images', path: 'abc/1.jpg' }, { bucket: 'other', path: 'x/2.jpg' }] })
  expect(landed).toEqual([`${UID}/${SID}/1.jpg`])
})
