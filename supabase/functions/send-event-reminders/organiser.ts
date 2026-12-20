// send-event-reminders: the organiser-event rules on top of window.ts plan() (Events organiser slice 4), and the "claimed sends → messages" step.
// Pure (no network; push.ts has no remote imports), so organiser_test.ts runs under `deno test`. plan() and messages.ts are untouched.
import { gateApplies, isKnownMinor, toGate, type Gate } from '../_shared/nightlife-rules.ts'
import { readableTitle } from '../send-weekend-digest/digest.ts'
import { onePerToken } from '../send-duty-notification/push.ts'
import { langOf, LANGS, reminderMessage } from './messages.ts'
import { hhmm, hideKind, type EventRow, type Planned } from './window.ts'

export interface OrganiserEventRow extends EventRow { hidden_at: string | null; is_test: boolean | null; is_nightlife: boolean | null }
export interface Recipient { id: string; push_token: string | null; preferred_language: string | null; date_of_birth?: string | null }
export interface Rules { gate: Gate; testers: ReadonlySet<string>; today: string; giseLive?: boolean; giseLiveSince?: string | null }
export interface SkipCounts { skipped_hidden: number; skipped_test: number; skipped_nightlife: number }

// The only sends a hidden event may still make: an organiser event's cancel news, and (Events 2C, server switch live only) a Gişe event's
// plan_check, and its cancelled push when the hide counts as cancelled (kind iptal / gise_iptal). Everything else on a hidden event is dropped.
const hiddenMayStillSend = (s: Planned, e: OrganiserEventRow, rules: Rules): boolean => {
  if (s.kind === 'off_sale' && e.source === 'organizer' && e.status === 'cancelled') return true
  if (!rules.giseLive || e.source !== 'gisekibris') return false
  // A hide from before go-live stays silent (the state function only returns hides at or after live_since; this holds the line for any other row).
  const h = Date.parse(e.hidden_at ?? ''), l = Date.parse(rules.giseLiveSince ?? '')
  if (!Number.isFinite(h) || !Number.isFinite(l) || h < l) return false
  if (s.kind === 'plan_check') return true
  const k = hideKind(e.hidden_reason)
  return s.kind === 'off_sale' && (k === 'iptal' || k === 'gise_iptal')
}

// Hidden: only the cancel/removal news of an organiser event still goes out. Test: testers only. Nightlife: a known minor, while the gate applies to them.
export function filterSends(
  sends: Planned[], eventsById: ReadonlyMap<string, OrganiserEventRow>, profiles: ReadonlyMap<string, Recipient>, rules: Rules,
): { sends: Planned[]; counts: SkipCounts } {
  const counts: SkipCounts = { skipped_hidden: 0, skipped_test: 0, skipped_nightlife: 0 }
  const kept: Planned[] = []
  for (const s of sends) {
    const e = eventsById.get(s.eventId)
    if (!e) { kept.push(s); continue }
    if (e.hidden_at && !hiddenMayStillSend(s, e, rules)) { counts.skipped_hidden++; continue }
    // Fail closed: a hidden Gişe row whose flags are missing counts as test AND nightlife.
    const gh = e.source === 'gisekibris' && !!e.hidden_at
    const isTest = e.is_test == null ? gh : e.is_test, isNight = e.is_nightlife == null ? gh : e.is_nightlife
    if (isTest && !rules.testers.has(s.userId)) { counts.skipped_test++; continue }
    if (isNight && gateApplies(rules.gate, s.userId, rules.testers)
        && isKnownMinor(profiles.get(s.userId)?.date_of_birth, rules.today)) { counts.skipped_nightlife++; continue }
    kept.push(s)
  }
  return { sends: kept, counts }
}

type Lang = typeof LANGS[number]
const CANCEL_TITLE: Record<Lang, string> = {
  English: 'Event cancelled', Turkish: 'Etkinlik iptal edildi', Arabic: 'تم إلغاء الفعالية', Russian: 'Событие отменено',
  Greek: 'Η εκδήλωση ακυρώθηκε', French: 'Événement annulé', Spanish: 'Evento cancelado', German: 'Veranstaltung abgesagt',
  Persian: 'رویداد لغو شد',
}
const CANCEL_BODY: Record<Lang, (title: string) => string> = {
  English: e => `${e} has been cancelled. You were planning to go, so we wanted to let you know.`,
  Turkish: e => `${e} iptal edildi. Gitmeyi planladığın için haber vermek istedik.`,
  Arabic: e => `تم إلغاء ${e}. كان الذهاب ضمن خططك، لذلك أردنا إعلامك.`,
  Russian: e => `Событие «${e}» отменено. У тебя были планы пойти, поэтому сообщаем.`,
  Greek: e => `Η εκδήλωση ${e} ακυρώθηκε. Σκόπευες να πας, γι' αυτό θέλαμε να σε ενημερώσουμε.`,
  French: e => `L'événement ${e} a été annulé. Tu comptais y aller, alors on a voulu te prévenir.`,
  Spanish: e => `${e} se ha cancelado. Tenías pensado ir, así que quisimos avisarte.`,
  German: e => `${e} wurde abgesagt. Du wolltest hingehen, deshalb möchten wir dir Bescheid geben.`,
  Persian: e => `${e} لغو شد. چون قصد رفتن داشتی، خواستیم خبرت کنیم.`,
}
export const CANCEL_DATA = { screen: 'plans' } as const

export function organiserCancelMessage(lang: string | null | undefined, title: string): { title: string; body: string } {
  const L = langOf(lang)
  return { title: CANCEL_TITLE[L], body: CANCEL_BODY[L](readableTitle(title)) }
}

// Claimed reminder sends → push messages, one per phone per (kind, event). Gişe and legacy events: exactly the text and data as before slice 4.
export function buildReminderMessages(
  claimed: Planned[], profiles: ReadonlyMap<string, Recipient>, eventsById: ReadonlyMap<string, EventRow>, signIns: Map<string, number>, giseLive = false,
): unknown[] {
  const groups = new Map<string, { kind: Planned['kind']; eventId: string; people: Recipient[] }>()
  for (const c of claimed) {
    const k = `${c.kind}|${c.eventId}`
    const g = groups.get(k) ?? { kind: c.kind, eventId: c.eventId, people: [] }
    g.people.push(profiles.get(c.userId)!)
    groups.set(k, g)
  }
  const messages: unknown[] = []
  for (const g of groups.values()) {
    const e = eventsById.get(g.eventId)
    if (!e) continue
    const time = hhmm(new Date(e.start_date))
    const lat = e.latitude == null ? NaN : Number(e.latitude), lng = e.longitude == null ? NaN : Number(e.longitude)
    const cancelled = g.kind === 'off_sale' && e.source === 'organizer'
    const hiddenGise = giseLive && e.source === 'gisekibris' && !!(e as Partial<OrganiserEventRow>).hidden_at
    const toPlans = cancelled || g.kind === 'plan_check' || (g.kind === 'off_sale' && hiddenGise)
    const data: Record<string, unknown> = toPlans ? { ...CANCEL_DATA } : g.kind === 'three_hours'
      ? { screen: 'event_directions', event_id: e.id, ...(Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : {}) }
      : { screen: 'event', event_id: e.id }
    for (const p of onePerToken(g.people as { id: string; push_token: string | null; preferred_language: string | null }[], signIns)) {
      const text = cancelled ? organiserCancelMessage(p.preferred_language, e.title) : reminderMessage(giseLive && g.kind === 'off_sale' ? 'cancelled' : g.kind, p.preferred_language, e, time)
      messages.push({ to: p.push_token, ...text, data, sound: 'default', channelId: 'default' })
    }
  }
  return messages
}

// The two once-per-run reads the rules need. A failed (or short) read of either is a failed events read: no guessing who is a tester.
export async function readRules(supabase: any, today: string): Promise<{ rules: Rules | null; error: string | null }> {
  const { data: s, error: sErr } = await supabase.from('event_admin_settings').select('nightlife_gate').eq('id', true).maybeSingle()
  if (sErr) return { rules: null, error: sErr.message }
  const { data, error, count } = await supabase.from('event_testers').select('user_id', { count: 'exact' }).order('user_id').limit(1000)
  if (error) return { rules: null, error: error.message }
  const rows = (data ?? []) as { user_id: string }[]
  if (count != null && count > rows.length) return { rules: null, error: 'event_testers read short' }
  return { rules: { gate: toGate(s?.nightlife_gate), testers: new Set(rows.map(r => r.user_id)), today }, error: null }
}
