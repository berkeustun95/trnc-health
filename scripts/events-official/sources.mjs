// The five official event sources Berke approved on 2026-12-07 (vault 2026-12-07_events-round2.md), and nothing else.
// Lefkoşa (LTB) is deliberately absent: its site sits behind a Cloudflare challenge and nothing is built until it answers.
// `key` is the value of event_sources.source (CHECK in the DB contract). `tr` / `en` are the institution display names
// the app shows ("Kaynak: {name}"); `organizer_name` on the events row is the Turkish one.
// Probed 2026-12-07 (vault 2026-12-07_events-round2-step0-sources.md); host delays and robots.txt are enforced by
// scripts/duyurular/lib/http.mjs on every request.

export const SOURCES = [
  { key: 'gazimagusa', hosts: ['www.gazimagusabelediyesi.org', 'gazimagusabelediyesi.org'], tr: 'Gazimağusa Belediyesi', en: 'Famagusta Municipality', town: null,
    url: 'https://www.gazimagusabelediyesi.org/events.ics' },
  { key: 'girne', hosts: ['www.girnebelediyesi.com', 'girnebelediyesi.com'], tr: 'Girne Belediyesi', en: 'Kyrenia Municipality', town: 'Girne',
    url: 'https://www.girnebelediyesi.com/wp-json/wp/v2/posts?per_page=40&_fields=id,date_gmt,link,title,content',
    feedUrl: 'https://www.girnebelediyesi.com/feed/' },
  { key: 'arucad', hosts: ['arucad.edu.tr', 'www.arucad.edu.tr'], tr: 'ARUCAD', en: 'ARUCAD', town: null,
    url: 'https://arucad.edu.tr/wp-json/tribe/events/v1/events?per_page=50' },
  { key: 'eul', hosts: ['www.eul.edu.tr', 'eul.edu.tr'], tr: 'Lefke Avrupa Üniversitesi', en: 'European University of Lefke', town: null,
    url: 'https://www.eul.edu.tr/tr/category/tum-etkinlikler/feed/' },
  { key: 'ciu', hosts: ['ciu.edu.tr', 'www.ciu.edu.tr'], tr: 'Uluslararası Kıbrıs Üniversitesi', en: 'Cyprus International University', town: null,
    url: 'https://ciu.edu.tr/tr/etkinlikler' },
]

// `hosts`: the only hostnames a stored event_sources.url may point at (https only); anything else is skipped.
export const SOURCE_KEYS = SOURCES.map(s => s.key)
export const sourceByKey = Object.fromEntries(SOURCES.map(s => [s.key, s]))
