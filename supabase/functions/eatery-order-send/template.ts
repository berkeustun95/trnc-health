// The values of an ada_siparis_<n> template, built from one claimed send. Pure: no network, no logging.
// Template (Berke-approved wording, vault 2026-12-22_whatsapp-order-templates-DRAFT.md): {{1}} code, {{2..n+1}} item lines,
// {{n+2}} total, {{n+3}} Teslimat, {{n+4}} customer phone, {{n+5}} note. Meta refuses a value with a line break, a tab or 4+ spaces in a
// row, an empty value, and a body over 1,024 characters. Ours: one line, any run of whitespace becomes one space, never empty, and the
// body (the fetched template text with our values put in) is kept at or under 1,024 by shortening the delivery line first, then the
// item lines, then the note. The code and the customer phone are never shortened.
export const MAX_TEMPLATE_ITEMS = 5   // ada_siparis_6 was rejected by Meta (2026-12-26); Berke: template 5 carries the rest
export const BODY_MAX = 1024
export const TEMPLATE_LANG = 'tr'
export const templateName = (n: number) => `ada_siparis_${n}`

// Same text as MAPS_LINK_FORMAT in constants/eatery.js (a test compares the two files).
export const MAPS_LINK_FORMAT = 'https://www.google.com/maps/search/?api=1&query={lat},{lng}'

export interface Delivery {
  kind?: string | null; name?: string | null; street?: string | null; building?: string | null; district?: string | null
  floor?: string | null; flat?: string | null; directions?: string | null; call_phone?: string | null; lat?: number | null; lng?: number | null
}
export interface OrderLine { name?: unknown; qty?: unknown; unit_price?: unknown; detail?: unknown }
export interface Job {
  send_id: number; attempt?: number; order_code: string; lines: OrderLine[]; total: number | string; currency?: string | null
  fulfilment?: string | null; to: string; phone: string; note?: string | null; delivery?: Delivery | null
}

export function oneLine(v: unknown): string {
  return String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
}

// A shortened item line ends with this (Berke 2026-12-26): the kitchen sees the list is cut and opens the order for all of it.
export const MORE = ' … tamamı için Siparişi aç'
function cutItem(s: string, max: number): string {
  const base = s.endsWith(MORE) ? s.slice(0, -MORE.length) : s
  return [...base].slice(0, Math.max(1, max - [...MORE].length)).join('').trimEnd() + MORE
}

export function shorten(s: string, max: number): string {
  const cp = [...s]
  if (cp.length <= max) return s
  return cp.slice(0, Math.max(1, max - 1)).join('').trimEnd() + '…'
}

// "1.240,00 TL" (the order message is always Turkish; same format as formatTl in constants/eatery.js), integer cents.
export function money(amount: unknown, currency?: string | null): string {
  const cents = Math.round(Number(amount) * 100)
  if (!Number.isFinite(cents)) return '—'
  const abs = Math.abs(cents)
  const lira = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  const cur = !currency || currency === 'TRY' ? 'TL' : oneLine(currency)
  return `${cents < 0 ? '-' : ''}${lira},${String(abs % 100).padStart(2, '0')} ${cur}`
}

export function itemLine(l: OrderLine, currency?: string | null): string | null {
  const qty = Number(l.qty)
  const name = oneLine(l.name)
  const price = Number(l.unit_price)
  if (!Number.isInteger(qty) || qty < 1 || !name || !Number.isFinite(price)) return null
  const detail = oneLine(l.detail)
  return `${qty} × ${name}${detail ? ` — ${detail}` : ''} — ${money(qty * price, currency)}`
}

// 6+ items: line 5 = "<5th item> · +K ürün daha: <the rest joined with ' · '>", K = how many are joined.
export function fitItemLines(items: string[]): string[] {
  if (items.length <= MAX_TEMPLATE_ITEMS) return items
  const head = items.slice(0, MAX_TEMPLATE_ITEMS - 1)
  const rest = items.slice(MAX_TEMPLATE_ITEMS)
  return [...head, `${items[MAX_TEMPLATE_ITEMS - 1]} · +${rest.length} ürün daha: ${rest.join(' · ')}`]
}

export function formatCustomerPhone(e164: string): string {
  const m = /^\+90(\d{3})(\d{3})(\d{2})(\d{2})$/.exec(e164)
  return m ? `+90 ${m[1]} ${m[2]} ${m[3]} ${m[4]}` : e164
}

const validPin = (lat: unknown, lng: unknown): lat is number =>
  typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
const buildingNo = (v: string) => v.replace(/^no\b[\s.:]*/i, '') || v

// The Teslimat value in shrinking variants: the first that fits wins. The map link outlives everything but the address itself.
export function deliveryVariants(fulfilment: string | null | undefined, d: Delivery | null | undefined): string[] {
  if (fulfilment !== 'delivery' || !d) return ['Gel-al']
  const kind = d.kind === 'home' ? 'Ev' : d.kind === 'work' ? 'İş' : oneLine(d.name)
  const street = oneLine(d.street), building = buildingNo(oneLine(d.building)), district = oneLine(d.district)
  const floor = oneLine(d.floor), flat = oneLine(d.flat)
  const addr = [`${street} No ${building}`, floor && `Kat ${floor}`, flat && `Daire ${flat}`, district].filter(Boolean).join(', ')
  const head = `Adrese teslim — ${kind ? `${kind}: ` : ''}`
  const call = oneLine(d.call_phone)
  const callSeg = call ? `Teslimatta aranacak: ${call}` : ''
  const tarif = oneLine(d.directions)
  const pin = validPin(d.lat, d.lng)
  const link = pin ? MAPS_LINK_FORMAT.replace('{lat}', () => (d.lat as number).toFixed(5)).replace('{lng}', () => (d.lng as number).toFixed(5)) : ''
  const koord = pin ? `Koordinat: ${(d.lat as number).toFixed(5)}, ${(d.lng as number).toFixed(5)}` : ''
  const join = (parts: string[]) => head + parts.filter(Boolean).join(' · ')
  const konum = link ? `Konum: ${link}` : ''
  const out = [
    join([addr, callSeg, tarif && `Tarif: ${tarif}`, konum, koord]),
    join([addr, callSeg, tarif && `Tarif: ${tarif}`, konum]),
    join([addr, callSeg, tarif && `Tarif: ${shorten(tarif, 40)}`, konum]),
    join([addr, callSeg, konum]),
    join([shorten(addr, 80), callSeg, konum]),
    join([shorten(addr, 40), konum]),
  ]
  return out.filter((v, i) => out.indexOf(v) === i)
}

export function renderBody(text: string, params: string[]): string {
  return text.replace(/\{\{(\d+)\}\}/g, (_m, k) => params[Number(k) - 1] ?? '')
}

export interface Built {
  template: string
  params: string[]       // body parameters, {{1}}..{{n+5}}
  code: string           // URL button parameter (the raw order code)
  payload: string        // quick-reply button payload
  bodyLength: number
}
export type BuildResult = { ok: true; value: Built } | { ok: false; reason: string }

const CODE_RE = /^[A-Za-z0-9-]{3,20}$/

// bodyText = the BODY text of the template as Meta returned it. Returns the parameters, fitted into BODY_MAX.
export function buildParams(job: Job, bodyText: string): BuildResult {
  const code = oneLine(job.order_code)
  if (!CODE_RE.test(code)) return { ok: false, reason: 'bad_job' }
  const phone = oneLine(job.phone)
  if (!phone) return { ok: false, reason: 'bad_job' }
  if (!Array.isArray(job.lines) || job.lines.length === 0) return { ok: false, reason: 'bad_job' }
  const lines: string[] = []
  for (const l of job.lines) {
    const t = itemLine(l ?? {}, job.currency)
    if (t === null) return { ok: false, reason: 'bad_job' }
    lines.push(t)
  }
  if (job.fulfilment !== 'pickup' && !(job.fulfilment === 'delivery' && job.delivery)) return { ok: false, reason: 'bad_job' }
  const items = fitItemLines(lines)
  const n = items.length
  const total = money(job.total, job.currency)
  const variants = deliveryVariants(job.fulfilment, job.delivery)
  let note = oneLine(job.note) || '—'
  const assemble = (delivery: string): string[] => [code, ...items, total, delivery, formatCustomerPhone(phone), note]
  const fits = (p: string[]) => renderBody(bodyText, p).length <= BODY_MAX

  let params = assemble(variants[0])
  for (const v of variants) {
    params = assemble(v)
    if (fits(params)) break
  }
  const MIN_ITEM = 30
  for (let guard = 0; guard < 500 && !fits(params); guard++) {
    const excess = renderBody(bodyText, params).length - BODY_MAX
    let longest = -1
    for (let i = 1; i <= n; i++) if (params[i].length > MIN_ITEM && (longest < 0 || params[i].length > params[longest].length)) longest = i
    if (longest < 0) break
    const cut = Math.min(excess, params[longest].length - MIN_ITEM)
    params[longest] = cutItem(params[longest], [...params[longest]].length - cut)
  }
  if (!fits(params)) {
    note = shorten(note, 20)
    params[params.length - 1] = note
  }
  if (!fits(params)) return { ok: false, reason: 'too_long' }
  const bad = params.findIndex(p => p === '' || /[\n\r\t]/.test(p) || / {2,}/.test(p))
  if (bad >= 0) return { ok: false, reason: 'bad_param' }
  return {
    ok: true,
    value: { template: templateName(n), params, code, payload: `s:${job.send_id}`, bodyLength: renderBody(bodyText, params).length },
  }
}
