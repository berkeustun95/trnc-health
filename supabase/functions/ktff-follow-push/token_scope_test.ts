// The match-only token (ktff_follow_settings.push_token, 20261283) belongs to Canlı Skor follow pushes ALONE. No other function may read the
// table or the column; duty, Friday, event reminders and admin push keep reading profiles.push_token only.
// deno test --allow-read supabase/functions/ktff-follow-push/token_scope_test.ts
const FUNCS = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
async function* ts(dir: string): AsyncGenerator<string> {
  for await (const e of Deno.readDir(dir)) {
    const p = `${dir}/${e.name}`
    if (e.isDirectory) yield* ts(p)
    else if (/\.(ts|mjs|js)$/.test(e.name) && !/_test\.ts$/.test(e.name)) yield p
  }
}

Deno.test('no function other than ktff-follow-push reads ktff_follow_settings or push_lang', async () => {
  const hits: string[] = []
  let scanned = 0
  for await (const d of Deno.readDir(FUNCS)) {
    if (!d.isDirectory || d.name === 'ktff-follow-push') continue
    for await (const f of ts(`${FUNCS}/${d.name}`)) {
      scanned++
      const src = await Deno.readTextFile(f)
      if (/ktff_follow_settings|push_lang/.test(src)) hits.push(f)
    }
  }
  if (scanned < 20) throw new Error(`only ${scanned} files scanned: the guard is not looking at the functions`)
  if (hits.length) throw new Error(`reads the match-only token: ${hits.join(', ')}`)
})

Deno.test('the four other senders still take their recipients from profiles.push_token (positive control)', async () => {
  for (const fn of ['send-duty-notification', 'send-weekend-digest', 'send-event-reminders', 'admin-push']) {
    const src = await Deno.readTextFile(`${FUNCS}/${fn}/index.ts`)
    if (!/from\('profiles'\)\.select\('id, push_token, preferred_language[,']/.test(src)) throw new Error(`${fn}: no profiles push_token read found`)
  }
})
