// #841: the organiser cancel-event confirm. The red "Etkinliği iptal et" is a full-width stacked action, and its dismiss is uiNevermind
// ("Vazgeç", the guest sign-out's label), never a "cancel" word that could be read as cancelling the event.
const fs = require('fs')
const path = require('path')
const { t, LANGUAGES } = require('../constants/i18n')

const FILES = ['screens/EventFormScreen.js', 'components/events/OrganiserRowActions.js']

// The ConfirmDialog element whose title is evOrgCancelAsk, from "<ConfirmDialog" to its closing "/>".
function cancelDialog(file) {
  const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
  const at = src.indexOf("title={t('evOrgCancelAsk'")
  if (at < 0) throw new Error(`${file}: no ConfirmDialog with title evOrgCancelAsk`)
  const start = src.lastIndexOf('<ConfirmDialog', at)
  const end = src.indexOf('/>', at)
  return src.slice(start, end)
}

describe.each(FILES)('%s cancel confirm', file => {
  const d = cancelDialog(file)
  test('dismiss is uiNevermind', () => expect(d).toContain("cancelLabel={t('uiNevermind', lang)}"))
  test('one stacked danger action labelled evOrgCancelEvent', () => {
    expect(d).toMatch(/actions=\{\[\{\s*label: t\('evOrgCancelEvent', lang\), variant: 'danger'/)
    expect(d).not.toContain('confirmLabel=')
  })
})

test('uiNevermind is "Vazgeç" in Turkish and never a cancel word', () => {
  expect(t('uiNevermind', 'Turkish')).toBe('Vazgeç')
  const langs = LANGUAGES.map(l => l.key)
  expect(langs).toHaveLength(9)
  for (const lang of langs) {
    const v = t('uiNevermind', lang)
    expect(v).toBeTruthy()
    expect(v).not.toBe(t('evOrgCancelEvent', lang))
    expect(v.toLowerCase()).not.toMatch(/iptal|cancel|annul|cancelar|отмен|ακύρ|absagen|abbrechen|لغو|إلغاء/)
  }
})
