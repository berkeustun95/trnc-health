// History questions after a check-in: the four calls. Server half: supabase/migrations/20261343_checkin_questions.sql
// and 20261355. Same rules as utils/checkinDraw.js: the client is an argument, and nothing here throws.
// The answer reader drops `correct`: the right position never reaches the app's state.
import { drawErrorCode } from './checkinDraw.js'
import { withTimeout } from './withTimeout.js'

export const QUESTION_STATE_WAIT_MS = 3000
export const QUESTION_WAIT_MS = 8000

// Codes besides the server's own: as in checkinDraw.js, plus 'TIMEOUT' (treated like 'NETWORK').
const REFUSALS = {
  state: ['AUTH_REQUIRED'],
  start: ['AUTH_REQUIRED', 'PART_OFF', 'BANNED', 'BAD_SHAPE', 'CHECKIN_NOT_FOUND', 'ALREADY_ASKED', 'TOO_LATE', 'NO_QUESTION'],
  answer: ['AUTH_REQUIRED', 'ATTEMPT_NOT_FOUND', 'BAD_CHOICE'],
  close: ['AUTH_REQUIRED', 'ATTEMPT_NOT_FOUND'],
}

const text = v => (typeof v === 'string' && v.trim() !== '' ? v : null)
const count = v => (Number.isInteger(v) && v >= 0 ? v : null)
const RESULTS = ['right', 'wrong', 'timeout', 'left']

async function call(client, fn, args, { known, read, ms = QUESTION_WAIT_MS }) {
  try {
    const { data, error, status } = await withTimeout(() => client.rpc(fn, args), ms)
    if (error) return { ok: false, code: drawErrorCode(error, status, known) }
    const out = read ? read(data) : {}
    if (!out) return { ok: false, code: 'UNREADABLE' }
    return { ok: true, code: null, ...out }
  } catch (e) {
    return { ok: false, code: e?.name === 'TimeoutError' ? 'TIMEOUT' : 'UNKNOWN' }
  }
}

export function questionState(client, checkinId) {
  return call(client, 'question_state', { p_checkin_id: checkinId }, {
    known: REFUSALS.state, ms: QUESTION_STATE_WAIT_MS,
    read: data => (['ready', 'tried', 'none'].includes(data) ? { state: data } : null),
  })
}

export function startQuestion(client, { checkinId, requestId, lang, moreTime }) {
  const args = { p_checkin_id: checkinId, p_request_id: requestId, p_lang: lang ?? null, p_more_time: moreTime === true }
  return call(client, 'question_start', args, {
    known: REFUSALS.start,
    read: d => {
      if (!text(d?.attempt_id) || !text(d.question) || count(d.seconds) === null) return null
      if (!Array.isArray(d.options) || d.options.length !== 3 || !d.options.every(text)) return null
      return { attempt: { attempt_id: d.attempt_id, question: d.question, options: [...d.options], seconds: d.seconds } }
    },
  })
}

// choice: 0, 1 or 2 as shown; null = time ran out.
export function answerQuestion(client, attemptId, choice, lang) {
  return call(client, 'question_answer', { p_attempt_id: attemptId, p_choice: choice, p_lang: lang ?? null }, {
    known: REFUSALS.answer,
    read: d => (RESULTS.includes(d?.result)
      ? { result: d.result, story: text(d.story), tickets: count(d.tickets_added) }
      : null),
  })
}

export function closeQuestion(client, attemptId) {
  return call(client, 'question_close', { p_attempt_id: attemptId }, { known: REFUSALS.close })
}
