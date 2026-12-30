import { useEffect, useMemo, useState } from 'react'
import { AppState } from 'react-native'
import { supabase } from '../lib/supabase'
import { liveScoreTile } from './liveScoreTile'

const COLUMNS = 'match_id,league_id,home_team_id,away_team_id,home_team_tr,home_team_en,away_team_tr,away_team_en,home_logo_url,away_logo_url,home_score,away_score,match_local,kickoff_at'

// The last answer, so a return to Home draws it at once and a failed read keeps it. Memory only, one account's.
let kept = null

async function read(userId) {
  const [teams, bells] = await Promise.all([
    supabase.from('ktff_team_follows').select('team_id,league_id').eq('user_id', userId),
    supabase.from('ktff_match_follows').select('match_id').eq('user_id', userId),
  ])
  if (teams.error || bells.error) return null
  const teamFollows = teams.data || [], matchFollows = bells.data || []
  const teamIds = [...new Set(teamFollows.map(f => f.team_id))].filter(Number.isInteger).join(',')
  const matchIds = [...new Set(matchFollows.map(f => f.match_id))].filter(Number.isInteger).join(',')
  const filters = [
    teamIds && `home_team_id.in.(${teamIds})`, teamIds && `away_team_id.in.(${teamIds})`, matchIds && `match_id.in.(${matchIds})`,
  ].filter(Boolean)
  if (!filters.length) return { teamFollows, matchFollows, matches: [] }
  const fixtures = await supabase.from('ktff_fixtures').select(COLUMNS).or(filters.join(','))
  if (fixtures.error) return null
  return { teamFollows, matchFollows, matches: fixtures.data || [] }
}

// What the Canlı Skor tile shows now. One read when Home opens and one each time the app comes back to the front, never
// on a timer; the minute tick only moves the countdown over rows already held. userId null (guest) reads nothing.
export function useLiveScoreTile(userId) {
  const [held, setHeld] = useState(kept)
  const [now, setNow] = useState(() => new Date())
  const rows = userId && held?.userId === userId ? held.rows : null

  useEffect(() => {
    if (!userId) { kept = null; setHeld(null); return }
    let alive = true, req = 0
    const load = async () => {
      const mine = ++req
      let answer = null
      try { answer = await read(userId) } catch { /* offline: the last answer stays */ }
      if (!alive || mine !== req || !answer) return
      kept = { userId, rows: answer }
      setHeld(kept)
    }
    load()
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') { setNow(new Date()); load() }
    })
    return () => { alive = false; sub.remove() }
  }, [userId])

  const ticking = !!rows?.matches.length
  useEffect(() => {
    if (!ticking) return
    const id = setInterval(() => setNow(new Date()), 60000)
    return () => clearInterval(id)
  }, [ticking])

  const tile = useMemo(() => liveScoreTile({ ...rows, now }), [rows, now])
  return { tile, now }
}
