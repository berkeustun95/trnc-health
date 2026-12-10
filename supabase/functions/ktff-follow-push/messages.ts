// ktff-follow-push: what each push says, in the nine app languages (full English names, as profiles.preferred_language holds
// them). Pure, so messages_test.ts runs under `deno test`. Unknown or empty language -> English.
// WORDING RULES (Berke, 2026-12-10): never "canlı" / live, goal, half-time (we only know a stored KTFF result, not the minute);
// results say "Maç sonucu" and name the source KTFF; Turkish is informal ("sen"). Team names: Turkish -> *_tr, every other
// language -> *_en, falling back to the other one. TRNC football only.
import { trTimeAt } from '../_shared/tr-time-suffix.mjs'
import { localParts, ymd } from '../send-event-reminders/window.ts'

export const LANGS = ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian'] as const
export type Lang = typeof LANGS[number]
export const langOf = (lang: string | null | undefined): Lang => ((LANGS as readonly string[]).includes(lang ?? '') ? lang as Lang : 'English')

export interface MsgFixture {
  home_team_tr: string | null
  home_team_en: string | null
  away_team_tr: string | null
  away_team_en: string | null
  home_score?: string | null
  away_score?: string | null
  // for the match day on a later-day result (Berke, 2026-12-10); both optional so a fixture without them just shows no day
  kickoff_at?: string | null
  match_local?: string | null
}
export interface Message { title: string; body: string }

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
export function teamName(lang: Lang, tr: string | null, en: string | null): string {
  const a = clean(tr), b = clean(en)
  return (lang === 'Turkish' ? a || b : b || a) || '—'
}
const sides = (L: Lang, f: MsgFixture) => ({ h: teamName(L, f.home_team_tr, f.home_team_en), a: teamName(L, f.away_team_tr, f.away_team_en) })
// Arabic and Persian: keep the digits of a score in left-to-right order inside right-to-left text.
const LRM = '\u200E'
const scoreOf = (L: Lang, f: MsgFixture) => {
  const s = `${clean(f.home_score)}–${clean(f.away_score)}`
  return L === 'Arabic' || L === 'Persian' ? `${LRM}${s}${LRM}` : s
}

// ── Match day on a result that arrives on a LATER day (Berke, 2026-12-10, option A) ────────────────────────────────────
// Match day = the Famagusta date of kickoff_at; for KTFF's 00:00 placeholder (match_local ends " 00:00") the match_local date.
// "Later" = the Famagusta date at SEND time (`sentAt`, passed in: no hidden clock here) is after the match day.
// Single result: the day goes on the TITLE ("Cumartesi · Maç sonucu (KTFF)"), so title + ": " + body reads as Berke wrote it.
// Combined results (3+): the combined title is unchanged; the day is prefixed to the BODY's first-match line only, and only
// when that first match is a later-day one ("Cumartesi · Çetinkaya 2–1 X ve 2 maç daha"). Reminders never get a day.
const DAY_LOCALE: Record<Lang, string> = {
  English: 'en', Turkish: 'tr', Arabic: 'ar', Russian: 'ru', Greek: 'el', French: 'fr', Spanish: 'es', German: 'de', Persian: 'fa',
}
const PLACEHOLDER = /^(\d{4})-(\d{2})-(\d{2}) 00:00/
const matchDay = (f: MsgFixture): string | null => {
  const m = PLACEHOLDER.exec(f.match_local ?? '')
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  const t = Date.parse(f.kickoff_at ?? '')
  if (Number.isFinite(t)) { const l = localParts(new Date(t)); return ymd(l.y, l.m, l.d) }
  const d = /^(\d{4}-\d{2}-\d{2}) /.exec(f.match_local ?? '')
  return d ? d[1] : null
}
// '' when the result is not on a later day (or the day cannot be known).
export function laterDayName(lang: string | null | undefined, f: MsgFixture, sentAt: Date | null | undefined): string {
  const day = matchDay(f)
  if (!day || !sentAt || !Number.isFinite(sentAt.getTime())) return ''
  const n = localParts(sentAt)
  if (ymd(n.y, n.m, n.d) <= day) return ''
  const loc = DAY_LOCALE[langOf(lang)]
  const [y, mo, d] = day.split('-').map(Number)
  const name = new Intl.DateTimeFormat(loc, { timeZone: 'UTC', weekday: 'long' }).format(new Date(Date.UTC(y, mo - 1, d, 12)))
  return name.charAt(0).toLocaleUpperCase(loc) + name.slice(1)
}
const withDay = (day: string, text: string) => (day ? `${day} · ${text}` : text)

type Pair = (h: string, a: string, t: string) => string
const REMINDER_TITLE: Record<Lang, string> = {
  English: 'Kick-off in about 1 hour', Turkish: 'Maça yaklaşık 1 saat var', Arabic: 'تبدأ المباراة بعد نحو ساعة',
  Russian: 'Матч начнётся примерно через час', Greek: 'Ο αγώνας ξεκινά σε περίπου μία ώρα', French: "Coup d'envoi dans environ 1 heure",
  Spanish: 'El partido empieza en aproximadamente 1 hora', German: 'Anpfiff in etwa 1 Stunde', Persian: 'شروع بازی حدود یک ساعت دیگر',
}
const REMINDER_BODY: Record<Lang, Pair> = {
  English: (h, a, t) => `${h} – ${a}, ${t}.`,
  Turkish: (h, a, t) => `${h} – ${a}, ${trTimeAt(t)} başlıyor.`,
  Arabic: (h, a, t) => `${h} – ${a}، الساعة ${t}.`,
  Russian: (h, a, t) => `${h} – ${a}, ${t}.`,
  Greek: (h, a, t) => `${h} – ${a}, ${t}.`,
  French: (h, a, t) => `${h} – ${a}, ${t}.`,
  Spanish: (h, a, t) => `${h} – ${a}, ${t}.`,
  German: (h, a, t) => `${h} – ${a}, ${t} Uhr.`,
  Persian: (h, a, t) => `${h} – ${a}، ساعت ${t}.`,
}
const MOVED_TITLE: Record<Lang, string> = {
  English: 'Kick-off time changed', Turkish: 'Maç saati değişti', Arabic: 'تغيّر موعد المباراة', Russian: 'Время матча изменилось',
  Greek: 'Άλλαξε η ώρα του αγώνα', French: "L'heure du match a changé", Spanish: 'Cambió la hora del partido',
  German: 'Die Anstoßzeit hat sich geändert', Persian: 'ساعت بازی تغییر کرد',
}
const MOVED_BODY: Record<Lang, Pair> = {
  English: (h, a, t) => `${h} – ${a}, new time ${t}.`,
  Turkish: (h, a, t) => `${h} – ${a}, yeni saat ${t}.`,
  Arabic: (h, a, t) => `${h} – ${a}، الموعد الجديد ${t}.`,
  Russian: (h, a, t) => `${h} – ${a}, новое время ${t}.`,
  Greek: (h, a, t) => `${h} – ${a}, νέα ώρα ${t}.`,
  French: (h, a, t) => `${h} – ${a}, nouvelle heure ${t}.`,
  Spanish: (h, a, t) => `${h} – ${a}, nueva hora ${t}.`,
  German: (h, a, t) => `${h} – ${a}, neue Zeit ${t} Uhr.`,
  Persian: (h, a, t) => `${h} – ${a}، ساعت جدید ${t}.`,
}
const RESULT_TITLE: Record<Lang, string> = {
  English: 'Match result (KTFF)', Turkish: 'Maç sonucu (KTFF)', Arabic: 'نتيجة المباراة (KTFF)', Russian: 'Результат матча (KTFF)',
  Greek: 'Αποτέλεσμα αγώνα (KTFF)', French: 'Résultat du match (KTFF)', Spanish: 'Resultado del partido (KTFF)',
  German: 'Spielergebnis (KTFF)', Persian: 'نتیجه بازی (KTFF)',
}
const COMBINED_REMINDER_TITLE: Record<Lang, (n: number) => string> = {
  English: n => `${n} matches coming up`, Turkish: n => `${n} maç yaklaşıyor`, Arabic: n => `${n} ${n <= 10 ? 'مباريات' : 'مباراة'} تقترب`,
  Russian: n => `Скоро матчи: ${n}`, Greek: n => `${n} αγώνες πλησιάζουν`, French: n => `${n} matchs approchent`,
  Spanish: n => `${n} partidos se acercan`, German: n => `${n} Spiele stehen an`, Persian: n => `${n} بازی در راه است`,
}
const FIRST: Record<Lang, string> = {
  English: 'First:', Turkish: 'İlki:', Arabic: 'الأولى:', Russian: 'Первый:', Greek: 'Πρώτος:', French: 'Premier\u00A0:',
  Spanish: 'Primero:', German: 'Zuerst:', Persian: 'اولین:',
}
const COMBINED_RESULT_TITLE: Record<Lang, (n: number) => string> = {
  English: n => `${n} match results (KTFF)`, Turkish: n => `${n} maçın sonucu (KTFF)`, Arabic: n => `نتائج ${n} ${n <= 10 ? 'مباريات' : 'مباراة'} (KTFF)`,
  Russian: n => `Результаты матчей: ${n} (KTFF)`, Greek: n => `Αποτελέσματα ${n} αγώνων (KTFF)`, French: n => `Résultats de ${n} matchs (KTFF)`,
  Spanish: n => `Resultados de ${n} partidos (KTFF)`, German: n => `Ergebnisse von ${n} Spielen (KTFF)`, Persian: n => `نتایج ${n} بازی (KTFF)`,
}
const AND_MORE: Record<Lang, (k: number) => string> = {
  English: k => `and ${k} more`, Turkish: k => `ve ${k} maç daha`, Arabic: k => `و${k} أخرى`, Russian: k => `и ещё ${k}`,
  Greek: k => `και ${k} ακόμη`, French: k => `et ${k} autres`, Spanish: k => `y ${k} más`, German: k => `und ${k} weitere`,
  Persian: k => `و ${k} مورد دیگر`,
}

// `time` is the local HH:MM of the kick-off ("15:00").
export function reminderMessage(lang: string | null | undefined, f: MsgFixture, time: string, moved = false): Message {
  const L = langOf(lang), { h, a } = sides(L, f)
  return moved ? { title: MOVED_TITLE[L], body: MOVED_BODY[L](h, a, time) } : { title: REMINDER_TITLE[L], body: REMINDER_BODY[L](h, a, time) }
}
export function resultMessage(lang: string | null | undefined, f: MsgFixture, sentAt?: Date | null): Message {
  const L = langOf(lang), { h, a } = sides(L, f)
  return { title: withDay(laterDayName(L, f, sentAt), RESULT_TITLE[L]), body: `${h} ${scoreOf(L, f)} ${a}` }
}
// n >= 3 matches; `first` is the one the tap opens.
export function combinedReminderMessage(lang: string | null | undefined, n: number, first: MsgFixture, time: string): Message {
  const L = langOf(lang), { h, a } = sides(L, first)
  return { title: COMBINED_REMINDER_TITLE[L](n), body: `${FIRST[L]} ${REMINDER_BODY[L](h, a, time)}` }
}
export function combinedResultMessage(lang: string | null | undefined, n: number, first: MsgFixture, sentAt?: Date | null): Message {
  const L = langOf(lang), { h, a } = sides(L, first)
  return { title: COMBINED_RESULT_TITLE[L](n), body: withDay(laterDayName(L, first, sentAt), `${h} ${scoreOf(L, first)} ${a} ${AND_MORE[L](n - 1)}`) }
}
