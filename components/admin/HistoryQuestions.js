// Admin → More → "History questions" (CHECKIN_QUESTIONS). English only, like the rest of the admin screens.
// The check-in history questions and stories stored in the database: read, edit, import, switch on/off, delete.
// Every action is one admin_* function (utils/adminQuestions.js). The server is the authority: after a write the page reads again.
// Nothing here logs. Preview and production share one database, so everything written here is real.
import { useState, useEffect, useCallback, useRef } from 'react'
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, press } from '../../constants/theme'
import {
  LANGS, MAIN_LANGS, MODE_LINES, refOf, dateOf, groupPlaces, openState, openLines, closesPlace, opensPlace, switchLine,
  loadQuestions, loadQuestionMode, setQuestionActive, setStoryActive, deleteQuestion, deleteStory, refusalText, writeErrorText,
} from '../../utils/adminQuestions'
import Button from '../ui/Button'
import ConfirmDialog from '../ui/ConfirmDialog'
import HistoryQuestionEditor from './HistoryQuestionEditor'
import HistoryImport from './HistoryImport'
import { Message, textDirection, s } from './historyQuestionsUi'

const MODE_NAMES = { off: 'Off', testers: 'Testers only', on: 'On for everyone' }
const LIST = { name: 'list' }
const EMPTY_READ = { value: null, code: null }
const STILL_BUSY = 'Still saving. Wait for it to finish, then tap again.'
const STALE_LIST = 'The list could not be read again, so it still shows the old state.'

function Texts({ map, langs, style }) {
  return langs.map(l => (
    <View key={l}>
      <Text style={s.meta}>{l}</Text>
      <Text style={[style, textDirection(l)]}>{map?.[l] || 'Missing'}</Text>
    </View>
  ))
}

function Options({ options, correct, langs }) {
  const named = langs.length > MAIN_LANGS.length
  return [0, 1, 2].map(i => (
    <View key={i} style={[s.option, correct === i && s.right]} accessible>
      <Ionicons name={correct === i ? 'checkmark-circle' : 'ellipse-outline'} size={18} color={correct === i ? colors.successInk : colors.textSecondary} />
      <View style={s.rowText}>
        {correct === i && <Text style={s.rightLabel}>Right answer</Text>}
        {langs.map(l => (
          <View key={l}>
            {named && <Text style={s.meta}>{l}</Text>}
            <Text style={[s.body, textDirection(l)]}>{options?.[i]?.[l] || `Missing (${l})`}</Text>
          </View>
        ))}
      </View>
    </View>
  ))
}

// One stored story or question.
function Item({ type, row, name, busy, others, onToggleOthers, onSwitch, onEdit, onDelete }) {
  const story = type === 'story'
  const ref = refOf(row.source_note)
  const what = story ? `story of ${name}` : `question ${ref || 'without a ref'}, ${name}`
  const langs = others ? LANGS : MAIN_LANGS
  return (
    <View style={s.item}>
      <Text style={s.heading} accessibilityRole="header">{story ? 'Story' : `Question ${ref || '(no ref)'}`}</Text>
      <Text style={[s.state, !row.is_active && s.closed]}>{row.is_active ? 'Switched on' : 'Switched off'}</Text>
      <Texts map={story ? row.story_i18n : row.question_i18n} langs={langs} style={s.body} />
      {!story && <Options options={row.options_i18n} correct={row.correct_index} langs={langs} />}
      {!story && <Text style={s.meta}>{`Kind: ${row.kind}`}</Text>}
      <Text style={s.meta}>{`Source: ${row.source_note || 'none'}`}</Text>
      <Text style={s.meta}>{`Checked: ${dateOf(row.verified_at) || 'never'}`}</Text>
      <Button title={others ? 'Hide the other seven languages' : 'Show the other seven languages'} variant="text"
        onPress={onToggleOthers} accessibilityLabel={`${others ? 'Hide' : 'Show'} the other languages of the ${what}`} wrap />
      <View style={s.actions}>
        <Button title={row.is_active ? 'Switch off' : 'Switch on'} variant={row.is_active ? 'secondary' : 'primary'} wrap disabled={busy}
          onPress={() => onSwitch(type, row, what)} accessibilityLabel={`Switch ${row.is_active ? 'off' : 'on'} the ${what}`} />
        <Button title="Edit" variant="secondary" wrap disabled={busy} onPress={() => onEdit(type, row)} accessibilityLabel={`Edit the ${what}`} />
        {!row.is_active && (
          <Button title="Delete" variant="danger" wrap disabled={busy} onPress={() => onDelete(type, row, what)} accessibilityLabel={`Delete the ${what}`} />
        )}
      </View>
    </View>
  )
}

function PlaceCard({ place, mode, open, onToggle, others, onToggleOthers, ...actions }) {
  const lines = openLines(place, mode)
  const { active } = openState(place)
  const story = !place.story ? 'missing' : place.story.is_active ? 'on' : 'off'
  const summary = `Story ${story} · ${active} question${active === 1 ? '' : 's'} switched on`
  const key = row => row.id ?? `story-${place.id}`
  const item = (type, row) => (
    <Item key={key(row)} type={type} row={row} name={place.name} others={others.has(key(row))} onToggleOthers={() => onToggleOthers(key(row))} {...actions} />
  )
  return (
    <View style={s.card}>
      <TouchableOpacity style={s.header} onPress={onToggle} activeOpacity={press.small} accessibilityRole="button" accessibilityState={{ expanded: open }}
        accessibilityLabel={`${place.name}. ${summary}. ${lines.title}. ${lines.detail}`}>
        <View style={s.rowText}>
          <Text style={s.title}>{place.name}</Text>
          <Text style={s.meta}>{summary}</Text>
          <View style={[s.row, s.stateRow]}>
            <Ionicons name={lines.open ? 'checkmark-circle' : 'lock-closed'} size={16} color={lines.open ? colors.successInk : colors.textSecondary} />
            <Text style={[s.state, s.flat, s.rowText, !lines.open && s.closed]}>{lines.title}</Text>
          </View>
          <Text style={s.meta}>{lines.detail}</Text>
        </View>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={20} color={colors.primaryDark} />
      </TouchableOpacity>
      {open && (
        <>
          {place.story ? item('story', place.story) : <Text style={[s.body, s.item]}>No story yet. Import a block to add one.</Text>}
          {place.questions.map(q => item('question', q))}
        </>
      )}
    </View>
  )
}

const toggled = (set, key) => {
  const next = new Set(set)
  if (!next.delete(key)) next.add(key)
  return next
}

export default function HistoryQuestions({ backRef, leaveRef, onBusyChange }) {
  const [data, setData] = useState(EMPTY_READ)
  const [mode, setMode] = useState(EMPTY_READ)
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState(LIST)
  const [openPlaces, setOpenPlaces] = useState(() => new Set())
  const [others, setOthers] = useState(() => new Set())
  const [confirm, setConfirm] = useState(null)
  const [msg, setMsg] = useState(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const seq = useRef(0)
  const alive = useRef(true)
  const dirtyRef = useRef(null)

  // A failed reload keeps what was already on screen. false = the list could not be read.
  const load = useCallback(async () => {
    const at = ++seq.current
    setLoading(true)
    const [rows, sw] = await Promise.all([loadQuestions(supabase), loadQuestionMode(supabase)])
    if (!alive.current || at !== seq.current) return true
    setData(prev => (rows.ok ? { value: { questions: rows.questions, stories: rows.stories }, code: null } : { value: prev.value, code: rows.code }))
    setMode(prev => (sw.ok ? { value: sw.mode, code: null } : { value: prev.value, code: sw.code }))
    setLoading(false)
    return rows.ok
  }, [])

  useEffect(() => {
    alive.current = true
    load()
    return () => { alive.current = false }
  }, [load])

  useEffect(() => { onBusyChange?.(busy) }, [busy, onBusyChange])
  useEffect(() => () => onBusyChange?.(false), [onBusyChange])

  // One write or import at a time; a second tap does nothing.
  const exclusive = useCallback(async run => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setMsg(null)
    try {
      await run()
    } finally {
      busyRef.current = false
      if (alive.current) {
        setBusy(false)
        setMsg(m => (m?.text === STILL_BUSY ? null : m))
      }
    }
  }, [])

  const askDiscard = useCallback(then => setConfirm({
    title: 'Discard your text?', message: 'What you typed here has not been saved.', confirmLabel: 'Discard', cancelLabel: 'Keep editing', destructive: true,
    run: () => { setView(LIST); then?.() },
  }), [])

  const leave = useCallback(() => {
    if (busyRef.current) return
    if (!dirtyRef.current?.()) { setView(LIST); return }
    askDiscard()
  }, [askDiscard])

  // For a tap that would unmount the page: while something is being written it refuses and says why; with unsaved text it asks and
  // holds `go` until Discard. false = nothing to protect, the caller goes on.
  useEffect(() => {
    if (!leaveRef) return undefined
    leaveRef.current = go => {
      if (busyRef.current) { setMsg({ ok: false, text: STILL_BUSY }); return true }
      if (!dirtyRef.current?.()) return false
      askDiscard(go)
      return true
    }
    return () => { leaveRef.current = null }
  }, [leaveRef, askDiscard])

  useEffect(() => {
    if (!backRef) return undefined
    backRef.current = () => {
      if (busyRef.current) return true
      if (confirm) { setConfirm(null); return true }
      if (view !== LIST) { leave(); return true }
      return false
    }
    return () => { backRef.current = null }
  }, [backRef, view, confirm, leave])

  const places = data.value ? groupPlaces(data.value.questions, data.value.stories) : []
  const placeOf = row => places.find(p => p.id === row.place_id)

  const done = (text, read) => setMsg({ ok: true, text: read ? text : `${text} ${STALE_LIST}` })

  const write = (run, text) => exclusive(async () => {
    const res = await run()
    const read = await load()
    if (!alive.current) return
    if (res.ok) done(text, read)
    else setMsg({ ok: false, text: writeErrorText(res.code) })
  })

  const onSwitch = (kind, row, what) => {
    const on = !row.is_active
    const run = () => write(
      () => (kind === 'story' ? setStoryActive(supabase, row.place_id, on) : setQuestionActive(supabase, row.id, on)),
      `Switched ${on ? 'on' : 'off'} the ${what}.`,
    )
    if (on) {
      const place = placeOf(row)
      const opens = opensPlace(place, kind, row.id) ? `This opens ${place.name}: its story and at least 2 questions will be switched on.` : null
      setConfirm({ title: 'Switch it on?', message: [`Switch on the ${what}.`, opens, switchLine(mode.value)].filter(Boolean).join('\n\n'), confirmLabel: 'Switch on', run })
    } else if (closesPlace(placeOf(row), kind, row.id)) {
      setConfirm({
        title: 'This closes the place', confirmLabel: 'Switch off', destructive: true, run,
        message: `Switching off the ${what} closes ${row.place_name}: a place needs its story and at least 2 questions switched on.`,
      })
    } else run()
  }

  const onDelete = (kind, row, what) => setConfirm({
    title: 'Delete it?', message: `Delete the ${what}. This cannot be undone.`, confirmLabel: 'Delete', destructive: true,
    run: () => write(() => (kind === 'story' ? deleteStory(supabase, row.place_id) : deleteQuestion(supabase, row.id)), `Deleted the ${what}.`),
  })

  const onEdit = (kind, row) => { setMsg(null); setView({ name: 'editor', type: kind, row }) }

  const saved = async (ok, text) => {
    const read = await load()
    if (!ok || !alive.current) return
    setView(LIST)
    done(text, read)
  }

  // The import has its own report; only a list that stayed old needs saying.
  const imported = async wrote => {
    const read = await load()
    if (!read && wrote && alive.current) setMsg({ ok: false, text: `Saved. ${STALE_LIST}` })
  }

  const current = view.name !== 'editor' || !data.value ? null
    : view.type === 'story' ? data.value.stories.find(x => x.place_id === view.row.place_id)
    : data.value.questions.find(x => x.id === view.row.id)

  return (
    <View style={s.fill}>
      <Message msg={msg} style={s.fixed} />

      {/* Kept mounted behind the editor and the import, so the list comes back where it was. */}
      <ScrollView style={[s.fill, view !== LIST && s.hidden]} contentContainerStyle={s.content}>
        <View style={s.card}>
          <Text style={s.title} accessibilityRole="header">Questions switch</Text>
          <Text style={s.state}>{mode.value ? MODE_NAMES[mode.value] : loading ? 'Reading…' : 'Could not be read'}</Text>
          {!!mode.value && <Text style={s.meta}>{MODE_LINES[mode.value]}</Text>}
          {!!mode.code && <Text style={s.error} accessibilityRole="alert" accessibilityLiveRegion="polite">{refusalText(mode.code)}</Text>}
          <Text style={s.meta}>It cannot be changed from this page.</Text>
          <View style={s.actions}>
            <Button title="Import" wrap disabled={busy} onPress={() => { setMsg(null); setView({ name: 'import' }) }} accessibilityLabel="Import questions and stories" />
            <Button title="Refresh" variant="secondary" wrap loading={loading} disabled={busy} onPress={load} accessibilityLabel="Read the questions again" />
          </View>
        </View>

        {!!data.code && (
          <View style={s.card}>
            <Text style={s.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
              {`${data.value ? 'Could not read again, showing the last list. ' : 'The questions could not be read. '}${refusalText(data.code)}`}
            </Text>
            <Button title="Try again" variant="secondary" onPress={load} accessibilityLabel="Try reading the questions again" style={s.gapTop} />
          </View>
        )}
        {!data.value && loading && <View style={s.pad}><ActivityIndicator color={colors.primary} accessibilityLabel="Loading the questions" /></View>}
        {data.value && places.length === 0 && (
          <View style={s.card}><Text style={s.body}>No questions or stories are stored yet. Use Import to add them.</Text></View>
        )}
        {places.map(p => (
          <PlaceCard key={p.id} place={p} mode={mode.value} open={openPlaces.has(p.id)} onToggle={() => setOpenPlaces(x => toggled(x, p.id))}
            others={others} onToggleOthers={k => setOthers(x => toggled(x, k))} busy={busy} onSwitch={onSwitch} onEdit={onEdit} onDelete={onDelete} />
        ))}
      </ScrollView>

      {view.name === 'editor' && (
        <HistoryQuestionEditor type={view.type} row={view.row} isOn={!!(current ?? view.row).is_active} place={placeOf(view.row)}
          placeName={view.row.place_name ?? 'Unnamed place'} busy={busy} ask={setConfirm} exclusive={exclusive} dirtyRef={dirtyRef}
          onCancel={leave} onSaved={saved} />
      )}
      {view.name === 'import' && <HistoryImport busy={busy} exclusive={exclusive} dirtyRef={dirtyRef} onClose={leave} onSaved={imported} />}

      <ConfirmDialog visible={confirm !== null} title={confirm?.title ?? ''} message={confirm?.message} confirmLabel={confirm?.confirmLabel ?? 'OK'}
        cancelLabel={confirm?.cancelLabel ?? 'Back'} destructive={confirm?.destructive === true} lang="English" stacked
        onCancel={() => setConfirm(null)} onConfirm={() => { const run = confirm?.run; setConfirm(null); run?.() }} />
    </View>
  )
}
