// send-weekend-digest: which events and which version each recipient gets (Events organiser slice 4). Pure apart from the injected guest lookup,
// no remote imports, so rules_test.ts runs under `deno test`. digest.ts is untouched.
import { onePerToken } from '../send-duty-notification/push.ts'
import { gateApplies, isKnownMinor, type Gate } from '../_shared/nightlife-rules.ts'
import { digestMessage, inWindow, type DigestEvent, type DigestPlace } from './digest.ts'

export interface RuleEvent extends DigestEvent { is_test: boolean | null; hidden_at: string | null; is_nightlife: boolean | null }
export interface Candidate {
  id: string; push_token: string | null; preferred_language: string | null
  date_of_birth: string | null; nightlife_confirmed_at: string | null
}

// One digest for all: test events and hidden events are never listed; then the weekend window as before.
export const digestEvents = (rows: RuleEvent[], w: { from: Date; to: Date }): RuleEvent[] =>
  rows.filter(e => !e.is_test && !e.hidden_at).filter(e => inWindow(e, w))

export const MAX_GUEST_LOOKUPS = 3000

// Who gets the nightlife-free version. Only people the gate applies to are considered: a known minor; no date of birth and not confirmed (a guest has
// neither); an adult who has not confirmed is looked up once (a guest is nightlife-free, any lookup error too: fail closed). A confirmed account cannot be
// a guest (confirm_nightlife_age refuses guests), so it is never looked up. Gate off: nobody, and no lookup at all.
export async function nightlifeFreeIds(
  people: Candidate[], o: { gate: Gate; testers: ReadonlySet<string>; today: string; isGuest: (id: string) => Promise<boolean>; concurrency?: number; maxLookups?: number },
): Promise<{ free: Set<string>; lookups: number }> {
  const free = new Set<string>()
  const lookup: string[] = []
  for (const p of people) {
    if (!gateApplies(o.gate, p.id, o.testers)) continue
    if (p.date_of_birth) {
      if (isKnownMinor(p.date_of_birth, o.today)) free.add(p.id)
      else if (!p.nightlife_confirmed_at) lookup.push(p.id)
    } else if (!p.nightlife_confirmed_at) free.add(p.id)
  }
  const max = o.maxLookups ?? MAX_GUEST_LOOKUPS
  for (const id of lookup.slice(max)) free.add(id)
  const todo = lookup.slice(0, max)
  let next = 0
  const worker = async () => {
    while (next < todo.length) {
      const id = todo[next++]
      let guest = true
      try { guest = await o.isGuest(id) } catch { guest = true }
      if (guest) free.add(id)
    }
  }
  await Promise.all(Array.from({ length: Math.min(o.concurrency ?? 5, todo.length) }, worker))
  return { free, lookups: todo.length }
}

// The message per recipient (null = no row and no push: the nightlife-free list is empty).
export async function planDigest(i: {
  events: RuleEvent[]; people: Candidate[]; place: DigestPlace | null
  gate: Gate; testers: ReadonlySet<string>; today: string; isGuest: (id: string) => Promise<boolean>
}): Promise<{ messages: Map<string, { title: string; body: string } | null>; nightlifeFreeEvents: number; nightlifeFreeRecipients: number; guestLookups: number; free: Set<string> }> {
  const calm = i.events.filter(e => !e.is_nightlife)
  const { free, lookups } = await nightlifeFreeIds(i.people, { gate: i.gate, testers: i.testers, today: i.today, isGuest: i.isGuest })
  const messages = new Map<string, { title: string; body: string } | null>()
  for (const p of i.people) {
    const list = free.has(p.id) ? calm : i.events
    messages.set(p.id, list.length ? digestMessage(p.preferred_language || 'English', list, i.place) : null)
  }
  return { messages, nightlifeFreeEvents: calm.length, nightlifeFreeRecipients: free.size, guestLookups: lookups, free }
}

// One push per token. Where ANY weekend_digest account on a token is nightlife-free, that phone gets the nightlife-free version (language from the account
// onePerToken picks); an empty nightlife-free list = no push for it. Otherwise the picked account's own message, exactly as before. `profiles` must be ALL
// weekend_digest profiles, not only those with a row, so a free account whose own list is empty still protects a shared phone.
export function pushPlan<T extends { id: string; push_token: string | null; preferred_language: string | null }>(
  profiles: T[], free: ReadonlySet<string>, lastSignIn: Map<string, number>,
  ownMsg: (id: string) => { title: string; body: string } | null, calmMsg: (lang: string) => { title: string; body: string } | null,
): { to: string; title: string; body: string }[] {
  const freeTokens = new Set<string>()
  for (const p of profiles) if (p.push_token && free.has(p.id)) freeTokens.add(p.push_token)
  const out: { to: string; title: string; body: string }[] = []
  for (const p of onePerToken(profiles, lastSignIn)) {
    const m = freeTokens.has(p.push_token!) ? calmMsg(p.preferred_language || 'English') : ownMsg(p.id)
    if (m) out.push({ to: p.push_token!, ...m })
  }
  return out
}
