import { useState, useEffect, useCallback, useRef } from 'react'
import {
  View, Text, Pressable, ScrollView, TouchableOpacity, StyleSheet, Image, AppState, RefreshControl, useWindowDimensions, Switch, Linking,
} from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { supabase, isGuest } from '../lib/supabase'
import { registeredPushToken, registeredFollowPushToken } from '../utils/signOut'
import { KTFF_FOLLOW } from '../constants/redesign'
import {
  addTeamFollow, addMatchFollow, removeTeamFollow, removeMatchFollow, saveFollowPush, followErrorKind, MAX_TEAMS, MAX_MATCHES,
} from '../utils/ktffFollow'
import { colors, type, radii, press, spacing, TAP, listBottomPad, contrastRatio, readableOn } from '../constants/theme'
import { t, dateLocale } from '../constants/i18n'
import {
  ScreenHeader as UiHeader, FilterBar, ErrorState, EmptyState, CardSkeleton, Card, ModuleScreen, OnPhotoLabel,
} from '../components/ui'
import { CARD_BG, PILL_ALPHA } from '../components/ui/ModuleScreen'
import Button from '../components/ui/Button'
import Pulse from '../components/ui/Pulse'
import IconSwap from '../components/ui/IconSwap'
import { haptic } from '../components/ui/haptics'
import Snackbar from '../components/Snackbar'

// Canlı Skor: TRNC football only (KTFF Süper Lig + 1. Lig). Reads Supabase tables that a
// server-side sync fills from the KTFF API (ktff_leagues / ktff_standings / ktff_fixtures);
// the phone never calls KTFF. No live data: results land after the match, so a refresh is
// a re-query, not a subscription. Every API-derived string is rendered as plain <Text>.

const LEAGUES = [1, 2]
const OPEN_TABS = ['fixtures', 'standings', 'following']
const tabOf = openAt => (OPEN_TABS.includes(openAt?.tab) ? openAt.tab : 'fixtures')   // a push tap carries no tab
const LEAGUE_FALLBACK = { 1: 'lsLeagueSuper', 2: 'lsLeagueFirst' }
const HEX = /^#[0-9A-Fa-f]{6}$/
const OUR_LOGOS = `${(process.env.EXPO_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '')}/storage/v1/object/public/team-logos/`
const WIDE_MIN = 410   // dp at fontScale 1: below it the G/B/M columns are dropped (keeps the team column >= ~120pt)
const isEn = lang => lang === 'English'
const pick = (row, base, lang) => (isEn(lang) && row[`${base}_en`]) || row[`${base}_tr`] || row[`${base}_en`] || ''
const fill = (s, vars) => Object.entries(vars).reduce((a, [k, v]) => a.replace(`{${k}}`, String(v)), s)

// match_local is 'YYYY-MM-DD HH:mm' in TRNC time already: split it, never run it through a
// timezone. The Date is built from parts only to get a weekday/month name in the app language.
function parseLocal(ml) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}:\d{2}))?/.exec(ml || '')
  return m ? { day: `${m[1]}-${m[2]}-${m[3]}`, y: +m[1], mo: +m[2], d: +m[3], time: m[4] || null } : null
}
function dayLabel(p, lang) {
  try {
    return new Date(p.y, p.mo - 1, p.d).toLocaleDateString(dateLocale(lang), { weekday: 'long', day: 'numeric', month: 'long' })
  } catch { return p.day }
}

function useAppActive(onActive) {
  const cb = useRef(onActive)
  cb.current = onActive
  useEffect(() => {
    const sub = AppState.addEventListener('change', st => { if (st === 'active') cb.current() })
    return () => sub.remove()
  }, [])
}

// Our team-logos bucket and nothing else: a phone never requests another host.
function TeamLogo({ uri }) {
  if (!uri || typeof uri !== 'string' || !uri.startsWith(OUR_LOGOS)) {
    return <View style={[s.logo, s.logoBlank]}><Ionicons name="shield-outline" size={14} color={colors.textSecondary} /></View>
  }
  return <Image source={{ uri }} style={s.logo} resizeMode="contain" accessibilityIgnoresInvertColors />
}

function Pill({ label, on, onPress, icon }) {
  const text = <Text style={[s.tabText, on && s.tabTextOn]} numberOfLines={1}>{label}</Text>
  return (
    <TouchableOpacity style={[s.tab, on && s.tabOn]} onPress={onPress} activeOpacity={press.small}
      accessibilityRole="tab" accessibilityState={{ selected: on }}>
      {icon
        ? <View style={s.tabInner}><Ionicons name={icon} size={14} color={on ? colors.textPrimary : colors.onPrimary} />{text}</View>
        : text}
    </TouchableOpacity>
  )
}

// Follows also load in (screen open, app back in front): only the control the user just tapped animates.
// fx = that tap's counter for this control's key, else 0.
const tapFx = (follow, key) => (follow?.lastTap?.key === key ? follow.lastTap.n : 0)

// The bell on a fixture (and the star on a standings row): its own 44 x 44 button, never part of the row's one reading.
function FollowBell({ state, label, onPress, fx }) {
  const filled = state !== 'none'
  return (
    <TouchableOpacity style={s.bellBtn} onPress={onPress} activeOpacity={press.small} hitSlop={{ top: 0, bottom: 0, left: 8, right: 8 }}
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: filled }}>
      <IconSwap still={!fx} name={filled ? 'notifications' : 'notifications-outline'} size={22} color={filled ? colors.primaryDark : colors.textSecondary} />
      {state === 'team' && <View style={s.badge}><Ionicons name="star" size={11} color={colors.primaryDark} /></View>}
    </TouchableOpacity>
  )
}

function FollowStar({ on, label, onPress, fx }) {
  return (
    <TouchableOpacity style={s.iconBtn} onPress={onPress} activeOpacity={press.small}
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on }}>
      <Pulse trigger={on && fx ? fx : 0}>
        <IconSwap still={!fx} name={on ? 'star' : 'star-outline'} size={22} color={on ? colors.primaryDark : colors.textSecondary} />
      </Pulse>
    </TouchableOpacity>
  )
}

const isPlayed = m => m.home_score != null && m.away_score != null && m.home_score !== '' && m.away_score !== ''
// A result push goes out only for a match that kicked off within 3 days (ktff_follow_due_at, plan.ts, the follow trigger), so
// an unscored match past that has no bell: following it could never deliver anything.
const BELL_AFTER_KICKOFF_MS = 3 * 24 * 3600 * 1000
const kickedOffAt = (m, tbd) => (tbd || !m.kickoff_at ? null : Date.parse(m.kickoff_at) || null)

// One team of a fixture row: a tap stars or unstars it (only a team KTFF gave an id). The row keeps its one reading for a
// screen reader; the follow lives in the row's accessibility actions instead.
function FixtureSide({ home, name, logo, on, onPress, fx }) {
  const inner = (
    <>
      {home && <Text style={[s.teamName, s.nameHome]} numberOfLines={2}>{name || '—'}</Text>}
      <Pulse trigger={on && fx ? fx : 0}>
        <TeamLogo uri={logo} />
        {on && <View style={[s.logoStar, home ? s.logoStarHome : s.logoStarAway]}><Ionicons name="star" size={9} color={colors.primaryDark} /></View>}
      </Pulse>
      {!home && <Text style={s.teamName} numberOfLines={2}>{name || '—'}</Text>}
    </>
  )
  if (!onPress) return <View style={[s.side, home && s.sideHome]}>{inner}</View>
  return (
    <TouchableOpacity style={[s.side, home && s.sideHome, s.sideTap]} onPress={onPress} activeOpacity={press.small}
      accessible={false} importantForAccessibility="no">
      {inner}
    </TouchableOpacity>
  )
}

// The standings-row shape onStar takes, built from one side of a fixture.
const fixtureTeam = (m, side) => ({
  team_id: m[`${side}_team_id`], league_id: m.league_id, logo_url: m[`${side}_logo_url`],
  team_tr: m[`${side}_team_tr`], team_en: m[`${side}_team_en`],
})

function FixtureRow({ m, lang, follow }) {
  const home = pick(m, 'home_team', lang), away = pick(m, 'away_team', lang)
  const played = isPlayed(m)
  const raw = parseLocal(m.match_local)?.time
  // KTFF sends 00:00 for a match whose kick-off is not fixed yet; no TRNC league game kicks off at midnight.
  const tbd = raw === '00:00'
  const time = tbd ? t('lsTimeTbd', lang) : raw
  const homeOn = !!follow && m.home_team_id != null && follow.teamIds.has(m.home_team_id)
  const awayOn = !!follow && m.away_team_id != null && follow.teamIds.has(m.away_team_id)
  const label = `${home}${homeOn ? ' ★' : ''} ${played ? `${m.home_score}–${m.away_score}` : time ? `${time},` : '–'} ${away}${awayOn ? ' ★' : ''}`
  const starHome = follow && m.home_team_id != null ? () => follow.onStar(fixtureTeam(m, 'home'), home) : null
  const starAway = follow && m.away_team_id != null ? () => follow.onStar(fixtureTeam(m, 'away'), away) : null
  const actions = [], run = {}
  for (const [k, fn, name, on] of [['home', starHome, home, homeOn], ['away', starAway, away, awayOn]]) {
    if (!fn) continue
    actions.push({ name: k, label: t(on ? 'lsUnfollowTeamA11y' : 'lsFollowTeamA11y', lang).replace('{team}', name) }); run[k] = fn
  }
  // follow = null (dark): the row is exactly as before. Otherwise the bell is a sibling button, laid over the middle column's
  // free space, so the row's own reading stays one label. A played match has no bell; one that kicked off keeps it until
  // its score arrives (the result push, never a reminder), within the 3-day result window.
  const kicked = kickedOffAt(m, tbd)
  let bell = null
  if (follow && !played && !(kicked && Date.now() - kicked > BELL_AFTER_KICKOFF_MS)) {
    const matchOn = follow.matchIds.has(m.match_id)
    const viaTeam = follow.teamIds.has(m.home_team_id) ? home : follow.teamIds.has(m.away_team_id) ? away : null
    const match = `${home} – ${away}`
    const text = matchOn ? t('lsUnfollowMatchA11y', lang).replace('{match}', match)
      : viaTeam ? t('lsFollowedViaTeam', lang).replace('{team}', viaTeam)
      : t('lsFollowMatchA11y', lang).replace('{match}', match)
    bell = <FollowBell state={viaTeam ? 'team' : matchOn ? 'match' : 'none'} label={text} fx={tapFx(follow, `m${m.match_id}`)}
      onPress={() => follow.onBell(m, { matchOn, viaTeam, started: !!kicked && kicked <= Date.now() })} />
  }
  const row = (
    <View style={[s.row, !!bell && s.rowBell]} accessible accessibilityLabel={label}
      accessibilityActions={actions.length ? actions : undefined}
      onAccessibilityAction={actions.length ? e => run[e.nativeEvent.actionName]?.() : undefined}>
      <FixtureSide home name={home} logo={m.home_logo_url} on={homeOn} onPress={starHome} fx={tapFx(follow, `t${m.home_team_id}`)} />
      <View style={s.mid}>
        <Text style={played ? s.score : s.vs}>{played ? `${m.home_score} – ${m.away_score}` : 'VS'}</Text>
        {!played && !!time && <Text style={s.kick} numberOfLines={3}>{time}</Text>}
      </View>
      <FixtureSide name={away} logo={m.away_logo_url} on={awayOn} onPress={starAway} fx={tapFx(follow, `t${m.away_team_id}`)} />
    </View>
  )
  if (!bell) return row
  return (
    <View>
      {row}
      <View style={s.bellSlot} pointerEvents="box-none">{bell}</View>
    </View>
  )
}

// One quiet line above the first match, shown until it is closed once (then never again, per phone).
const FOLLOW_HINT_KEY = '@ada_ktff_follow_hint_dismissed'
function FollowHint({ lang, onClose }) {
  return (
    <View style={s.hint}>
      <Ionicons name="star-outline" size={14} color={colors.onPrimary} style={s.hintStar} />
      <Text style={s.hintText} numberOfLines={2}>{t('lsFollowHint', lang)}</Text>
      <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={t('lsFollowHintCloseA11y', lang)}
        hitSlop={6} style={({ pressed }) => [s.hintClose, pressed && { opacity: press.small }]}>
        <Ionicons name="close" size={16} color={colors.onPrimary} />
      </Pressable>
    </View>
  )
}

function FixtureList({ fixtures, lang, follow }) {
  const days = []
  for (const m of fixtures) {
    const p = parseLocal(m.match_local)
    const key = p?.day || ''
    if (!days.length || days[days.length - 1].key !== key) days.push({ key, p, list: [] })
    days[days.length - 1].list.push(m)
  }
  return days.map(d => (
    <View key={d.key || 'undated'} style={s.section}>
      {!!d.p && <OnPhotoLabel style={s.dayPill} accessibilityRole="header">{dayLabel(d.p, lang)}</OnPhotoLabel>}
      <Card padding={0}>
        {d.list.map((m, i) => (
          <View key={m.match_id}>
            {i > 0 && <View style={s.hairline} />}
            <FixtureRow m={m} lang={lang} follow={follow} />
          </View>
        ))}
      </Card>
    </View>
  ))
}

function StandingRow({ r, lang, wide, legend, follow }) {
  const bar = HEX.test(r.marker_color || '') ? r.marker_color : null
  const supplied = HEX.test(r.marker_text_color || '') ? r.marker_text_color : null
  const chipText = bar ? (supplied && contrastRatio(supplied, bar) >= 4.5 ? supplied : readableOn(bar)) : null
  const mk = bar && legend.find(it => (it.color || '').toLowerCase() === bar.toLowerCase())
  const team = pick(r, 'team', lang)
  const info = (
    <>
      <View style={[s.rankChip, bar && { backgroundColor: bar }]}>
        <Text style={[s.rankText, chipText && { color: chipText }]}>{r.rank}</Text>
      </View>
      <TeamLogo uri={r.logo_url} />
      <Text style={s.stTeam} numberOfLines={1}>{team}</Text>
      <Num style={s.stNum}>{r.played}</Num>
      {wide && <Num style={s.stNum}>{r.won}</Num>}
      {wide && <Num style={s.stNum}>{r.drawn}</Num>}
      {wide && <Num style={s.stNum}>{r.lost}</Num>}
      <Num style={s.stGd}>{r.goal_difference}</Num>
      <Num style={s.stPts}>{r.points}</Num>
    </>
  )
  const label = `${r.rank}. ${team}, ${r.points} ${t('lsColPts', lang)}${mk ? `, ${pick({ label_tr: mk.label_tr, label_en: mk.label_en }, 'label', lang)}` : ''}`
  if (!follow) return <View style={s.stRow} accessible accessibilityLabel={label}>{info}</View>
  const on = follow.teamIds.has(r.team_id)
  return (
    <View style={s.stFollowRow}>
      <View style={s.stInfo} accessible accessibilityLabel={label}>{info}</View>
      <FollowStar on={on} onPress={() => follow.onStar(r, team)} fx={tapFx(follow, `t${r.team_id}`)}
        label={t(on ? 'lsUnfollowTeamA11y' : 'lsFollowTeamA11y', lang).replace('{team}', team)} />
    </View>
  )
}

// Fixed column widths shared by header and rows; a 3-digit value shrinks instead of clipping.
function Num({ style, children }) {
  return <Text style={[s.stCell, style]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{children}</Text>
}

function StandingsHead({ lang, wide, follow }) {
  return (
    <View style={[s.stRow, follow && s.stHeadFollow]}>
      <View style={s.rankChip} />
      <View style={s.logo} />
      <Text style={s.stTeam} />
      <Num style={[s.stNum, s.stHead]}>{t('lsColPlayed', lang)}</Num>
      {wide && <Num style={[s.stNum, s.stHead]}>{t('lsColWon', lang)}</Num>}
      {wide && <Num style={[s.stNum, s.stHead]}>{t('lsColDrawn', lang)}</Num>}
      {wide && <Num style={[s.stNum, s.stHead]}>{t('lsColLost', lang)}</Num>}
      <Num style={[s.stGd, s.stHead]}>{t('lsColGD', lang)}</Num>
      <Num style={[s.stPts, s.stHead]}>{t('lsColPts', lang)}</Num>
      {follow && <View style={s.starSpacer} />}
    </View>
  )
}

function Legend({ items, lang }) {
  return (
    <Card style={s.legend}>
      {items.map((it, i) => (
        <View key={it.id ?? i} style={s.legendRow}>
          <View style={[s.legendDot, HEX.test(it.color || '') && { backgroundColor: it.color }]} />
          <Text style={s.legendText}>{pick({ label_tr: it.label_tr, label_en: it.label_en }, 'label', lang)}</Text>
        </View>
      ))}
    </Card>
  )
}

function WeekPicker({ weeks, week, onChange, lang }) {
  const i = weeks.indexOf(week)
  const prev = i > 0 ? weeks[i - 1] : null
  const next = i >= 0 && i < weeks.length - 1 ? weeks[i + 1] : null
  return (
    <View style={s.weekBar}>
      <TouchableOpacity style={[s.weekBtn, prev == null && s.weekOff]} disabled={prev == null}
        onPress={() => onChange(prev)} activeOpacity={press.small}
        accessibilityRole="button" accessibilityLabel={t('lsWeekPrev', lang)}>
        <Ionicons name="chevron-back" size={20} color={colors.textPrimary} />
      </TouchableOpacity>
      <View style={s.weekMid}>
        <OnPhotoLabel style={s.credit} accessibilityRole="header">{fill(t('lsWeekN', lang), { n: week })}</OnPhotoLabel>
      </View>
      <TouchableOpacity style={[s.weekBtn, next == null && s.weekOff]} disabled={next == null}
        onPress={() => onChange(next)} activeOpacity={press.small}
        accessibilityRole="button" accessibilityLabel={t('lsWeekNext', lang)}>
        <Ionicons name="chevron-forward" size={20} color={colors.textPrimary} />
      </TouchableOpacity>
    </View>
  )
}

function RemoveBtn({ label, onPress }) {
  return (
    <TouchableOpacity style={s.iconBtn} onPress={onPress} activeOpacity={press.small}
      accessibilityRole="button" accessibilityLabel={label}>
      <Ionicons name="close" size={22} color={colors.textSecondary} />
    </TouchableOpacity>
  )
}

// The Takip tab: the one push switch, then the teams and matches you follow, each with its own remove button.
// A guest reads Takip as an invitation: following needs an account, so the button opens the same sign-in sheet as a star does.
function GuestFollowInvite({ lang, onSignIn }) {
  return <EmptyState icon="star-outline" category="explore" title={t('lsFollowGuestTitle', lang)} message={t('lsFollowGuestBody', lang)}
    action={{ label: t('lsFollowGuestCta', lang), onPress: onSignIn, wrap: true }} />
}

function FollowTab({ lang, teams, logos, fx, matchIds, pushOn, switchBusy, notifOk, notifCanAsk, tokenOk, tokenBusy, onFixNotif, onRetryToken, onPush, onRemoveTeam, onRemoveMatch, leagueName }) {
  const byId = new Map(fx.map(m => [m.match_id, m]))
  const matches = matchIds.map(id => ({ id, m: byId.get(id) || null }))
    .sort((a, b) => (a.m ? 0 : 1) - (b.m ? 0 : 1) || (a.m?.kickoff_at || 'z').localeCompare(b.m?.kickoff_at || 'z'))
  return (
    <>
      <Card style={s.pushCard}>
        <View style={s.pushRow}>
          <View style={s.pushText}>
            <Text style={s.pushTitle}>{t('lsFollowPushTitle', lang)}</Text>
            <Text style={s.pushHint}>{t('lsFollowPushHint', lang)}</Text>
          </View>
          <Switch value={pushOn} onValueChange={onPush} disabled={switchBusy}
            trackColor={{ true: colors.primary }} thumbColor={colors.card}
            accessibilityLabel={t('lsFollowPushTitle', lang)} accessibilityHint={t('lsFollowPushHint', lang)} />
        </View>
        {notifOk === false && (
          <View style={s.offNote}>
            <Text style={s.pushHint}>{t('lsFollowNotifOff', lang)}</Text>
            <Button variant="outline" title={t(notifCanAsk ? 'permNotifTurnOn' : 'lsFollowOpenSettings', lang)} onPress={onFixNotif} />
          </View>
        )}
        {pushOn !== false && notifOk !== false && tokenOk === false && (
          <View style={s.offNote}>
            <Text style={s.pushHint}>{t('lsFollowNoToken', lang)}</Text>
            <Button variant="outline" title={t('lsFollowNoTokenRetry', lang)} onPress={onRetryToken} disabled={tokenBusy} />
          </View>
        )}
      </Card>
      {teams.length === 0 && matches.length === 0 && (
        <EmptyState icon="star-outline" category="explore" title={t('lsFollowEmptyTitle', lang)} message={t('lsFollowEmptyBody', lang)} />
      )}
      {teams.length > 0 && (
        <View style={s.section}>
          <OnPhotoLabel style={s.dayPill} accessibilityRole="header">{t('lsFollowTeamsHeader', lang)}</OnPhotoLabel>
          <Card padding={0}>
            {teams.map((x, i) => {
              const st = logos[`${x.league_id}-${x.team_id}`]
              const name = (st && pick(st, 'team', lang)) || x.team_name || '—'
              return (
                <View key={x.team_id}>
                  {i > 0 && <View style={s.hairline} />}
                  <View style={s.followRow}>
                    <TeamLogo uri={st?.logo_url} />
                    <View style={s.followText}>
                      <Text style={s.teamName} numberOfLines={1}>{name}</Text>
                      <Text style={s.followSub} numberOfLines={1}>{leagueName(x.league_id)}</Text>
                    </View>
                    <RemoveBtn label={t('lsFollowRemoveA11y', lang).replace('{name}', name)} onPress={() => onRemoveTeam(x.team_id)} />
                  </View>
                </View>
              )
            })}
          </Card>
        </View>
      )}
      {matches.length > 0 && (
        <View style={s.section}>
          <OnPhotoLabel style={s.dayPill} accessibilityRole="header">{t('lsFollowMatchesHeader', lang)}</OnPhotoLabel>
          <Card padding={0}>
            {matches.map(({ id, m }, i) => {
              const home = m ? pick(m, 'home_team', lang) : '', away = m ? pick(m, 'away_team', lang) : ''
              const p = m ? parseLocal(m.match_local) : null
              const time = p?.time === '00:00' ? t('lsTimeTbd', lang) : p?.time
              const name = m ? `${home} – ${away}` : t('lsFollowMatchGone', lang)
              const sub = !m ? null
                : isPlayed(m) ? `${m.home_score} – ${m.away_score}`
                : [p && dayLabel(p, lang), time || t('lsTimeTbd', lang)].filter(Boolean).join(' · ')
              return (
                <View key={id}>
                  {i > 0 && <View style={s.hairline} />}
                  <View style={s.followRow}>
                    <View style={s.followText}>
                      <Text style={s.teamName} numberOfLines={2}>{name}</Text>
                      {!!sub && <Text style={s.followSub} numberOfLines={2}>{sub}</Text>}
                    </View>
                    <RemoveBtn label={t('lsFollowRemoveA11y', lang).replace('{name}', name)} onPress={() => onRemoveMatch(id)} />
                  </View>
                </View>
              )
            })}
          </Card>
        </View>
      )}
    </>
  )
}

export default function LiveScoresScreen({ lang, onBack, session, openAt, onOpenAtConsumed, onAskPush, onEnsurePush, onRequireAccount }) {
  const userId = session?.user?.id ?? null
  // Every follow control hangs on this one value: false = the screen is exactly what it was before the feature.
  const follow = KTFF_FOLLOW && !!userId
  // A guest sees the stars and bells but cannot follow: a tap opens the sign-in sheet, and no follow read or write runs for them.
  const guest = isGuest(session)
  const canFollow = follow && !guest
  const startAt = follow && openAt && LEAGUES.includes(openAt.leagueId) ? openAt : null
  const [tab, setTab] = useState(startAt ? tabOf(startAt) : 'fixtures')
  const [leagueId, setLeagueId] = useState(startAt ? startAt.leagueId : 1)
  const [weekSel, setWeekSel] = useState(startAt ? startAt.week : null)
  const [leagues, setLeagues] = useState([])
  const [fixtures, setFixtures] = useState([])
  const [standings, setStandings] = useState([])
  const [week, setWeek] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const [shownTab, setShownTab] = useState('fixtures')
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState(false)
  const reqRef = useRef(0)
  const insets = useSafeAreaInsets()
  const { width, fontScale } = useWindowDimensions()
  const wide = width / fontScale >= WIDE_MIN + (follow ? TAP : 0)   // the star column takes 44 off the team name

  const load = useCallback(async () => {
    const req = ++reqRef.current
    const done = () => { if (req === reqRef.current) { setLoading(false); setRefreshing(false) } }
    const fail = () => { if (req === reqRef.current) setError(true); done() }
    const lg = await supabase.from('ktff_leagues')
      .select('league_id,name_tr,name_en,logo_url,available_weeks,current_week,legend')
    if (lg.error) return fail()
    const L = (lg.data || []).find(x => x.league_id === leagueId)
    const weeks = L?.available_weeks || []
    const w = weekSel != null && weeks.includes(weekSel) ? weekSel : (L?.current_week ?? weeks[weeks.length - 1] ?? null)
    let fx = [], st = []
    if (tab === 'fixtures') {
      if (w != null) {
        const r = await supabase.from('ktff_fixtures').select('*').eq('league_id', leagueId).eq('week', w)
          .order('kickoff_at', { nullsFirst: false }).order('match_id')
        if (r.error) return fail()
        fx = r.data || []
      }
    } else if (tab === 'standings') {
      const r = await supabase.from('ktff_standings').select('*').eq('league_id', leagueId).order('rank')
      if (r.error) return fail()
      st = r.data || []
    }
    if (req !== reqRef.current) return
    setLeagues(lg.data || []); setWeek(w); setFixtures(fx); setStandings(st); setShownTab(tab); setLoaded(true)
    setError(false); done()
  }, [leagueId, weekSel, tab])

  useEffect(() => { setLoading(true); load() }, [load])
  useAppActive(load)

  // A follow push opens a league + week on the fixtures tab; the guest sign-in return also carries its tab. Same league, same week. The load falls back to the
  // current week when the week is gone. Consumed at once so reopening the screen from Home never replays it.
  useEffect(() => {
    if (!openAt?.at) return
    if (follow && LEAGUES.includes(openAt.leagueId)) { setTab(tabOf(openAt)); setLeagueId(openAt.leagueId); setWeekSel(openAt.week) }
    onOpenAtConsumed?.()
  }, [openAt?.at])

  // ── Follow state (star on a team, bell on a match, the push switch): read on mount and on app-active, whatever the tab.
  const [teams, setTeams] = useState([])
  const [matchIds, setMatchIds] = useState([])
  const [pushOn, setPushOn] = useState(true)
  const pushOnRef = useRef(true)
  pushOnRef.current = pushOn
  const [followFx, setFollowFx] = useState([])
  const [logos, setLogos] = useState({})
  const [followLoad, setFollowLoad] = useState('loading')   // loading | ok | error
  const [notifOk, setNotifOk] = useState(null)
  const [notifCanAsk, setNotifCanAsk] = useState(false)   // the phone would still show its question (else the button opens Settings)
  const [tokenOk, setTokenOk] = useState(null)   // this account has a push token on the server (null = not known yet)
  const [tokenBusy, setTokenBusy] = useState(false)
  const hasFollows = useRef(false)
  const syncing = useRef(false)
  const ensureRef = useRef(onEnsurePush)   // App passes a fresh function every render; a dependency would re-run the follow read
  ensureRef.current = onEnsurePush
  const [switchBusy, setSwitchBusy] = useState(false)
  const [toast, setToast] = useState(null)
  const [hintGone, setHintGone] = useState(true)   // true until the read says otherwise: no flash
  const followReq = useRef(0)
  useEffect(() => {
    if (!follow) return
    let alive = true
    AsyncStorage.getItem(FOLLOW_HINT_KEY).then(v => { if (alive) setHintGone(v === '1') }).catch(() => {})
    return () => { alive = false }
  }, [follow])
  // A guest's close is for this visit only: the flag is per phone, so writing it would hide the hint from the account they create next.
  const closeHint = () => { setHintGone(true); if (!guest) AsyncStorage.setItem(FOLLOW_HINT_KEY, '1').catch(() => {}) }
  const busy = useRef(new Set())
  const asked = useRef(false)
  const say = msg => setToast({ msg, k: Date.now() })

  // Notifications allowed is not enough: the result push needs a token for THIS account, either the profile's (every other push
  // reads it) or the follow-only one in ktff_follow_settings (a follow is consent for match notifications only, so it never
  // touches "Şimdi değil"). Read both own rows; missing + allowed → register the follow-only token now, on a follow,
  // a screen open, app-active or Takip. The read after it is the proof the save worked: a failed save leaves tokenOk false, and
  // the next app-active / Takip open tries again. A failed read is unknown, never "missing".
  const syncToken = useCallback(async (force) => {
    if (!canFollow || !ensureRef.current || syncing.current) return
    if (!force && (!hasFollows.current || !pushOnRef.current)) return
    syncing.current = true
    const has = async () => {
      const [p, s] = await Promise.all([
        supabase.from('profiles').select('push_token').eq('id', userId).maybeSingle(),
        supabase.from('ktff_follow_settings').select('push_token').eq('user_id', userId).maybeSingle(),
      ])
      // An address counts only when it is this phone's: another phone's would get the match pushes instead. The match-only one
      // comes first on the server, so an old phone's there is replaced even when the profile's is right.
      if (s.data?.push_token) { if (s.data.push_token === await registeredFollowPushToken()) return true }
      else if (p.data?.push_token && p.data.push_token === await registeredPushToken()) return true
      return p.error || s.error ? null : false
    }
    try {
      let ok = await has()
      if (ok === false) {
        const { status } = await require('expo-notifications').getPermissionsAsync()
        if (status === 'granted') {
          const res = await ensureRef.current()
          const again = await has()   // a failed re-read stays unknown (null): never a false warning
          ok = res === 'unsupported' ? null : again
        }
      }
      if (ok !== null) setTokenOk(ok)
    } catch {} finally { syncing.current = false }
  }, [canFollow, userId])

  const loadFollows = useCallback(async () => {
    if (!canFollow) return
    const req = ++followReq.current
    try {
      const [tm, mt, st] = await Promise.all([
        supabase.from('ktff_team_follows').select('team_id,league_id,team_name').eq('user_id', userId).order('created_at'),
        supabase.from('ktff_match_follows').select('match_id').eq('user_id', userId),
        supabase.from('ktff_follow_settings').select('push_on').eq('user_id', userId).maybeSingle(),
      ])
      if (tm.error || mt.error || st.error) throw new Error('follow read')
      const ids = (mt.data || []).map(x => x.match_id)
      const tms = tm.data || []
      let fx = [], lg = {}
      if (ids.length) {
        const r = await supabase.from('ktff_fixtures').select('*').in('match_id', ids)
        if (!r.error) fx = r.data || []
      }
      if (tms.length) {
        const r = await supabase.from('ktff_standings').select('league_id,team_id,logo_url,team_tr,team_en').in('team_id', tms.map(x => x.team_id))
        if (!r.error) for (const x of r.data || []) lg[`${x.league_id}-${x.team_id}`] = x
      }
      let granted = null
      try {
        const p = await require('expo-notifications').getPermissionsAsync()
        granted = p.status === 'granted'
        setNotifCanAsk(!!onAskPush && p.canAskAgain !== false)
      } catch {}
      if (req !== followReq.current) return
      setTeams(tms); setMatchIds(ids); setPushOn(st.data?.push_on !== false); setFollowFx(fx); setLogos(lg)
      setNotifOk(granted); setFollowLoad('ok')
      hasFollows.current = tms.length > 0 || ids.length > 0
      pushOnRef.current = st.data?.push_on !== false
      syncToken()
    } catch {
      if (req === followReq.current) setFollowLoad('error')
    }
  }, [canFollow, userId, syncToken])
  useEffect(() => { loadFollows() }, [loadFollows])
  useEffect(() => { if (tab === 'following') syncToken() }, [tab, syncToken])
  useAppActive(loadFollows)
  useEffect(() => { if (followLoad === 'ok') hasFollows.current = teams.length > 0 || matchIds.length > 0 }, [followLoad, teams, matchIds])

  const teamIds = new Set(teams.map(x => x.team_id))
  const matchSet = new Set(matchIds)

  const failFollow = (error, isMatch) => {
    const kind = followErrorKind(error)
    if (kind === 'limitTeams') say(fill(t('lsFollowLimitTeams', lang), { n: MAX_TEAMS }))
    else if (kind === 'limitMatches') say(fill(t('lsFollowLimitMatches', lang), { n: MAX_MATCHES }))
    else if (kind === 'stale') { say(t(isMatch ? 'lsFollowStarted' : 'lsFollowError', lang)); load(); loadFollows() }
    else say(t('lsFollowError', lang))
  }
  // The first add on this screen asks for notifications when they are off. The row is saved either way.
  const afterAdd = async () => {
    hasFollows.current = true
    try {
      const { status } = await require('expo-notifications').getPermissionsAsync()
      setNotifOk(status === 'granted')
      if (status === 'granted') syncToken(true)
      else if (!asked.current) { asked.current = true; await askPush() }
    } catch {}
  }
  // The answer is for match notifications only (App's askPushAfterFollow); a yes shows here at once.
  const askPush = async () => {
    const answer = await onAskPush?.()
    if (answer === true) { setNotifOk(true); syncToken(true) }
    else if (answer === null) say(t('lsFollowNoToken', lang))
  }
  const onFixNotif = async () => {
    try {
      const p = await require('expo-notifications').getPermissionsAsync()
      // Android 13+ says "denied" for a phone that was never asked; only canAskAgain tells whether it still can be.
      if (p.status !== 'granted' && p.canAskAgain !== false && onAskPush) { await askPush(); return }
    } catch {}
    Linking.openSettings().catch(() => {})
  }
  const onRetryToken = async () => {
    setTokenBusy(true)
    await syncToken(true)
    setTokenBusy(false)
  }
  // One write at a time per item; the list changes first, and puts itself back if the write is refused.
  const guarded = (key, fn) => async () => {
    if (busy.current.has(key)) return
    busy.current.add(key)
    try { await fn() } finally { busy.current.delete(key) }
  }
  const removeTeam = id => guarded(`t${id}`, async () => {
    const prev = teams.find(x => x.team_id === id)
    setTeams(l => l.filter(x => x.team_id !== id))
    const err = await removeTeamFollow(supabase, userId, id)
    if (err) { if (prev) setTeams(l => (l.some(x => x.team_id === id) ? l : [...l, prev])); failFollow(err, false) }
  })()
  const removeMatch = id => guarded(`m${id}`, async () => {
    setMatchIds(l => l.filter(x => x !== id))
    const err = await removeMatchFollow(supabase, userId, id)
    if (err) { setMatchIds(l => (l.includes(id) ? l : [...l, id])); failFollow(err, true) }
  })()
  const askAccount = () => onRequireAccount?.('lsFollowGuestGate', { leagueId, week, tab })
  const [lastTap, setLastTap] = useState({ key: null, n: 0 })   // the follow control the user just tapped (tapFx)
  const onStar = (r, name) => {
    if (guest) return askAccount()
    setLastTap(f => ({ key: `t${r.team_id}`, n: f.n + 1 }))
    if (teamIds.has(r.team_id)) { say(fill(t('lsUnfollowedTeamToast', lang), { team: name })); return removeTeam(r.team_id) }
    return guarded(`t${r.team_id}`, async () => {
      const row = { team_id: r.team_id, league_id: r.league_id ?? leagueId, team_name: name }
      setTeams(l => [...l, row])
      haptic()
      const err = await addTeamFollow(supabase, userId, row)
      if (err) { setTeams(l => l.filter(x => x.team_id !== r.team_id)); return failFollow(err, false) }
      setLogos(o => ({ ...o, [`${row.league_id}-${r.team_id}`]: r }))
      say(fill(t('lsFollowedTeamToast', lang), { team: name }))
      afterAdd()
    })()
  }
  const onBell = (m, { matchOn, viaTeam, started }) => {
    if (guest) return askAccount()
    setLastTap(f => ({ key: `m${m.match_id}`, n: f.n + 1 }))
    if (matchOn) return removeMatch(m.match_id)
    if (viaTeam) return say(fill(t('lsFollowedViaTeam', lang), { team: viaTeam }))
    return guarded(`m${m.match_id}`, async () => {
      setMatchIds(l => [...l, m.match_id])
      const err = await addMatchFollow(supabase, userId, m.match_id)
      if (err) { setMatchIds(l => l.filter(x => x !== m.match_id)); return failFollow(err, true) }
      setFollowFx(l => (l.some(x => x.match_id === m.match_id) ? l : [...l, m]))
      say(t(started ? 'lsFollowedStartedToast' : 'lsFollowedMatchToast', lang))
      afterAdd()
    })()
  }
  const onPush = async v => {
    if (switchBusy) return
    setSwitchBusy(true); setPushOn(v)
    const err = await saveFollowPush(supabase, userId, v)
    if (err) { setPushOn(!v); say(t('lsFollowError', lang)) }
    else { pushOnRef.current = v; if (v) syncToken(true) }
    setSwitchBusy(false)
  }
  const followProps = follow ? { teamIds, matchIds: matchSet, onStar, onBell, lastTap } : null

  const leagueName = id => {
    const l = leagues.find(x => x.league_id === id)
    return (l && pick(l, 'name', lang)) || t(LEAGUE_FALLBACK[id], lang)
  }
  const cur = leagues.find(x => x.league_id === leagueId)
  const weeks = cur?.available_weeks || []
  const legend = Array.isArray(cur?.legend) ? cur.legend : []

  const body = () => {
    // The Takip tab reads only the follow tables: it never waits on, dims for, or fails with the leagues read.
    const onFollowTab = follow && tab === 'following'
    if (!onFollowTab && loading && !loaded) return <View style={s.pad}><CardSkeleton /><CardSkeleton /><CardSkeleton /></View>
    if (!onFollowTab && error) return <ErrorState lang={lang} onRetry={() => { setLoading(true); load() }} />
    return (
      <ScrollView contentContainerStyle={[s.scroll, { paddingBottom: listBottomPad(insets) }, loading && !refreshing && !onFollowTab && s.dim]}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.onPrimary} colors={[colors.primary]} onRefresh={() => { setRefreshing(true); load(); if (onFollowTab) loadFollows() }} />}>
        {onFollowTab || shownTab === 'following' ? (
          guest ? <GuestFollowInvite lang={lang} onSignIn={askAccount} />
            : followLoad === 'error' ? <ErrorState lang={lang} onRetry={() => { setFollowLoad('loading'); loadFollows() }} />
            : followLoad === 'loading' ? <><CardSkeleton /><CardSkeleton /></>
            : <FollowTab lang={lang} teams={teams} logos={logos} fx={followFx} matchIds={matchIds} pushOn={pushOn}
                switchBusy={switchBusy} notifOk={notifOk} notifCanAsk={notifCanAsk} tokenOk={tokenOk} tokenBusy={tokenBusy} onFixNotif={onFixNotif} onRetryToken={onRetryToken} onPush={onPush} onRemoveTeam={id => removeTeam(id)}
                onRemoveMatch={removeMatch} leagueName={leagueName} />
        ) : shownTab === 'fixtures' ? (
          week == null || weeks.length === 0
            ? <EmptyState icon="football-outline" category="explore" title={t('lsNoFixturesTitle', lang)} message={t('lsNoFixturesBody', lang)} />
            : <>
                <WeekPicker weeks={weeks} week={week} onChange={setWeekSel} lang={lang} />
                {follow && !hintGone && fixtures.length > 0 && <FollowHint lang={lang} onClose={closeHint} />}
                {fixtures.length === 0
                  ? <EmptyState icon="football-outline" category="explore" title={t('lsNoFixturesTitle', lang)} message={t('lsNoFixturesBody', lang)} />
                  : <FixtureList fixtures={fixtures} lang={lang} follow={followProps} />}
              </>
        ) : (
          standings.length === 0
            ? <EmptyState icon="list-outline" category="explore" title={t('lsNoStandingsTitle', lang)} message={t('lsNoStandingsBody', lang)} />
            : <>
                <Card padding={0}>
                  <StandingsHead lang={lang} wide={wide} follow={follow} />
                  {standings.map(r => (
                    <View key={r.team_id}>
                      <View style={s.hairline} />
                      <StandingRow r={r} lang={lang} wide={wide} legend={legend} follow={followProps} />
                    </View>
                  ))}
                </Card>
                {legend.length > 0 && <Legend items={legend} lang={lang} />}
              </>
        )}
        <OnPhotoLabel style={s.credit}>{t('lsSourceKtff', lang)}</OnPhotoLabel>
      </ScrollView>
    )
  }

  return (
    <ModuleScreen>
      <SafeAreaView style={s.safe} edges={['top']}>
        <UiHeader lang={lang} title={t('menuLiveScores', lang)} onBack={onBack} />
        <FilterBar>
          <Pill label={t('lsTabFixtures', lang)} on={tab === 'fixtures'} onPress={() => setTab('fixtures')} />
          <Pill label={t('lsTabStandings', lang)} on={tab === 'standings'} onPress={() => setTab('standings')} />
          {follow && <Pill label={t('lsTabFollowing', lang)} icon="star" on={tab === 'following'} onPress={() => setTab('following')} />}
        </FilterBar>
        {tab !== 'following' && (
          <FilterBar style={s.leagueBar}>
            {LEAGUES.map(id => (
              <Pill key={id} label={leagueName(id)} on={leagueId === id}
                onPress={() => { if (id !== leagueId) { setLeagueId(id); setWeekSel(null) } }} />
            ))}
          </FilterBar>
        )}
        {body()}
        {follow && <Snackbar visible={toast != null} message={toast?.msg ?? ''} onTimeout={() => setToast(null)} bottom={insets.bottom + spacing.md} />}
      </SafeAreaView>
    </ModuleScreen>
  )
}

const s = StyleSheet.create({
  safe:        { flex: 1 },
  pad:         { padding: spacing.md, gap: 12 },
  scroll:      { padding: spacing.md, gap: spacing.md },
  dim:         { opacity: 0.6 },
  leagueBar:   { marginTop: -4 },

  tab:         { minHeight: TAP, paddingHorizontal: spacing.md, justifyContent: 'center', borderRadius: radii.pill,
                 backgroundColor: `rgba(0,0,0,${PILL_ALPHA})` },
  tabOn:       { backgroundColor: colors.card },
  tabText:     { ...type.small, fontFamily: 'Inter_600SemiBold', color: colors.onPrimary },
  tabTextOn:   { color: colors.textPrimary },
  tabInner:    { flexDirection: 'row', alignItems: 'center', gap: 6 },

  weekBar:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  weekBtn:     { width: TAP, height: TAP, borderRadius: TAP / 2, alignItems: 'center', justifyContent: 'center',
                 backgroundColor: CARD_BG },
  weekOff:     { opacity: 0.4 },
  weekMid:     { flex: 1, alignItems: 'center' },

  section:     { gap: spacing.sm },
  dayPill:     { maxWidth: '100%' },
  hint:        { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', maxWidth: '100%', minHeight: 32, paddingLeft: 12,
                 backgroundColor: `rgba(0,0,0,${PILL_ALPHA})`, borderRadius: radii.pill },
  hintStar:    { marginRight: 6 },
  hintText:    { ...type.meta, color: colors.onPrimary, flexShrink: 1 },
  hintClose:   { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  hairline:    { height: StyleSheet.hairlineWidth, backgroundColor: colors.divider },

  row:         { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 12, minHeight: TAP + 12 },
  side:        { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  sideHome:    { justifyContent: 'flex-end' },
  teamName:    { ...type.small, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary, flexShrink: 1 },
  nameHome:    { textAlign: 'right' },
  mid:         { width: 68, alignItems: 'center', justifyContent: 'center' },
  score:       { ...type.sheetTitle, color: colors.textPrimary, fontVariant: ['tabular-nums'] },
  vs:          { ...type.meta, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  kick:        { ...type.caption, color: colors.textSecondary, fontVariant: ['tabular-nums'], textAlign: 'center' },
  logo:        { width: 20, height: 20 },
  logoBlank:   { alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: colors.soft },

  stRow:       { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.sm, paddingHorizontal: 10, gap: spacing.xs, minHeight: 40 },
  rankChip:    { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.soft },
  rankText:    { ...type.meta, fontFamily: 'Inter_700Bold', color: colors.textPrimary, fontVariant: ['tabular-nums'] },
  stTeam:      { ...type.small, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary, flex: 1 },
  stCell:      { ...type.small, color: colors.textPrimary, textAlign: 'center', fontVariant: ['tabular-nums'] },
  stNum:       { width: 22 },
  stGd:        { width: 30 },
  stPts:       { width: 30, fontFamily: 'Inter_700Bold' },
  stHead:      { ...type.caption, fontFamily: 'Inter_700Bold', color: colors.textSecondary },
  stFollowRow: { flexDirection: 'row', alignItems: 'center', paddingLeft: 10, minHeight: TAP },
  stInfo:      { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.sm },
  stHeadFollow:{ paddingRight: 0 },
  starSpacer:  { width: TAP, marginLeft: -spacing.xs },
  iconBtn:     { width: TAP, height: TAP, alignItems: 'center', justifyContent: 'center' },

  rowBell:     { paddingBottom: 12 + TAP },
  bellSlot:    { position: 'absolute', left: 0, right: 0, bottom: 4, alignItems: 'center' },
  bellBtn:     { width: TAP, height: TAP, alignItems: 'center', justifyContent: 'center' },
  sideTap:     { alignSelf: 'stretch', minHeight: TAP },
  // The followed-team badge sits on the logo corner that faces the score, so it never crowds the team name.
  logoStar:    { position: 'absolute', top: -6, width: 14, height: 14, borderRadius: 7, alignItems: 'center', justifyContent: 'center',
                 backgroundColor: colors.card, borderWidth: 1, borderColor: colors.primaryDark },
  logoStarHome: { right: -7 },
  logoStarAway: { left: -7 },
  badge:       { position: 'absolute', top: 5, right: 4, width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center',
                 backgroundColor: colors.card, borderWidth: 1, borderColor: colors.primaryDark },

  pushCard:    { gap: spacing.sm },
  pushRow:     { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  pushText:    { flex: 1, gap: 2 },
  pushTitle:   { ...type.body, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  pushHint:    { ...type.small, color: colors.textSecondary },
  offNote:     { gap: spacing.sm, alignItems: 'flex-start' },
  followRow:   { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: 12, minHeight: TAP + 12 },
  followText:  { flex: 1, gap: 2 },
  followSub:   { ...type.caption, color: colors.textSecondary },

  legend:      { gap: spacing.sm },
  legendRow:   { flexDirection: 'row', alignItems: 'center', gap: 10 },
  legendDot:   { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.soft },
  legendText:  { ...type.small, color: colors.textPrimary, flex: 1 },

  credit:      { alignSelf: 'center' },
})
