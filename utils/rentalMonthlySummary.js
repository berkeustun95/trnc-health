// The monthly numbers message an admin sends a rental firm (components/AdminRentalMonthly.js). It goes to the firm, so it is
// fixed Turkish text, not UI i18n. An honest report: zeros are shown as 0. No "kiralama" and no "kayıt" (a QR scan is a scan).
const MONTHS_TR = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık']

// 'YYYY-MM-DD' -> 'Kasım 2026', read from the string so no time zone can move it to another month.
export function turkishMonth(month) {
  const m = /^(\d{4})-(\d{2})/.exec(String(month ?? ''))
  const name = m ? MONTHS_TR[Number(m[2]) - 1] : null
  return name ? `${name} ${m[1]}` : ''
}

const n = v => (Number.isFinite(Number(v)) && v != null ? Number(v) : 0)

export function rentalMonthlyMessage(row) {
  return [
    row?.name ? `Merhaba ${row.name},` : 'Merhaba,',
    `ADA'daki sayfanızın ${turkishMonth(row?.month)} özeti:`,
    `• Görüntülenme: ${n(row?.page_views)}`,
    `• Arama: ${n(row?.calls)}`,
    `• WhatsApp talebi: ${n(row?.whatsapp_requests)}`,
    `• QR taraması: ${n(row?.qr_scans)}`,
    'Teşekkürler, ADA',
  ].join('\n')
}

// wa.me wants the international number, digits only: a local 0533… gets 90, a leading 00 is dropped. WhatsApp first, phone
// second, null when neither has digits.
export function rentalWhatsAppLink(row, text) {
  for (const raw of [row?.whatsapp, row?.phone]) {
    let d = String(raw ?? '').replace(/\D/g, '')
    if (!d) continue
    if (d.startsWith('00')) d = d.slice(2)
    else if (d.startsWith('0')) d = `90${d.slice(1)}`
    return `https://wa.me/${d}?text=${encodeURIComponent(text)}`
  }
  return null
}
