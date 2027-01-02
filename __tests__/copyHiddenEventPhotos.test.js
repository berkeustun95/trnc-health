// Kopyala of a removed / cancelled organiser event: its photos are back in the private bucket (slice 4), while copy_event still names the public path.
const mockPrivate = new Set()
const mockSigned = jest.fn()
jest.mock('../lib/supabase', () => ({
  supabase: {
    storage: { from: bucket => ({
      getPublicUrl: p => ({ data: { publicUrl: `https://x.test/public/${p}` } }),
      createSignedUrl: async p => { mockSigned(bucket, p); return mockPrivate.has(p) ? { data: { signedUrl: `https://x.test/signed/${p}` }, error: null } : { data: null, error: { message: 'Object not found' } } },
    }) },
    rpc: jest.fn(async () => ({ data: null, error: null })),
  },
}))
const mockUpload = jest.fn()
jest.mock('../utils/eventPhotoUpload', () => ({ uploadEventPhoto: a => { mockUpload(a.uri); return { promise: Promise.resolve({ ok: !a.uri.includes('gone') }) } } }))
const { copyPhotosToDraft } = require('../utils/copyEventPhotos')

const UID = '11111111-1111-4111-8111-111111111111'
const SID = '22222222-2222-4222-8222-222222222222'
const OLD = '33333333-3333-4333-8333-333333333333'
const src = path => [{ bucket: 'event-images', path }]
beforeEach(() => { mockPrivate.clear(); mockSigned.mockClear(); mockUpload.mockClear() })

test('a photo that went private is copied from the organiser’s own private folder', async () => {
  mockPrivate.add(`${UID}/${OLD}/1.jpg`)
  const landed = await copyPhotosToDraft({ uid: UID, submissionId: SID, sources: src(`organiser/${OLD}/1.jpg`) })
  expect(mockUpload).toHaveBeenCalledWith(`https://x.test/signed/${UID}/${OLD}/1.jpg`)
  expect(landed).toEqual([`${UID}/${SID}/1.jpg`])
})
test('a live event still copies from the public folder', async () => {
  await copyPhotosToDraft({ uid: UID, submissionId: SID, sources: src(`organiser/${OLD}/1.jpg`) })
  expect(mockUpload).toHaveBeenCalledWith(`https://x.test/public/organiser/${OLD}/1.jpg`)
})
test('a public path outside organiser/ never asks for a private file', async () => {
  await copyPhotosToDraft({ uid: UID, submissionId: SID, sources: src('abc/1.jpg') })
  expect(mockSigned).not.toHaveBeenCalled()
  expect(mockUpload).toHaveBeenCalledWith('https://x.test/public/abc/1.jpg')
})
