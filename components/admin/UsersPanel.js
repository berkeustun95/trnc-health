import { useState, useEffect, useCallback, useRef } from 'react'
import { View, Text, TextInput, ScrollView, TouchableOpacity, ActivityIndicator, RefreshControl, AppState, Alert, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors, radii, elevation, press } from '../../constants/theme'
import {
  MIN_QUERY, RECENT_LIMIT, createLatest, findUsers, recentSignups, loadUserCard, setUserRole, setUserBlocked,
  holdBlock, undoBlock, flushBlock, blockToast, userName, nameLabel,
} from '../../utils/adminUsers'
import UserCard, { RolePill, BlockedPill } from './UserCard'
import UndoToast from './UndoToast'
import ConfirmDialog from '../ui/ConfirmDialog'

const SEARCH_MS = 300
// Taps this soon after the last action are dropped, not repeated.
const SETTLE_MS = 400

function UserRow({ user, onOpen }) {
  const name = userName(user)
  return (
    <TouchableOpacity style={s.row} onPress={onOpen} activeOpacity={press.card} accessibilityRole="button"
      accessibilityLabel={`${nameLabel(user)}, ${user.email ?? 'no email'}, ${user.role ?? 'unknown role'}${user.blocked ? ', blocked' : ''}`}>
      <View style={{ flex: 1 }}>
        <Text style={[s.rowName, !name && s.rowNameMuted]} numberOfLines={1}>{nameLabel(user)}</Text>
        <Text style={s.rowEmail} numberOfLines={1}>{user.email ?? 'No email'}</Text>
      </View>
      <View style={s.rowPills}>
        <RolePill role={user.role} />
        {user.blocked && <BlockedPill />}
      </View>
    </TouchableOpacity>
  )
}

// Facts the server confirmed after a save, copied onto the list rows so they do not wait for the next read.
const patchRows = (rows, card) => (rows ? rows.map(r => (r.id === card.id ? { ...r, role: card.role, blocked: card.blocked, ugc_banned_until: card.ugc_banned_until } : r)) : rows)

const CONFIRMS = {
  perm: name => ({ title: `Block ${name ?? 'this user'} permanently?`, message: "They won't be able to post or send messages until an admin unblocks them.", confirmLabel: 'Block' }),
  admin: name => ({ title: `Make ${name ?? 'this user'} an admin?`, message: 'They get full admin access: reports, partners, users and every admin tool.', confirmLabel: 'Make admin' }),
  customer: name => ({ title: `Make ${name ?? 'this user'} a customer?`, message: 'They lose admin access at once.', confirmLabel: 'Make customer' }),
}

// The admin Users tab: newest sign-ups, one search field, and the user card. A Block holds the server call for 5 s (Undo); the hold
// itself lives in utils/adminUsers.js so it survives this tab closing. backRef: the shell asks it first on Back.
// initialQuery / initialOpenId (both optional): the tab opened from the global search with that text typed, or with that card open.
// A card opened that way closes with onEntryClosed (the shell goes back to the search) instead of falling to this tab's list.
export default function UsersPanel({ selfId, backRef, initialQuery, initialOpenId, onEntryClosed }) {
  const [query, setQuery] = useState(initialQuery ?? '')
  const [recent, setRecent] = useState(null)
  const [recentFailed, setRecentFailed] = useState(false)
  const [results, setResults] = useState(null)
  const [searchFailed, setSearchFailed] = useState(false)
  const [searching, setSearching] = useState(false)
  const [searchNonce, setSearchNonce] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [openId, setOpenId] = useState(initialOpenId ?? null)
  const [card, setCard] = useState(null)
  const [cardError, setCardError] = useState(null)   // the card could not be read: the sentence to show
  const [notice, setNotice] = useState(null)
  const [busy, setBusy] = useState(false)
  const [pendingId, setPendingId] = useState(null)   // a block on hold (Undo bar up)
  const [confirm, setConfirm] = useState(null)       // 'perm' | 'admin' | 'customer'
  const [toast, setToast] = useState(null)
  const mounted = useRef(true)
  const recentRef = useRef(null)   // mirrors recent/card so a failed read can branch outside a state updater
  const cardRef = useRef(null)
  const openRef = useRef(null)
  const pendingRef = useRef(null)
  const lastActionAt = useRef(0)
  const confirmSent = useRef(false)
  const searchLatest = useRef(createLatest())
  const cardLatest = useRef(createLatest())
  const entryOpen = useRef(!!initialOpenId)
  const entryClosedRef = useRef(onEntryClosed)
  entryClosedRef.current = onEntryClosed
  openRef.current = openId

  const trimmed = query.trim()
  const searchOn = trimmed.length >= MIN_QUERY

  const loadRecent = useCallback(async () => {
    const res = await recentSignups(RECENT_LIMIT)
    if (!mounted.current) return
    if (res.ok) { recentRef.current = res.data; setRecent(res.data); setRecentFailed(false) } else if (recentRef.current === null) setRecentFailed(true)
  }, [])

  useEffect(() => {
    mounted.current = true
    loadRecent()
    return () => { mounted.current = false; flushBlock() }
  }, [loadRecent])

  useEffect(() => {
    const sub = AppState.addEventListener('change', st => { if (st !== 'active') flushBlock() })
    return () => sub.remove()
  }, [])

  // Search: debounced, and only the newest reply is kept. Every change of the text takes a ticket, so a slower older reply
  // (or one that lands after the field went back under 2 characters) is dropped.
  useEffect(() => {
    const ticket = searchLatest.current.begin()
    if (trimmed.length < MIN_QUERY) { setResults(null); setSearchFailed(false); setSearching(false); return undefined }
    setSearching(true); setSearchFailed(false)
    const timer = setTimeout(async () => {
      const res = await findUsers(trimmed)
      if (!mounted.current || !searchLatest.current.isCurrent(ticket)) return
      setSearching(false)
      if (res.ok) { setResults(res.data); setSearchFailed(false) } else { setResults(null); setSearchFailed(true) }
    }, SEARCH_MS)
    return () => clearTimeout(timer)
  }, [trimmed, searchNonce])

  // The card read. A failure with a card already shown keeps the card and says so; with none, the card view shows the sentence.
  const readCard = useCallback(async id => {
    const ticket = cardLatest.current.begin()
    const res = await loadUserCard(id)
    if (!mounted.current || !cardLatest.current.isCurrent(ticket) || openRef.current !== id) return
    if (res.ok) {
      cardRef.current = res.data; setCard(res.data); setCardError(null)
      setRecent(prev => { const next = patchRows(prev, res.data); recentRef.current = next; return next }); setResults(prev => patchRows(prev, res.data))
    } else if (res.code === 'NOT_FOUND' || res.code === 'NOT_ADMIN') {
      cardRef.current = null; setCard(null); setCardError({ message: res.message, retryable: false })
    } else if (cardRef.current === null) {
      setCardError({ message: 'This account could not be loaded. Check your connection and try again.', retryable: true })
    } else {
      setNotice('Could not refresh this account. Showing the last read.')
    }
  }, [])

  useEffect(() => { if (initialOpenId) readCard(initialOpenId) }, [])

  function open(id) {
    if (Date.now() - lastActionAt.current < SETTLE_MS) return
    entryOpen.current = false
    cardRef.current = null; setCard(null); setCardError(null); setNotice(null); setConfirm(null); setBusy(false)
    openRef.current = id
    setOpenId(id)
    readCard(id)
  }
  function close() {
    cardLatest.current.begin()
    setOpenId(null); cardRef.current = null; setCard(null); setCardError(null); setNotice(null); setConfirm(null)
    if (entryOpen.current) { entryOpen.current = false; entryClosedRef.current?.() }
  }

  useEffect(() => {
    if (!backRef) return undefined
    backRef.current = () => {
      if (confirm) { setConfirm(null); return true }
      if (openId) { close(); return true }
      return false
    }
    return () => { backRef.current = null }
  }, [backRef, openId, confirm])

  // One action per ~400 ms, and none while a call is in flight.
  const gate = () => {
    const now = Date.now()
    if (busy || now - lastActionAt.current < SETTLE_MS) return false
    lastActionAt.current = now
    return true
  }

  function startBlock(duration) {
    if (!card) return
    const { id } = card
    const name = userName(card)
    setConfirm(null); setNotice(null)
    entryOpen.current = false   // Back now lands on the Users list with the Undo bar still up, not out of the tab (which would flush the block)
    pendingRef.current = id
    setPendingId(id)
    holdBlock({ key: id, userId: id, name, duration }, {
      onStart: () => { if (mounted.current) setToast(null) },
      onDone: () => { if (mounted.current && openRef.current === id) readCard(id) },
      onFail: res => {
        if (!mounted.current) { Alert.alert('Not saved', res.message); return }
        if (openRef.current === id) { setNotice(res.message); readCard(id) }
      },
      onSettled: () => {
        if (!mounted.current) return
        if (pendingRef.current === id) { pendingRef.current = null; setPendingId(null) }
      },
    })
    setToast({ message: blockToast(name, duration) })
  }

  function undo() {
    const d = undoBlock()
    setToast(null)
    if (d) { if (pendingRef.current === d.userId) { pendingRef.current = null; setPendingId(null) } } else setNotice('Too late to undo. It is being saved.')
  }

  async function run(call) {
    if (!card) return
    const { id } = card
    setBusy(true); setNotice(null)
    const res = await call(id)
    if (!mounted.current) return
    const current = openRef.current === id   // the admin may have moved to another card while the call ran
    if (!res.ok && current) setNotice(res.message)
    await readCard(id)
    if (mounted.current && openRef.current === id) setBusy(false)
  }

  const askBlock = d => { if (d === 'permanent') { confirmSent.current = false; setConfirm('perm') } else startBlock(d) }
  const askRole = r => { confirmSent.current = false; setConfirm(r) }
  function confirmed() {
    if (confirmSent.current || !confirm || !card) return
    confirmSent.current = true
    const kind = confirm
    lastActionAt.current = Date.now()
    if (kind === 'perm') startBlock('permanent')
    else { setConfirm(null); run(id => setUserRole(id, kind)) }
  }

  const refresh = async () => { setRefreshing(true); await loadRecent(); setRefreshing(false) }

  if (openId) {
    return (
      <View style={s.root}>
        {card ? (
          <UserCard card={card} selfId={selfId} notice={notice} busy={busy} pending={pendingId === card.id} onBack={close}
            onBlock={d => { if (gate()) askBlock(d) }}
            onUnblock={() => { if (gate()) run(id => setUserBlocked(id, 'none')) }}
            onRole={r => { if (gate()) askRole(r) }}
            onDismissNotice={() => setNotice(null)} />
        ) : (
          <View style={s.root}>
            <TouchableOpacity style={s.back} onPress={close} activeOpacity={press.small} accessibilityRole="button" accessibilityLabel="Back to the list">
              <Ionicons name="chevron-back" size={20} color={colors.primaryDark} />
              <Text style={s.backText}>Users</Text>
            </TouchableOpacity>
            {cardError
              ? (
                <View style={s.center} accessibilityLiveRegion="polite">
                  <Text style={s.errTitle}>{cardError.message}</Text>
                  {cardError.retryable && (
                    <TouchableOpacity style={s.retry} onPress={() => { setCardError(null); readCard(openId) }} accessibilityRole="button" accessibilityLabel="Try again">
                      <Text style={s.retryText}>Try again</Text>
                    </TouchableOpacity>
                  )}
                </View>
              )
              : <View style={s.center}><ActivityIndicator color={colors.primary} /></View>}
          </View>
        )}
        {confirm !== null && card && (
          <ConfirmDialog visible={confirm !== null} destructive {...CONFIRMS[confirm](userName(card))} cancelLabel="Cancel"
            onConfirm={confirmed} onCancel={() => setConfirm(null)} lang="English" />
        )}
        {toast && <UndoToast message={toast.message} onUndo={undo} />}
      </View>
    )
  }

  const rows = searchOn ? results : recent
  const failed = searchOn ? searchFailed : recentFailed && recent === null
  return (
    <View style={s.root}>
      <View style={s.searchBox}>
        <Ionicons name="search" size={18} color={colors.textSecondaryOnPage} />
        <TextInput style={s.input} value={query} onChangeText={setQuery} placeholder="Name, email or user ID" placeholderTextColor={colors.textSecondaryOnPage}
          autoCapitalize="none" autoCorrect={false} returnKeyType="search" accessibilityLabel="Search users by name, email or user ID" />
        {query.length > 0 && (
          <TouchableOpacity style={s.clear} onPress={() => setQuery('')} accessibilityRole="button" accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={20} color={colors.textSecondaryOnPage} />
          </TouchableOpacity>
        )}
      </View>
      <Text style={s.heading}>{searchOn ? 'Results' : 'Newest sign-ups'}</Text>
      {failed ? (
        <View style={s.center} accessibilityLiveRegion="polite">
          <Text style={s.errTitle}>{searchOn ? 'Search could not be run' : 'Users could not be loaded'}</Text>
          <Text style={s.errSub}>Check your connection and try again.</Text>
          <TouchableOpacity style={s.retry} onPress={() => { if (searchOn) setSearchNonce(n => n + 1); else { setRecentFailed(false); loadRecent() } }}
            accessibilityRole="button" accessibilityLabel="Try again">
            <Text style={s.retryText}>Try again</Text>
          </TouchableOpacity>
        </View>
      ) : rows === null ? (
        <View style={s.center}><ActivityIndicator color={colors.primary} /></View>
      ) : (
        <ScrollView contentContainerStyle={s.list} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled"
          refreshControl={searchOn ? undefined : <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />}>
          {rows.length === 0 && (
            <View style={s.empty}>
              <Text style={s.emptyTitle}>{searchOn ? 'No users found' : 'No sign-ups yet'}</Text>
              {searchOn && <Text style={s.errSub}>Try another name, email or the full user ID.</Text>}
            </View>
          )}
          {rows.map(u => <UserRow key={u.id} user={u} onOpen={() => open(u.id)} />)}
          {searching && <ActivityIndicator color={colors.primary} style={{ marginTop: 12 }} />}
        </ScrollView>
      )}
      {toast && <UndoToast message={toast.message} onUndo={undo} />}
    </View>
  )
}

const s = StyleSheet.create({
  root:      { flex: 1 },
  center:    { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 24 },
  back:      { flexShrink: 0, flexDirection: 'row', alignItems: 'center', minHeight: 44, alignSelf: 'flex-start', paddingRight: 12 },
  backText:  { fontSize: 15, fontFamily: 'Inter_600SemiBold', color: colors.primaryDark },
  searchBox: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, backgroundColor: colors.card, borderRadius: radii.md, borderWidth: 1, borderColor: colors.fieldBorder, paddingLeft: 12, marginBottom: 12 },
  input:     { flex: 1, minHeight: 44, fontSize: 16, fontFamily: 'Inter_400Regular', color: colors.textPrimary },
  clear:     { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  heading:   { flexShrink: 0, fontSize: 14, lineHeight: 20, fontFamily: 'Inter_600SemiBold', color: colors.textSecondaryOnPage, marginBottom: 8 },
  list:      { paddingBottom: 96 },
  row:       { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 64, backgroundColor: colors.card, borderRadius: radii.md, paddingVertical: 10, paddingHorizontal: 14, marginBottom: 8, ...elevation.card },
  rowName:   { fontSize: 16, lineHeight: 22, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  rowNameMuted: { fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage },
  rowEmail:  { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage },
  rowPills:  { alignItems: 'flex-end', gap: 4, flexShrink: 0 },
  empty:     { alignItems: 'center', gap: 8, paddingVertical: 48 },
  emptyTitle:{ fontSize: 16, lineHeight: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  errTitle:  { fontSize: 16, lineHeight: 22, fontFamily: 'Inter_700Bold', color: colors.textPrimary, textAlign: 'center' },
  errSub:    { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', color: colors.textSecondaryOnPage, textAlign: 'center', marginTop: 4 },
  retry:     { minHeight: 44, paddingHorizontal: 20, borderRadius: radii.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', marginTop: 16 },
  retryText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.card },
})
