// send-event-reminders: what each push says, in the nine app languages (full English names, as profiles.preferred_language
// holds them). Pure, so messages_test.ts runs under `deno test`. Unknown or empty language → English.
// TR and EN are Berke's exact wording; the other seven keep the meaning and stay short for a lock screen.
import { trTimeAt } from '../_shared/tr-time-suffix.mjs'
import { readableTitle } from '../send-weekend-digest/digest.ts'
import type { Kind } from './window.ts'

export const LANGS = ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian'] as const
type Lang = typeof LANGS[number]

// The list separator inside "event, time, venue".
const COMMA: Record<Lang, string> = {
  English: ', ', Turkish: ', ', Arabic: '، ', Russian: ', ', Greek: ', ', French: ', ', Spanish: ', ', German: ', ', Persian: '، ',
}

// 'cancelled' is the text of the off_sale claim once the Gişe-hide server switch is live (the claim kind stays 'off_sale').
export type MessageKind = Kind | 'cancelled'

// Notification titles (short).
const TITLE: Record<MessageKind, Record<Lang, string>> = {
  day_before: {
    English: 'Your plan for tomorrow', Turkish: 'Yarınki planın', Arabic: 'خطتك لغدٍ', Russian: 'Твой план на завтра',
    Greek: 'Το πλάνο σου για αύριο', French: 'Ton plan de demain', Spanish: 'Tu plan de mañana', German: 'Dein Plan für morgen',
    Persian: 'برنامه‌ات برای فردا',
  },
  three_hours: {
    English: 'Starting soon', Turkish: 'Başlamak üzere', Arabic: 'يبدأ قريبًا', Russian: 'Скоро начало',
    Greek: 'Ξεκινά σύντομα', French: 'Ça commence bientôt', Spanish: 'Empieza pronto', German: 'Gleich geht es los',
    Persian: 'به‌زودی شروع می‌شود',
  },
  off_sale: {
    English: 'Tickets off sale', Turkish: 'Bilet satışı durdu', Arabic: 'توقّف بيع التذاكر', Russian: 'Продажа билетов закрыта',
    Greek: 'Τέλος πώλησης εισιτηρίων', French: 'Fin de la vente de billets', Spanish: 'Fin de la venta de entradas', German: 'Ticketverkauf beendet',
    Persian: 'فروش بلیت متوقف شد',
  },
  // Berke-approved 20 Dec 2026 (Events 2C contract): the label is also the push title.
  cancelled: {
    English: 'Cancelled', Turkish: 'İptal edildi', Arabic: 'أُلغيت', Russian: 'Отменено', Greek: 'Ακυρώθηκε',
    French: 'Annulé', Spanish: 'Cancelado', German: 'Abgesagt', Persian: 'لغو شد',
  },
  plan_check: {
    English: 'Check an event in your plans', Turkish: 'Planındaki etkinliği kontrol et', Arabic: 'تحقّق من فعالية في خطتك',
    Russian: 'Проверь событие в своих планах', Greek: 'Έλεγξε μια εκδήλωση στο πλάνο σου', French: 'Vérifie un événement de ton plan',
    Spanish: 'Revisa un evento de tu plan', German: 'Prüfe ein Event in deinem Plan', Persian: 'رویداد برنامه‌ات را بررسی کن',
  },
}

// Bodies. day_before gets the event name and the rest of "time, venue" already joined; three_hours the name and the clock time.
const DAY_BEFORE: Record<Lang, (head: string, tail: string) => string> = {
  English: (h, t) => `Tomorrow: ${h}${t}. No ticket yet? There's still time.`,
  Turkish: (h, t) => `Yarın: ${h}${t}. Bilet almadıysan hâlâ vakit var.`,
  Arabic: (h, t) => `غدًا: ${h}${t}. لم تشترِ تذكرة بعد؟ ما زال هناك وقت.`,
  Russian: (h, t) => `Завтра: ${h}${t}. Ещё нет билета? Время есть.`,
  Greek: (h, t) => `Αύριο: ${h}${t}. Δεν έχεις εισιτήριο ακόμα; Προλαβαίνεις.`,
  French: (h, t) => `Demain : ${h}${t}. Pas encore de billet ? Il est encore temps.`,
  Spanish: (h, t) => `Mañana: ${h}${t}. ¿Aún sin entrada? Todavía hay tiempo.`,
  German: (h, t) => `Morgen: ${h}${t}. Noch kein Ticket? Es ist noch Zeit.`,
  Persian: (h, t) => `فردا: ${h}${t}. هنوز بلیت نگرفته‌ای؟ هنوز وقت هست.`,
}
const THREE_HOURS: Record<Lang, (title: string, time: string) => string> = {
  English: (e, t) => `${e} starts at ${t}. Tap for directions.`,
  Turkish: (e, t) => `${e} ${trTimeAt(t)} başlıyor. Yol tarifi için dokun.`,
  Arabic: (e, t) => `${e} يبدأ الساعة ${t}. اضغط لعرض الاتجاهات.`,
  Russian: (e, t) => `${e} начинается в ${t}. Нажми, чтобы открыть маршрут.`,
  Greek: (e, t) => `${e}: έναρξη στις ${t}. Πάτα για οδηγίες.`,
  French: (e, t) => `${e} commence à ${t}. Appuie pour l'itinéraire.`,
  Spanish: (e, t) => `${e} empieza a las ${t}. Toca para ver cómo llegar.`,
  German: (e, t) => `${e} beginnt um ${t}. Tippe für die Route.`,
  Persian: (e, t) => `${e} ساعت ${t} شروع می‌شود. برای مسیریابی لمس کن.`,
}
const OFF_SALE: Record<Lang, (title: string) => string> = {
  English: e => `Tickets for ${e} are no longer on sale. Check Gişe Kıbrıs for details.`,
  Turkish: e => `${e} için bilet satışı durdu. Ayrıntı için Gişe Kıbrıs'a bak.`,
  Arabic: e => `توقّف بيع التذاكر لفعالية ${e}. تحقّق من Gişe Kıbrıs للتفاصيل.`,
  Russian: e => `Продажа билетов на ${e} закрыта. Подробности смотри в Gişe Kıbrıs.`,
  Greek: e => `Η πώληση εισιτηρίων για ${e} σταμάτησε. Δες το Gişe Kıbrıs για λεπτομέρειες.`,
  French: e => `La vente des billets pour ${e} est terminée. Détails sur Gişe Kıbrıs.`,
  Spanish: e => `Ya no hay venta de entradas para ${e}. Consulta Gişe Kıbrıs para más detalles.`,
  German: e => `Der Ticketverkauf für ${e} wurde beendet. Details bei Gişe Kıbrıs.`,
  Persian: e => `فروش بلیت ${e} متوقف شد. برای جزئیات به Gişe Kıbrıs سر بزن.`,
}

const CANCELLED: Record<Lang, (title: string) => string> = {
  English: e => `${e} has been cancelled.`,
  Turkish: e => `${e} iptal edildi.`,
  Arabic: e => `أُلغيت فعالية ${e}.`,
  Russian: e => `Мероприятие ${e} отменено.`,
  Greek: e => `Η εκδήλωση ${e} ακυρώθηκε.`,
  French: e => `L'événement ${e} est annulé.`,
  Spanish: e => `${e} se ha cancelado.`,
  German: e => `${e} wurde abgesagt.`,
  Persian: e => `${e} لغو شد.`,
}
const PLAN_CHECK: Record<Lang, (title: string) => string> = {
  English: e => `${e} no longer appears on Gişe Kıbrıs. Check before you go.`,
  Turkish: e => `${e} artık Gişe Kıbrıs'ta görünmüyor. Gitmeden önce kontrol et.`,
  Arabic: e => `لم تعد ${e} تظهر على Gişe Kıbrıs. تحقّق قبل أن تذهب.`,
  Russian: e => `${e} больше не отображается на Gişe Kıbrıs. Проверь перед выходом.`,
  Greek: e => `Η εκδήλωση ${e} δεν εμφανίζεται πια στο Gişe Kıbrıs. Έλεγξε πριν πας.`,
  French: e => `${e} n'apparaît plus sur Gişe Kıbrıs. Vérifie avant d'y aller.`,
  Spanish: e => `${e} ya no aparece en Gişe Kıbrıs. Compruébalo antes de ir.`,
  German: e => `${e} ist auf Gişe Kıbrıs nicht mehr zu sehen. Prüfe es, bevor du hingehst.`,
  Persian: e => `${e} دیگر در Gişe Kıbrıs دیده نمی‌شود. پیش از رفتن بررسی کن.`,
}

export interface MessageEvent { title: string; location: string | null }

export const langOf = (lang: string | null | undefined): Lang => ((LANGS as readonly string[]).includes(lang ?? '') ? lang as Lang : 'English')

// `time` is the local HH:MM of the event start ("20:00"). A missing venue is left out rather than printed as a hole.
export function reminderMessage(kind: MessageKind, lang: string | null | undefined, e: MessageEvent, time: string): { title: string; body: string } {
  const L = langOf(lang)
  const name = readableTitle(e.title)
  const venue = (e.location ?? '').trim()
  let body: string
  if (kind === 'day_before') body = DAY_BEFORE[L](name, COMMA[L] + time + (venue ? COMMA[L] + venue : ''))
  else if (kind === 'three_hours') body = THREE_HOURS[L](name, time)
  else if (kind === 'cancelled') body = CANCELLED[L](name)
  else if (kind === 'plan_check') body = PLAN_CHECK[L](name)
  else body = OFF_SALE[L](name)
  return { title: TITLE[kind][L], body }
}
