// Check-in history questions, admin side: one function per rpc of supabase/migrations/20261343 and 20261355, and the pure rules
// of Admin → "History questions". Same shape as utils/adminDraw.js: { ok, code, … }, never throws, the client is an argument.
// Nothing here logs: questions, answers and stories go to their rpc and nowhere else.
import { drawErrorCode } from './checkinDraw.js'

// The nine keys of private.question_langs(), in the order the page shows them.
export const LANGS = ['Turkish', 'English', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian']
export const MAIN_LANGS = LANGS.slice(0, 2)
export const RTL_LANGS = ['Arabic', 'Persian']
export const LIMITS = { question: 300, option: 120, story: 1200, note: 1000 }
export const KINDS = ['history', 'look']
export const MIN_QUESTIONS = 2

// ─── Calls ───────────────────────────────────────────────────────────────────

const KNOWN = ['ADMIN_ONLY', 'BAD_SHAPE', 'MISSING_LANGUAGE', 'NOT_VERIFIED', 'PLACE_NOT_FOUND', 'NOT_FOUND', 'STILL_ACTIVE', 'HAS_ATTEMPTS']
// A refusal about one item: an import goes on after it. Anything else stops the run.
const ITEM_REFUSALS = ['BAD_SHAPE', 'MISSING_LANGUAGE', 'NOT_VERIFIED', 'PLACE_NOT_FOUND', 'NOT_FOUND']
// Codes after which a write may or may not have landed.
export const ANSWER_LOST = ['NETWORK', 'UNKNOWN', 'UNREADABLE']
export const CALL_TIMEOUT_MS = 30000

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)

// A request that never answers counts as no connection. It is not cancelled: a write may still land.
async function call(run, read) {
  let timer
  try {
    const late = new Promise(resolve => { timer = setTimeout(resolve, CALL_TIMEOUT_MS, null) })
    const answer = await Promise.race([new Promise(resolve => resolve(run())), late])
    if (answer === null) return { ok: false, code: 'NETWORK' }
    const { data, error, status } = answer
    if (error) return { ok: false, code: drawErrorCode(error, status, KNOWN) }
    const out = read ? read(data) : {}
    return out ? { ok: true, code: null, ...out } : { ok: false, code: 'UNREADABLE' }
  } catch {
    return { ok: false, code: 'UNKNOWN' }
  } finally {
    clearTimeout(timer)
  }
}

const rpc = (client, fn, args, read) => call(() => client.rpc(fn, args), read)

export const loadQuestions = (client, placeId = null) =>
  rpc(client, 'admin_list_checkin_questions', { p_place_id: placeId }, data => {
    const rows = list => Array.isArray(list) && list.every(r => isObject(r) && typeof r.place_id === 'string')
    return isObject(data) && rows(data.questions) && rows(data.stories) ? { questions: data.questions, stories: data.stories } : null
  })

// Read only: no control on this page changes the switch.
export const loadQuestionMode = client =>
  rpc(client, 'admin_get_checkin_parts', undefined, data => {
    const mode = Array.isArray(data?.parts) ? data.parts.find(p => p?.part === 'questions')?.mode : null
    return ['off', 'testers', 'on'].includes(mode) ? { mode } : null
  })

export const loadPlaceNames = (client, ids) =>
  call(() => client.from('places').select('id, name').in('id', ids),
    data => (Array.isArray(data) ? { names: new Map(data.map(p => [String(p.id).toLowerCase(), p.name])) } : null))

export const saveQuestion = (client, question) => rpc(client, 'admin_save_question', { p_question: question })
export const saveStory = (client, story) => rpc(client, 'admin_save_place_story', { p_story: story })
export const setQuestionActive = (client, id, active) => rpc(client, 'admin_set_question_active', { p_id: id, p_active: active })
export const setStoryActive = (client, placeId, active) => rpc(client, 'admin_set_place_story_active', { p_place_id: placeId, p_active: active })
export const deleteQuestion = (client, id) => rpc(client, 'admin_delete_question', { p_id: id })
export const deleteStory = (client, placeId) => rpc(client, 'admin_delete_place_story', { p_place_id: placeId })

const REFUSALS = {
  STILL_ACTIVE: 'It is switched on. Switch it off before deleting it.',
  HAS_ATTEMPTS: 'A real person was already asked this question, so it cannot be deleted. It can only stay off.',
  NOT_FOUND: 'It is no longer there.',
  NOT_VERIFIED: 'It has no checked date. Edit it, add the date and save.',
  MISSING_LANGUAGE: 'A language is missing or blank. All nine are needed.',
  BAD_SHAPE: 'The server refused the text. Check the lengths and that no two options are the same.',
  PLACE_NOT_FOUND: 'That place is no longer in the places list.',
  ADMIN_ONLY: 'Admin access is required.',
  MISSING: 'The database part for this is not installed (the function is missing).',
  NETWORK: 'No connection.',
  UNREADABLE: 'The server answered with something this page cannot read.',
  UNKNOWN: 'Something went wrong.',
}
export const refusalText = code => REFUSALS[code] ?? REFUSALS.UNKNOWN
export const writeErrorText = code =>
  ANSWER_LOST.includes(code) ? `${refusalText(code)} It is not known whether the change was saved.` : refusalText(code)

// ─── Text rules (the server's measures, 20261343) ────────────────────────────

export const textLength = v => [...String(v ?? '')].length // char_length counts code points
export const isBlank = v => !/\S/.test(String(v ?? ''))
const optionKey = v => String(v ?? '').trim().toLowerCase()
// Postgres stores neither a NUL nor half of a surrogate pair.
const unstorable = v => [...v].some(c => c === '\u0000' || (c.length === 1 && c >= '\uD800' && c <= '\uDFFF'))

function textProblem(value, max, what) {
  if (typeof value !== 'string') return `${what} is not text`
  if (isBlank(value)) return `${what} is blank`
  if (textLength(value) > max) return `${what} is too long (${textLength(value)} of ${max})`
  if (unstorable(value)) return `${what} has a character the database cannot store`
  return null
}

function languageProblems(map, max, what) {
  if (!isObject(map)) return [`${what} must be an object with the nine languages`]
  const out = []
  for (const key of Object.keys(map)) if (!LANGS.includes(key)) out.push(`${what} has an unknown language "${key}"`)
  for (const lang of LANGS) {
    if (!Object.hasOwn(map, lang)) out.push(`${what} has no ${lang}`)
    else {
      const p = textProblem(map[lang], max, `${what} in ${lang}`)
      if (p) out.push(p)
    }
  }
  return out
}

function optionsProblems(options) {
  if (!Array.isArray(options) || options.length !== 3) return ['there must be exactly three options']
  const out = options.flatMap((o, i) => languageProblems(o, LIMITS.option, `option ${i + 1}`))
  for (const lang of LANGS) {
    const keys = options.map(o => optionKey(o?.[lang])).filter(Boolean)
    if (new Set(keys).size !== keys.length) out.push(`an option is repeated in ${lang}`)
  }
  return out
}

function noteProblem(note) {
  if (typeof note !== 'string') return 'the source note is not text'
  if (textLength(note) > LIMITS.note) return `the source note is too long (${textLength(note)} of ${LIMITS.note})`
  return unstorable(note) ? 'the source note has a character the database cannot store' : null
}

// What the server would refuse in a question's or a story's own text.
export function questionProblems(q) {
  return [
    ...(KINDS.includes(q.kind) ? [] : ['kind must be "look" or "history"']),
    ...languageProblems(q.question_i18n, LIMITS.question, 'question'),
    ...optionsProblems(q.options_i18n),
    ...([0, 1, 2].includes(q.correct_index) ? [] : ['the right answer must be 0, 1 or 2']),
    ...[noteProblem(q.source_note)].filter(Boolean),
  ]
}
export const storyProblems = s => [...languageProblems(s.story_i18n, LIMITS.story, 'story'), ...[noteProblem(s.source_note)].filter(Boolean)]

// ─── Refs and dates ──────────────────────────────────────────────────────────

// The ref is the whole first word of the source note: "1.1" is never "1.10".
export const refOf = note => String(note ?? '').trim().split(/\s+/)[0] ?? ''

// 1.2 before 1.10; no ref last.
export function compareRefs(a, b) {
  if (!a || !b) return a ? -1 : b ? 1 : 0
  const x = a.split('.')
  const y = b.split('.')
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === y[i]) continue
    if (x[i] === undefined) return -1
    if (y[i] === undefined) return 1
    const both = /^\d+$/.test(x[i]) && /^\d+$/.test(y[i])
    const d = both ? Number(x[i]) - Number(y[i]) : x[i] < y[i] ? -1 : 1
    if (d) return d
  }
  return 0
}

const INSTANT = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}(?::?\d{2})?))?$/

// A plain date (midnight UTC, as the server reads it) or a datetime with Z or an offset → milliseconds. Anything else → null.
// Parsed by hand: Postgres takes words like 'now', and a datetime with no offset means different instants here and there.
export function parseInstant(value) {
  const m = typeof value === 'string' ? INSTANT.exec(value) : null
  if (!m) return null
  const [, y, mo, d, h = '0', mi = '0', s = '0', frac = '', zone = 'Z'] = m
  const day = new Date(Date.UTC(+y, +mo - 1, +d))
  if (+y < 1000 || day.getUTCMonth() !== +mo - 1 || day.getUTCDate() !== +d || +h > 23 || +mi > 59 || +s > 59) return null
  let offset = 0
  if (zone !== 'Z') {
    const digits = zone.slice(1).replace(':', '')
    const oh = +digits.slice(0, 2)
    const om = +(digits.slice(2) || 0)
    if (oh > 15 || om > 59) return null
    offset = (zone[0] === '-' ? -1 : 1) * (oh * 60 + om) * 60000
  }
  return day.getTime() + ((+h * 60 + +mi) * 60 + +s) * 1000 + Number(`${frac}000`.slice(0, 3)) - offset
}

export const dateOf = verifiedAt => String(verifiedAt ?? '').slice(0, 10)

// The checked date of an edit: the stored value untouched unless the date was changed.
export function editedVerifiedAt(original, typed, now = Date.now()) {
  const value = typed.trim()
  if (value && value === dateOf(original)) return { value: original, problem: null }
  if (!value) return { value: null, problem: 'add the checked date' }
  const at = /^\d{4}-\d{2}-\d{2}$/.test(value) ? parseInstant(value) : null
  if (at === null) return { value: null, problem: 'the checked date must be a real date, YYYY-MM-DD' }
  if (at > now) return { value: null, problem: 'the checked date is in the future' }
  return { value: `${value}T00:00:00Z`, problem: null }
}

// ─── Places and the opening rule ─────────────────────────────────────────────

export function groupPlaces(questions, stories) {
  const places = new Map()
  const at = row => {
    if (!places.has(row.place_id)) places.set(row.place_id, { id: row.place_id, name: row.place_name ?? 'Unnamed place', story: null, questions: [] })
    return places.get(row.place_id)
  }
  for (const s of stories) at(s).story = s
  for (const q of questions) at(q).questions.push(q)
  for (const p of places.values()) {
    p.questions.sort((a, b) => compareRefs(refOf(a.source_note), refOf(b.source_note)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }
  return [...places.values()].sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1))
}

// "2 questions" when none is there yet, "1 more question" when one is.
function moreQuestions(have) {
  const n = MIN_QUESTIONS - have
  return `${n}${have ? ' more' : ''} question${n === 1 ? '' : 's'}`
}

// private.question_place_open: an active story and at least two active questions.
// A thing that is not stored yet is "to add"; one that is stored but off is only "to switch on".
export function openState(place) {
  const stored = place.questions.length
  const active = place.questions.filter(q => q.is_active).length
  const toAdd = []
  const toSwitchOn = []
  if (!place.story) toAdd.push('a story')
  else if (!place.story.is_active) toSwitchOn.push('the story')
  if (stored < MIN_QUESTIONS) toAdd.push(moreQuestions(stored))
  const off = MIN_QUESTIONS - active - Math.max(0, MIN_QUESTIONS - stored)
  if (off > 0) toSwitchOn.push(`${off} question${off === 1 ? '' : 's'}`)
  return { open: toAdd.length === 0 && toSwitchOn.length === 0, active, toAdd, toSwitchOn }
}

const withActive = (place, type, id, is_active) => (type === 'story'
  ? { ...place, story: { ...place.story, is_active } }
  : { ...place, questions: place.questions.map(q => (q.id === id ? { ...q, is_active } : q)) })

// Would switching this one item off (a save does that too) close a place that meets the rule now?
export function closesPlace(place, type, id) {
  if (!place || !openState(place).open) return false
  return !openState(withActive(place, type, id, false)).open
}

// Would switching this one item on make a place meet the rule that does not now?
export function opensPlace(place, type, id) {
  if (!place || openState(place).open) return false
  return openState(withActive(place, type, id, true)).open
}

const SWITCH_LINES = {
  on: 'The questions switch is on for everyone.',
  testers: 'The questions switch is on testers only.',
  off: 'The questions switch is off, so nobody sees it.',
}
export const switchLine = mode => SWITCH_LINES[mode] ?? 'The questions switch could not be read.'
const OPEN_TITLES = { on: 'Open to everyone', testers: 'Open to testers', off: 'Ready, but the questions switch is off' }

// The server switch is separate, so meeting the rule is not "people see it".
export function openLines(place, mode) {
  const { open, toAdd, toSwitchOn } = openState(place)
  if (!open) {
    const detail = [['Still to add', toAdd], ['Still to switch on', toSwitchOn]]
      .filter(([, what]) => what.length).map(([label, what]) => `${label}: ${what.join(' and ')}.`).join(' ')
    return { open, title: 'Would not open', detail }
  }
  return { open, title: OPEN_TITLES[mode] ?? 'Ready', detail: switchLine(mode) }
}

export const MODE_LINES = {
  off: 'Off: nobody is asked a question, whatever is switched on below.',
  testers: 'Testers only: only testers are asked questions.',
  on: 'On for everyone: switched-on places ask real people.',
}

// ─── Import: checking the pasted block ───────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHAPES = {
  block: ['version', 'places'],
  place: ['place_id', 'place_name', 'story', 'questions'],
  story: ['ref', 'story_i18n', 'source_note', 'verified_at'],
  question: ['ref', 'kind', 'question_i18n', 'options_i18n', 'correct_index', 'source_note', 'verified_at'],
}

function keyProblems(value, shape) {
  const keys = SHAPES[shape]
  return [
    ...Object.keys(value).filter(k => !keys.includes(k)).map(k => `unknown key "${k}"`),
    ...keys.filter(k => !Object.hasOwn(value, k)).map(k => `missing key "${k}"`),
  ]
}

const usableRef = ref => typeof ref === 'string' && /^\S+$/.test(ref)

// → { places, problems }. `places` is only to be used when `problems` is empty, except for its ids and names.
export function checkBlock(text, now = Date.now()) {
  const problems = []
  const places = []
  let block
  try {
    block = JSON.parse(String(text ?? '').trim())
  } catch {
    return { places, problems: [String(text ?? '').trim() ? 'This is not JSON. Check that the whole block was copied.' : 'Paste a block first.'] }
  }
  if (!isObject(block)) return { places, problems: ['The block must be a JSON object with "version" and "places".'] }
  for (const p of keyProblems(block, 'block')) problems.push(`Block: ${p}`)
  if (block.version !== 1) problems.push('Block: the version must be 1')
  if (!Array.isArray(block.places) || block.places.length === 0) {
    problems.push('Block: "places" must be a list with at least one place')
    return { places, problems }
  }

  const refs = new Set()
  const ids = new Set()
  const claim = (ref, label) => {
    if (!usableRef(ref)) return
    if (refs.has(ref)) problems.push(`${label}: this ref is used more than once in the block`)
    refs.add(ref)
  }
  const checkItem = (item, label, type) => {
    const add = p => problems.push(`${label}: ${p}`)
    keyProblems(item, type).forEach(add)
    if (!usableRef(item.ref)) add('the ref must be text with no spaces')
    else if (typeof item.source_note === 'string' && /^\S*/.exec(item.source_note)[0] !== item.ref) add('the source note does not start with its ref')
    ;(type === 'story' ? storyProblems(item) : questionProblems(item)).forEach(add)
    const at = parseInstant(item.verified_at)
    if (at === null) add('verified_at is missing or unreadable (a date, or a time with Z or an offset)')
    else if (at > now) add('verified_at is in the future')
    claim(item.ref, label)
  }

  block.places.forEach((place, i) => {
    const where = `place ${i + 1}`
    if (!isObject(place)) { problems.push(`${where}: not an object`); return }
    const label = typeof place.place_name === 'string' && place.place_name.trim() ? `${where} (${place.place_name})` : where
    for (const p of keyProblems(place, 'place')) problems.push(`${label}: ${p}`)
    const id = typeof place.place_id === 'string' && UUID.test(place.place_id) ? place.place_id.toLowerCase() : null
    if (!id) problems.push(`${label}: place_id is not a place id`)
    else if (ids.has(id)) problems.push(`${label}: the same place is in the block twice`)
    ids.add(id)
    if (typeof place.place_name !== 'string' || !place.place_name) problems.push(`${label}: place_name is missing`)

    const story = isObject(place.story) ? place.story : null
    if (!story) problems.push(`${label}: "story" must be an object`)
    else checkItem(story, usableRef(story.ref) ? story.ref : `${where}, story`, 'story')

    const questions = Array.isArray(place.questions) ? place.questions : null
    if (!questions) problems.push(`${label}: "questions" must be a list`)
    questions?.forEach((q, n) => {
      const fallback = `${where}, question ${n + 1}`
      if (!isObject(q)) { problems.push(`${fallback}: not an object`); return }
      checkItem(q, usableRef(q.ref) ? q.ref : fallback, 'question')
    })
    places.push({ id, name: place.place_name, label, story, questions: (questions ?? []).filter(isObject) })
  })
  return { places, problems }
}

export function nameProblems(places, names) {
  return places.filter(p => p.id).flatMap(p => {
    if (!names.has(p.id)) return [`${p.label}: this place_id cannot be found`]
    return names.get(p.id) === p.name ? [] : [`${p.label}: the place with this id is called "${names.get(p.id)}", not "${p.name}"`]
  })
}

// ─── Import: what would happen ───────────────────────────────────────────────

// A plain date is sent as midnight UTC so the server cannot read it any other way.
const instantToSend = v => (v.length === 10 ? `${v}T00:00:00Z` : v)

export function blockItems(places) {
  return places.flatMap(p => {
    const base = { placeId: p.id, placeName: p.name }
    const { story } = p
    return [
      { ...base, type: 'story', ref: story.ref, data: { place_id: p.id, story_i18n: story.story_i18n, source_note: story.source_note, verified_at: instantToSend(story.verified_at) } },
      ...p.questions.map(q => ({
        ...base, type: 'question', ref: q.ref,
        data: { place_id: p.id, kind: q.kind, question_i18n: q.question_i18n, options_i18n: q.options_i18n, correct_index: q.correct_index, source_note: q.source_note, verified_at: instantToSend(q.verified_at) },
      })),
    ]
  })
}

// By key, never by JSON text: jsonb gives keys back in its own order.
const changedLanguages = (a, b) => LANGS.filter(l => a?.[l] !== b?.[l])
const sameInstant = (a, b) => parseInstant(a) === parseInstant(b)

// Which fields of `next` differ from the stored `row`, in plain words.
export function diffFields(type, row, next) {
  const out = []
  const texts = (what, a, b) => {
    const langs = changedLanguages(a, b)
    if (langs.length) out.push(`${what} (${langs.length === LANGS.length ? 'all languages' : langs.join(', ')})`)
  }
  if (type === 'story') texts('story', row.story_i18n, next.story_i18n)
  else {
    texts('question', row.question_i18n, next.question_i18n)
    for (let i = 0; i < 3; i++) texts(`option ${i + 1}`, row.options_i18n?.[i], next.options_i18n[i])
    if (row.correct_index !== next.correct_index) out.push('right answer')
    if (row.kind !== next.kind) out.push('kind')
  }
  if (row.source_note !== next.source_note) out.push('source note')
  if (!sameInstant(row.verified_at, next.verified_at)) out.push('checked date')
  return out
}

// The stored rows this item is about: a story by place, a question by place and ref.
export function matchRows(item, { questions, stories }) {
  const here = r => r.place_id.toLowerCase() === item.placeId
  return item.type === 'story'
    ? stories.filter(here)
    : questions.filter(r => here(r) && refOf(r.source_note) === item.ref)
}

// 'new' | 'same' | 'change' (different, off) | 'live' (different, on: never overwritten) | 'twice' (two rows with this ref)
export function decide(item, rows) {
  const found = matchRows(item, rows)
  if (found.length === 0) return { outcome: 'new', row: null, fields: [] }
  if (found.length > 1) return { outcome: 'twice', row: null, fields: [] }
  const row = found[0]
  const fields = diffFields(item.type, row, item.data)
  return { outcome: fields.length === 0 ? 'same' : row.is_active ? 'live' : 'change', row, fields }
}

// A note, not a refusal: the same ref under another place is usually a wrong place_id.
function elsewhereNote(item, { questions }) {
  const names = questions.filter(r => r.place_id.toLowerCase() !== item.placeId && refOf(r.source_note) === item.ref)
    .map(r => r.place_name ?? 'Unnamed place')
  return names.length ? `This ref is already stored under ${[...new Set(names)].join(', ')}` : null
}

export const planImport = (places, rows) => blockItems(places).map(item => {
  const planned = { ...item, ...decide(item, rows) }
  const note = item.type === 'question' && planned.outcome === 'new' ? elsewhereNote(item, rows) : null
  return note ? { ...planned, note } : planned
})

// One line per place of the block: what is stored there (each ref once), plus, in a preview, what the import would add.
export function placeLines(items, { questions, stories }, preview = false) {
  const names = new Map(items.map(i => [i.placeId, i.placeName]))
  return [...names].map(([placeId, name]) => {
    const here = r => r.place_id.toLowerCase() === placeId
    const kept = { story: stories.find(here) ?? null, questions: questions.filter(here) }
    const adds = preview ? items.filter(i => i.placeId === placeId && i.outcome === 'new') : []
    const story = !!kept.story || adds.some(i => i.type === 'story')
    const count = new Set(kept.questions.map(q => refOf(q.source_note) || q.id)).size + adds.filter(i => i.type === 'question').length
    const toAdd = [...(story ? [] : ['a story']), ...(count < MIN_QUESTIONS ? [moreQuestions(count)] : [])]
    const outlook = openState(kept).open ? 'It would already open with what is switched on.'
      : toAdd.length ? `Will not open yet. Missing: ${toAdd.join(' and ')}.`
      : `It can open once its story and at least ${MIN_QUESTIONS} questions are switched on.`
    return { placeId, name, line: `${count} question${count === 1 ? '' : 's'} stored${preview ? ' after this import' : ''}. ${outlook}` }
  })
}

// → { ok: true, items, places } or { ok: false, problems, unread? } (unread: something could not be read). Nothing is previewed unless every check passed.
export async function prepareImport(client, text, now = Date.now()) {
  const { places, problems } = checkBlock(text, now)
  const ids = [...new Set(places.map(p => p.id).filter(Boolean))]
  if (ids.length) {
    const read = await loadPlaceNames(client, ids)
    if (!read.ok) return { ok: false, unread: true, problems: [`The place names could not be read, so nothing can be previewed. ${refusalText(read.code)}`, ...problems] }
    problems.push(...nameProblems(places, read.names))
  }
  if (problems.length) return { ok: false, problems }
  const rows = await loadQuestions(client, null)
  if (!rows.ok) return { ok: false, unread: true, problems: [`The stored questions could not be read, so nothing can be previewed. ${refusalText(rows.code)}`] }
  const items = planImport(places, rows)
  return { ok: true, items, places: placeLines(items, rows, true) }
}

export const willWrite = item => item.outcome === 'new' || item.outcome === 'change'

// ─── Import: saving ──────────────────────────────────────────────────────────

async function writeItem(client, item, row) {
  if (item.type === 'story') return saveStory(client, item.data)
  return saveQuestion(client, row ? { ...item.data, id: row.id } : item.data)
}

export const IMPORT_BUSY = 'An earlier import is still finishing. Wait a moment, then check the block again.'

// Module level on purpose: a run goes on after the page is gone, and a second one beside it would store questions twice.
let importHeld = false

// One run at a time → { busy: true } for a second one, which reads and writes nothing. The hold ends when the run is over AND every
// request it sent has really settled, not merely timed out. `left` says the page is gone: nothing more is written.
export async function runImport(client, items, onProgress, left = () => false) {
  if (importHeld) return { busy: true }
  importHeld = true
  let unsettled = 0
  let over = false
  const release = () => { if (over && unsettled === 0) importHeld = false }
  const settled = () => { unsettled -= 1; release() }
  const watched = {
    rpc: (...args) => {
      unsettled += 1
      const request = new Promise(resolve => resolve(client.rpc(...args)))
      request.then(settled, settled)
      return request
    },
  }
  try {
    return await importItems(watched, items, onProgress, left)
  } finally {
    over = true
    release()
  }
}

// One item at a time, each decided again from a fresh read of its place. Only saves: this never switches anything on.
// result: 'saved' | 'same' | 'live' | 'twice' | 'changed' | 'refused' | 'unknown' | 'notTried'
async function importItems(client, items, onProgress, left) {
  const results = []
  let stopped = null
  for (const item of items) {
    onProgress?.(results.length, items.length)
    const done = (result, code = null) => results.push({ item, result, code })
    if (!willWrite(item)) { done(item.outcome); continue }
    if (stopped || left()) { done('notTried'); continue }
    const fresh = await loadQuestions(client, item.placeId)
    if (!fresh.ok) { stopped = fresh.code; done('notTried'); continue }
    const now = decide(item, fresh)
    if (now.outcome === 'same') { done('same'); continue }
    // Only what was previewed is written: the same outcome, over the same row with the same content.
    if (now.outcome !== item.outcome || (item.row && (now.row.id !== item.row.id || diffFields(item.type, now.row, item.row).length))) {
      done(now.outcome === 'live' || now.outcome === 'twice' ? now.outcome : 'changed')
      continue
    }
    if (left()) { done('notTried'); continue }
    const res = await writeItem(client, item, now.row)
    if (res.ok) { done('saved'); continue }
    if (ITEM_REFUSALS.includes(res.code)) { done('refused', res.code); continue }
    stopped = res.code
    done(ANSWER_LOST.includes(res.code) ? 'unknown' : 'refused', res.code)
  }

  const back = await loadQuestions(client, null)
  if (back.ok) for (const r of results) r.found = matchRows(r.item, back).some(row => diffFields(r.item.type, row, r.item.data).length === 0)

  // Expected on the server: everything that was already stored or that this run set out to write.
  const expected = results.filter(r => willWrite(r.item) || r.item.outcome === 'same')
  const tally = type => {
    const of = expected.filter(r => r.item.type === type)
    return { expected: of.length, found: back.ok ? of.filter(r => r.found).length : null }
  }
  return { results, stopped, confirmed: back.ok, places: back.ok ? placeLines(items, back) : null, stories: tally('story'), questions: tally('question') }
}

// Nothing of the pasted text is left to save: each item is on the server as pasted, or is one the import never writes.
export const importFinished = ({ confirmed, results }) =>
  confirmed && results.every(r => r.result === 'live' || r.result === 'twice' || ((r.result === 'saved' || r.result === 'same') && r.found))

const BEFORE = { new: 'New: will be added, switched off', same: 'Identical: skipped', change: 'Will change, stays off', live: 'Switched on and different: left alone', twice: 'Refused: two stored questions have this ref' }
export const previewLine = item => (item.outcome === 'change' ? `${BEFORE.change}: ${item.fields.join('; ')}` : BEFORE[item.outcome])

// The items whose pasted text is not on the server come first.
export function storedLast({ results, confirmed }) {
  const stored = r => (confirmed ? !!r.found : r.result === 'saved' || r.result === 'same')
  return [...results].sort((a, b) => stored(a) - stored(b))
}

export function resultLine({ result, code, found }, confirmed) {
  switch (result) {
    case 'saved':
      if (!confirmed) return 'Saved, switched off (not read back)'
      return found ? 'Saved, switched off' : 'Saved, but the read-back does not match'
    case 'unknown':
      if (found) return 'Saved: the answer was lost, the read-back shows it'
      return confirmed ? 'Not known: no answer, and it was not there when read back' : 'Not known: no answer, and it could not be read back'
    case 'same': return confirmed && !found ? 'Was already stored, but the read-back does not match' : 'Already stored: nothing written'
    case 'live': return 'Switched on and different: left alone'
    case 'twice': return 'Refused: two stored questions have this ref'
    case 'changed': return 'Not written: it changed since the preview. Check the block again'
    case 'refused': return `Refused: ${refusalText(code)}`
    default: return 'Not tried'
  }
}
