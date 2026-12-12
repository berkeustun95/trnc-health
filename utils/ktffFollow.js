// Canlı Skor follow: the pure half (20261275). No React Native imports: the supabase client and the storage are passed in,
// so __tests__/ktffFollow.test.js drives them as they are. Nothing here logs an id.
//
// A guest can follow (own-row RLS includes guests). When a guest signs in, the new account is a different user, so the
// guest's follows are copied over from a device-local mirror, with the account's own id.

export const GUEST_KEY = 'ada.ktffGuestFollows.v1'
export const MAX_TEAMS = 10
export const MAX_MATCHES = 30

const SKIP_CODES = ['KF001', 'KF002', 'KF003', 'KF004', 'KF005', 'KF006']
const posInt = n => Number.isInteger(n) && n > 0

// Insert-check SQLSTATE (PostgREST error.code) -> what the screen does. null = no error.
export function followErrorKind(error) {
  if (!error) return null
  const code = error.code
  if (code === 'KF005') return 'limitTeams'
  if (code === 'KF006') return 'limitMatches'
  if (code === 'KF001' || code === 'KF002' || code === 'KF003' || code === 'KF004') return 'stale'
  return 'other'
}

// A write that races a screen unmount or an offline phone throws instead of returning { error }.
const failure = e => (e && typeof e === 'object' && 'code' in e ? e : { code: 'NET' })

export async function addTeamFollow(client, userId, { team_id, league_id }) {
  try {
    const { error } = await client.from('ktff_team_follows')
      .upsert({ user_id: userId, team_id, league_id }, { onConflict: 'user_id,team_id', ignoreDuplicates: true })
    return error ? failure(error) : null
  } catch (e) { return failure(e) }
}

export async function addMatchFollow(client, userId, matchId) {
  try {
    const { error } = await client.from('ktff_match_follows')
      .upsert({ user_id: userId, match_id: matchId }, { onConflict: 'user_id,match_id', ignoreDuplicates: true })
    return error ? failure(error) : null
  } catch (e) { return failure(e) }
}

export async function removeTeamFollow(client, userId, teamId) {
  try {
    const { error } = await client.from('ktff_team_follows').delete().eq('user_id', userId).eq('team_id', teamId)
    return error ? failure(error) : null
  } catch (e) { return failure(e) }
}

export async function removeMatchFollow(client, userId, matchId) {
  try {
    const { error } = await client.from('ktff_match_follows').delete().eq('user_id', userId).eq('match_id', matchId)
    return error ? failure(error) : null
  } catch (e) { return failure(e) }
}

// The one switch of the Takip tab. authenticated has INSERT + UPDATE on settings, so a plain merge upsert is allowed here.
export async function saveFollowPush(client, userId, pushOn) {
  try {
    const { error } = await client.from('ktff_follow_settings')
      .upsert({ user_id: userId, push_on: pushOn, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
    return error ? failure(error) : null
  } catch (e) { return failure(e) }
}

// The guest's current follow set, as the screen last read it from the server. Written ONLY while the session is a guest
// (`guest` is the caller's isGuest(session)); an empty set removes the key.
export async function mirrorGuestFollows(storage, guest, { teams, matches, pushOff }) {
  if (guest !== true) return
  try {
    const t = (teams || []).filter(x => posInt(x?.team_id) && posInt(x?.league_id)).map(x => ({ team_id: x.team_id, league_id: x.league_id }))
    const m = (matches || []).filter(posInt)
    if (!t.length && !m.length && !pushOff) await storage.removeItem(GUEST_KEY)
    else await storage.setItem(GUEST_KEY, JSON.stringify({ teams: t, matches: m, pushOff: pushOff === true }))
  } catch {}
}

async function readGuest(storage) {
  try {
    const raw = await storage.getItem(GUEST_KEY)
    if (!raw) return null
    const v = JSON.parse(raw)
    if (!v || typeof v !== 'object') return null
    return {
      teams: (Array.isArray(v.teams) ? v.teams : []).filter(x => posInt(x?.team_id) && posInt(x?.league_id)).slice(0, MAX_TEAMS),
      matches: (Array.isArray(v.matches) ? v.matches : []).filter(posInt).slice(0, MAX_MATCHES),
      pushOff: v.pushOff === true,
    }
  } catch { return null }
}

// Copies what a guest followed onto the signed-in account (own rows, own id). One row per request, so a refused row
// (KF001-KF006: the match started, the team cap is full, ...) never drops the rest; a row that already exists is a silent
// no-op (ignore-duplicates: authenticated has no UPDATE grant). The push switch is carried only when the account has no
// choice of its own yet. A network or unknown error keeps the key for the next session; otherwise the key is removed.
// Returns { done, added } for tests; callers ignore it.
export async function claimGuestFollows(client, storage, userId) {
  const g = await readGuest(storage)
  if (!g || !userId) return { done: false, added: 0 }
  let keep = false, added = 0
  const note = error => {
    if (!error) return true
    if (!SKIP_CODES.includes(error.code)) keep = true
    return false
  }
  for (const x of g.teams) {
    if (note(await addTeamFollow(client, userId, x))) added++
  }
  for (const id of g.matches) {
    if (note(await addMatchFollow(client, userId, id))) added++
  }
  if (g.pushOff) {
    try {
      const { error } = await client.from('ktff_follow_settings')
        .upsert({ user_id: userId, push_on: false }, { onConflict: 'user_id', ignoreDuplicates: true })
      if (error) keep = true
    } catch { keep = true }
  }
  if (keep) return { done: false, added }
  try { await storage.removeItem(GUEST_KEY) } catch {}
  return { done: true, added }
}

// A follow is consent for match notifications only (Berke, 2026-12-12): with no profile token, the Expo token goes to the
// person's own ktff_follow_settings row and nowhere else. Never profiles, savePushToken or set_guest_push, so duty, Friday and
// admin pushes stay off for someone who said "Şimdi değil". `lang` is the full English language name. The native pieces and the
// writer (saveFollowPushToken, utils/signOut.js: the one home of every client token write, so a sign-out beats a registration
// in flight) are passed in. true = saved; false = not allowed, no token or a refused write (the screen re-reads to be sure).
export async function registerFollowPushToken(userId, lang, { Notifications, Platform, projectId, save }) {
  try {
    const { status } = await Notifications.getPermissionsAsync()
    if (status !== 'granted') return false
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', { name: 'default', importance: Notifications.AndroidImportance.MAX })
    }
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId })
    if (!token) return false
    return (await save(token, userId, lang)) === true
  } catch { return false }
}
