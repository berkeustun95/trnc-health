// Canlı Skor follow: the pure half (20261275). No React Native imports: the supabase client is passed in,
// so __tests__/ktffFollow.test.js drives them as they are. Nothing here logs an id.
//
// Following needs an account (Berke, 2026-12-13): a guest's star or bell opens the sign-in sheet and writes nothing.

// The device key the old guest mirror used; removed once on a signed-in launch, never read or written otherwise.
export const LEGACY_GUEST_KEY = 'ada.ktffGuestFollows.v1'
export const MAX_TEAMS = 10
export const MAX_MATCHES = 30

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
    const resolved = typeof lang === 'function' ? ((await lang()) || 'English') : lang
    return (await save(token, userId, resolved)) === true
  } catch { return false }
}

// Sign-out clears the match-only token and keeps the follows on the account, so the next sign-in registers it again without
// opening Canlı Skor: when the account has a follow, its push switch is on (no row = on) and notifications are already
// allowed, the same registration ensureFollowPush runs. Never asks for permission, never touches the profile token or
// "Şimdi değil". true = saved; every failure is silent (false).
export async function registerFollowTokenForAccount(client, userId, lang, deps) {
  try {
    const [tm, mt, st] = await Promise.all([
      client.from('ktff_team_follows').select('team_id').eq('user_id', userId).limit(1),
      client.from('ktff_match_follows').select('match_id').eq('user_id', userId).limit(1),
      client.from('ktff_follow_settings').select('push_on').eq('user_id', userId).maybeSingle(),
    ])
    if (tm.error || mt.error || st.error) return false
    if (!(tm.data || []).length && !(mt.data || []).length) return false
    if (st.data?.push_on === false) return false
    return await registerFollowPushToken(userId, lang, deps)
  } catch { return false }
}

// Match pushes are for customer and admin accounts (Berke, 2026-12-15). Same rule on the server: MATCH_PUSH_ROLES in
// supabase/functions/ktff-follow-push/plan.ts.
export const canGetMatchPush = role => role === 'customer' || role === 'admin'

// Signed-in launch. A partner account (someone who followed as a customer before the role changed) cannot open Canlı Skor, and
// partner sign-out clears no token, so its saved match-only address is cleared here and never registered again. That is the only
// write, and only when an address is saved. The role is read fresh, not from app state; an unreadable role changes nothing.
export async function syncFollowTokenForAccount(client, userId, lang, { clear, ...deps }) {
  try {
    const { data, error } = await client.from('profiles').select('role').eq('id', userId).maybeSingle()
    if (error || !data?.role) return false
    if (canGetMatchPush(data.role)) return await registerFollowTokenForAccount(client, userId, lang, deps)
    const st = await client.from('ktff_follow_settings').select('push_token').eq('user_id', userId).maybeSingle()
    if (!st.error && st.data?.push_token) await clear(userId)
    return false
  } catch { return false }
}
