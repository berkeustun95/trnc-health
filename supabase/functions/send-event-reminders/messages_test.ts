import { assertEquals, assert } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import { LANGS, langOf, reminderMessage } from './messages.ts'

const ev = { title: 'Murda Konseri', location: 'Escape Beach Club' }

Deno.test('Turkish: the exact wording, the suffix follows the spoken time', () => {
  assertEquals(reminderMessage('day_before', 'Turkish', ev, '20:00').body,
    'Yarın: Murda Konseri, 20:00, Escape Beach Club. Bilet almadıysan hâlâ vakit var.')
  assertEquals(reminderMessage('three_hours', 'Turkish', ev, '20:00').body, "Murda Konseri 20:00'de başlıyor. Yol tarifi için dokun.")
  assertEquals(reminderMessage('three_hours', 'Turkish', ev, '20:30').body, "Murda Konseri 20:30'da başlıyor. Yol tarifi için dokun.")
  assertEquals(reminderMessage('three_hours', 'Turkish', ev, '13:00').body, "Murda Konseri 13:00'te başlıyor. Yol tarifi için dokun.")
  assertEquals(reminderMessage('off_sale', 'Turkish', ev, '20:00').body, "Murda Konseri için bilet satışı durdu. Ayrıntı için Gişe Kıbrıs'a bak.")
})

Deno.test('English: the exact wording', () => {
  assertEquals(reminderMessage('day_before', 'English', ev, '20:00').body,
    "Tomorrow: Murda Konseri, 20:00, Escape Beach Club. No ticket yet? There's still time.")
  assertEquals(reminderMessage('three_hours', 'English', ev, '20:00').body, 'Murda Konseri starts at 20:00. Tap for directions.')
  assertEquals(reminderMessage('off_sale', 'English', ev, '20:00').body, 'Tickets for Murda Konseri are no longer on sale. Check Gişe Kıbrıs for details.')
})

Deno.test('a missing venue is left out, not printed as a hole', () => {
  for (const loc of [null, '', '   ']) {
    assertEquals(reminderMessage('day_before', 'English', { title: 'X Show', location: loc }, '20:00').body,
      "Tomorrow: X Show, 20:00. No ticket yet? There's still time.")
  }
})

Deno.test('all nine languages: every kind has a non-empty title and a body that carries the event and (when it has one) the time', () => {
  assertEquals(LANGS.length, 9)
  for (const lang of LANGS) for (const kind of ['day_before', 'three_hours', 'off_sale'] as const) {
    const m = reminderMessage(kind, lang, ev, '21:15')
    assert(m.title.length > 0 && m.title.length <= 40, `${lang} ${kind} title: ${m.title}`)
    assert(m.body.includes('Murda Konseri'), `${lang} ${kind} lost the event name: ${m.body}`)
    if (kind !== 'off_sale') assert(m.body.includes('21:15'), `${lang} ${kind} lost the time: ${m.body}`)
    assert(!/undefined|\{|\}/.test(m.title + m.body), `${lang} ${kind} has a hole: ${m.body}`)
    assert(m.body.length <= 160, `${lang} ${kind} is too long for a lock screen (${m.body.length})`)
  }
})

Deno.test('the languages are full English names; an ISO code or nothing falls back to English', () => {
  assertEquals(langOf('Turkish'), 'Turkish')
  for (const bad of ['tr', 'en', 'Türkçe', '', null, undefined]) assertEquals(langOf(bad), 'English')
  assertEquals(reminderMessage('off_sale', 'tr', ev, '20:00').body, reminderMessage('off_sale', 'English', ev, '20:00').body)
})

Deno.test('an ALL-CAPS organiser title is re-cased like the weekend digest does', () => {
  assertEquals(reminderMessage('off_sale', 'English', { title: 'PEPPA PIG ÇOCUK TİYATROSU', location: null }, '20:00').body.startsWith('Tickets for Peppa Pig Çocuk Tiyatrosu'), true)
})

Deno.test('Arabic and Persian use their own list comma', () => {
  assert(reminderMessage('day_before', 'Arabic', ev, '20:00').body.includes('، 20:00،'))
  assert(reminderMessage('day_before', 'Persian', ev, '20:00').body.includes('، 20:00،'))
})

// Berke-approved 20 Dec 2026 (Events 2C contract). {e} = the event title; exact wording, one place to compare.
const CANCELLED_EXPECT: Record<string, [string, string]> = {
  Turkish: ['İptal edildi', 'Murda Konseri iptal edildi.'],
  English: ['Cancelled', 'Murda Konseri has been cancelled.'],
  Arabic: ['أُلغيت', 'أُلغيت فعالية Murda Konseri.'],
  Russian: ['Отменено', 'Мероприятие Murda Konseri отменено.'],
  Greek: ['Ακυρώθηκε', 'Η εκδήλωση Murda Konseri ακυρώθηκε.'],
  French: ['Annulé', "L'événement Murda Konseri est annulé."],
  Spanish: ['Cancelado', 'Murda Konseri se ha cancelado.'],
  German: ['Abgesagt', 'Murda Konseri wurde abgesagt.'],
  Persian: ['لغو شد', 'Murda Konseri لغو شد.'],
}
const PLAN_CHECK_EXPECT: Record<string, [string, string]> = {
  Turkish: ['Planındaki etkinliği kontrol et', "Murda Konseri artık Gişe Kıbrıs'ta görünmüyor. Gitmeden önce kontrol et."],
  English: ['Check an event in your plans', 'Murda Konseri no longer appears on Gişe Kıbrıs. Check before you go.'],
  Arabic: ['تحقّق من فعالية في خطتك', 'لم تعد Murda Konseri تظهر على Gişe Kıbrıs. تحقّق قبل أن تذهب.'],
  Russian: ['Проверь событие в своих планах', 'Murda Konseri больше не отображается на Gişe Kıbrıs. Проверь перед выходом.'],
  Greek: ['Έλεγξε μια εκδήλωση στο πλάνο σου', 'Η εκδήλωση Murda Konseri δεν εμφανίζεται πια στο Gişe Kıbrıs. Έλεγξε πριν πας.'],
  French: ['Vérifie un événement de ton plan', "Murda Konseri n'apparaît plus sur Gişe Kıbrıs. Vérifie avant d'y aller."],
  Spanish: ['Revisa un evento de tu plan', 'Murda Konseri ya no aparece en Gişe Kıbrıs. Compruébalo antes de ir.'],
  German: ['Prüfe ein Event in deinem Plan', 'Murda Konseri ist auf Gişe Kıbrıs nicht mehr zu sehen. Prüfe es, bevor du hingehst.'],
  Persian: ['رویداد برنامه‌ات را بررسی کن', 'Murda Konseri دیگر در Gişe Kıbrıs دیده نمی‌شود. پیش از رفتن بررسی کن.'],
}

Deno.test('cancelled: the nine approved texts, exact', () => {
  assertEquals(Object.keys(CANCELLED_EXPECT).length, 9)
  for (const lang of LANGS) {
    const m = reminderMessage('cancelled', lang, ev, '20:00')
    assertEquals([m.title, m.body], CANCELLED_EXPECT[lang], lang)
  }
})

Deno.test('plan_check: the nine approved texts, exact', () => {
  assertEquals(Object.keys(PLAN_CHECK_EXPECT).length, 9)
  for (const lang of LANGS) {
    const m = reminderMessage('plan_check', lang, ev, '20:00')
    assertEquals([m.title, m.body], PLAN_CHECK_EXPECT[lang], lang)
  }
})

Deno.test('off_sale keeps today\'s texts untouched (the not-live path)', () => {
  assertEquals(reminderMessage('off_sale', 'English', ev, '20:00').title, 'Tickets off sale')
  assertEquals(reminderMessage('off_sale', 'Turkish', ev, '20:00').title, 'Bilet satışı durdu')
})
