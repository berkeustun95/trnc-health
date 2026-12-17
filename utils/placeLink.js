// Linking a place to an account (events organiser): code helpers and the ada://isletme-bagla/<code> link. Pure, no react-native.
// A code is shown and typed in any spacing; the server strips everything but letters and digits and upper-cases (redeem_place_link_code),
// and wants at least this many characters left (the codes the server makes are 12).
export const LINK_CODE_MIN = 10

export const normalizeLinkCode = s => String(s ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()

// "ABCDEFGHJKMN" → "ABCD EFGH JKMN": groups of four for reading aloud and typing.
export const formatLinkCode = s => normalizeLinkCode(s).replace(/(.{4})(?=.)/g, '$1 ')

// ada://isletme-bagla[/<code>] → { code } ('' when there is none or it is not a plain code), or null when the url is another link.
// The code is letters, digits and hyphens, up to 32 characters; anything else opens the screen empty. The code is never logged.
export function parseLinkPlaceDeepLink(url) {
  const u = String(url ?? '')
  const m = /^ada:\/\/isletme-bagla(?=$|[/?#])/i.exec(u)
  if (!m) return null
  const c = /^\/([A-Za-z0-9-]{1,32})\/?$/.exec(u.slice(m[0].length))
  return { code: c ? c[1].toUpperCase() : '' }
}

// What the admin QR encodes. The code rides in the URL FRAGMENT (never sent to a server, never in a query string) and the page is
// the web's, not the ada:// scheme directly: a phone camera opens a https link anywhere, the page hands the code to the app.
export const placeLinkUrl = code => `https://getadaapp.com/isletme-bagla#${code}`
