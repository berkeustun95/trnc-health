import { Image } from 'react-native'
import { requireOptionalNativeModule } from 'expo'

const crc32 = (s, from, to) => {
  let c = -1
  for (let i = from; i < to; i++) {
    c ^= s.charCodeAt(i)
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
  }
  return ~c >>> 0
}
const u32 = (s, i) => ((s.charCodeAt(i) << 24) | (s.charCodeAt(i + 1) << 16) | (s.charCodeAt(i + 2) << 8) | s.charCodeAt(i + 3)) >>> 0

// Every part of a PNG carries its own checksum, up to the closing IEND.
export function pngComplete(s) {
  if (!s.startsWith('\x89PNG\r\n\x1a\n')) return false
  for (let i = 8; i + 12 <= s.length;) {
    const end = i + 8 + u32(s, i)
    if (end + 4 > s.length || crc32(s, i + 4, end) !== u32(s, end)) return false
    if (s.slice(i + 4, i + 8) === 'IEND') return true
    i = end + 4
  }
  return false
}

// Android draws half of a half-written picture and reports no error, so the file itself is read. Not compared by
// fingerprint: a store build may re-compress a PNG. On Android a picture inside
// the signed app has no file:// address and needs no check; on iPhone it has one and is read too.
export async function pictureIntact(source) {
  const uri = Image.resolveAssetSource(source)?.uri
  const files = requireOptionalNativeModule('ExponentFileSystem')
  if (!files || !uri?.startsWith('file://')) return true
  try {
    return pngComplete(atob(await files.readAsStringAsync(uri, { encoding: 'base64' })))
  } catch { return false }
}
