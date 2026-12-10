import { assert, assertEquals, assertNotEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import {
  combinedReminderMessage, combinedResultMessage, LANGS, langOf, reminderMessage, resultMessage, teamName,
  type MsgFixture,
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

const BANNED = ['canlı', 'canli', 'live', 'goal', 'half-time', 'halftime', 'devre', 'gol ', ' gol', 'гол', 'тайм', 'γκολ', 'ημίχρονο', 'but ', ' buts', 'tor ', 'halbzeit', 'نیمه', 'هدف', 'شوط', 'مباشر']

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
      const low = `${m.title} ${m.body}`.toLowerCase()
      for (const w of BANNED) assert(!low.includes(w), `${L}: banned word "${w}" in "${m.title} / ${m.body}"`)
    }
    for (const m of [resultMessage(L, plain), combinedResultMessage(L, 3, plain)]) assert(m.title.includes('KTFF'), `${L}: result title lacks KTFF`)
    assert(resultMessage(L, plain).body.includes('3') && resultMessage(L, plain).body.includes('0'), `${L}: score missing`)
    assert(reminderMessage(L, plain, '15:00').body.includes('15:00'), `${L}: time missing`)
    assert(combinedResultMessage(L, 5, plain).title.includes('5') && combinedResultMessage(L, 5, plain).body.includes('4'), `${L}: counts missing`)
    assertNotEquals(reminderMessage(L, plain, '15:00').title, reminderMessage(L, plain, '15:00', true).title)
  }
})

Deno.test('Arabic and Persian scores are wrapped so the digits stay left-to-right', () => {
  assert(resultMessage('Arabic', f).body.includes('‎2–1‎'))
  assert(resultMessage('Persian', f).body.includes('‎2–1‎'))
  assert(!resultMessage('English', f).body.includes('‎'))
})

Deno.test('red check of the checker: the banned-word list does fire on a bad text', () => {
  const bad = 'Canlı skor: gol!'.toLowerCase()
  assert(BANNED.some(w => bad.includes(w)))
})
