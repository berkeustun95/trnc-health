import { turkishMonth, rentalMonthlyMessage, rentalWhatsAppLink } from '../utils/rentalMonthlySummary'

const row = { name: 'Aksoy Rent a Car', month: '2026-11-01', page_views: 120, calls: 7, whatsapp_requests: 3, qr_scans: 2 }

describe('turkishMonth', () => {
  test('all twelve months in Turkish, from the date string with no time zone shift', () => {
    const names = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık']
    names.forEach((n, i) => expect(turkishMonth(`2027-${String(i + 1).padStart(2, '0')}-01`)).toBe(`${n} 2027`))
  })
  test('an unreadable month is an empty string', () => { expect(turkishMonth(null)).toBe(''); expect(turkishMonth('x')).toBe('') })
})

describe('rentalMonthlyMessage', () => {
  test('names the firm, the month and the four counts', () => {
    const m = rentalMonthlyMessage(row)
    expect(m).toContain('Aksoy Rent a Car')
    expect(m).toContain('Kasım 2026')
    expect(m).toContain('Görüntülenme: 120')
    expect(m).toContain('Arama: 7')
    expect(m).toContain('WhatsApp talebi: 3')
    expect(m).toContain('QR taraması: 2')
  })
  test('an empty name greets without a stray space', () => {
    expect(rentalMonthlyMessage({ ...row, name: '' }).split('\n')[0]).toBe('Merhaba,')
  })
  test('zeros and missing counts are shown as 0', () => {
    const m = rentalMonthlyMessage({ ...row, page_views: 0, calls: null, whatsapp_requests: undefined, qr_scans: 0 })
    expect(m).toContain('Görüntülenme: 0')
    expect(m).toContain('Arama: 0')
    expect(m).toContain('WhatsApp talebi: 0')
    expect(m).toContain('QR taraması: 0')
  })
  test('never says rental or sign-up words', () => {
    expect(rentalMonthlyMessage(row)).not.toMatch(/kirala|rental|kayıt|sign/i)
  })
})

describe('rentalWhatsAppLink', () => {
  test('digits only, text URL-encoded', () => {
    const link = rentalWhatsAppLink({ whatsapp: '+90 533 123-45 67' }, 'Merhaba Şükrü & Ali\nTamam')
    expect(link).toBe(`https://wa.me/905331234567?text=${encodeURIComponent('Merhaba Şükrü & Ali\nTamam')}`)
    expect(link).not.toContain(' ')
  })
  test('falls back to the phone when there is no WhatsApp number', () => {
    expect(rentalWhatsAppLink({ whatsapp: '  ', phone: '+90 392 111 22 33' }, 'a')).toBe('https://wa.me/903921112233?text=a')
  })
  test('a local 0-prefixed number gets the 90 country code; 00 is dropped', () => {
    expect(rentalWhatsAppLink({ whatsapp: '0533 123 45 67' }, 'a')).toContain('wa.me/905331234567')
    expect(rentalWhatsAppLink({ whatsapp: '0090 533 123 45 67' }, 'a')).toContain('wa.me/905331234567')
  })
  test('null when neither number has digits', () => {
    expect(rentalWhatsAppLink({}, 'a')).toBeNull()
    expect(rentalWhatsAppLink({ whatsapp: 'n/a', phone: null }, 'a')).toBeNull()
  })
})
