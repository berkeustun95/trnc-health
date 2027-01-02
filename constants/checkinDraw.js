// Weekly draw: the numbers users see or the app sends. The server decides; these only describe it.
// scripts/check-checkin-draw.mjs (npm run draw:check) compares every value here with the migrations.
// Literals only: that script imports this file in Node.

export const DRAW_TICKETS_PER_CHECKIN = 1
export const DRAW_BONUS_TICKETS = 2
export const DRAW_TICKETS_PER_DAY = 10
export const DRAW_CODE_DAYS = 14
export const DRAW_CODE_END = '23:59'   // Cyprus clock, on the code's last day
export const DRAW_COOLDOWN_WEEKS = 4
export const DRAW_MAX_TEENS = 3
export const DRAW_INVITE_HOURS = 24

// Sent with join_draw / claim_guardian_code. Change together with the rules / consent text.
export const DRAW_RULES_VERSION = '2026-12-30'
export const DRAW_CONSENT_VERSION = '2026-12-30'

// Cyprus clock. The week closes Sunday 23:59; the pick runs from this day and hour (1 = Monday).
export const DRAW_ISO_DAY = 1
export const DRAW_HOUR = 10
export const DRAW_WINNERS_PER_WEEK = 1
