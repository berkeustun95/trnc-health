#!/usr/bin/env node
// ─── Gişe Kıbrıs feed → clean seed ───────────────────────────────────────────
//
// Transforms the partner's raw export into supabase/seed/gisekibris-events-clean.json.
// Reads a file, writes a file, touches no database. The network is used for ONE thing
// only: a row whose url lacks the partner's id gets its event page fetched to read the
// id from there (see fetchPageId). GK_PREPARE_OFFLINE=1 turns that off.
//
//   node scripts/prepare-gisekibris-feed.mjs ~/Downloads/upcoming-events.json
//   node scripts/prepare-gisekibris-feed.mjs <raw.json> --out <path>
//
// Then: node scripts/check-gisekibris-urls.mjs --apply   (probes ticket_url)
// Then: node scripts/import-gisekibris-events.mjs --dry
//
// WHY THIS EXISTS: the first clean seed was produced ad-hoc, so the transform was
// unreproducible — the whitespace rule below in particular existed nowhere but in
// the output. A weekly drop needs the transform in the repo, not in someone's memory.
//
// IDENTITY — external_id = 'gk-' + the partner's own event ID.
// Their ID appears in two independent places and both are cross-checked here:
//   url    .../etkinlikler/merchandise-…-cage-club--uHqm0skWkAIxoFk91MpC
//   image  .../o/events-v2%2FuHqm0skWkAIxoFk91MpC%2Fbanner.png
// The ID is NOT fixed-width — 71 of 72 are 20-char Firestore ids, one is a 25-char
// cuid — so extraction splits on the LAST '--' and never assumes a length. Order:
// url; for a slug-only url, the event's own page (the image id is only cross-checked:
// repeat sessions borrow the first session's banner); image path only for a row with
// no url. If none yields an id, or url and image disagree, THAT ROW IS SKIPPED and reported — never given a synthetic key (that
// would reintroduce the content-hash identity this whole change exists to remove).
//
// ONE BAD ROW SKIPS ONE ROW (Berke, 2026-11-14). Every per-row problem below (no id,
// id disagreement, duplicate, empty title, no start date, unknown city, oversized
// text) drops that row into meta.skipped with a ::warning:: and the rest is written.
// Only a feed with ZERO usable rows exits non-zero. Before this, 8 rows whose images
// moved to event_images/banner-<ts>-<hash>.jpg (no id in the path) stopped the whole
// sync for a week (2026-11-08 → 11-14). A partial seed is safe downstream: the import
// never deletes, and the sweep never cancels a row prepare skipped (meta.skipped).
//
// (Superseded synthetic key, for reading old migrations: gk- + sha1(title|start)[:12].
// It rehashed whenever the partner fixed a typo, silently orphaning the row.)
//
// TITLE WHITESPACE IS LOAD-BEARING. 20 of 72 raw names carry doubled or trailing
// spaces ("RUSS MILLIONS  X CHAMADA CLUB"). Titles are NFC-normalised and their
// internal runs collapsed to single spaces. This is cosmetic for display but was
// structural for the old key, and it is still how a human reconciles a row against
// the feed — so it stays, and it stays documented.
//
// TOKENS ARE STRIPPED. source_image_url keeps only the path; the '?alt=media&token='
// query carries the partner's Firebase access token and this repo is public. The
// import writes the full tokenised URL to the database, and its sameValue() guard
// treats a stored URL that merely extends the stripped one as equal, so re-running
// never downgrades a fetchable URL to a bare path.

import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_OUT = resolve(ROOT, 'supabase/seed/gisekibris-events-clean.json')
const SOURCE = 'gisekibris'

// Their vocabulary → ours (events_category_check: music, nightlife, sports, arts,
// family, other). An unmapped value imports as 'other' and is REPORTED, not refused:
// a hard error here halted the whole sync for two days over one new label ("Spor",
// 2026-09-30) while every other event went stale. The burying risk is answered by
// noise instead — a ::warning:: per value here, and the workflow opens (or comments
// on) a GitHub issue per value from meta.unmapped_categories. Map it and the next
// run moves those rows out of 'other' (category is MUTABLE in the importer).
const CATEGORY = {
  'Club & Lounge & Bar': 'nightlife',
  'Elektronik Müzik':    'nightlife',
  'Plaj Partisi':        'nightlife',
  'Konser':              'music',
  'Hotel Konseri':       'music',
  'Canlı Müzik':         'music',      // Berke 2026-12-13 (#419; also covers #2 'CANLI MÜZİK')
  'Sahne':               'arts',
  'Eğitim':              'arts',       // Berke 2026-12-13 (#661): hands-on workshops so far; flag a real course/seminar to Berke
  'Spor':                'sports',
}

// The partner's city strings → the district names the rest of the app uses
// (constants/regions.js REGION_TO_DUTY, and scripts/gisekibris-venues.json).
// They send the colloquial short form "Mağusa"; everything we render says
// "Gazimağusa". `events` has no city column — the city is folded into the location
// text — so this is display-only, but a card reading "…, Mağusa" next to a UI that
// says "Gazimağusa" everywhere else is exactly the kind of drift that erodes trust
// in the data.
//
// Unmapped is a HARD ERROR, same as category. The first version of this pipeline
// applied this normalisation by hand and never wrote it down, so regenerating the
// seed silently reverted one row to "Mağusa" — caught only because it showed up as
// an unexplained `location` diff in a dry run. A one-line map entry is the whole fix.
const CITY = {
  'Girne':      'Girne',
  'Lefkoşa':    'Lefkoşa',
  'İskele':     'İskele',
  'Mağusa':     'Gazimağusa',
  'Gazimağusa': 'Gazimağusa',
  'Güzelyurt':  'Güzelyurt',
  'Lefke':      'Lefke',
}

// Mirrors events_description_check / events_description_i18n_check exactly. Checked
// here so a violation is a readable error on a local file rather than a CHECK
// failure partway through a live import.
const MAX_DESC = 3000
const MAX_I18N_JSON = 6000

const args = process.argv.slice(2)
const selftest = args.includes('--selftest')
const rawPath = args.find(a => !a.startsWith('--'))
const outIdx = args.indexOf('--out')
const outPath = outIdx !== -1 ? resolve(args[outIdx + 1]) : DEFAULT_OUT

function fail(...lines) {
  for (const l of lines) console.error(l)
  process.exit(1)
}

if (!rawPath && !selftest) fail('Usage: node scripts/prepare-gisekibris-feed.mjs <raw-feed.json> [--out <path>]')
if (rawPath && !existsSync(rawPath)) fail(`Raw feed not found: ${rawPath}`)

// ─── Field transforms ────────────────────────────────────────────────────────

const nfc = s => (s ?? '').normalize('NFC')

// Collapses every internal whitespace run, including newlines and tabs.
const cleanTitle = s => nfc(s).replace(/\s+/g, ' ').trim()

// Their descriptions are HTML fragments (<p>, <br>, entities). Paragraph structure
// is preserved as blank lines because the app renders it as plain <Text>.
function stripHtml(html) {
  return nfc(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;|&rsquo;/g, '’')
    .replace(/&quot;/g, '”')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .normalize('NFC')
    .trim()
}

// Everything after the LAST '--' in the final path segment. No URL in the feed has
// carried more than one '--', but splitting on the last occurrence costs nothing and
// survives a title that one day contains a double hyphen.
function idFromUrl(url) {
  if (typeof url !== 'string' || !url) return null
  const slug = url.split('?')[0].split('#')[0].replace(/\/+$/, '').split('/').pop()
  const i = slug.lastIndexOf('--')
  if (i === -1) return null
  return slug.slice(i + 2) || null
}

// The same ID from the other direction, from EITHER image host.
//
// ⚠ THE HOST DID NOT MOVE, IT SPLIT — both shapes are live in one response.
//   Measured on the 2026-09-24 live feed, 36 rows:
//     32  img-cdn.gisekibris.com/event/<ID>/banner.jpg          (the new CDN)
//      4  firebasestorage.../o/events-v2%2F<ID>%2Fbanner.png    (the original)
//   A regex matching only the new shape loses the cross-check on those 4; only the
//   old one loses it on 32. Accept both, and keep decodeURIComponent for the
//   Firebase form, whose separators are percent-encoded.
function idFromImage(url) {
  if (typeof url !== 'string' || !url) return null
  let pathname
  try { pathname = decodeURIComponent(new URL(url).pathname) } catch { return null }
  const m = pathname.match(/\/(?:event|events-v2)\/([^/]+)\//)
  return m ? m[1] : null
}

// THIRD SOURCE: the event's own page (2026-11-14). Their site moved to slug-only
// links (/etkinlikler/born-to-be-wild) and new images to event_images/banner-<ts>-<hash>.jpg,
// so a new row can carry its id in neither. The page embeds it as "id":"<id>", and that
// id is the SAME one the old /event/<id>/ image path carried (measured on
// metin-aslan-x-zagato-palazzo and luca-x-shamrock-live). Exactly one distinct id on the
// page is required; zero or several means "not found", and the row is skipped.
function idFromPage(html) {
  if (typeof html !== 'string') return null
  const ids = new Set([...html.replace(/\\"/g, '"').matchAll(/"(?:id|eventId)":"([A-Za-z0-9]{15,30})"/g)].map(m => m[1]))
  return ids.size === 1 ? [...ids][0] : null
}

const PAGE_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
                '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
// Only the partner's own event pages are ever fetched (the url is feed-supplied text, and
// this job holds the service key): https, gisekibris.com, /etkinlikler/<slug>. Redirects are
// followed by hand and only to the SAME event path on the same site (gisekibris.com → www,
// slug--id → slug), so a removed slug that redirects to some other event cannot lend that
// event's id to this row. Body capped at 3 MB (pages measure ~150–400 KB).
const PAGE_HOSTS = new Set(['www.gisekibris.com', 'gisekibris.com'])
const PAGE_MAX_BYTES = 3 * 1024 * 1024
const eventSlug = u => {
  let x
  try { x = new URL(u) } catch { return null }
  if (x.protocol !== 'https:' || !PAGE_HOSTS.has(x.hostname)) return null
  const m = x.pathname.replace(/\/+$/, '').match(/^\/etkinlikler\/([^/]+)$/)
  return m ? m[1].split('--')[0].toLowerCase() : null
}
async function fetchPageId(url) {
  // --selftest only: a JSON map of url → page html (null = 404), so the identity rules run
  // against fixed pages with no network.
  if (process.env.GK_PREPARE_SELFTEST_PAGES) {
    const html = JSON.parse(readFileSync(process.env.GK_PREPARE_SELFTEST_PAGES, 'utf8'))[url]
    if (html == null) return { id: null, why: 'page HTTP 404' }
    const id = idFromPage(html)
    return { id, why: id ? null : 'page carries no single id' }
  }
  if (process.env.GK_PREPARE_OFFLINE === '1') return { id: null, why: 'offline' }
  const slug = eventSlug(url)
  if (!slug) return { id: null, why: 'url is not a gisekibris.com event page' }
  try {
    let at = url, res
    for (let hop = 0; ; hop++) {
      res = await fetch(at, { headers: { 'user-agent': PAGE_UA }, redirect: 'manual', signal: AbortSignal.timeout(20000) })
      if (res.status < 300 || res.status >= 400) break
      const next = new URL(res.headers.get('location') ?? '', at).toString()
      if (hop >= 3 || eventSlug(next) !== slug) return { id: null, why: `page redirects away from this event (${res.status})` }
      at = next
    }
    if (!res.ok) return { id: null, why: `page HTTP ${res.status}` }
    if (Number(res.headers.get('content-length') ?? 0) > PAGE_MAX_BYTES) return { id: null, why: 'page too large' }
    const body = await res.text()
    if (body.length > PAGE_MAX_BYTES) return { id: null, why: 'page too large' }
    const id = idFromPage(body)
    return { id, why: id ? null : 'page carries no single id' }
  } catch (e) {
    return { id: null, why: `page fetch failed: ${e.name === 'TimeoutError' ? 'timeout' : e.message}` }
  }
}

const stripToken = url => (typeof url === 'string' ? url.split('?')[0] : null)

// ─── ticket_url is stored AS SENT (2026-11-25) ──────────────────────────────
//
// This used to append '--<id>' to a slug-only url (ŞENER ŞEN, 2026-09-24, whose slug-only
// url 404'd then). That id came from the image path, and repeat sessions reuse the first
// session's banner, so the link it built opened the OLDER session. Slug-only urls now
// resolve 200 on their site and are kept exactly as sent, ?code= affiliate param included.
// A slug-only url that 404s is nulled by check-gisekibris-urls.mjs (no Buy Ticket button),
// never repaired with a guessed id.

// ─── Turkish-aware case fold, for the CATEGORY lookup only ──────────────────
//
// The live feed sends 'ELEKTRONİK MÜZİK' where the file drops sent 'Elektronik
// Müzik', so the map had to stop being case-sensitive. It cannot become a naive
// toLowerCase(): Turkish dotted capital İ (U+0130) lowercases to 'i' + U+0307
// COMBINING DOT ABOVE, so 'ELEKTRONİK MÜZİK'.toLowerCase() is 'elektroni̇k müzi̇k'
// — a different string from 'elektronik müzik', and it would still miss. Measured,
// not assumed: see `--selftest`, which folds the literal string from the feed.
//
// Scope is deliberately narrow. This maps İ→i and I→ı (Turkish's two i's are
// different letters, not a case pair) and does NOT fold accents — the same line
// utils/moderationNormalize.js holds, and for the same reason: folding ö→o makes
// unrelated words collide. It is applied ONLY to category keys, never to titles,
// descriptions or venue names, which are stored as the partner sends them.
const trFold = s => String(s ?? '').replace(/İ/g, 'i').replace(/I/g, 'ı').toLowerCase().trim()

// Built from CATEGORY so the two can never drift; a collision would silently merge
// two of their categories into one of ours, so it is an error, not a warning.
const CATEGORY_FOLDED = (() => {
  const m = new Map()
  for (const [k, v] of Object.entries(CATEGORY)) {
    const f = trFold(k)
    if (m.has(f)) fail(`CATEGORY has two keys that fold to ${JSON.stringify(f)} — they would merge silently.`)
    m.set(f, v)
  }
  return m
})()

// ─── Self-test ───────────────────────────────────────────────────────────────
//
// Both halves have been WATCHED RED (break the fold, break the regex) — a check
// nobody has seen fail is a decoration. The category cases use the LITERAL strings
// from the live feed and the file drops, not paraphrases of them.
if (selftest) {
  let bad = 0
  const t = (label, got, want) => {
    const ok = got === want
    if (!ok) bad++
    console.log(`    ${ok ? '✓' : '✗'} ${label.padEnd(46)} ${JSON.stringify(got)}${ok ? '' : `  wanted ${JSON.stringify(want)}`}`)
  }
  console.log('\n  Turkish category fold')
  t("'ELEKTRONİK MÜZİK' (live feed)", CATEGORY_FOLDED.get(trFold('ELEKTRONİK MÜZİK')), 'nightlife')
  t("'Elektronik Müzik' (file drops)", CATEGORY_FOLDED.get(trFold('Elektronik Müzik')), 'nightlife')
  t("'Club & Lounge & Bar'",          CATEGORY_FOLDED.get(trFold('Club & Lounge & Bar')), 'nightlife')
  t("'KONSER' upper",                 CATEGORY_FOLDED.get(trFold('KONSER')), 'music')
  t("'Hotel Konseri'",                CATEGORY_FOLDED.get(trFold('Hotel Konseri')), 'music')
  t("'Spor' (live feed, 2026-09-30)", CATEGORY_FOLDED.get(trFold('Spor')), 'sports')
  t("'SPOR' upper",                  CATEGORY_FOLDED.get(trFold('SPOR')), 'sports')
  t("'Canlı Müzik' (live feed, #419)", CATEGORY_FOLDED.get(trFold('Canlı Müzik')), 'music')
  t("'CANLI MÜZİK' upper (#2)",       CATEGORY_FOLDED.get(trFold('CANLI MÜZİK')), 'music')
  t("'Eğitim' (live feed, #661)",     CATEGORY_FOLDED.get(trFold('Eğitim')), 'arts')
  t("'EĞİTİM' upper",                 CATEGORY_FOLDED.get(trFold('EĞİTİM')), 'arts')
  t('unknown stays unmapped',         CATEGORY_FOLDED.get(trFold('Tiyatro Gecesi')), undefined)

  // The trap itself: a naive lowercase leaves a combining dot and must NOT match.
  t('naive toLowerCase would MISS',   'ELEKTRONİK MÜZİK'.toLowerCase() === 'elektronik müzik', false)

  // The transform is top-level code, so it is tested by RUNNING it on a one-row feed.
  console.log('\n  unknown category → other, and the run does not refuse')
  {
    const dir = mkdtempSync(join(tmpdir(), 'gk-prepare-'))
    const rawFile = join(dir, 'raw.json'), outFile = join(dir, 'clean.json')
    writeFileSync(rawFile, JSON.stringify([{
      name: 'SELFTEST EVENT', venue: 'Cage Club', city: 'Girne', category: 'Tiyatro Gecesi',
      startdate: '2026-12-01T18:00:00.000Z', enddate: null,
      image: 'https://img-cdn.gisekibris.com/event/SelfTest123/banner.jpg',
      url: 'https://www.gisekibris.com/etkinlikler/selftest--SelfTest123?code=AF1',
      description: { tr: 'x', en: 'x' },
    }]))
    const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), rawFile, '--out', outFile], { encoding: 'utf8' })
    const out = run.status === 0 && existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : null
    t('exit code',                      run.status, 0)
    t('row category',                   out?.events?.[0]?.category, 'other')
    t('meta.unmapped_categories',       JSON.stringify(out?.meta?.unmapped_categories),
      JSON.stringify([{ raw: 'Tiyatro Gecesi', folded: 'tiyatro gecesi', count: 1 }]))
    t('emits a ::warning:: naming it',  /::warning [^\n]*::.*"Tiyatro Gecesi".*1 event/.test(run.stdout), true)
    if (run.status !== 0) console.log(run.stderr)
    rmSync(dir, { recursive: true, force: true })
  }

  console.log('\n  id extraction — both image hosts, and the url fallback')
  t('CDN  /event/<id>/',      idFromImage('https://img-cdn.gisekibris.com/event/uewOPw8E9YKvoDpt793t/banner.jpg'), 'uewOPw8E9YKvoDpt793t')
  t('Firebase events-v2%2F',  idFromImage('https://firebasestorage.googleapis.com/v0/b/x/o/events-v2%2FKuUoVfqsF3pXjQNzYszB%2Fbanner.png?alt=media'), 'KuUoVfqsF3pXjQNzYszB')
  t('url with --ID and ?code', idFromUrl('https://www.gisekibris.com/etkinlikler/x--AbC123?code=AF1'), 'AbC123')
  t('url WITHOUT an id (ŞENER ŞEN)', idFromUrl('https://www.gisekibris.com/etkinlikler/sener-sen-zengin-mutfagi?code=AF1727004770915'), null)
  // Image ids are still extracted (cross-check, and the hold on a skipped row), but a
  // slug-only url is identified by its page: see the borrowed-banner cases below.
  t('image id extracted (cuid form)',
    'gk-' + idFromImage('https://img-cdn.gisekibris.com/event/cmrxgkhys00006dpe19d8kiuh/banner.jpg'),
    'gk-cmrxgkhys00006dpe19d8kiuh')

  t('new image shape carries no id', idFromImage('https://img-cdn.gisekibris.com/event_images/banner-1794141306606-50fc3661a49b2282.jpg'), null)
  t('page: one embedded id',   idFromPage('{"slug":"born-to-be-wild","id":"cmwarum9l0036cxud6c7ej42i"}'), 'cmwarum9l0036cxud6c7ej42i')
  t('page: escaped JSON',      idFromPage('{\\"id\\":\\"cmwarum9l0036cxud6c7ej42i\\"}'), 'cmwarum9l0036cxud6c7ej42i')
  t('page: two ids → none',    idFromPage('"id":"aaaaaaaaaaaaaaaaaaaa" "id":"bbbbbbbbbbbbbbbbbbbb"'), null)
  t('page: no id → none',      idFromPage('<html>404</html>'), null)
  t('page host: www event page',  eventSlug('https://www.gisekibris.com/etkinlikler/born-to-be-wild?code=AF1'), 'born-to-be-wild')
  t('page host: slug--id = same slug', eventSlug('https://gisekibris.com/etkinlikler/born-to-be-wild--cmw1/'), 'born-to-be-wild')
  t('page host: http refused',    eventSlug('http://www.gisekibris.com/etkinlikler/x'), null)
  t('page host: other host refused', eventSlug('https://169.254.169.254/etkinlikler/x'), null)
  t('page host: look-alike refused', eventSlug('https://gisekibris.com.evil.example/etkinlikler/x'), null)
  t('page host: non-event path refused', eventSlug('https://www.gisekibris.com/admin/x'), null)

  console.log('\n  one bad row skips ONE row; zero usable rows refuses')
  {
    const dir = mkdtempSync(join(tmpdir(), 'gk-prepare-'))
    const rawFile = join(dir, 'raw.json'), outFile = join(dir, 'clean.json')
    const row = (o) => ({ name: 'OK', venue: 'Cage Club', city: 'Girne', category: 'Konser',
      startdate: '2026-12-01T18:00:00.000Z', enddate: null, description: { tr: 'x' }, ...o })
    const run = feed => {
      writeFileSync(rawFile, JSON.stringify(feed)); rmSync(outFile, { force: true })
      const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), rawFile, '--out', outFile],
        { encoding: 'utf8', env: { ...process.env, GK_PREPARE_OFFLINE: '1' } })
      return { ...r, out: existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : null }
    }
    const NEWIMG = 'https://img-cdn.gisekibris.com/event_images/banner-1794141306606-50fc3661a49b2282.jpg'
    const r1 = run([
      row({ name: 'URL ID, NEW IMAGE', image: NEWIMG, url: 'https://www.gisekibris.com/etkinlikler/a--UrlOnly1234567890' }),
      row({ name: 'NO ID ANYWHERE', image: NEWIMG, url: 'https://www.gisekibris.com/etkinlikler/no-id' }),
      row({ name: 'BAD CITY', image: 'https://img-cdn.gisekibris.com/event/CityBad1234567890ab/banner.jpg', city: 'Atlantis' }),
      row({ name: 'NO DATE', image: 'https://img-cdn.gisekibris.com/event/NoDate1234567890abc/banner.jpg', startdate: null }),
      row({ name: 'DISAGREE', image: 'https://img-cdn.gisekibris.com/event/Img11111111111111111/banner.jpg', url: 'https://x/etkinlikler/d--Url22222222222222222' }),
      null,
    ])
    t('exit 0 with good + bad rows',        r1.status, 0)
    t('disagreement keeps both ids',        [r1.out?.meta?.skipped?.find(x => x.title === 'DISAGREE')].map(x => `${x?.external_id}|${x?.also_external_id}`)[0], 'gk-Url22222222222222222|gk-Img11111111111111111')
    t('a null row is skipped, not a crash', r1.out?.meta?.skipped?.some(x => x.title === '(not an event object)'), true)
    t('url-only row kept, id from url',     r1.out?.events?.map(e => e.external_id).join(','), 'gk-UrlOnly1234567890')
    t('5 rows skipped',                     r1.out?.meta?.skipped?.length, 5)
    t('skipped keeps the id when known',    r1.out?.meta?.skipped?.find(x => x.title === 'BAD CITY')?.external_id, 'gk-CityBad1234567890ab')
    t('no-id row skipped with null id',     r1.out?.meta?.skipped?.find(x => x.title === 'NO ID ANYWHERE')?.external_id, null)
    t('a ::warning:: per skipped row',      (r1.stdout.match(/::warning title=Gise Kibris skipped row::/g) || []).length, 5)
    const r2 = run([row({ name: 'ONLY BAD', image: NEWIMG, url: 'https://www.gisekibris.com/etkinlikler/no-id' })])
    t('zero usable rows → exit 1',          r2.status, 1)
    t('…and nothing written',               r2.out, null)
    rmSync(dir, { recursive: true, force: true })
  }

  // 2026-11-25: repeat sessions reuse the FIRST session's banner, so /event/<id>/ in the
  // image names another session. Live: bir-ihtimal-kabare-7aralik (page id cmwncx16f…)
  // carried bir-ihtimal-kabare-3's banner (pTvx…), took over that row and linked to it.
  console.log('\n  repeat sessions with a borrowed banner (page id wins, link as sent)')
  {
    const dir = mkdtempSync(join(tmpdir(), 'gk-prepare-'))
    const rawFile = join(dir, 'raw.json'), outFile = join(dir, 'clean.json'), pagesFile = join(dir, 'pages.json')
    const P = 'https://www.gisekibris.com/etkinlikler/'
    const BANNER = 'https://img-cdn.gisekibris.com/event/pTvxB7NxtGCRMjLNyMc9/banner-1.jpg'
    const row = (o) => ({ venue: 'Cage Club', city: 'Girne', category: 'Sahne',
      startdate: '2026-12-07T18:00:00.000Z', enddate: null, description: { tr: 'x' }, ...o })
    writeFileSync(pagesFile, JSON.stringify({
      [`${P}bir-ihtimal-kabare-3?code=AF1`]:       '{"slug":"bir-ihtimal-kabare-3","id":"pTvxB7NxtGCRMjLNyMc9"}',
      [`${P}bir-ihtimal-kabare-7aralik?code=AF1`]: '{"slug":"bir-ihtimal-kabare-7aralik","id":"cmwncx16f009ecxtvh9z9n1mm"}',
      [`${P}i-m-not-okay-2-aralik?code=AF1`]:      '{"slug":"i-m-not-okay-2-aralik","id":"cmwt52g9b026ecxhtlg66sd1l"}',
      [`${P}page-down?code=AF1`]:                  null,
    }))
    writeFileSync(rawFile, JSON.stringify([
      row({ name: 'KABARE 3',   image: BANNER, url: `${P}bir-ihtimal-kabare-3?code=AF1`, startdate: '2026-11-23T18:00:00.000Z' }),
      row({ name: 'KABARE 7',   image: BANNER, url: `${P}bir-ihtimal-kabare-7aralik?code=AF1` }),
      // Lone borrowed banner: the session that owns it has already left the feed.
      row({ name: 'NOT OKAY 2', image: 'https://img-cdn.gisekibris.com/event/cmwkl4z0d013qecqb8aweqe2y/banner-2.jpg', url: `${P}i-m-not-okay-2-aralik?code=AF1` }),
      row({ name: 'PAGE DOWN',  image: 'https://img-cdn.gisekibris.com/event/Lone2222222222222222/banner-3.jpg', url: `${P}page-down?code=AF1` }),
    ]))
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), rawFile, '--out', outFile],
      { encoding: 'utf8', env: { ...process.env, GK_PREPARE_OFFLINE: '1', GK_PREPARE_SELFTEST_PAGES: pagesFile } })
    const out = existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : null
    const ev = name => out?.events?.find(e => e.title === name)
    t('exit 0',                                   r.status, 0)
    t('first session keeps its own id',           ev('KABARE 3')?.external_id, 'gk-pTvxB7NxtGCRMjLNyMc9')
    t('repeat session: page id, not banner id',   ev('KABARE 7')?.external_id, 'gk-cmwncx16f009ecxtvh9z9n1mm')
    t('repeat session is not a "duplicate"',      out?.meta?.skipped?.some(s => s.title === 'KABARE 7'), false)
    t('repeat session link: as sent, no id added', ev('KABARE 7')?.ticket_url, `${P}bir-ihtimal-kabare-7aralik?code=AF1`)
    t('lone borrowed banner: page id wins',       ev('NOT OKAY 2')?.external_id, 'gk-cmwt52g9b026ecxhtlg66sd1l')
    t('lone borrowed banner: link as sent',       ev('NOT OKAY 2')?.ticket_url, `${P}i-m-not-okay-2-aralik?code=AF1`)
    t('no row carries a borrowed id',             out?.events?.some(e => e.external_id === 'gk-cmwkl4z0d013qecqb8aweqe2y'), false)
    const down = out?.meta?.skipped?.find(s => s.title === 'PAGE DOWN')
    t('page lookup fails: row skipped',           !!down && !ev('PAGE DOWN'), true)
    t('…never keyed on the banner id',            down?.external_id ?? null, null)
    t('…banner id kept only as a hold',           down?.also_external_id, 'gk-Lone2222222222222222')
    if (r.status !== 0) console.log(r.stderr)
    rmSync(dir, { recursive: true, force: true })
  }

  console.log('\n  feed id: a cross-check only, never the source (Berke, 2026-12-09)')
  {
    const dir = mkdtempSync(join(tmpdir(), 'gk-prepare-'))
    const rawFile = join(dir, 'raw.json'), outFile = join(dir, 'clean.json'), pagesFile = join(dir, 'pages.json')
    const P = 'https://www.gisekibris.com/etkinlikler/'
    const NEWIMG = 'https://img-cdn.gisekibris.com/event_images/banner-1-abc.jpg'
    const row = (o) => ({ venue: 'Cage Club', city: 'Girne', category: 'Sahne', image: NEWIMG,
      startdate: '2026-12-14T18:00:00.000Z', enddate: null, description: { tr: 'x' }, ...o })
    writeFileSync(pagesFile, JSON.stringify({
      [`${P}kabare-14aralik?code=AF1`]: '{"slug":"kabare-14aralik","id":"cmwndai9k00a6cxtv3ea09hj3"}',
      [`${P}kabare-21aralik?code=AF1`]: '{"slug":"kabare-21aralik","id":"cmwPage2100000000000000a"}',
    }))
    writeFileSync(rawFile, JSON.stringify([
      row({ name: 'AGREE PAGE', url: `${P}kabare-14aralik?code=AF1`, id: 'cmwndai9k00a6cxtv3ea09hj3', eventId: 'cmwndai9k00a6cxtv3ea09hj3' }),
      row({ name: 'DISAGREE PAGE', url: `${P}kabare-21aralik?code=AF1`, id: 'cmwFeed2100000000000000b', eventId: 'cmwFeed2100000000000000b' }),
      row({ name: 'AGREE URL', url: `${P}a--UrlAgree1234567890`, id: 'UrlAgree1234567890' }),
      row({ name: 'DISAGREE URL', url: `${P}b--UrlSays1234567890`, id: 'FeedSays1234567890' }),
      row({ name: 'NO FEED ID', url: `${P}c--NoFeed12345678901` }),
      row({ name: 'ID VS EVENTID', url: `${P}d--Split123456789012`, id: 'Split123456789012', eventId: 'Other123456789012' }),
      row({ name: 'JUNK FEED ID', url: `${P}e--JunkHold123456789`, id: 'not/an id' }),
    ]))
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), rawFile, '--out', outFile],
      { encoding: 'utf8', env: { ...process.env, GK_PREPARE_OFFLINE: '1', GK_PREPARE_SELFTEST_PAGES: pagesFile } })
    const out = existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : null
    const ev = name => out?.events?.find(e => e.title === name)
    const sk = name => out?.meta?.skipped?.find(s => s.title === name)
    t('exit 0',                                     r.status, 0)
    t('page id + agreeing feed id: kept',           ev('AGREE PAGE')?.external_id, 'gk-cmwndai9k00a6cxtv3ea09hj3')
    t('url id + agreeing feed id: kept',            ev('AGREE URL')?.external_id, 'gk-UrlAgree1234567890')
    t('no feed id: kept on the page/url id',        ev('NO FEED ID')?.external_id, 'gk-NoFeed12345678901')
    t('page vs feed disagree: skipped',             !!sk('DISAGREE PAGE') && !ev('DISAGREE PAGE'), true)
    t('…holds both ids, page id as external_id',    `${sk('DISAGREE PAGE')?.external_id}|${sk('DISAGREE PAGE')?.also_external_id}`, 'gk-cmwPage2100000000000000a|gk-cmwFeed2100000000000000b')
    t('url vs feed disagree: skipped, both held',   `${sk('DISAGREE URL')?.external_id}|${sk('DISAGREE URL')?.also_external_id}`, 'gk-UrlSays1234567890|gk-FeedSays1234567890')
    t('no row is keyed on a feed id that disagrees', out?.events?.some(e => ['gk-cmwFeed2100000000000000b', 'gk-FeedSays1234567890'].includes(e.external_id)), false)
    t('id vs eventId disagree: skipped',            !!sk('ID VS EVENTID') && !ev('ID VS EVENTID'), true)
    t('junk feed id: skipped, no hold minted',      `${!!sk('JUNK FEED ID')}|${sk('JUNK FEED ID')?.also_external_id ?? null}`, 'true|null')
    t('a ::warning:: per disagreement',             (r.stdout.match(/::warning title=Gise Kibris skipped row::/g) || []).length, 4)
    t('cross-check counts printed',                 /feed id cross-check: 2 agree, 1 without/.test(r.stdout) ? 'yes' : r.stdout.match(/feed id cross-check:.*/)?.[0], 'yes')
    if (r.status !== 0) console.log(r.stderr)
    rmSync(dir, { recursive: true, force: true })
  }

  console.log('\n  ticket url: as sent')
  {
    const dir = mkdtempSync(join(tmpdir(), 'gk-prepare-'))
    const rawFile = join(dir, 'raw.json'), outFile = join(dir, 'clean.json')
    const U = 'https://www.gisekibris.com/etkinlikler/x--AbC1234567890123456?code=AF1'
    writeFileSync(rawFile, JSON.stringify([{ name: 'AS SENT', venue: 'Cage Club', city: 'Girne', category: 'Konser',
      startdate: '2026-12-01T18:00:00.000Z', enddate: null, description: { tr: 'x' },
      image: 'https://img-cdn.gisekibris.com/event/AbC1234567890123456/banner.jpg', url: U }]))
    spawnSync(process.execPath, [fileURLToPath(import.meta.url), rawFile, '--out', outFile], { encoding: 'utf8', env: { ...process.env, GK_PREPARE_OFFLINE: '1' } })
    t('url with an id is stored byte-for-byte', existsSync(outFile) && JSON.parse(readFileSync(outFile, 'utf8')).events[0].ticket_url, U)
    rmSync(dir, { recursive: true, force: true })
  }

  console.log('\n  whitespace')
  t('six trailing tabs are trimmed', nfc('Grand Opera Hotel Girne\t\t\t\t\t\t').trim(), 'Grand Opera Hotel Girne')
  t('internal runs collapse in titles', cleanTitle('RUSS MILLIONS  X  CHAMADA CLUB'), 'RUSS MILLIONS X CHAMADA CLUB')

  console.log(bad ? `\n  ${bad} self-test failure(s).\n` : '\n  Self-test clean.\n')
  process.exit(bad ? 1 : 0)
}

// ─── Transform ───────────────────────────────────────────────────────────────

let raw
try { raw = JSON.parse(readFileSync(rawPath, 'utf8')) }
catch (e) { fail(`Could not parse ${rawPath}: ${e.message}`) }

const feed = Array.isArray(raw) ? raw : (raw.events ?? raw.data ?? null)
if (!Array.isArray(feed) || !feed.length) {
  fail(`${rawPath}: expected a non-empty array of events (or {events:[…]}).`)
}

// Page lookups first, for EVERY row whose url carries no id (4 at a time). The image id
// is not enough on its own there: repeat sessions reuse the first session's banner.
const slugOnly = ev => ev && typeof ev === 'object' && !Array.isArray(ev) && !idFromUrl(ev.url) && !!ev.url
const pageIds = new Map()
{
  const need = feed.map((ev, i) => ({ ev, i })).filter(({ ev }) => slugOnly(ev))
  for (let k = 0; k < need.length; k += 4) {
    const batch = need.slice(k, k + 4)
    const got = await Promise.all(batch.map(({ ev }) => fetchPageId(ev.url)))
    batch.forEach(({ i }, j) => pageIds.set(i, got[j]))
  }
}

const skipped = []
const events = []
const unmapped = new Map()
const idSources = []
const seenId = new Map()
const feedIdCheck = { agree: 0, absent: 0 }

// Two passes: rows whose url carries the id first, then rows identified by their page.
// A page id that collides with a url-identified row loses (skipped), never the url row.
const order = [...feed.keys()].sort((a, b) => slugOnly(feed[a]) - slugOnly(feed[b]))
order.forEach(i => {
  const ev = feed[i]
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
    skipped.push({ external_id: null, title: '(not an event object)', position: i + 1, reason: `feed row is ${JSON.stringify(ev)?.slice(0, 40)}` })
    return
  }
  const urlId = idFromUrl(ev.url)
  const imgId = idFromImage(ev.image)
  const page = pageIds.get(i)
  const skip = (reason, externalId = null, extra = {}) =>
    skipped.push({ external_id: externalId, title: cleanTitle(ev.name) || '(untitled)', position: i + 1, reason, ...extra })

  // ── IDENTITY ───────────────────────────────────────────────────────────────
  //
  // url id → (slug-only url) the event page's id → (no url at all) the image id.
  // An id invented for a row (a slug, a hash, a counter) would mint a NEW external_id
  // and insert a duplicate beside the original: the content-hash identity 20260831
  // removed. Where url and image both carry an id they must agree, else the row is
  // skipped. The run prints the per-row id source so a drift across many rows shows.
  //
  // History: 2026-09-24 the image id became the fallback for a slug-only url (ŞENER ŞEN,
  // whose image carried its own id). 2026-11-14 new images (event_images/banner-<ts>-…)
  // stopped carrying ids, so the page lookup was added for rows with neither.
  //
  // 2026-11-25: A SLUG-ONLY URL IS IDENTIFIED BY ITS PAGE, NEVER BY THE IMAGE ALONE.
  // Repeat sessions reuse the FIRST session's banner, so /event/<id>/ names another
  // session (bir-ihtimal-kabare-7aralik carried bir-ihtimal-kabare-3's id). Trusting it
  // took over that row's date and link, and the sessions sharing a banner collided as
  // "duplicates". The page wins; a failed lookup skips the row and keeps the image id
  // only as a hold (also_external_id), so the sweep leaves the existing row alone.
  if (urlId && imgId && urlId !== imgId) {
    // Both ids are kept so the sweep holds either row (heldIds reads also_external_id).
    return skip(`id disagreement — url says "${urlId}", image path says "${imgId}"`, `gk-${urlId}`, { also_external_id: `gk-${imgId}` })
  }
  let rawId, idSource
  if (urlId) {
    rawId = urlId
    idSource = imgId ? 'url+image' : 'url-only'
  } else if (ev.url) {
    if (!page?.id) {
      return skip(`url carries no id and its event page gave none (${page?.why ?? 'not looked up'})`, null,
        imgId ? { also_external_id: `gk-${imgId}` } : {})
    }
    rawId = page.id
    idSource = imgId && imgId !== page.id ? 'page, banner borrowed' : 'page'
  } else {
    rawId = imgId
    idSource = 'image-only'
  }
  if (!rawId) {
    return skip('no event id in url or image path, and no url to look up')
  }
  if (!/^[A-Za-z0-9]+$/.test(rawId)) {
    return skip(`id is not alphanumeric: ${JSON.stringify(rawId)}`)
  }

  // 2026-12-09 (Berke, option B): the feed now sends id / eventId. The id above (url →
  // event page → image) stays the source of truth; the feed id is ONLY a cross-check.
  // A disagreement skips the row (into the "rows need a decision" issue) and holds both
  // ids, like the url/image disagreement above. No feed id = no check, row kept.
  const feedIds = [...new Set([ev.id, ev.eventId].filter(v => v != null && v !== '').map(String))]
  const show = v => JSON.stringify(v.slice(0, 40))
  if (feedIds.length > 1) {
    return skip(`feed id and eventId disagree (${show(feedIds[0])} vs ${show(feedIds[1])}); ${idSource} says "${rawId}"`, `gk-${rawId}`)
  }
  if (feedIds.length && feedIds[0] !== rawId) {
    const hold = /^[A-Za-z0-9]+$/.test(feedIds[0]) ? { also_external_id: `gk-${feedIds[0]}` } : {}
    return skip(`id disagreement — ${idSource} says "${rawId}", feed id says ${show(feedIds[0])}`, `gk-${rawId}`, hold)
  }
  feedIdCheck[feedIds.length ? 'agree' : 'absent']++

  const externalId = `gk-${rawId}`
  if (seenId.has(externalId)) {
    const fromPage = idSource.startsWith('page')
    return skip(`duplicate id — also used by "${seenId.get(externalId)}"${fromPage ? ' (the event-page lookup loses)' : ''}`, fromPage ? null : externalId)
  }
  seenId.set(externalId, cleanTitle(ev.name))

  let category = CATEGORY_FOLDED.get(trFold(ev.category))
  if (!category) {
    category = 'other'
    const key = trFold(ev.category)
    const u = unmapped.get(key) ?? { raw: ev.category ?? null, folded: key, count: 0 }
    u.count++
    unmapped.set(key, u)
  }

  const title = cleanTitle(ev.name)
  if (!title) return skip('empty title', externalId)
  if (!ev.startdate) return skip('missing startdate', externalId)

  const rawCity = nfc(ev.city).trim()
  const city = rawCity ? CITY[rawCity] : null
  if (rawCity && !city) {
    return skip(`unmapped city ${JSON.stringify(rawCity)} — add it to CITY in this script, ` +
      `mapped to the district name used in constants/regions.js`, externalId)
  }

  const descTr = stripHtml(ev.description?.tr)
  const descEn = stripHtml(ev.description?.en)

  if (descTr.length > MAX_DESC) return skip(`description_tr is ${descTr.length} chars, cap is ${MAX_DESC}`, externalId)
  if (descEn.length > MAX_DESC) return skip(`description_en is ${descEn.length} chars, cap is ${MAX_DESC}`, externalId)
  // The jsonb the import will build: "en" is omitted when it is byte-identical to
  // "tr" (untranslated Turkish, not a translation). Sized here against the same cap.
  const i18n = {}
  if (descTr) i18n.tr = descTr
  if (descEn && descEn !== descTr) i18n.en = descEn
  const i18nLen = Object.keys(i18n).length ? JSON.stringify(i18n).length : 0
  if (i18nLen > MAX_I18N_JSON) {
    return skip(`description_i18n would serialise to ${i18nLen} bytes, cap is ${MAX_I18N_JSON}`, externalId)
  }

  idSources.push({ external_id: externalId, title: cleanTitle(ev.name), source: idSource })
  events.push({
    external_id:      externalId,
    title,
    venue:            nfc(ev.venue).trim(),
    city,
    category,
    source_category:  ev.category,
    start_date:       ev.startdate,
    end_date:         ev.enddate ?? null,
    description_tr:   descTr || null,
    description_en:   descEn || null,
    is_tba:           descTr === 'TBA',
    source_image_url: stripToken(ev.image),
    // Stored exactly as the partner sent it (?code= affiliate param included). Never an id
    // appended: for a slug-only url that id came from the image and could be another
    // session's. check-gisekibris-urls.mjs probes every one and NULLs any that fail.
    ticket_url:       ev.url || null,
    latitude:         null,   // filled at import from scripts/gisekibris-venues.json
    longitude:        null,
    source:           SOURCE,
  })
})

// One escaped workflow-command line per skipped row (plain text locally).
const ghEscape = v => String(v).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
for (const k of skipped) {
  console.log(`::warning title=Gise Kibris skipped row::` + ghEscape(
    `#${k.position} ${k.title}${k.external_id ? ` (${k.external_id})` : ''}: ${k.reason}`))
}

if (!events.length) {
  fail(
    `Refusing to write ${outPath} — no usable row in ${feed.length} (${skipped.length} skipped):`,
    '',
    ...skipped.map(k => `  ✗ #${k.position} ${k.title}: ${k.reason}`),
    '',
    'Nothing was written.',
  )
}

events.sort((a, b) => a.start_date.localeCompare(b.start_date) || a.title.localeCompare(b.title, 'tr'))

const venues = [...new Set(events.map(e => e.venue))]
const dates = events.map(e => e.start_date).sort()

const seed = {
  meta: {
    source: `Gişe Kıbrıs — ${rawPath.split('/').pop()}`,
    event_count: events.length,
    venue_count: venues.length,
    date_range: [dates[0], dates[dates.length - 1]],
    unmapped_categories: [...unmapped.values()],
    // Rows left out of this seed. The sweep leaves every external_id here alone, and
    // the workflow lists them in the "Gise Kibris: skipped rows" issue.
    skipped,
    notes: [
      'Generated by scripts/prepare-gisekibris-feed.mjs — do not hand-edit.',
      "external_id = 'gk-' + the partner's own event id: the last '--' segment of their url; for a slug-only url, the single id embedded in the event's own page (never the image id: repeat sessions reuse the first session's banner); the /event/<id>/ (or events-v2/<id>/) image path only for a row with no url. url and image are cross-checked where both carry an id. Ids are not fixed-width (20-char Firestore, 25-char cuid), so no length is assumed.",
      'Titles are NFC-normalised with internal whitespace runs collapsed; 20 of the raw names carry doubled or trailing spaces.',
      'Descriptions stripped from HTML to plain text, NFC-normalised. Paragraph breaks kept as blank lines.',
      'ticket_url is the partner event page exactly as the feed sent it (affiliate ?code= kept); no id is ever appended. Any URL that failed to resolve was set to null by scripts/check-gisekibris-urls.mjs — the app hides the Buy Ticket button when it is null.',
      'latitude/longitude are null here; the import fills them from scripts/gisekibris-venues.json.',
      'start_date/end_date are true UTC. TRNC is UTC+3 (EEST). Render in device locale.',
      'source_image_url query strings (?alt=media&token=) stripped — this repo is public and those are Gise Kibris access tokens. The stripped path is still re-fetchable: their bucket allows public reads, and the import appends ?alt=media before downloading (without it Firebase returns object metadata JSON, not the image). Rows imported before this seed existed still hold the full tokenised URL in the database; the import will not downgrade them.',
    ],
  },
  events,
}

writeFileSync(outPath, JSON.stringify(seed, null, 2) + '\n')

const catCount = {}
for (const e of events) catCount[e.category] = (catCount[e.category] ?? 0) + 1
const bilingual = events.filter(e => e.description_en && e.description_en !== e.description_tr).length

console.log('')
console.log(`Gişe Kıbrıs feed → ${outPath.replace(ROOT + '/', '')}`)
console.log(`  ${String(events.length).padStart(4)}  events`)
console.log(`  ${String(venues.length).padStart(4)}  venues`)
console.log(`  ${String(bilingual).padStart(4)}  genuinely bilingual (en differs from tr)`)
console.log(`  ${String(events.length - bilingual).padStart(4)}  tr only (en identical or absent — "en" key omitted at import)`)
console.log(`  ${String(events.filter(e => e.is_tba).length).padStart(4)}  TBA`)
console.log(`  range: ${seed.meta.date_range.join('  →  ')}`)
console.log(`  categories: ${Object.entries(catCount).map(([k, v]) => `${k} ${v}`).join(', ')}`)

// One GitHub Actions annotation per unmapped value (plain text locally). The message
// is escaped per the workflow-command spec so partner text cannot break the line.
for (const u of unmapped.values()) {
  console.log(`::warning title=Gise Kibris unmapped category::` + ghEscape(
    `unmapped category ${JSON.stringify(u.raw)} imported as 'other' (${u.count} event${u.count === 1 ? '' : 's'}). ` +
    `Add it to CATEGORY in scripts/prepare-gisekibris-feed.mjs.`))
}

// PRINTED EVERY RUN, deliberately. `image-only` is a correct and supported state,
// but it is also what a partner-side url change looks like in bulk — so the count
// is shown rather than inferred, and the rows are named while there are few enough
// to name. A jump here means the url stopped carrying ids, which is worth knowing
// before it is the whole feed.
const bySource = s => idSources.filter(r => r.source === s)
console.log(`  external_id source: ${bySource('url+image').length} url+image (cross-checked), ` +
  `${bySource('url-only').length} url-only, ${bySource('image-only').length} image-only, ` +
  `${bySource('page').length + bySource('page, banner borrowed').length} from event page ` +
  `(${bySource('page, banner borrowed').length} with another session's banner)`)
for (const r of [...bySource('image-only'), ...bySource('page'), ...bySource('page, banner borrowed')]) console.log(`      ${r.source}: ${r.external_id}  ${r.title}`)
console.log(`  feed id cross-check: ${feedIdCheck.agree} agree, ${feedIdCheck.absent} without a feed id ` +
  `(disagreements are in skipped)`)
console.log(`  ${String(skipped.length).padStart(4)}  skipped (see ::warning:: lines above)`)
console.log('')
console.log('  Next: node scripts/check-gisekibris-urls.mjs --apply')
console.log('')
