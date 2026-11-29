// Offline self-test for the Duyurular fetcher (node scripts/fetch-duyurular.mjs --selftest).
// Runs in CI before any network call. Each case pins one behaviour a past probe showed matters.

import { trLower, parseListingDate, titleKey } from './lib/text.mjs'
import { extractDeadline } from './lib/deadline.mjs'
import { parseFeed, looksLikeFeed } from './lib/rss.mjs'
import { parseRobots, robotsAllows, canonicalUrl } from './lib/http.mjs'
import { passesFilter, kindOf, categoryOf } from './lib/classify.mjs'
import { mainText, pdfLinks } from './lib/page.mjs'
import { SOURCES } from './sources.mjs'
import { X509Certificate } from 'node:crypto'
import tls from 'node:tls'
import { RAPIDSSL_G1_PEM, RAPIDSSL_G1_SHA256, LE_YR1_PEM, LE_YR1_SHA256, ISRG_ROOT_YR_BY_X1_PEM, ISRG_ROOT_YR_BY_X1_SHA256 } from './lib/ca.mjs'
import { PARSERS, GOV_CT_TR_HOST } from './lib/parsers.mjs'
import { errorClass, systemicFailure, withTimeoutRetry, isCertError, isMissingIssuer } from './lib/runhealth.mjs'
import { buildChain, fetchIssuer, caIssuerUrls } from './lib/aia.mjs'
import { GOV_CT_TR_LEAF, ISRG_ROOT_YR_SELF, FORGED_YR1, TEST_ROOT, TEST_NONCA_INTER, TEST_LEAF } from './aia-fixtures.mjs'

export async function runSelftest() {
  let bad = 0
  const t = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want)
    if (!ok) bad++
    console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
  }

  console.log('Extra CA')
  const cert = new X509Certificate(RAPIDSSL_G1_PEM)
  t('RapidSSL G1 fingerprint', cert.fingerprint256.replace(/:/g, ''), RAPIDSSL_G1_SHA256)
  t('…issued by DigiCert Global Root G2', /CN=DigiCert Global Root G2/.test(cert.issuer), true)
  const yr1 = new X509Certificate(LE_YR1_PEM)
  t('Let\'s Encrypt YR1 fingerprint', yr1.fingerprint256.replace(/:/g, ''), LE_YR1_SHA256)
  t('…issued by ISRG Root YR', /CN=Root YR/.test(yr1.issuer), true)
  const yr = new X509Certificate(ISRG_ROOT_YR_BY_X1_PEM)
  t('ISRG Root YR (by X1) fingerprint', yr.fingerprint256.replace(/:/g, ''), ISRG_ROOT_YR_BY_X1_SHA256)
  t('…issued by ISRG Root X1', /CN=ISRG Root X1/.test(yr.issuer), true)
  t('…and signed by it', yr.verify(new X509Certificate(tls.getCACertificates('default').find(p => /CN=ISRG Root X1/.test(new X509Certificate(p).subject))).publicKey), true)

  console.log('Turkish casefold (the runner ICU must do tr-TR)')
  t('İHALE → ihale', trLower('İHALE'), 'ihale')
  t('SINAV → sınav', trLower('SINAV'), 'sınav')
  t('İLAN keeps its keyword', passesFilter('GİRNE BELEDİYESİ MAL ALIMI İHALE DUYURUSU', { filter_mode: 'keywords' }).keep, true)

  console.log('Deadlines (now = 2026-10-10, published 2026-10-06)')
  const now = new Date('2026-10-10T09:00:00Z'), published = new Date('2026-10-06T00:00:00Z')
  const d = s => { const r = extractDeadline(s, { published, now }); return r.date ? r.date.toISOString().slice(0, 10) : r.status }
  t('son başvuru tarihi 22 Ekim 2026', d('Son başvuru tarihi 22 Ekim 2026'), '2026-10-22')
  t('SON BAŞVURU TARİHİ: 22.10.2026', d('SON BAŞVURU TARİHİ: 22.10.2026'), '2026-10-22')
  t('…mesai bitimine kadar, başvurular', d('Başvurular 22 Ekim 2026 Perşembe günü mesai bitimine kadar yapılabilir.'), '2026-10-22')
  t('teklifler … saat 10:00’a kadar', d('Teklifler 15.10.2026 saat 10:00’a kadar verilmelidir.'), '2026-10-15')
  t('son teklif verme tarihi (Mücahitler title)', d('T414951- FULAR KIRMIZI TEDARİKİ -Son teklif verme tarihi : 15.10.2026'), '2026-10-15')
  t('KHK window end (in range)', d('yapılacak başvurular, 6 Ekim 2026 - 30 Ekim 2026 (her iki tarih dahil) tarihleri arasında'), '2026-10-30')
  t('KHK window end beyond 180 days → null', d('yapılacak başvurular, 6 Ekim 2026 - 13 Mayıs 2027 (her iki tarih dahil) tarihleri arasında'), 'too_far')
  t('legal transition date + "başvuran" → null', d('31 Aralık 2026 tarihine kadar münhal ilan edilen ve edilecek olan kadrolara başvuran adaylara'), 'none')
  t('registration range without deadline wording → null', d('Kayıtlar 5-15 Ekim’de'), 'none')
  t('past deadline → null', d('Son başvuru tarihi 1 Ocak 2026'), 'past')
  t('two different deadlines → null', d('Son başvuru 20 Ekim 2026. Son teklif 25.10.2026'), 'ambiguous')
  t('no year → next occurrence', d('Son başvuru: 22 Ekim'), '2026-10-22')
  t('başvuru tarihleri: 7, 8 ve 9 Ekim → last day', d('Başvuru tarihleri: 12, 13 ve 14 Ekim 2026'), '2026-10-14')
  t('başvuru tarihi: single day', d('Başvuru tarihi: 20.10.2026'), '2026-10-20')
  t('sale date is not a deadline', d('Satış Tarihi ve Yeri: 26/10/2026 Cumartesi günü saat 08:30'), 'none')
  t('31.02 is not a date', d('Son başvuru 31.02.2027'), 'none')

  console.log('Feeds')
  const rss = `<?xml version="1.0"?><rss><channel><item><title><![CDATA[GELİR VE VERGİ DAİRESİ MÜNHAL DUYURUSU]]></title>
    <link>https://khk.gov.ct.tr/ARŞİV/HABERLER/x-99</link><pubDate>Tue, 06 Oct 2026 07:41:00 GMT</pubDate>
    <description>&lt;p&gt;Son başvuru &amp;amp; tarih&lt;/p&gt;</description></item>
    <item><title>Akademik M&#252;nhal &#8211; İşletme</title><link>https://akun.edu.tr/a/?utm_source=rss#x</link></item></channel></rss>`
  t('looks like a feed', looksLikeFeed(rss), true)
  const items = parseFeed(rss, 'https://khk.gov.ct.tr/')
  t('2 items', items.length, 2)
  t('CDATA title', items[0].title, 'GELİR VE VERGİ DAİRESİ MÜNHAL DUYURUSU')
  t('double-encoded description', items[0].description, 'Son başvuru & tarih')
  t('numeric entities', items[1].title, 'Akademik Münhal – İşletme')
  t('pubDate', items[0].published?.toISOString(), '2026-10-06T07:41:00.000Z')
  t('canonical url drops utm + fragment', canonicalUrl(items[1].url), 'https://akun.edu.tr/a/')
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Call for proposals</title><link rel="alternate" href="/x"/><updated>2026-10-01T10:00:00Z</updated></entry></feed>`
  t('atom entry', parseFeed(atom, 'https://e.eu/').map(i => i.url), ['https://e.eu/x'])

  console.log('robots.txt')
  const dnn = parseRobots('User-agent: *\nDisallow: /admin/\nDisallow: /Portals/\nUser-agent: msnbot\nDisallow: /')
  t('DNN: /Portals/ PDF disallowed', robotsAllows(dnn, 'https://khk.gov.ct.tr/Portals/29/Genelgeler/mia32_2026.pdf?ver=1'), false)
  t('DNN: article page allowed', robotsAllows(dnn, 'https://khk.gov.ct.tr/AR%C5%9E%C4%B0V/HABERLER/x'), true)
  const emu = parseRobots('User-agent: *\nDisallow: /*&p=*\nUser-agent: Barkrowler\nDisallow: *\nUser-agent: Yandex\nDisallow: /')
  t('EMU: other agents\' "Disallow: /" does not apply to us', robotsAllows(emu, 'https://www.emu.edu.tr/duyurular'), true)
  t('EMU: wildcard rule applies', robotsAllows(emu, 'https://www.emu.edu.tr/x?a=1&p=2'), false)
  t('crawl-delay read', parseRobots('User-agent: *\nCrawl-delay: 15\n').delay, 15)

  console.log('Classification')
  t('ziyaret dropped even in all mode', passesFilter('BAŞKAN ULUÇAY’A ZİYARET', { filter_mode: 'all' }).keep, false)
  t('DİBS dropped for the Central Bank', passesFilter('Devlet İç Borçlanma Senedi (DİBS) İhale Sonuçları Hakkında Duyuru', SOURCES.find(s => s.key === 'merkez-bankasi')).keep, false)
  t('news headline dropped in keywords mode', passesFilter('LAÜ’de Oryantasyon Günleri', { filter_mode: 'keywords' }).keep, false)
  t('karar ilanı = result', kindOf('1 ADET PICK-UP 4X4 ARAÇ ALIM İHALESİ KARAR İLANI 36-2026'), 'result')
  t('münhal = open', kindOf('LİMANLAR DAİRESİ MÜNHAL DUYURUSU'), 'open')
  t('belediye ihale → ihale', categoryOf('SAKARYA KENT MEYDANI İHALE DUYURUSU', { category: 'belediye' }), 'ihale')
  t('belediye asfalt → kesinti', categoryOf('GAZİ MUSTAFA KEMAL BULVARI’NDA ASFALT ÇALIŞMASI', { category: 'belediye' }), 'kesinti')
  t('title key', titleKey('Ustalık ve Kalfalık Belgesi — Sınav Kayıtları 5-15 Ekim’de…'), 'ustalık ve kalfalık belgesi sınav kayıtları 5 15 ekim de')
  t('listing date 8 Ekim 2026', parseListingDate('8 Ekim 2026')?.toISOString(), '2026-10-07T21:00:00.000Z')
  t('listing date 02.10.2026', parseListingDate('02.10.2026')?.toISOString(), '2026-10-01T21:00:00.000Z')

  console.log('Detail pages')
  const page = `<html><body><nav>Son başvuru 12.10.2026</nav><article><h1>X</h1><p>Son başvuru tarihi 20.10.2026</p>
    <a href="/Portals/1/x.pdf?ver=1">ek</a></article><aside><a href="/other.pdf">o</a></aside></body></html>`
  const elem = `<div class="elementor-widget elementor-widget-theme-post-content"><div class="elementor-widget-container"><p>Teklifler 20.10.2026 tarihine kadar kabul edilir.</p></div></div><div class="sidebar">Son başvuru 11.10.2026</div>`
  t('Elementor page keeps its content', /20\.10\.2026/.test(mainText(`<article>${elem}</article>`)), true)
  t('region stops at a sidebar', /11\.10\.2026/.test(mainText(`<article>${elem}</article>`)), false)
  t('main text skips the nav', /12\.10/.test(mainText(page)), false)
  t('pdf links from the article only', pdfLinks(page, 'https://a.gov.ct.tr/n/1'), ['https://a.gov.ct.tr/Portals/1/x.pdf?ver=1'])

  console.log('Parsers (markup measured 2026-10-10)')
  const res = (text, url) => ({ text, url })
  const emuNew = PARSERS.emu(res(`<div class="col-md-4 imagecard"> <p> Cum, 30 Ekim 2026 </p> <p> <a href="/tr/duyurular/ogrenci-yemek-destek-programi/1208/pid/5368" target=""> Öğrenci Yemek Destek Programı </a> </p> </div>`, 'https://www.emu.edu.tr/duyurular'))
  t('EMU announcements: new /tr/duyurular/ links (Nov 2026) → title, url, date', emuNew.map(i => [i.title, i.url, i.published?.toISOString()]),
    [['Öğrenci Yemek Destek Programı', 'https://www.emu.edu.tr/tr/duyurular/ogrenci-yemek-destek-programi/1208/pid/5368', '2026-10-29T21:00:00.000Z']])   // 30 Oct, midnight in North Cyprus (UTC+3)
  const emuRows = PARSERS.emuihale(res(`<td>İHALE KAPANIŞ TARİHİ</td><a id="ctl00_ContentPlaceHolder1_DataList2_ctl00_LinkButton2" href="javascript:__doPostBack('x','')"> 26028 - DAÜ 2MW GÜNEŞ ENERJİ SANTRALİ (GES) PROJESİ İHALESİ 90,000,000 TL + KDV'dir. 2026-10-14 00:00:00 </a>`, 'http://ihaleportal.emu.edu.tr/sartnamelisteleme.aspx'))
  t('EMU tender row → title, fragment url, closing date', emuRows.map(i => [i.title, i.url, i.apiDeadline.toISOString()]),
    [['26028 - DAÜ 2MW GÜNEŞ ENERJİ SANTRALİ (GES) PROJESİ İHALESİ', 'http://ihaleportal.emu.edu.tr/sartnamelisteleme.aspx#26028', '2026-10-14T20:59:59.000Z']])
  const ssd = PARSERS.ssd(res(`<a href="/haber/2026/08/151" class="haber"><div class="ana"><div class="baslik">Af Duyurusu</div><div class="metin">1 Ocak 2010 – 30 Haziran 2026 dönemine ait</div><div class="tarih">1 Ağu 2026</div></div></a>`, 'https://ssd.gov.ct.tr/'))
  t('SSD card: title from .baslik, date from .tarih (not the excerpt)', ssd.map(i => [i.title, i.published.toISOString()]), [['Af Duyurusu', '2026-07-31T21:00:00.000Z']])
  const ev = PARSERS.evkaf(res(`<div class="ihale-item suresi-gecti"><h3 class="ihale-baslik">Eski</h3><span>Süresi Geçti</span><a href="/a.pdf">x</a></div><div class="ihale-item"><h3 class="ihale-baslik">Yeni ihale</h3><div class="ihale-tarih-label">Son Katılım Tarihi</div><span class="tarih-text">30.10.2026</span><a href="/uploads/b.pdf">Dosyayı Görüntüle</a></div>`, 'https://evkaf.org/ihaleler/'))
  t('Evkaf: expired card skipped, Son Katılım Tarihi = deadline', ev.map(i => [i.title, i.url, i.apiDeadline.toISOString()]), [['Yeni ihale', 'https://evkaf.org/uploads/b.pdf', '2026-10-30T20:59:59.000Z']])
  const eu = PARSERS.euburs(res(`<div><strong class="yellow-stroke">INTERNSHIP FOR GIZ 2026</strong><p>10.06.2026</p><a href="announcement/153" class="border-button">LEARN MORE</a></div>`, 'https://www.euburs.eu/announcements'))
  t('EU Burs: title from the <strong> above "LEARN MORE"', eu.map(i => i.title), ['INTERNSHIP FOR GIZ 2026'])
  t('EasyDNN date "Eyl 24, 2026"', parseListingDate('Yayınlanma tarihi: Eyl 24, 2026')?.toISOString(), '2026-09-23T21:00:00.000Z')
  // EasyDNN item links: real *.gov.ct.tr hosts only, judged on the HOSTNAME (2026-11-14).
  const dnnHtml = links => `<div class="article_list_wrapper">${links.map((u, i) => `<a href="${u}"><h2>Duyuru başlığı ${i}</h2></a>`).join('')}</div>`
  const dnnKept = (links, base) => PARSERS.easydnn(res(dnnHtml(links), base)).map(it => it.url)
  const GENCLIK = 'http://genclik.gov.ct.tr/HABERLER/gen231lik-dairesi-cumhuriyet-s246lenine-davet'
  const TICARET = 'https://ticaret.gov.ct.tr/HABERLER/hizmet-i231i-e%c4%9fitim'
  t('EasyDNN: Gençlik on http passes', dnnKept([GENCLIK], 'http://genclik.gov.ct.tr/HABERLER'), [GENCLIK])
  t('EasyDNN: Ticaret on https passes', dnnKept([TICARET], 'https://ticaret.gov.ct.tr/HABERLER'), [TICARET])
  t('EasyDNN: relative link resolves on the real host', dnnKept(['/HABERLER/sanayi-dairesi-yeni-duyuru-metni'], 'https://sanayi.gov.ct.tr/HABERLER'), ['https://sanayi.gov.ct.tr/HABERLER/sanayi-dairesi-yeni-duyuru-metni'])
  t('EasyDNN: ".gov.ct.tr/" in the PATH of another site fails', dnnKept(['http://evil.example/x.gov.ct.tr/aa/long-slug-123456'], 'http://genclik.gov.ct.tr/HABERLER'), [])
  t('EasyDNN: look-alike host gov.ct.tr.evil.example fails', dnnKept(['https://ticaret.gov.ct.tr.evil.example/HABERLER/long-slug-123456'], 'https://ticaret.gov.ct.tr/HABERLER'), [])
  t('EasyDNN: user@host trick fails', dnnKept(['https://ticaret.gov.ct.tr@evil.example/HABERLER/long-slug-123456'], 'https://ticaret.gov.ct.tr/HABERLER'), [])
  t('EasyDNN: suffix look-alike notgov.ct.tr fails', dnnKept(['https://ticaret.notgov.ct.tr/HABERLER/long-slug-123456'], 'https://ticaret.gov.ct.tr/HABERLER'), [])
  t('EasyDNN: mixed list keeps only the real one', dnnKept([GENCLIK, 'http://evil.example/genclik.gov.ct.tr/HABERLER/long-slug-123456'], 'http://genclik.gov.ct.tr/HABERLER'), [GENCLIK])
  t('host rule: gov.ct.tr itself and subdomains', ['gov.ct.tr', 'genclik.gov.ct.tr', 'a.b.gov.ct.tr'].every(h => GOV_CT_TR_HOST.test(h)), true)
  t('host rule: lookalikes', ['gov.ct.tr.evil.example', 'evilgov.ct.tr', 'gov.ct.tr.', 'ct.tr'].some(h => GOV_CT_TR_HOST.test(h)), false)
  let threw = false; try { PARSERS.ssd(res('<html>redesigned</html>', 'https://ssd.gov.ct.tr/')) } catch { threw = true }
  t('a redesigned page throws (failing source), not []', threw, true)

  console.log('Registry')
  const keys = SOURCES.map(s => s.key)
  t('keys unique', new Set(keys).size, keys.length)
  t('every key matches the DB CHECK', keys.filter(k => !/^[a-z0-9][a-z0-9-]{1,59}$/.test(k)), [])
  t('every html/json/ted source has a parser', SOURCES.filter(s => s.type !== 'rss' && !PARSERS[s.parser]).map(s => s.key), [])
  t('no dropped source came back', keys.filter(k => /eul|arucad|basbakanlik|tatlisu|kttb|ktmmob|meteor|gazimagusa-haberler/.test(k)), [])
  t('no kibrisduyuru anywhere', SOURCES.filter(s => /kibrisduyuru/i.test(s.url)).length, 0)
  const CATS = ['kamu', 'egitim', 'kesinti', 'ihale', 'belediye', 'destek', 'ulasim'], REGS = ['all', 'lefkosa', 'girne', 'gazimagusa', 'guzelyurt', 'iskele', 'lefke']
  // The config upsert sends one batch; PostgREST rejects it unless every row has the same keys.
  const COLS = ['key', 'name', 'institution', 'url', 'type', 'parser', 'category', 'region', 'filter_mode', 'fetch_interval_min', 'crawl_delay_s']
  t('every source defines every config column', SOURCES.filter(s => COLS.some(c => s[c] === undefined || s[c] === null)).map(s => s.key), [])
  t('intervals are 30 min (yearly calendar: daily) and within the DB CHECK', [...new Set(SOURCES.map(s => s.fetch_interval_min))].sort((a, b) => a - b), [30, 1440])
  t('categories/regions inside the CHECKs', SOURCES.filter(s => !CATS.includes(s.category) || !REGS.includes(s.region)).map(s => s.key), [])

  console.log('Run health (2026-10-17: 13 long-dead sources + 5 one-off failures turned a run red)')
  const fetchFailed = code => Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error('x'), { code }) })
  t('fetch failed + ECONNRESET → ECONNRESET', errorClass(fetchFailed('ECONNRESET')), 'ECONNRESET')
  t('fetch failed + cert code → the code', errorClass(fetchFailed('UNABLE_TO_VERIFY_LEAF_SIGNATURE')), 'UNABLE_TO_VERIFY_LEAF_SIGNATURE')
  t('abort → timeout', errorClass(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })), 'timeout')
  t('HTTP 503 → HTTP 503', errorClass(new Error('HTTP 503')), 'HTTP 503')
  t('a message with a URL is never echoed', errorClass(new Error('page https://x.gov.ct.tr/a: boom')), 'other')
  const run = (dead, flaky, healthy) => [
    ...Array.from({ length: dead }, (_, i) => ({ key: `d${i}`, status: 'failed' })),
    ...Array.from({ length: flaky }, (_, i) => ({ key: `f${i}`, status: 'failed' })),
    ...Array.from({ length: healthy }, (_, i) => ({ key: `h${i}`, status: 'ok' }))]
  const prev = k => (k.startsWith('d') ? 186 : 0)
  t('run 39004347106: 13 dead + 5 flaky of 61 → ok', systemicFailure(run(13, 5, 43), prev, 6).red, false)
  t('the old rule called that red (18 > 15.25)', 18 > Math.max(3, 61 * 0.25), true)
  t('13 dead + 13 newly failing of 61 → red', systemicFailure(run(13, 13, 35), prev, 6).red, true)
  t('3 newly failing of 61 → ok', systemicFailure(run(0, 3, 58), prev, 6).red, false)
  t('every source dead for hours → red (nothing answered)', systemicFailure(run(61, 0, 0), prev, 6).red, true)
  t('everything not_due → ok', systemicFailure([{ key: 'h0', status: 'not_due' }], prev, 6).red, false)

  console.log('Timeout retry (2026-10-19: 27 sources timed out in one 85 s blip)')
  const fail = cls => ({ status: 'failed', error_class: cls, kept: 0 })
  const retryRun = async (...outcomes) => {
    let calls = 0, pauses = 0
    const r = await withTimeoutRetry(async () => ({ ...outcomes[Math.min(calls++, outcomes.length - 1)] }), async () => { pauses++ })
    return { status: r.status, retried: !!r.retried, calls, pauses }
  }
  t('timeout, then ok → recovered after one pause', await retryRun(fail('timeout'), { status: 'ok', kept: 3 }), { status: 'ok', retried: true, calls: 2, pauses: 1 })
  t('timeout twice → failed, exactly one retry', await retryRun(fail('timeout'), fail('timeout'), { status: 'ok' }), { status: 'failed', retried: true, calls: 2, pauses: 1 })
  t('certificate error → no retry', await retryRun(fail('UNABLE_TO_VERIFY_LEAF_SIGNATURE'), { status: 'ok' }), { status: 'failed', retried: false, calls: 1, pauses: 0 })
  t('HTTP 503 → no retry', await retryRun(fail('HTTP 503'), { status: 'ok' }), { status: 'failed', retried: false, calls: 1, pauses: 0 })
  t('timeout after items were claimed → no retry', await retryRun({ ...fail('timeout'), kept: 4 }, { status: 'ok' }), { status: 'failed', retried: false, calls: 1, pauses: 0 })
  t('ok → one call', await retryRun({ status: 'ok' }), { status: 'ok', retried: false, calls: 1, pauses: 0 })
  t('request retry skips a cert error', isCertError(fetchFailed('UNABLE_TO_VERIFY_LEAF_SIGNATURE')), true)
  t('…but not a reset', isCertError(fetchFailed('ECONNRESET')), false)

  console.log('AIA chain completion (2026-10-13: gov.ct.tr served a YR1 leaf without its chain)')
  const X = p => new X509Certificate(p)
  const leaf = X(GOV_CT_TR_LEAF), gyr1 = X(LE_YR1_PEM), gyrX1 = X(ISRG_ROOT_YR_BY_X1_PEM), rapid = X(RAPIDSSL_G1_PEM), yrSelf = X(ISRG_ROOT_YR_SELF)
  // Root YR is taken out explicitly: the day a Node release ships it, these cases must still
  // assert "a root that is NOT an anchor is refused", not go red and stop every fetch run.
  const anchors = tls.getCACertificates('bundled').map(X).filter(a => a.fingerprint256 !== yrSelf.fingerprint256)
  const at = new Date('2026-10-19T12:00:00Z')
  const served = map => { const got = []; return { got, download: async url => { got.push(url); if (!map[url]) throw new Error('AIA HTTP 404'); return map[url] } } }
  const chainOf = async (map, opts = {}) => {
    const s = served(map)
    try { const r = await buildChain(leaf, { anchors, download: s.download, now: at, ...opts }); return { cns: r.chain.map(c => c.subject.split('\n').pop()), issuer: r.issuer, downloads: s.got.length } }
    catch (e) { return { error: e.message, downloads: s.got.length } }
  }
  const LE = { 'http://yr1.i.lencr.org/': gyr1, 'http://yr.i.lencr.org/': gyrX1 }
  t('the leaf names its issuer', caIssuerUrls(leaf), ['http://yr1.i.lencr.org/'])
  t('missing intermediates → completed by download, ends at ISRG X1', await chainOf(LE), { cns: ['CN=YR1', 'CN=Root YR'], issuer: 'YR1', downloads: 2 })
  t('embedded certs are candidates → no download', await chainOf({}, { extras: [gyr1, gyrX1] }), { cns: ['CN=YR1', 'CN=Root YR'], issuer: 'YR1', downloads: 0 })
  t('downloaded chain ends at a root Node does not ship → rejected', await chainOf({ ...LE, 'http://yr.i.lencr.org/': yrSelf }), { error: 'AIA untrusted root', downloads: 2 })
  t('downloaded cert is not the issuer → rejected', await chainOf({ 'http://yr1.i.lencr.org/': rapid }), { error: 'AIA not the issuer', downloads: 1 })
  t('forged YR1 (right name and key id, wrong key) → rejected', await chainOf({ 'http://yr1.i.lencr.org/': X(FORGED_YR1) }), { error: 'AIA not the issuer', downloads: 1 })
  const nonCa = async () => { try { await buildChain(X(TEST_LEAF), { anchors: [X(TEST_ROOT)], download: async () => X(TEST_NONCA_INTER), now: at }); return 'accepted' } catch (e) { return e.message } }
  t('a valid signer that is not a CA → rejected', await nonCa(), 'AIA not the issuer')
  t('downloaded issuer expired → rejected', await chainOf(LE, { now: new Date('2029-01-01T00:00:00Z') }), { error: 'AIA issuer expired', downloads: 1 })
  t('a failing AIA URL → clean error', await chainOf({}), { error: 'AIA HTTP 404', downloads: 1 })
  t('depth is capped', await chainOf(LE, { maxDepth: 1 }), { error: 'AIA chain too long', downloads: 1 })
  let calls = 0
  const fake = make => async (url, { signal }) => { calls++; return make(signal) }
  const body = (bytes, status = 200) => ({ ok: status === 200, status, headers: new Map(), arrayBuffer: async () => bytes })
  const issuerErr = async (url, make, o = {}) => { calls = 0; try { await fetchIssuer(url, { fetchImpl: fake(make), ...o }); return 'accepted' } catch (e) { return `${e.message} (calls ${calls})` } }
  t('ldap:// is never requested', await issuerErr('ldap://ldap.example/cn=ca', () => body(gyr1.raw)), 'AIA scheme ldap (calls 0)')
  t('file:// is never requested', await issuerErr('file:///etc/passwd', () => body(gyr1.raw)), 'AIA scheme file (calls 0)')
  t('not a URL', await issuerErr('yr1.i.lencr.org', () => body(gyr1.raw)), 'AIA bad url (calls 0)')
  t('a hanging server times out', await issuerErr('http://slow.example/', s => new Promise((_, rej) => s.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))), { timeoutMs: 50 }), 'AIA timeout (calls 1)')
  t('a 200 KB body is refused', await issuerErr('http://big.example/', () => body(new Uint8Array(200 * 1024))), 'AIA too large (calls 1)')
  t('garbage is not a certificate', await issuerErr('http://junk.example/', () => body(Buffer.from('<html>hello</html>'))), 'AIA not a certificate (calls 1)')
  t('HTTP 404 → clean error', await issuerErr('http://gone.example/', () => body(Buffer.alloc(0), 404)), 'AIA HTTP 404 (calls 1)')
  t('DER from a real AIA URL parses', await issuerErr('http://yr1.i.lencr.org/', () => body(gyr1.raw)), 'accepted')
  t('AIA runs for a missing issuer', isMissingIssuer(fetchFailed('UNABLE_TO_VERIFY_LEAF_SIGNATURE')), true)
  t('…not for an expired certificate', isMissingIssuer(fetchFailed('CERT_HAS_EXPIRED')), false)

  console.log(bad ? `\n✗ ${bad} self-test failure(s).` : '\n✓ self-test clean.')
  return bad ? 1 : 0
}
