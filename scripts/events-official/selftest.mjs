// Offline selftest for the events-official sources: parsers, public-only filters, TR/EN pairing, the Girne date+venue rule,
// Gişe dedupe, the import plan and parser-break detection. No network (fetch is trapped), no database.
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/events-official/selftest.mjs

import { ParserBreak, parseIcs, parseTribe, parseCiuList, parseEulFeed, parseEulPage, parseGirneRest } from './parse.mjs'
import { Tally, classifyPublic, makeVenueIndex, loadVenues, venueKeyOf, locationFor, similarTitles, findGiseDuplicate, TITLE_OVERLAP,
  arucadCandidates, screenCandidates, gazimagusaCandidates, girneCandidates, eulPrefilter, eulCandidate, ciuCandidates, eventRow, planImport, unmatchedVenues, MUTABLE } from './plan.mjs'
import { findDates, findTime, resolveDate, trncInstant, trncDay } from './extract.mjs'
import { wallToInstant, dayKey, isLocalMidnight } from './nicosia.mjs'
import { fetchSources, Unreachable } from './fetch.mjs'
import { SOURCES } from './sources.mjs'

globalThis.fetch = async () => { throw new Error('SELFTEST: network is forbidden') }
let bad = 0
const t = (label, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want), ok = g === w
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${label.padEnd(64)} ${g}${ok ? '' : `  wanted ${w}`}`)
}
const throwsBreak = (fn, src) => { try { fn() } catch (e) { return e instanceof ParserBreak && e.source === src } return false }

const NOW = new Date('2026-12-07T12:00:00Z')               // 15:00 in the TRNC
const idx = makeVenueIndex(loadVenues())
const day = s => new Date(s)

console.log('Registry')
t('exactly the five approved sources, in order', SOURCES.map(s => s.key), ['gazimagusa', 'girne', 'arucad', 'eul', 'ciu'])
t('every source has Turkish and English display names', SOURCES.filter(s => !s.tr || !s.en).length, 0)

console.log('Text extraction')
t('year-less date + TRNC year inference', (() => { const d = findDates('12 ARALIK’TA'); return resolveDate(d[0], new Date('2026-12-07T10:00:00Z')) })(), { y: 2026, m: 11, d: 12 })
t('a month/day long before the post date means next year', resolveDate({ m: 0, d: 5, y: null }, new Date('2026-12-07T10:00:00Z')), { y: 2027, m: 0, d: 5 })
t('"23 Nisan İlkokulu" and "20 Temmuz Stadyumu" are not dates', findDates('23 Nisan İlkokulu ve 20 Temmuz Stadyumu’nda'), [])
t('a year-less date more than 150 days after the post is no date', resolveDate({ m: 3, d: 23, y: null }, new Date('2026-11-13T10:00:00Z')), null)
t('range "26 Ekim–1 Kasım"', findDates('26 Ekim–1 Kasım tarihleri').map(d => [d.m, d.d]), [[9, 26], [10, 1]])
t('range "5-7 Aralık 2026"', findDates('5-7 Aralık 2026').map(d => [d.m, d.d, d.y]), [[11, 5, 2026], [11, 7, 2026]])
t('English date', findDates('Date: 18 December 2026').map(d => [d.m, d.d, d.y]), [[11, 18, 2026]])
t('time after "saat" with a dot', findTime('saat 20.30’da'), '20:30')
t('a dotted DATE is not a time', findTime('12.12.2026 Cumartesi'), null)
t('two different times = no time', findTime('11:00 ve 13:00'), null)

console.log('Public-only classifier (Berke: public events only; skip unclear)')
const cls = (title, text) => classifyPublic(title, text)
t('exhibition is public', cls('Ali Ghorbani Moghaddam’s Exhibition “The Things We Leave Behind”'), 'public')
t('konser / sergi / film gösterimi are public', [cls('Bahar Konseri'), cls('Resim Sergisi'), cls('Belgesel Film Gösterimi')], ['public', 'public', 'public'])
t('workshop / atölye is not', [cls('Workshop: Making a Micro-Documentary'), cls('Atölye: Dramatik Efekt Makyajı')], ['internal', 'internal'])
t('jury / orientation / alumni are hard-denied', [cls('Jury Exhibition'), cls('Orientation Concert'), cls('Alumni Meeting')], ['internal', 'internal', 'internal'])
t('a webinar and a competition are not', [cls('Web Semineri: Fikri Haklar'), cls('Textile Design Competition')], ['internal', 'internal'])
t('an explicit "open to the public" saves a soft-denied title', cls('Photography Workshop', 'This event is open to the public.'), 'public')
t('…but never a hard-denied one', cls('Jury Review', 'open to the public'), 'internal')
t('no allow word = unclear (skipped, never guessed)', cls('Kazakhstan Cultural Night'), 'unclear')

console.log('Gazimağusa iCal')
const ICS = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//wp-events-plugin.com//7.4.11//EN\r\nTZID:Europe/Istanbul\r\n` +
  `BEGIN:VEVENT\r\nUID:em-101@gazimagusabelediyesi.org\r\nSUMMARY:Suriçi Kültür Yürüyüşü\r\nDTSTART;TZID=Europe/Istanbul:20261212T180000\r\nDTEND;TZID=Europe/Istanbul:20261212T200000\r\nLOCATION:Salamis Antik Tiyatro\r\nURL:https://www.gazimagusabelediyesi.org/events/surici\r\nDESCRIPTION:Gece yürüyüşü\\, rehber eşliğinde.\r\n devam\r\nEND:VEVENT\r\n` +
  `BEGIN:VEVENT\r\nUID:em-102\r\nSUMMARY:Gün Boyu Şenlik\r\nDTSTART;VALUE=DATE:20261215\r\nLOCATION:Namık Kemal Meydanı\r\nEND:VEVENT\r\n` +
  `BEGIN:VEVENT\r\nUID:em-103\r\nSUMMARY:Konser (UTC)\r\nDTSTART:20261220T170000Z\r\nEND:VEVENT\r\n` +
  `BEGIN:VEVENT\r\nUID:em-104\r\nSUMMARY:Geçmiş Konser\r\nDTSTART:20261101T170000Z\r\nLOCATION:Ağa Cafer\r\nEND:VEVENT\r\n` +
  `BEGIN:VEVENT\r\nSUMMARY:no uid\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`
{
  const { events, malformed } = parseIcs(ICS)
  t('4 usable VEVENTs, 1 malformed', [events.length, malformed], [4, 1])
  t('TZID Istanbul wall clock 18:00 read as Cyprus winter time (EET) = 16:00Z', events[0].start.toISOString(), '2026-12-12T16:00:00.000Z')
  t('folded DESCRIPTION line is unfolded and unescaped', events[0].description, 'Gece yürüyüşü, rehber eşliğinde.devam')
  t('DATE value = Nicosia local midnight (22:00Z in winter), flagged day-only', [events[1].start.toISOString(), events[1].dayOnly], ['2026-12-14T22:00:00.000Z', true])
  t('Z time is UTC', events[2].start.toISOString(), '2026-12-20T17:00:00.000Z')
  const tally = new Tally()
  const c = gazimagusaCandidates(events, idx, tally, NOW)
  t('kept: the two with a venue and a future date', c.map(x => x.externalId), ['off-gazimagusa-em-101@gazimagusabelediyesi.org', 'off-gazimagusa-em-102'])
  t('skipped: no venue, past', tally.skipped, { no_venue: 1, past: 1 })
  t('empty calendar is fine (empty is normal today)', parseIcs('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n').events, [])
  t('a non-calendar body is a parser break', throwsBreak(() => parseIcs('<html>200 but a page</html>'), 'gazimagusa'), true)
  t('every VEVENT malformed is a parser break', throwsBreak(() => parseIcs('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nFOO:bar\r\nEND:VEVENT\r\nEND:VCALENDAR'), 'gazimagusa'), true)
}

console.log('ARUCAD tribe events: public only, one event per TR/EN pair')
const ev = (id, title, lang, start, venue, o = {}) => ({ id, title, url: `https://arucad.edu.tr/event/${id}/`, status: 'publish', start_date: start, end_date: start, all_day: false,
  description: `<p>${title} açıklaması.</p>`, venue: venue ? { venue } : [], categories: [{ slug: lang === 'en' ? 'events' : 'etkinlikler' }],
  image: { url: `https://arucad.edu.tr/wp-content/uploads/${o.img || id}.jpeg` }, cost_details: { values: o.cost ?? [] }, ...o.extra })
const TRIBE = { total: 8, total_pages: 1, events: [
  ev(1, 'Ali’nin Sergisi', 'tr', '2026-12-11 18:00:00', 'Art Rooms', { img: 'a' }),
  ev(2, 'Ali’s Exhibition', 'en', '2026-12-11 18:00:00', 'Art Rooms', { img: 'a', cost: ['0'] }),
  ev(3, 'Atölye: Mikro-Belgesel', 'tr', '2026-12-09 13:00:00', 'Baskıresim', { img: 'b' }),
  ev(4, 'Workshop: Micro-Documentary', 'en', '2026-12-09 13:00:00', 'Printmaking', { img: 'b' }),
  ev(5, 'Açık Hava Film Gösterimi', 'tr', '2026-12-12 20:00:00', 'Online', { img: 'c' }),
  ev(6, 'Open Air Film Screening', 'en', '2026-12-12 20:00:00', 'Online', { img: 'c' }),
  ev(7, 'Concert in the Garden', 'en', '2026-12-13 20:00:00', 'Rustem Bookstore, Nicosia', { img: 'd' }),
  ev(8, 'Eski Sergi', 'tr', '2026-11-01 10:00:00', 'Art Rooms', { img: 'e' }),
] }
{
  const { events } = parseTribe(TRIBE)
  t('8 events parsed, language read from the category slug', events.map(e => e.lang), ['tr', 'en', 'tr', 'en', 'tr', 'en', 'en', 'tr'])
  const tally = new Tally()
  const c = arucadCandidates(events, idx, tally, NOW)
  t('kept: the exhibition pair (one) and the unpaired EN concert', c.map(x => x.sourceId), ['1', '7'])
  t('skipped: workshop pair, online screening pair, past', tally.skipped, { not_public: 1, online: 1, past: 1 })
  t('the pair stores BOTH titles in title_i18n', c[0].titleI18n, { tr: 'Ali’nin Sergisi', en: 'Ali’s Exhibition' })
  t('description_i18n carries tr + en summaries', Object.keys(c[0].descriptionI18n), ['tr', 'en'])
  t('events.title = the Turkish title', c[0].title, 'Ali’nin Sergisi')
  t('an unpaired EN-only event keeps its own language', [c[1].title, c[1].titleI18n], ['Concert in the Garden', { en: 'Concert in the Garden' }])
  t('structured cost 0 on the paired EN twin is NOT carried (price from the TR row)', c[0].priceFrom, null)
  t('"Venue, Town" is taken as typed', c[1].location, 'Rustem Bookstore, Nicosia')
  t('wall clock 18:00 in December = 16:00Z (EET)', eventRow(c[0], idx).start_date, '2026-12-11T16:00:00.000Z')
  t('category from a structured field only: generic slugs give other', c[0].category, 'other')
  t('a response with no events array is a parser break', throwsBreak(() => parseTribe({ message: 'rest_no_route' }), 'arucad'), true)
  t('zero upcoming events is fine', parseTribe({ events: [], total: 0, total_pages: 0 }).events, [])
  const free = arucadCandidates(parseTribe({ events: [ev(9, 'Ücretsiz Konser', 'tr', '2026-12-14 19:00:00', 'Art Rooms', { cost: ['0'], img: 'f' })] }).events, idx, new Tally(), NOW)
  t('price_from = 0 only from a numerically-0 structured cost', free[0].priceFrom, 0)
  const paid = arucadCandidates(parseTribe({ events: [ev(10, 'Ücretli Konser', 'tr', '2026-12-14 19:00:00', 'Art Rooms', { cost: ['150'], img: 'g' })] }).events, idx, new Tally(), NOW)
  t('a non-zero cost stays NULL (unknown is not free)', paid[0].priceFrom, null)
}

console.log('Girne: a clear date AND a clear venue, else skipped')
const post = (id, title, body, published = '2026-12-07T10:00:00') => ({ id: String(id), url: `https://www.girnebelediyesi.com/p/${id}/`, title, body: `${title} ${body}`, published: new Date(published + 'Z') })
const GIRNE = [
  post(1, 'ResQ Rally 12 Aralık’ta Girne Kale Arkası’nda', 'Yarışma 12 Aralık 2026 Cumartesi günü saat 10.00’da Girne Kale Arkası’nda gerçekleştirilecek.'),
  post(2, 'Yılbaşı Konseri', 'Konser 20 Aralık günü düzenlenecek, ayrıntılar yakında.'),
  post(3, 'Sergi açıldı', 'Sergi 17 Kasım 2026 günü Girne Belediyesi Yeni Hizmet Binası’nda açıldı.'),
  post(4, 'Çocuk Etkinlikleri', 'Etkinlikler 20 Aralık ve 21 Aralık günlerinde Zeytinlik Kent Evi’nde düzenlenecek.'),
  post(5, 'Bahar Şenliği', 'Şenlik 3 Ocak günü Bellapais Manastırı’nda yapılacak.', '2026-12-30T10:00:00'),
  post(6, 'Sergi', 'Sergi 14–20 Aralık tarihleri arasında Zeytinlik Kent Evi’nde ziyarete açık.'),
  post(7, 'Seramik Etkinliği', 'Tarih: 18 Aralık 2026\nSaat: 11:00\nYer: Dome Hotel\nBilgi için arayın.'),
  post(8, 'Belediye Başkanı ziyaret kabul etti', 'Başkan 15 Aralık günü Bellapais Manastırı’nı ziyaret etti.'),
  post(9, 'Konser: iki mekân', 'Konser 16 Aralık günü Bellapais Manastırı’nda ve Girne Antik Liman’da verilecek.'),
  post(11, 'Açılış Sergisi', 'Sergi 1 Aralık 2026 günü Zeytinlik Kent Evi’nde açılacak.', '2026-11-20T10:00:00'),
  post(12, 'Zeytin hasadı etkinliği', 'Öğrenciler 23 Nisan İlkokulu ve 19 Mayıs Okulu ile Zeytinlik Kent Evi’nde hasat etkinliğine katıldı.'),
  post(10, 'Yılbaşı Gecesi Konseri', 'Konser Girne Belediyesi himayesinde 19 Aralık günü verilecek.'),
]
{
  const tally = new Tally()
  const c = girneCandidates(GIRNE, idx, tally, NOW)
  t('kept (clear date + clear venue)', c.map(x => x.sourceId), ['1', '5', '6', '7'])
  t('skipped by reason', tally.skipped, { no_venue: 2, not_an_announcement: 2, ambiguous_date: 1, no_event_keyword: 1, ambiguous_venue: 1, past: 1 })
  t('no venue is skipped, never guessed (post 2, and post 10 names only the institution)', tally.details.filter(d => d.reason === 'no_venue').map(d => d.url.split('/').at(-2)), ['2', '10'])
  t('"Girne Belediyesi" alone is the host, not a venue', c.some(x => x.sourceId === '10'), false)
  t('date + saat + known place → Nicosia 10:00 in December = 08:00Z', [c[0].start.toISOString(), c[0].dayOnly, c[0].location], ['2026-12-12T08:00:00.000Z', false, 'Girne Kale Arkası'])
  t('year-less January date after a late-December post = next year', c[1].start.toISOString(), '2027-01-02T22:00:00.000Z')
  t('a report in the past tense is not an announcement; a school name is not a date', tally.details.filter(d => d.reason === 'not_an_announcement').map(d => d.url.split('/').at(-2)), ['3', '12'])
  t('an explicit past year is "past"', tally.details.filter(d => d.reason === 'past').map(d => d.url.split('/').at(-2)), ['11'])
  t('a range keeps its end', [c[2].start.toISOString(), c[2].end.toISOString()], ['2026-12-13T22:00:00.000Z', '2026-12-20T21:59:59.000Z'])
  t('a "Yer:" line is a venue', c[3].location, 'Dome Hotel')
  t('Bellapais Manastırı gets its town from the venue map', c[1].location, 'Bellapais Manastırı, Girne')
  t('a day-only post is flagged', c[2].dayOnly, true)
  t('the REST list that is not an array is a parser break', throwsBreak(() => parseGirneRest({ code: 'rest_forbidden' }), 'girne'), true)
}

console.log('EUL: public only, real date + venue from the page, poster-only pages skipped')
const feedXml = items => `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items}</channel></rss>`
const item = (title, slug, pub) => `<item><title>${title}</title><link>https://www.eul.edu.tr/tr/${slug}/</link><pubDate>${pub}</pubDate><description></description></item>`
{
  const items = parseEulFeed(feedXml(item('Kermes', 'kermes-3', 'Tue, 17 Nov 2026 08:00:00 +0000') + item('Bahar Sergisi', 'sergi', 'Mon, 30 Nov 2026 08:00:00 +0000') +
    item('Atölye', 'atolye', 'Mon, 30 Nov 2026 08:00:00 +0000') + item('Eski Konser', 'eski', 'Mon, 01 Jun 2026 08:00:00 +0000')), 'https://www.eul.edu.tr/tr/')
  t('feed parsed', items.length, 4)
  t('prefilter: workshop is not public, a 6-month-old item is stale', items.map(i => eulPrefilter(i, NOW)), [null, null, 'not_public', 'stale_feed_item'])
  const poster = parseEulPage('<article><h1>Kermes</h1><img src="x.jpg" alt=""></article>')
  t('a poster-only page has no text', poster, '')
  const tally = new Tally()
  t('poster-only → skipped no_text_in_page', eulCandidate(items[0], poster, idx, tally, NOW), null)
  const real = parseEulPage('<article><h1>Bahar Sergisi</h1><div><p>Tarih: 15 Aralık 2026</p><p>Saat: 14:00</p><p>Yer: Kültür Merkezi, Lefke</p><p>Sergi herkese açıktır.</p></div></article>')
  const c = eulCandidate(items[1], real, idx, tally, NOW)
  t('text page → candidate with real date + venue', [c?.location, c?.start.toISOString()], ['Kültür Merkezi, Lefke', '2026-12-15T12:00:00.000Z'])
  t('a page with a date but no venue is skipped', eulCandidate(items[1], parseEulPage('<article><p>Sergi 15 Aralık 2026 günü açılıyor, hepinizi bekleriz.</p></article>'), idx, tally, NOW), null)
  t('skip reasons tallied', tally.skipped, { no_text_in_page: 1, no_venue: 1 })
  t('a page with no <article> is a parser break', throwsBreak(() => parseEulPage('<html><body>x</body></html>'), 'eul'), true)
  t('a non-feed 200 is a parser break', throwsBreak(() => parseEulFeed('<html>x</html>', 'https://x/'), 'eul'), true)
  t('an EMPTY category feed is a parser break (it cannot legitimately be empty)', throwsBreak(() => parseEulFeed(feedXml(''), 'https://x/'), 'eul'), true)
}

console.log('CIU: Drupal listing parser, public only, break detection')
const card = (slug, title, when, info) => `<div class="ligne col-12 views-row"><div class="views-field views-field-title"><h5><a href="/tr/etkinlikler/${slug}" hreflang="tr">${title}</a></h5></div>` +
  `<time datetime="x">y</time><var class="atc_date_start">${when}</var><var class="atc_description">${info}</var></div>`
const CIU = `<html><body><!-- THEME DEBUG -->` +
  card('sergi', 'Mezuniyet Sergisi', '2026-12-18 11:00:00', 'Tarih: 18 Aralık 2026 Saat: 11:00 Yer: Picobelle Düzenleyen: Güzel Sanatlar Fakültesi') +
  card('konser', 'Winter Concert', '2026-12-19 19:00:00', 'Date: 19 December 2026 Time: 19:00 Venue: Çevik Uraz Hall Organized By: Student Clubs') +
  card('kayik', 'Kapanış Sergisi', '2026-12-31 10:00:00', 'Tarih: 3 Aralık 2026 Saat: 10:00 Yer: Engelsiz Yaşam Evi Düzenleyen: Sağlık Bilimleri') +
  card('hack', 'Hackathon 2026', '2026-12-18 08:30:00', 'Tarih: 18 Aralık 2026 Yer: CIU Arena Detaylı bilgi ve başvuru için tıklayınız.') +
  card('gecmis', 'Eski Sergi', '2026-11-01 10:00:00', 'Tarih: 1 Kasım 2026 Yer: Kampüs') +
  card('gezi', 'Photography Trip', '2026-12-16 13:30:00', 'Date: 16 December 2026 Time: 13:30 Venue: Güzelyurt Organized By: Faculty') +
  card('sergi2', 'Sergisiz Yer', '2026-12-20 10:00:00', 'Tarih: 20 Aralık 2026 Düzenleyen: Birim') +
  `</body></html>`
{
  const { events } = parseCiuList(CIU)
  t('7 cards read, wall-clock 11:00 in December = 09:00Z', [events.length, events[0].start.toISOString()], [7, '2026-12-18T09:00:00.000Z'])
  t('venue and organiser read from the info block (TR and EN labels)', [events[0].venue, events[0].organizer, events[1].venue, events[1].organizer], ['Picobelle', 'Güzel Sanatlar Fakültesi', 'Çevik Uraz Hall', 'Student Clubs'])
  t('"Detaylı bilgi…" does not leak into the venue', events[3].venue, 'CIU Arena')
  const tally = new Tally()
  const c = ciuCandidates(events, idx, tally, NOW)
  t('kept: the exhibition and the concert', c.map(x => x.sourceId), ['sergi', 'konser'])
  t('date on the card disagrees with the listing date → skipped as unclear', tally.skipped.date_conflict, 1)
  t('skip reasons', tally.skipped, { date_conflict: 1, not_public: 1, past: 1, unclear_public: 1, no_venue: 1 })
  t('no venue → skipped (never guessed)', ciuCandidates(parseCiuList(CIU).events.filter(e => e.id === 'sergi2'), idx, new Tally(), NOW), [])
  t('BREAK: a 200 page with no event cards', throwsBreak(() => parseCiuList('<html><body><h1>Etkinlikler</h1><p>Yeni tasarım</p></body></html>'), 'ciu'), true)
  t('BREAK: cards present but no dates (markup changed)', throwsBreak(() => parseCiuList('<div class="views-row"><a href="/tr/etkinlikler/x" hreflang="tr">X</a></div><div class="views-row"><a href="/tr/etkinlikler/y" hreflang="tr">Y</a></div>'), 'ciu'), true)
  t('a minority of unreadable cards is tolerated', parseCiuList(CIU + '<div class="views-row">junk</div>').unreadable, 1)
}

console.log('Run health: parser break / unreachable go RED (fetchSources with injected fixtures)')
{
  const get = async url => {
    if (url.includes('ciu.edu.tr')) return { status: 200, text: '<html><body>redesigned</body></html>' }
    if (url.includes('gazimagusabelediyesi')) return { status: 200, text: ICS }
    throw new Unreachable('HTTP 503')
  }
  const all = await fetchSources(['gazimagusa', 'ciu', 'arucad'], idx, NOW, get)
  const r = ['gazimagusa', 'ciu', 'arucad'].map(k => all.find(x => x.key === k))
  t('healthy source: no error, candidates kept', [r[0].error ?? null, r[0].cands.length], [null, 2])
  t('CIU 200 + changed markup → parser_break', r[1].error, { kind: 'parser_break', why: 'no views-row cards in the listing' })
  t('unreachable source → unreachable', r[2].error, { kind: 'unreachable', why: 'HTTP 503' })
  t('the broken source keeps no candidates', [r[1].cands.length, r[2].cands.length], [0, 0])
}

console.log('Venue map, location and Gişe dedupe')
t('venue key = before the last ", "', [venueKeyOf('Cage Club, Girne'), venueKeyOf('Cage Club'), venueKeyOf('A, B, C')], ['Cage Club', 'Cage Club', 'A, B'])
t('town added from the venue map when absent', locationFor('Bellapais Manastırı', idx), 'Bellapais Manastırı, Girne')
t('no town is assumed for an unknown venue', locationFor('Art Rooms', idx), 'Art Rooms')
t('pins come only from the hand-curated list', [idx.pinOf(idx.entryFor('Chamada Club'))?.latitude != null, idx.pinOf(idx.entryFor('Art Rooms'))], [true, null])
t('an alias holder is the same place as its alias owner', idx.groupOf('Lions Garden') === idx.groupOf('LEO Club'), true)
t('unmatched venues list: names only, distinct, sorted', unmatchedVenues([{ location: 'Art Rooms' }, { location: 'Art Rooms' }, { location: 'Bellapais Manastırı, Girne' }, { location: 'Zeta Hall, Lefke' }], idx), ['Art Rooms', 'Zeta Hall'])
t(`title similarity: >=2 shared tokens, >=${TITLE_OVERLAP * 100}% of the shorter title`, [
  similarTitles('Daniil Bulayev & Davinspiro Camerata', 'Daniil Bulayev Davinspiro Camerata Konseri'),
  similarTitles('Rock Night', 'Jazz Night'),
  similarTitles('Kermes', 'Kermes'),
  similarTitles('Kermes', 'Yeni Yıl Kermesi'),
  similarTitles('Bahar Sergisi Açılışı', 'Bahar Sergisi'),
], [true, false, true, false, true])
const GISE = [{ id: 'gk-1', title: 'DANIIL BULAYEV & DAVINSPIRO CAMERATA', venueKey: 'Salamis Antik Tiyatro', start: day('2026-12-12T16:00:00Z') }]
const sameDay = { title: 'Daniil Bulayev ve Davinspiro Camerata Konseri', location: 'Salamis Antik Tiyatro, Gazimağusa', start: day('2026-12-12T15:00:00Z') }
t('same venue + same TRNC day + similar title → duplicate of the Gişe row', findGiseDuplicate(sameDay, GISE, idx)?.id, 'gk-1')
t('the day is the Nicosia day: 21:30Z is still 12 Dec there in winter (23:30)', findGiseDuplicate({ ...sameDay, start: day('2026-12-12T21:30:00Z') }, GISE, idx)?.id, 'gk-1')
t('…and 22:30Z is already the next day (00:30 on 13 Dec)', findGiseDuplicate({ ...sameDay, start: day('2026-12-12T22:30:00Z') }, GISE, idx), null)
t('different day → not a duplicate', findGiseDuplicate({ ...sameDay, start: day('2026-12-13T15:00:00Z') }, GISE, idx), null)
t('unresolved venue = not provably a duplicate', findGiseDuplicate({ ...sameDay, location: 'Nowhere Hall' }, [{ ...GISE[0], venueKey: 'Nowhere Hall' }], idx), null)
t('different title → not a duplicate', findGiseDuplicate({ ...sameDay, title: 'Tamamen Başka Bir Gösteri' }, GISE, idx), null)

console.log('Import plan (draft/approved, idempotence, withdrawal, rejected rows)')
{
  const cand = (id, title, location, start = '2026-12-12T15:00:00Z', o = {}) => ({ source: 'arucad', sourceId: id, externalId: `off-arucad-${id}`, organizer: 'ARUCAD', url: `https://arucad.edu.tr/e/${id}`,
    title, titleI18n: null, description: 'özet', descriptionI18n: null, category: 'other', priceFrom: null, start: day(start), end: null, dayOnly: false, location, ...o })
  const A = cand('1', 'Resim Sergisi', 'Art Rooms'), D = cand('2', 'Daniil Bulayev Davinspiro Camerata', 'Salamis Antik Tiyatro, Gazimağusa')
  const p1 = planImport({ cands: [A, D], existing: [], gise: GISE, live: false, idx })
  t('EVENTS_FIND_LIVE=false: new rows are draft', p1.inserts.map(r => [r.external_id, r.status]), [['off-arucad-1', 'draft']])
  t('the duplicate gets no own row, only an event_sources row on the Gişe row', [p1.duplicates, p1.attach.map(a => [a.source.external_id, a.eventId])], [1, [['2', 'gk-1']]])
  t('every row is source=official, ticket_url null, no images key', [p1.inserts[0].source, p1.inserts[0].ticket_url, 'images' in p1.inserts[0]], ['official', null, false])
  const p2 = planImport({ cands: [A], existing: [], gise: [], live: true, idx })
  t('EVENTS_FIND_LIVE=true: new rows are approved', p2.inserts[0].status, 'approved')
  const stored = { id: 'e1', external_id: 'off-arucad-1', source: 'official', organizer_id: null, status: 'draft', ...Object.fromEntries(MUTABLE.map(f => [f, eventRow(A, idx)[f]])), start_date: '2026-12-12 15:00:00+00' }
  const p3 = planImport({ cands: [A], existing: [stored], gise: [], live: false, idx })
  t('re-run is idempotent: unchanged, nothing inserted or updated', [p3.inserts.length, p3.updates.length, p3.unchanged], [0, 0, 1])
  const p4 = planImport({ cands: [{ ...A, title: 'Resim Sergisi (yeni)' }], existing: [stored], gise: [], live: true, idx })
  t('a changed title is an update WITHOUT status; the draft is promoted when live', [p4.updates.map(u => u.diff), 'status' in p4.updates[0].row, p4.promote], [[['title']], false, ['e1']])
  const storedDup = { ...stored, id: 'e2', external_id: 'off-arucad-2', title: D.title, location: D.location, start_date: D.start.toISOString(), status: 'draft' }
  const src = [{ event_id: 'e2', source: 'arucad', external_id: '2', url: 'https://arucad.edu.tr/e/2', title_i18n: null }]
  const p5 = planImport({ cands: [D], existing: [storedDup], gise: GISE, existingSources: src, live: false, idx })
  t('our earlier row now matches a Gişe row: withdrawn, event_sources moved', [p5.withdraw.map(w => [w.id, w.giseId]), p5.attach.map(a => a.eventId), p5.inserts.length], [[['e2', 'gk-1']], ['gk-1'], 0])
  const p6 = planImport({ cands: [], existing: [storedDup], gise: GISE, existingSources: src, live: false, idx })
  t('…also when the source no longer lists it', p6.withdraw.length, 1)
  const p7 = planImport({ cands: [A], existing: [{ ...stored, status: 'rejected' }], gise: [], live: true, idx })
  t('a rejected row is never revived or re-written', [p7.inserts.length, p7.updates.length, p7.promote.length, p7.leftRejected], [0, 0, 0, 1])
  t('candidates in = own + duplicates + left_rejected', [p1.inserts.length + p1.updates.length + p1.unchanged + p1.duplicates + p1.leftRejected], [2])
}

console.log('Squatted external_id: a row we did not create is never updated, promoted, withdrawn or overwritten')
{
  const cand = (id, title, location, o = {}) => ({ source: 'arucad', sourceId: id, externalId: `off-arucad-${id}`, organizer: 'ARUCAD', url: `https://arucad.edu.tr/e/${id}`,
    title, titleI18n: null, description: 'özet', descriptionI18n: null, category: 'other', priceFrom: null, start: day('2026-12-12T15:00:00Z'), end: null, dayOnly: false, location, ...o })
  const A = cand('1', 'Resim Sergisi', 'Art Rooms')
  const mine = { id: 'e1', external_id: 'off-arucad-1', source: 'official', organizer_id: null, status: 'draft', ...Object.fromEntries(MUTABLE.map(f => [f, eventRow(A, idx)[f]])), start_date: '2026-12-12 15:00:00+00' }
  const squat = o => ({ ...mine, id: 'x1', title: 'Customer title', ...o })
  for (const [label, row] of [['source=manual, organizer set', squat({ source: 'manual', organizer_id: 'u1' })],
    ['source=official, organizer set', squat({ organizer_id: 'u1' })], ['source=manual, no organizer', squat({ source: 'manual' })]]) {
    const p = planImport({ cands: [A], existing: [row], gise: [], live: true, idx })
    t(`${label}: no insert/update/promote/withdraw/source row, counted as foreign`, [p.inserts.length, p.updates.length, p.promote.length, p.withdraw.length, p.sources.length, p.foreign, p.foreignRows], [0, 0, 0, 0, 0, 1, 1])
  }
  const sq = squat({ organizer_id: 'u1', status: 'approved' })
  const pd = planImport({ cands: [A, { ...A, sourceId: '2', externalId: 'off-arucad-2', title: 'Konser' }], existing: [sq], gise: [], live: false, idx })
  t('a foreign row does not block our other candidates', [pd.inserts.map(r => r.external_id), pd.foreign], [['off-arucad-2'], 1])
  const D = cand('3', 'Daniil Bulayev Davinspiro Camerata', 'Salamis Antik Tiyatro, Gazimağusa')
  const sqD = squat({ external_id: 'off-arucad-3', id: 'x3', organizer_id: 'u1', title: D.title, location: D.location, start_date: D.start.toISOString() })
  const pw = planImport({ cands: [], existing: [sqD], gise: GISE, live: false, idx })
  t('a foreign row that looks like a Gişe duplicate is never withdrawn', pw.withdraw.length, 0)
  const pm = planImport({ cands: [A], existing: [mine], gise: [], live: true, idx })
  t('positive control: OUR row (official, no organizer) is still promoted', [pm.promote, pm.foreign], [['e1'], 0])
  const pu = planImport({ cands: [{ ...A, title: 'Yeni' }], existing: [mine], gise: [], live: false, idx })
  t('an update carries the row id (the write is by id, ours only)', pu.updates.map(u => u.id), ['e1'])
}

console.log('Source URLs: https only, on the source\'s own host')
{
  const c = (source, url) => ({ source, title: 'T', url })
  const tl = new Tally()
  const kept = [
    ...screenCandidates([c('gazimagusa', 'https://www.gazimagusabelediyesi.org/events/a'), c('gazimagusa', 'http://www.gazimagusabelediyesi.org/events/b'), c('gazimagusa', 'https://evil.example/events/c'),
      c('gazimagusa', 'https://gazimagusabelediyesi.org.evil.example/x'), c('gazimagusa', 'not a url'), c('gazimagusa', 'https://sub.gazimagusabelediyesi.org/x')], 'gazimagusa', tl),
  ]
  t('gazimagusa: only the https own-host link survives', kept.map(x => x.url), ['https://www.gazimagusabelediyesi.org/events/a'])
  t('skip reasons are tallied', tl.skipped, { non_https_url: 2, off_host_url: 3 })
  const ok = k => hs => hs.map(h => screenCandidates([c(k, `https://${h}/x`)], k, new Tally()).length)
  t('www and bare variants, per source', [ok('girne')(['www.girnebelediyesi.com', 'girnebelediyesi.com']), ok('arucad')(['arucad.edu.tr', 'www.arucad.edu.tr']),
    ok('eul')(['www.eul.edu.tr', 'eul.edu.tr']), ok('ciu')(['ciu.edu.tr', 'www.ciu.edu.tr'])], [[1, 1], [1, 1], [1, 1], [1, 1]])
  t('a link on another source\'s host is off-host', screenCandidates([c('girne', 'https://arucad.edu.tr/x')], 'girne', new Tally()).length, 0)
  const get = async () => ({ status: 200, text: ICS.replace('https://www.gazimagusabelediyesi.org/events/surici', 'http://www.gazimagusabelediyesi.org/events/surici') })
  const [r] = await fetchSources(['gazimagusa'], idx, NOW, get)
  t('through fetchSources: the http link is dropped and tallied, the other candidate stays', [r.cands.map(x => x.sourceId), r.tally.skipped.non_https_url], [['em-102'], 1])
}

console.log('Cyprus time: real Europe/Nicosia offset (EET +02:00 winter, EEST +03:00 summer), never a fixed +3')
{
  const iso = (ymd, h, mi = 0) => wallToInstant(ymd, h, mi).toISOString()
  t('WINTER: 20:00 on 8 Dec 2026 = 18:00Z (+02:00)', iso({ y: 2026, m: 11, d: 8 }, 20), '2026-12-08T18:00:00.000Z')
  t('SUMMER: 20:00 on 1 Jul 2026 = 17:00Z (+03:00)', iso({ y: 2026, m: 6, d: 1 }, 20), '2026-07-01T17:00:00.000Z')
  t('WINTER local midnight = 22:00Z the evening before', iso({ y: 2026, m: 11, d: 14 }, 0), '2026-12-13T22:00:00.000Z')
  t('spring forward (Sun 29 Mar 2026, 03:00 -> 04:00): 02:30 is EET, 04:30 is EEST', [iso({ y: 2026, m: 2, d: 29 }, 2, 30), iso({ y: 2026, m: 2, d: 29 }, 4, 30)], ['2026-03-29T00:30:00.000Z', '2026-03-29T01:30:00.000Z'])
  t('the day of the switch is 23 h long: local midnight to next midnight', (wallToInstant({ y: 2026, m: 2, d: 30 }).getTime() - wallToInstant({ y: 2026, m: 2, d: 29 }).getTime()) / 3600e3, 23)
  t('fall back (Sun 25 Oct 2026, 04:00 -> 03:00): 02:30 is EEST, 05:00 is EET', [iso({ y: 2026, m: 9, d: 25 }, 2, 30), iso({ y: 2026, m: 9, d: 25 }, 5)], ['2026-10-24T23:30:00.000Z', '2026-10-25T03:00:00.000Z'])
  t('the day of the fall-back is 25 h long', (wallToInstant({ y: 2026, m: 9, d: 26 }).getTime() - wallToInstant({ y: 2026, m: 9, d: 25 }).getTime()) / 3600e3, 25)
  t('Nicosia day keys across the boundaries (winter 22:00Z, summer 21:00Z start the next day)',
    [dayKey(new Date('2026-12-12T21:59:59Z')), dayKey(new Date('2026-12-12T22:00:00Z')), dayKey(new Date('2026-07-01T20:59:59Z')), dayKey(new Date('2026-07-01T21:00:00Z'))],
    ['2026-12-12', '2026-12-13', '2026-07-01', '2026-07-02'])
  t('trncDay / trncInstant agree with the same zone', [trncDay(trncInstant({ y: 2026, m: 6, d: 1 }, '23:30')), trncInstant({ y: 2026, m: 11, d: 8 }, '20:00').toISOString()], ['2026-07-01', '2026-12-08T18:00:00.000Z'])
  t('date-only = local midnight, recognised as such in both seasons', [isLocalMidnight(trncInstant({ y: 2026, m: 11, d: 14 })), isLocalMidnight(trncInstant({ y: 2026, m: 6, d: 14 })), isLocalMidnight(trncInstant({ y: 2026, m: 6, d: 14 }, '00:30'))], [true, true, false])
  const ics = d => `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x@y\r\nSUMMARY:T\r\nDTSTART;TZID=Europe/Istanbul:${d}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`
  t('iCal wall clock: December 20:00 = 18:00Z, July 20:00 = 17:00Z', [parseIcs(ics('20261208T200000')).events[0].start.toISOString(), parseIcs(ics('20260701T200000')).events[0].start.toISOString()], ['2026-12-08T18:00:00.000Z', '2026-07-01T17:00:00.000Z'])
  const ciu = (utc, wallStr) => `<div class="views-row"><a href="/tr/etkinlikler/x-1" hreflang="tr">Konser</a><time datetime="${utc}">x</time><var class="atc_date_start">${wallStr}</var><var class="atc_description">Tarih: 8 Aralık 2026 Saat: 20:00 Yer: Salon</var></div>`
  const okc = parseCiuList(ciu('2026-12-08T18:00:00Z', '2026-12-08 20:00:00') + ciu('2026-12-08T18:00:00Z', '2026-12-08 20:00:00').replace('x-1', 'x-2')).events
  t('CIU: Drupal UTC value (+02:00 in December) agrees with the wall clock', [okc[0].start.toISOString(), okc[0].utcAgrees], ['2026-12-08T18:00:00.000Z', true])
  const bad1 = parseCiuList(ciu('2026-12-08T17:00:00Z', '2026-12-08 20:00:00')).events
  const tl = new Tally()
  t('CIU: a UTC value that disagrees with the wall clock is skipped as time_conflict', [bad1[0].utcAgrees, ciuCandidates(bad1, idx, tl, NOW).length, tl.skipped], [false, 0, { time_conflict: 1 }])
}

console.log(bad ? `\n  ${bad} self-test failure(s).` : '\n  Self-test clean.')
process.exit(bad ? 1 : 0)
