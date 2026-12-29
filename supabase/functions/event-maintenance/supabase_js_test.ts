// deno test --allow-read --allow-env --allow-net supabase/functions/event-maintenance/supabase_js_test.ts
// Loads the SAME pinned supabase-js that index.ts imports (from esm.sh, so this one needs the network) and reads the request its
// move() sends: a supabase-js that ignored destinationBucket would "move" a file inside the public bucket.
const src = await Deno.readTextFile(new URL('./index.ts', import.meta.url))

Deno.test('the pinned supabase-js sends destinationBucket on move', async () => {
  const pin = src.match(/from '(https:\/\/esm\.sh\/@supabase\/supabase-js@\d+\.\d+\.\d+)'/)?.[1]
  if (!pin) throw new Error('index.ts must import an exact supabase-js version')
  const { createClient } = await import(pin)
  const sent: { url: string; body: Record<string, unknown> }[] = []
  const fakeFetch = (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    return Promise.resolve(new Response('{"message":"ok"}', { status: 200, headers: { 'content-type': 'application/json' } }))
  }
  const c = createClient('http://fake.local', 'k', { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: fakeFetch } })
  const { error } = await c.storage.from('event-images').move('a/1.jpg', 'b/1.jpg', { destinationBucket: 'event-submissions' })
  const want = { bucketId: 'event-images', sourceKey: 'a/1.jpg', destinationKey: 'b/1.jpg', destinationBucket: 'event-submissions' }
  if (error || sent.length !== 1 || !sent[0].url.endsWith('/storage/v1/object/move') || JSON.stringify(sent[0].body) !== JSON.stringify(want)) {
    throw new Error(`unexpected request: ${JSON.stringify(sent)}`)
  }
})
