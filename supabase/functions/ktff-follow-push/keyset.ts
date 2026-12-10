// PostgREST filter "rows strictly after this one" for a composite key ordered by `keys`: a>x or (a=x and b>y) or ...
// Pure, so keyset_test.ts runs under `deno test`. Values are uuids, integers and the two ledger kinds: nothing needs escaping.
export function afterFilter(row: Record<string, unknown>, keys: string[]): string {
  const alts: string[] = []
  for (let i = 0; i < keys.length; i++) {
    const eq = keys.slice(0, i).map(k => `${k}.eq.${row[k]}`)
    const gt = `${keys[i]}.gt.${row[keys[i]]}`
    alts.push(eq.length ? `and(${[...eq, gt].join(',')})` : gt)
  }
  return alts.join(',')
}
