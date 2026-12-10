import { assert, assertEquals, assertNotEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import {
  combinedReminderMessage, combinedResultMessage, LANGS, langOf, laterDayName, reminderMessage, resultMessage, teamName,
  type Lang, type MsgFixture,
} from './messages.ts'

const f: MsgFixture = {
  home_team_tr: 'Çetinkaya', home_team_en: 'Cetinkaya SK', away_team_tr: 'Yenicami Ağdelen', away_team_en: null,
  home_score: '2', away_score: '1',
}

Deno.test('Turkish: informal, "Maç sonucu" and KTFF, the time suffix follows the spoken time', () => {
  assertEquals(resultMessage('Turkish', f), { title: 'Maç sonucu (KTFF)', body: 'Çetinkaya 2–1 Yenicami Ağdelen' })
  assertEquals(reminderMessage('Turkish', f, '15:00').body, "Çetinkaya – Yenicami Ağdelen, 15:00'te başlıyor.")
  assertEquals(reminderMessage('Turkish', f, '20:30').body, "Çetinkaya – Yenicami Ağdelen, 20:30'da başlıyor.")
  assertEquals(reminderMessage('Turkish', f, '15:00').title, 'Maça yaklaşık 1 saat var')
  assertEquals(reminderMessage('Turkish', f, '16:00', true), { title: 'Maç saati değişti', body: 'Çetinkaya – Yenicami Ağdelen, yeni saat 16:00.' })
  assertEquals(combinedResultMessage('Turkish', 3, f), { title: '3 maçın sonucu (KTFF)', body: 'Çetinkaya 2–1 Yenicami Ağdelen ve 2 maç daha' })
  assertEquals(combinedReminderMessage('Turkish', 4, f, '15:00'), { title: '4 maç yaklaşıyor', body: "İlki: Çetinkaya – Yenicami Ağdelen, 15:00'te başlıyor." })
})

Deno.test('team names: Turkish uses *_tr, every other language *_en, each falling back to the other', () => {
  assertEquals(teamName('Turkish', 'Çetinkaya', 'Cetinkaya SK'), 'Çetinkaya')
  assertEquals(teamName('English', 'Çetinkaya', 'Cetinkaya SK'), 'Cetinkaya SK')
  assertEquals(teamName('German', 'Yenicami Ağdelen', null), 'Yenicami Ağdelen')
  assertEquals(teamName('Turkish', null, 'Only English'), 'Only English')
  assertEquals(teamName('English', '  ', '  '), '—')
  assertEquals(resultMessage('English', f).body, 'Cetinkaya SK 2–1 Yenicami Ağdelen')
})

Deno.test('unknown or empty language is English; the nine are the app languages by full English name', () => {
  assertEquals([...LANGS], ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian'])
  assertEquals(langOf(null), 'English')
  assertEquals(langOf('tr'), 'English')   // an ISO code matches nothing, by design
  assertEquals(resultMessage('tr', f), resultMessage('English', f))
})

// Per language: what never appears (live / goal / half-time), each with a sample the pattern must catch. Short words match as a whole word
// ((?<!\p{L}) / (?!\p{L}) because \b does not know non-Latin letters), so "tor" does not hit "history" and "گل" does not hit a longer Persian word.
const W = (src: string) => new RegExp(`(?<!\\p{L})(?:${src})(?!\\p{L})`, 'iu')
const BANNED: Record<Lang, Array<[RegExp, string]>> = {
  English: [[W('live'), 'Live score'], [W('goals?'), 'Goal for AAA'], [/half[- ]?time/i, 'Half-time 1-0']],
  Turkish: [[/(?<!\p{L})canl[ıi]/iu, 'Canlı skor'], [/(?<!\p{L})gol/iu, 'gol! / golü'], [/(?<!\p{L})devre/iu, 'devre arası']],
  Arabic: [[/مباشر/, 'بث مباشر'], [/هدف/, 'هدف'], [/شوط/, 'الشوط الأول']],
  Russian: [[/прям(?:ой|ом)/i, 'в прямом эфире'], [W('гол(?:ы|ов|а)?'), 'гол!'], [/тайм/i, 'первый тайм']],
  Greek: [[/ζωντανά/, 'ζωντανά'], [/τέρμα/, 'τέρμα'], [/γκολ/, 'γκολ'], [/ημίχρονο/, 'ημίχρονο']],
  French: [[W('direct'), 'en direct'], [/mi-temps/i, 'à la mi-temps'], [W('buts?'), 'un but']],
  Spanish: [[/en vivo/i, 'en vivo'], [W('directo'), 'en directo'], [W('descanso'), 'el descanso'], [/medio tiempo/i, 'medio tiempo'], [/primer tiempo/i, 'primer tiempo'], [W('gol(?:es)?'), 'gol de AAA']],
  German: [[W('tore?'), 'ein Tor'], [W('live'), 'live dabei'], [/halbzeit/i, 'Halbzeit']],
  Persian: [[/زنده/, 'پخش زنده'], [W('گل'), 'گل زد'], [/نیمه/, 'نیمه اول']],
}

Deno.test('all nine languages: every message has a title and a body, carries both teams, names KTFF on results, and never says live / goal / half-time', () => {
  const plain: MsgFixture = { home_team_tr: 'AAA', home_team_en: 'AAA', away_team_tr: 'BBB', away_team_en: 'BBB', home_score: '3', away_score: '0' }
  for (const L of LANGS) {
    const all = [
      reminderMessage(L, plain, '15:00'), reminderMessage(L, plain, '16:30', true), resultMessage(L, plain),
      combinedReminderMessage(L, 3, plain, '15:00'), combinedResultMessage(L, 3, plain),
    ]
    for (const m of all) {
      assert(m.title.trim().length > 3 && m.body.trim().length > 3, `${L}: empty text`)
      assert(m.body.includes('AAA') && m.body.includes('BBB'), `${L}: teams missing in "${m.body}"`)
      const low = `${m.title} ${m.body}`
      for (const [re] of BANNED[L]) assert(!re.test(low), `${L}: banned pattern ${re} in "${m.title} / ${m.body}"`)
    }
    for (const m of [resultMessage(L, plain), combinedResultMessage(L, 3, plain)]) assert(m.title.includes('KTFF'), `${L}: result title lacks KTFF`)
    assert(resultMessage(L, plain).body.includes('3') && resultMessage(L, plain).body.includes('0'), `${L}: score missing`)
    assert(reminderMessage(L, plain, '15:00').body.includes('15:00'), `${L}: time missing`)
    assert(combinedResultMessage(L, 5, plain).title.includes('5') && combinedResultMessage(L, 5, plain).body.includes('4'), `${L}: counts missing`)
    assertNotEquals(reminderMessage(L, plain, '15:00').title, reminderMessage(L, plain, '15:00', true).title)
  }
})

Deno.test('Arabic and Persian scores are wrapped so the digits stay left-to-right', () => {
  assert(resultMessage('Arabic', f).body.includes('\u200E2–1\u200E'))
  assert(resultMessage('Persian', f).body.includes('\u200E2–1\u200E'))
  assert(!resultMessage('English', f).body.includes('\u200E'))
})

Deno.test('red check of the checker: in every language each banned pattern fires on its sample', () => {
  for (const L of LANGS) {
    assert(BANNED[L].length > 0, `${L}: no banned patterns`)
    for (const [re, sample] of BANNED[L]) assert(re.test(sample), `${L}: ${re} did not fire on "${sample}"`)
  }
  assert(!W('tore?').test('Storen Autorennen'), 'a whole-word pattern must not hit inside a word')
  assert(!W('گل').test('گلدان'), 'the Persian word گل must not hit a longer word')
})

Deno.test('Arabic combined titles: 3-10 take the plural, 11 and more the singular noun', () => {
  const plain: MsgFixture = { home_team_tr: 'AAA', home_team_en: 'AAA', away_team_tr: 'BBB', away_team_en: 'BBB', home_score: '3', away_score: '0' }
  assertEquals(combinedReminderMessage('Arabic', 3, plain, '15:00').title, '3 مباريات تقترب')
  assertEquals(combinedReminderMessage('Arabic', 11, plain, '15:00').title, '11 مباراة تقترب')
  assertEquals(combinedResultMessage('Arabic', 10, plain).title, 'نتائج 10 مباريات (KTFF)')
  assertEquals(combinedResultMessage('Arabic', 12, plain).title, 'نتائج 12 مباراة (KTFF)')
})

Deno.test('Greek reminder title and the French non-breaking space', () => {
  assertEquals(reminderMessage('Greek', f, '15:00').title, 'Ο αγώνας ξεκινά σε περίπου μία ώρα')
  assert(combinedReminderMessage('French', 3, f, '15:00').body.startsWith('Premier\u00A0: '))
})

// ── match day on a later-day result (Berke, 2026-12-10) ───────────────────────────────────────────────────────────────
// Famagusta is UTC+2 in winter, UTC+3 in summer (DST: last Sunday of March / October). Sat 2026-12-12 21:00 Famagusta = 19:00Z.
const sat: MsgFixture = { ...f, kickoff_at: '2026-12-12T19:00:00Z', match_local: '2026-12-12 21:00' }
const at = (iso: string) => new Date(iso)

Deno.test('day: later Famagusta day shows the weekday on the title, in Berke\'s exact shape', () => {
  const m = resultMessage('Turkish', sat, at('2026-12-13T06:00:00Z')) // Sunday 08:00 Famagusta, held overnight
  assertEquals(m.title, 'Cumartesi · Maç sonucu (KTFF)')
  assertEquals(`${m.title}: ${m.body}`, 'Cumartesi · Maç sonucu (KTFF): Çetinkaya 2–1 Yenicami Ağdelen')
  assertEquals(resultMessage('Turkish', sat, at('2026-12-19T12:00:00Z')).title, 'Cumartesi · Maç sonucu (KTFF)') // a week later: still the match's weekday
})

Deno.test('day: same Famagusta day, or no send time, keeps today\'s text', () => {
  assertEquals(resultMessage('Turkish', sat, at('2026-12-12T20:30:00Z')), resultMessage('Turkish', sat)) // 22:30 same day
  assertEquals(resultMessage('Turkish', sat, at('2026-12-12T20:30:00Z')).title, 'Maç sonucu (KTFF)')
  assertEquals(resultMessage('Turkish', sat).title, 'Maç sonucu (KTFF)')
  assertEquals(resultMessage('Turkish', f, at('2026-12-20T00:00:00Z')).title, 'Maç sonucu (KTFF)') // no kickoff info at all: no day, never a guess
})

Deno.test('day: Famagusta midnight edge, not UTC (kick-off 21:00, send 23:59 vs 00:01 Famagusta)', () => {
  assertEquals(resultMessage('Turkish', sat, at('2026-12-12T21:59:00Z')).title, 'Maç sonucu (KTFF)')        // 23:59 Famagusta
  assertEquals(resultMessage('Turkish', sat, at('2026-12-12T22:01:00Z')).title, 'Cumartesi · Maç sonucu (KTFF)') // 00:01 Sunday; UTC is still Saturday
  // a 00:30 Famagusta kick-off is the previous UTC day; its match day is still the Famagusta one
  const late: MsgFixture = { ...f, kickoff_at: '2026-12-12T22:30:00Z', match_local: '2026-12-13 00:30' } // Sunday 00:30 Famagusta
  assertEquals(resultMessage('Turkish', late, at('2026-12-13T10:00:00Z')).title, 'Maç sonucu (KTFF)')
  assertEquals(resultMessage('Turkish', late, at('2026-12-14T10:00:00Z')).title, 'Pazar · Maç sonucu (KTFF)')
})

Deno.test('day: across a DST change (clocks go forward Sun 2027-03-28 03:00 -> 04:00 Famagusta)', () => {
  const k: MsgFixture = { ...f, kickoff_at: '2027-03-27T19:00:00Z', match_local: '2027-03-27 21:00' } // Sat, still UTC+2
  assertEquals(resultMessage('Turkish', k, at('2027-03-27T20:59:00Z')).title, 'Maç sonucu (KTFF)')           // 22:59 Sat
  assertEquals(resultMessage('Turkish', k, at('2027-03-27T22:00:00Z')).title, 'Cumartesi · Maç sonucu (KTFF)') // 00:00 Sun (UTC+2)
  // the night of the change itself: Sun 01:00 Famagusta is 23:00Z on Saturday
  assertEquals(resultMessage('Turkish', k, at('2027-03-27T23:00:00Z')).title, 'Cumartesi · Maç sonucu (KTFF)')
  // summer: Sat 2027-07-10 22:30 Famagusta (UTC+3) = 19:30Z; send Sun 00:10 Famagusta = 21:10Z
  const s: MsgFixture = { ...f, kickoff_at: '2027-07-10T19:30:00Z', match_local: '2027-07-10 22:30' }
  assertEquals(resultMessage('Turkish', s, at('2027-07-10T20:59:00Z')).title, 'Maç sonucu (KTFF)')          // 23:59 Sat
  assertEquals(resultMessage('Turkish', s, at('2027-07-10T21:10:00Z')).title, 'Cumartesi · Maç sonucu (KTFF)')
})

Deno.test('day: a 00:00 placeholder uses the match_local date, not kickoff_at', () => {
  // a placeholder's kickoff_at is not a real time and may sit on another Famagusta date (here Fri 11th); match_local (Sat 12th) wins
  const tbd: MsgFixture = { ...f, kickoff_at: '2026-12-11T12:00:00Z', match_local: '2026-12-12 00:00' }
  assertEquals(resultMessage('Turkish', tbd, at('2026-12-12T15:00:00Z')).title, 'Maç sonucu (KTFF)')           // Sat itself: no day
  assertEquals(resultMessage('Turkish', tbd, at('2026-12-13T08:00:00Z')).title, 'Cumartesi · Maç sonucu (KTFF)') // Sun
})

Deno.test('day: all nine languages name the weekday in their own language (Saturday 2026-12-12), capitalised', () => {
  const want: Record<Lang, string> = {
    English: 'Saturday', Turkish: 'Cumartesi', Arabic: 'السبت', Russian: 'Суббота', Greek: 'Σάββατο', French: 'Samedi',
    Spanish: 'Sábado', German: 'Samstag', Persian: 'شنبه',
  }
  const tr = laterDayName('Turkish', sat, at('2026-12-13T06:00:00Z'))
  for (const L of LANGS) {
    const m = resultMessage(L, sat, at('2026-12-13T06:00:00Z'))
    assert(m.title.startsWith(`${want[L]} · `), `${L}: "${m.title}" should start with "${want[L]} · "`)
    assert(laterDayName(L, sat, at('2026-12-13T06:00:00Z')).length > 2, `${L}: empty weekday`)
    if (L !== 'Turkish') assertNotEquals(laterDayName(L, sat, at('2026-12-13T06:00:00Z')), tr, `${L}: same weekday as Turkish`)
    console.log(`${L.padEnd(8)} ${m.title}: ${m.body}`)
  }
})

Deno.test('day: combined results prefix the first-match line only, and only when that match is a later day; the title is untouched', () => {
  const later = combinedResultMessage('Turkish', 3, sat, at('2026-12-13T06:00:00Z'))
  assertEquals(later, { title: '3 maçın sonucu (KTFF)', body: 'Cumartesi · Çetinkaya 2–1 Yenicami Ağdelen ve 2 maç daha' })
  assertEquals(combinedResultMessage('Turkish', 3, sat, at('2026-12-12T20:00:00Z')), combinedResultMessage('Turkish', 3, sat))
  assertEquals(combinedResultMessage('Turkish', 3, sat).body, 'Çetinkaya 2–1 Yenicami Ağdelen ve 2 maç daha')
  for (const L of LANGS) assertEquals(combinedResultMessage(L, 3, sat, at('2026-12-13T06:00:00Z')).title, combinedResultMessage(L, 3, sat).title)
})

Deno.test('day: reminders never carry a day, Arabic and Persian keep the LRM-wrapped score after the day', () => {
  assertEquals(reminderMessage('Turkish', sat, '21:00'), reminderMessage('Turkish', { ...sat, kickoff_at: null, match_local: null }, '21:00'))
  for (const L of ['Arabic', 'Persian'] as const) {
    const m = resultMessage(L, sat, at('2026-12-13T06:00:00Z'))
    assert(m.body.includes('‎2–1‎'), `${L}: score lost its LRM`)
    assert(!m.body.includes('·') && m.title.includes(' · '), `${L}: the day is on the title only`)
  }
})

Deno.test('day: no weekday name trips a banned pattern, for every day of the week in every language', () => {
  const plain: MsgFixture = { home_team_tr: 'AAA', home_team_en: 'AAA', away_team_tr: 'BBB', away_team_en: 'BBB', home_score: '3', away_score: '0' }
  const sent = at('2027-01-20T10:00:00Z')
  for (let d = 0; d < 7; d++) {
    const dated = { ...plain, kickoff_at: new Date(Date.UTC(2026, 11, 7 + d, 10)).toISOString(), match_local: `2026-12-${String(7 + d).padStart(2, '0')} 12:00` }
    for (const L of LANGS) {
      for (const m of [resultMessage(L, dated, sent), combinedResultMessage(L, 3, dated, sent)]) {
        assert(/·/.test(`${m.title}${m.body}`), `${L}: expected a day`)
        // the day is capitalised and some patterns (Greek, Arabic) are case-sensitive: test the lower-cased text too
        for (const text of [`${m.title} ${m.body}`, `${m.title} ${m.body}`.toLocaleLowerCase()])
          for (const [re] of BANNED[L]) assert(!re.test(text), `${L}: banned ${re} in "${m.title} / ${m.body}"`)
      }
    }
  }
})
