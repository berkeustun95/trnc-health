const fs = require('fs')
const path = require('path')
const { LANGUAGES, t } = require('../constants/i18n')

// Screen 2 shows a sample of the real push: the strings must be what send-duty-notification sends.
const fn = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'functions', 'send-duty-notification', 'index.ts'), 'utf8')

function literal(name) {
  const m = fn.match(new RegExp(`const ${name}[^=]*=\\s*(\\{[\\s\\S]*?\\n\\})`))
  if (!m) throw new Error(`${name} not found in send-duty-notification/index.ts`)
  return new Function(`return ${m[1]}`)()
}

const TITLES = literal('DUTY_TITLES')
const BODIES = literal('DUTY_BODY_MULTI')
const langs = LANGUAGES.map(l => l.key)

test.each([['DUTY_TITLES', TITLES], ['DUTY_BODY_MULTI', BODIES]])('%s has exactly the app languages', (name, obj) => {
  expect({ name, keys: Object.keys(obj).sort() }).toEqual({ name, keys: [...langs].sort() })
})

test.each(langs)('%s: sample title is the pushed title', lang => {
  const got = t('dutyAlertsSampleTitle', lang)
  if (got !== TITLES[lang]) throw new Error(`${lang} title\n  app:  ${got}\n  push: ${TITLES[lang]}`)
})

test.each(langs)('%s: sample body is the pushed body template', lang => {
  const got = t('dutyAlertsSampleBody', lang)
  if (got !== BODIES[lang]) throw new Error(`${lang} body\n  app:  ${got}\n  push: ${BODIES[lang]}`)
})
