// event_push_tokens (20261318) holds the address of people who said yes to EVENT REMINDERS ONLY. It is a consent boundary: only
// send-event-reminders (event_address.ts) may reference it, and only for messages about events the person is going to.
// deno test --allow-read supabase/functions/send-event-reminders/event_token_scope_test.ts
const FUNCS = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
async function* ts(dir: string): AsyncGenerator<string> {
  for await (const e of Deno.readDir(dir)) {
    const p = `${dir}/${e.name}`
    if (e.isDirectory) yield* ts(p)
    else if (/\.(ts|mjs|js)$/.test(e.name) && !/_test\.ts$/.test(e.name)) yield p
  }
}

Deno.test('no function other than send-event-reminders references event_push_tokens', async () => {
  const hits: string[] = []
  let scanned = 0
  for await (const d of Deno.readDir(FUNCS)) {
    if (!d.isDirectory || d.name === 'send-event-reminders') continue
    for await (const f of ts(`${FUNCS}/${d.name}`)) {
      scanned++
      if (/event_push_tokens/.test(await Deno.readTextFile(f))) hits.push(f.slice(FUNCS.length + 1))
    }
  }
  if (scanned < 20) throw new Error(`only ${scanned} files scanned: the guard is not looking at the functions`)
  if (hits.length) throw new Error(`reads the event-only address: ${hits.join(', ')}`)
})

Deno.test('inside send-event-reminders only event_address.ts reads it, and index.ts overlays before filtering and claiming (positive control)', async () => {
  const own = `${FUNCS}/send-event-reminders`
  const readers: string[] = []
  for await (const f of ts(own)) if (/event_push_tokens/.test(await Deno.readTextFile(f))) readers.push(f.slice(own.length + 1))
  if (readers.join() !== 'event_address.ts') throw new Error(`readers: ${readers.join(', ') || '(none)'}`)
  const idx = await Deno.readTextFile(`${own}/index.ts`)
  const at = idx.indexOf('overlayEventAddresses(supabase')
  if (at < 0 || at > idx.indexOf('filterSends(planned.sends') || at > idx.indexOf("from('event_reminder_sends')")) throw new Error('index.ts does not overlay before filtering and claiming')
})
