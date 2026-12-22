// Test fixtures only. Fake numbers, fake ids; nothing here is a real person, number, address or token.
import type { Job } from './template.ts'

export const FAKE_TO = '+905480000000'
export const FAKE_CUSTOMER = '+447700900123'

export function bodyText(n: number): string {
  const items = Array.from({ length: n }, (_, i) => `• {{${i + 2}}}`).join('\n')
  return `ADA üzerinden yeni sipariş.\n\nSipariş No: {{1}}\n\n${items}\n\nToplam: {{${n + 2}}}\nTeslimat: {{${n + 3}}}\nMüşteri telefonu: {{${n + 4}}}\nNot: {{${n + 5}}}\n\nFiyatlar ADA menüsündendir, değişiklik olabilir.`
}

export function template(n: number, o: Record<string, unknown> = {}) {
  return {
    name: `ada_siparis_${n}`, status: 'APPROVED', category: 'UTILITY', language: 'tr',
    components: [
      { type: 'HEADER', format: 'TEXT', text: 'Yeni sipariş' },
      { type: 'BODY', text: bodyText(n) },
      { type: 'FOOTER', text: 'Bu numaraya yazılan mesajlar okunmaz, müşteriyi arayın.' },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Siparişi aldık' }, { type: 'URL', text: 'Siparişi aç', url: 'https://getadaapp.com/o/{{1}}' }] },
    ],
    ...o,
  }
}

export function job(nItems: number, o: Partial<Job> = {}): Job {
  return {
    send_id: 41, attempt: 1, order_code: 'K7QM-2XPA', currency: 'TRY', total: 640, fulfilment: 'pickup', to: FAKE_TO, phone: FAKE_CUSTOMER, note: null, delivery: null,
    lines: Array.from({ length: nItems }, (_, i) => ({ item_id: i + 1, name: `Örnek Yemek ${i + 1}`, qty: 2, unit_price: 100 + i })),
    ...o,
  }
}

export const DELIVERY = {
  kind: 'home', name: null, street: 'Örnek Sokak', building: 'No 4', district: 'Örnek Mahalle', floor: '2', flat: '5',
  directions: 'Mavi kapı, zile iki kez basın', call_phone: '+905490000000', lat: 35.17912, lng: 33.35744,
}
