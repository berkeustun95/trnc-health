// The weekly draw on the Keşfet map: a card on the first open of the draw week, then a small pill.
// Mounted only behind CHECKIN_DRAW. Anything unreadable, off or without a prize renders nothing.
import { useState, useEffect, useRef, useCallback } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, AppState, useWindowDimensions } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, space, elevation, press } from '../../constants/theme'
import { t, tCount } from '../../constants/i18n'
import { loadDrawStatus, drawSurface, hasSeenDrawWeek, markDrawWeekSeen } from '../../utils/checkinDraw'
import { onCheckinsChanged } from '../../utils/googlePlaces'
import { Button, IconButton } from '../ui'
import { awardDateLine } from './draw/common'

// Also kept in memory: a phone whose storage refuses the write must not get the card on every open.
const shownThisRun = new Set()

// The card grows upward over the map, so its text stops growing before it covers the map's own buttons.
const CARD_SCALE = 1.3

const SHOWN = ['join', 'count', 'step']

export default function DrawMapEntry({ session, lang, hidden = false, onOpen, bottom }) {
  const uid = session?.user?.id ?? null
  const { fontScale } = useWindowDimensions()
  const [info, setInfo] = useState(null)   // { uid, key, surface, status, card }
  const request = useRef(0)
  const cardUp = useRef(null)              // the week whose card this mount is holding up
  const uidRef = useRef(uid)
  uidRef.current = uid

  const load = useCallback(async () => {
    const id = ++request.current
    const res = await loadDrawStatus(supabase, lang)
    const surface = drawSurface(res)
    const key = res.status ? `${uid}:${res.status.week_start}` : null
    const seen = SHOWN.includes(surface) ? await hasSeenDrawWeek(AsyncStorage, uid, res.status.week_start) : true
    if (id !== request.current || uidRef.current !== uid) return
    setInfo(SHOWN.includes(surface)
      ? { uid, key, surface, status: res.status, card: cardUp.current === key || (!seen && !shownThisRun.has(key)) }
      : null)
  }, [uid, lang])

  // On mount (the map remounts after the draw screen), and whenever what covered it is gone.
  useEffect(() => { if (!hidden) load() }, [load, hidden])

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => { if (state === 'active') load() })
    const off = onCheckinsChanged(load)
    return () => { request.current += 1; sub?.remove(); off() }
  }, [load])

  const current = info && info.uid === uid ? info : null
  const cardShowing = !!current?.card && !hidden

  useEffect(() => {
    if (!cardShowing) return
    cardUp.current = current.key
    shownThisRun.add(current.key)
    markDrawWeekSeen(AsyncStorage, uid, current.status.week_start)
  }, [cardShowing, current, uid])

  if (!current || hidden) return null

  const dismiss = () => {
    cardUp.current = null
    setInfo(i => (i ? { ...i, card: false } : i))
  }
  const open = () => { dismiss(); onOpen?.() }

  const { surface, status } = current
  const count = surface === 'count' ? tCount('drawTickets', status.tickets, lang) : null

  if (!current.card) {
    const label = count ?? t(surface === 'join' ? 'drawJoin' : 'drawPillStep', lang)
    return (
      <TouchableOpacity style={s.pill} onPress={open} activeOpacity={press.card}
        accessibilityRole="button" accessibilityLabel={`${t('drawTitle', lang)}${t('drawSep', lang)}${label}`}>
        <Ionicons name="ticket" size={16} color="#fff" />
        <Text style={s.pillText}>{label}</Text>
      </TouchableOpacity>
    )
  }

  const title = count ?? t('drawTitle', lang)
  const foot = `${t('drawUntilSunday', lang)} · ${t('drawFreeShort', lang)}`
  const awarded = awardDateLine(status, lang)
  // The count card has no action of its own; tapping it opens the draw.
  const action = surface === 'join' ? t('drawJoin', lang) : surface === 'step' ? t('drawPillStep', lang) : null
  return (
    <View style={[s.card, bottom != null && { bottom }]}>
      <TouchableOpacity onPress={open} activeOpacity={press.card} accessibilityRole="button"
        accessibilityLabel={[title, t('drawPrizeLabel', lang), status.prize, awarded, foot].filter(Boolean).join('. ')}>
        <View style={s.head}>
          <Ionicons name="ticket" size={20} color={colors.primaryDark} />
          <Text style={s.title} maxFontSizeMultiplier={CARD_SCALE}>{title}</Text>
        </View>
        <Text style={s.label} maxFontSizeMultiplier={CARD_SCALE}>{t('drawPrizeLabel', lang)}</Text>
        <Text style={s.prize} numberOfLines={fontScale > 1.15 ? 2 : 3} maxFontSizeMultiplier={CARD_SCALE}>{status.prize}</Text>
        {!!awarded && <Text style={s.awarded} maxFontSizeMultiplier={CARD_SCALE}>{awarded}</Text>}
        <Text style={s.foot} maxFontSizeMultiplier={CARD_SCALE}>{foot}</Text>
      </TouchableOpacity>
      {!!action && <Button title={action} onPress={open} fullWidth wrap maxScale={CARD_SCALE} style={s.action} />}
      <IconButton icon="close" onPress={dismiss} accessibilityLabel={t('uiClose', lang)}
        color={colors.textSecondary} style={s.close} />
    </View>
  )
}

const s = StyleSheet.create({
  // Top left, under the chips and the map/list control; the locate button has the right side.
  pill:     { position: 'absolute', top: 100, left: 12, maxWidth: '70%', minHeight: 44, flexDirection: 'row', alignItems: 'center',
              gap: space[8], paddingHorizontal: space[16], paddingVertical: space[8], borderRadius: radii.pill,
              backgroundColor: colors.primaryDark, zIndex: 6, ...elevation.floating },
  pillText: { ...type.rowTitle, color: '#fff', flexShrink: 1 },
  card:     { position: 'absolute', left: 16, right: 16, bottom: 24, backgroundColor: colors.cardBg, borderRadius: radii.card,
              padding: space[16], zIndex: 6, ...elevation.floating },
  // Room for the close button.
  head:     { flexDirection: 'row', alignItems: 'center', gap: space[8], paddingRight: 44, marginBottom: space[8] },
  title:    { ...type.sheetTitle, color: colors.textPrimary, flexShrink: 1 },
  label:    { ...type.meta, color: colors.textSecondary },
  prize:    { ...type.rowTitle, color: colors.textPrimary, marginTop: 2 },
  awarded:  { ...type.meta, color: colors.textSecondary, marginTop: 2 },
  foot:     { ...type.meta, color: colors.textSecondary, marginTop: space[8] },
  action:   { marginTop: space[12] },
  close:    { position: 'absolute', top: space[4], right: space[4] },
})
