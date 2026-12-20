// Test helper: an in-memory PostgREST-like client. It applies eq / in / is / not-is-null for real and treats every other filter as a no-op,
// so a test can prove a hidden row is removed by the query itself (not by later code).
export function fakeClient(tables: Record<string, any[]>, rpcs: Record<string, () => { data?: any; error?: { code: string } | null }> = {}) {
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])]
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => { rows = rows.filter(r => r[c] === v); return q },
      in: (c: string, v: unknown[]) => { rows = rows.filter(r => v.includes(r[c])); return q },
      is: (c: string, v: null) => { rows = rows.filter(r => (r[c] ?? null) === v); return q },
      not: (c: string, op: string, v: null) => { if (op === 'is' && v === null) rows = rows.filter(r => r[c] != null); return q },
      gt: () => q, gte: () => q, lt: () => q, lte: () => q, or: () => q, order: () => q, limit: () => q,
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      then: (res: any, rej: any) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(res, rej),
    }
    return q
  }
  const rpc = (name: string) => Promise.resolve(rpcs[name] ? { data: null, error: null, ...rpcs[name]() } : { data: null, error: { code: 'PGRST202' } })
  return { from, rpc }
}
