import { useState, useEffect } from 'react'
import { AppState, Linking } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { supabase } from '../lib/supabase'
import { IS_PREVIEW_INSTALL } from './previewTools'

// Admin partner switches (20261271), customer side: public.partner_switches() says which code-defined partners are on
// (true = shown). Only the three this app gates are read; Döveç is deliberately not read or exposed here.
// Unknown is SHOWN: a failed read uses the last good value (memory + one AsyncStorage key), and with none the partner shows.
export const SWITCHES_KEY = '@ada_partner_switches'
export const SWITCH_KEYS = ['north_houses', 'alasia_dorm', 'velesbit']
export const MIN_REFRESH_MS = 60 * 1000

let server = null          // last good server value: { north_houses, alasia_dorm, velesbit } booleans
let override = {}          // ADA Preview only, memory only, this phone only (see applyOverrideLink)
let lastAttempt = 0
let inFlight = null
let hydrated = false
let snapshot = null
const listeners = new Set()

function compute() {
  const out = {}
  for (const k of SWITCH_KEYS) {
    out[k] = IS_PREVIEW_INSTALL && typeof override[k] === 'boolean' ? override[k] : server?.[k] !== false
  }
  return out
}
function publish() {
  snapshot = compute()
  listeners.forEach(fn => fn(snapshot))
}
export function getPartnerSwitches() {
  if (!snapshot) snapshot = compute()
  return snapshot
}

function pick(raw) {
  if (!raw || typeof raw !== 'object') return null
  const out = {}
  for (const k of SWITCH_KEYS) out[k] = raw[k] !== false
  return out
}

async function hydrate() {
  if (hydrated) return
  hydrated = true
  try {
    const raw = await AsyncStorage.getItem(SWITCHES_KEY)
    const saved = raw ? pick(JSON.parse(raw)) : null
    if (saved && !server) { server = saved; publish() }
  } catch {}
}

// At most one read a minute (a read is an attempt, successful or not). Never throws.
export function refreshPartnerSwitches() {
  if (inFlight) return inFlight
  const now = Date.now()
  if (lastAttempt && now - lastAttempt < MIN_REFRESH_MS) return Promise.resolve()
  lastAttempt = now
  inFlight = (async () => {
    await hydrate()
    try {
      const { data, error } = await supabase.rpc('partner_switches')
      const next = error ? null : pick(data)
      if (next) {
        server = next
        publish()
        try { await AsyncStorage.setItem(SWITCHES_KEY, JSON.stringify(next)) } catch {}
      }
    } catch {}
  })().finally(() => { inFlight = null })
  return inFlight
}

let foregroundSub = null
function watchForeground() {
  if (foregroundSub) return
  foregroundSub = AppState.addEventListener('change', state => { if (state === 'active') refreshPartnerSwitches() })
}

// { north_houses, alasia_dorm, velesbit } booleans. Read them as `!== false`.
export function usePartnerSwitches() {
  const [value, setValue] = useState(getPartnerSwitches)
  useEffect(() => {
    listeners.add(setValue)
    setValue(getPartnerSwitches())
    watchForeground()
    refreshPartnerSwitches()
    return () => { listeners.delete(setValue) }
  }, [])
  return value
}

// ─── ADA Preview only: local override ────────────────────────────────────────
// ada://preview-partner-switch?velesbit=off&north_houses=on&alasia_dorm=off, or ?reset. Lets the device check hide and
// show a partner on THIS phone without touching the real server switch. Memory only: never AsyncStorage, never the
// server; cleared on sign-out and on app restart. Every step re-checks IS_PREVIEW_INSTALL (channel preview AND the
// preview variant), so a production install ignores the link and reads the server value. No UI, no text.
export function parsePreviewSwitchLink(url) {
  const m = typeof url === 'string' && /^ada:\/\/preview-partner-switch\?(reset|[a-z_]+=[a-z]+(?:&[a-z_]+=[a-z]+)*)$/.exec(url)
  if (!m) return null
  if (m[1] === 'reset') return { reset: true }
  const set = {}
  for (const pair of m[1].split('&')) {
    const [k, v] = pair.split('=')
    if (SWITCH_KEYS.includes(k) && (v === 'on' || v === 'off')) set[k] = v === 'on'
  }
  return Object.keys(set).length ? { set } : null
}

export function applyOverrideLink(url) {
  if (!IS_PREVIEW_INSTALL) return false
  const parsed = parsePreviewSwitchLink(url)
  if (!parsed) return false
  override = parsed.reset ? {} : { ...override, ...parsed.set }
  publish()
  return true
}

export function clearOverride() {
  if (!Object.keys(override).length) return
  override = {}
  publish()
}

export function registerPreviewOverride() {
  if (!IS_PREVIEW_INSTALL) return
  Promise.resolve(Linking.getInitialURL()).then(url => { if (url) applyOverrideLink(url) }).catch(() => {})
  Linking.addEventListener('url', ({ url }) => { applyOverrideLink(url) })
  supabase.auth.onAuthStateChange(event => { if (event === 'SIGNED_OUT') clearOverride() })
}
registerPreviewOverride()
