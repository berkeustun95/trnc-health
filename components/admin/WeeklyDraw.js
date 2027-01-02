// Admin → More → "Weekly draw" (CHECKIN_DRAW). English only, like the rest of the admin screens.
// Every action is one admin_* function (utils/adminDraw.js). The server is the authority: after a write the page reads again.
// Privacy: a tester's e-mail and a prize code are cleared after use and never logged; people are shown by name only, and only here.
import { useState, useEffect, useCallback, useRef } from 'react'
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, font, elevation, press, TAP, space } from '../../constants/theme'
import { normalizePrizeCode, formatPrizeCode } from '../../utils/checkinDraw'
import {
  PRIZE_LANGUAGES, REQUIRED_LANGUAGES, cleanPrize, isDate, addDays, weekChoices, weekLabel, dayLabel, instantLabel,
  loadDrawSwitch, setDrawMode, addTester, removeTester, savePrizeWeek, publishPrizeWeek, cancelPrizeWeek, loadPrizeWeeks,
  markPrizeUsed, cancelPrizeCode, runTestDraw, loadDrawFlags, clearDrawFlag, loadDrawMisses,
} from '../../utils/adminDraw'
import KeyboardAwareForm from '../KeyboardAwareForm'
import ConfirmDialog from '../ui/ConfirmDialog'
import Button from '../ui/Button'
import { Field, Block, adminErrorLine } from './EventsOrganiserSettings'

const KIND_OPTIONS = [{ value: 'test', label: 'Test week' }, { value: 'real', label: 'Real week' }]
const MODE_OPTIONS = [{ value: 'off', label: 'Off' }, { value: 'testers', label: 'Testers only' }]
const MODE_NAMES = { off: 'Off', testers: 'Testers only', on: 'On for everyone' }
const NOT_INSTALLED = 'The database part of the weekly draw is not installed yet. Nothing can be read or changed here until its migrations are applied.'

const REFUSAL_TEXT = {
  save: {
    BAD_WEEK: 'The server says the week must start on a Monday.',
    BAD_DATE: 'The award date must be after the Sunday of that week.',
    WEEK_STARTED: 'That real week has already started. It can no longer be saved.',
    LOCKED: 'That week is already drawn or cancelled and cannot change.',
    BAD_PRIZE: 'The server refused the prize text. Turkish and English are both required.',
  },
  publish: {
    NOT_FOUND: 'No saved prize for that week. Save it first.',
    LOCKED: 'That week is already drawn or cancelled.',
    WEEK_STARTED: 'That real week has already started. It can only be cancelled now.',
  },
  cancelWeek: {
    REASON_NEEDED: 'Write a reason first.',
    NOT_FOUND: 'That week no longer exists.',
    LOCKED: 'That week is already drawn or cancelled.',
  },
  markUsed: {
    BAD_INPUT: 'A prize code has 8 letters and numbers. Nothing was sent.',
    NOT_FOUND: 'No prize has that code. A cancelled code is not found either.',
    ALREADY_USED: 'That code was already marked as used.',
    EXPIRED: 'That code has expired.',
  },
  cancelCode: {
    NOT_FOUND: 'There is no code to cancel for that week.',
    ALREADY_USED: 'That code was already used.',
    NOT_BANNED: 'Only a banned winner\'s code can be cancelled.',
  },
  setMode: {
    NEEDS_MIGRATION: 'Switching on for everyone needs its own database migration.',
    BAD_PART: 'The server refused that part.',
    BAD_MODE: 'The server refused that setting.',
  },
  addTester: { NOT_FOUND: 'No signed-up account has that email.' },
  removeTester: { NOT_FOUND: 'No tester has that email.' },
  testDraw: { NOT_TESTING: 'Set the switch to Testers only first.' },
  clearFlag: { NOT_FOUND: 'That flag is already cleared.' },
}

const TEST_DRAW_TEXT = {
  drawn: { ok: true, text: 'A winner was picked. The winner and the admins were notified.' },
  no_tickets: { ok: true, text: 'Drawn with no tickets: there is no winner, and this week cannot be drawn again.' },
  waiting: { ok: false, text: 'Not drawn: the switch is not on Testers only.' },
  no_prize: { ok: false, text: 'Not drawn: that week has no published prize open for a draw.' },
  already: { ok: false, text: 'That week was already drawn.' },
  not_over: { ok: false, text: 'Not drawn: that week is not over yet.' },
}

export function codeLine(code, action) {
  if (code === 'MISSING') return NOT_INSTALLED
  if (code === 'NETWORK') return 'No connection. Read the page again before retrying.'
  return REFUSAL_TEXT[action]?.[code] ?? adminErrorLine({ message: code })
}

const formOf = (saved, week) => ({
  prize: Object.fromEntries(PRIZE_LANGUAGES.map(l => [l, String(saved?.prize?.[l] ?? '')])),
  partner: saved?.partner ?? '',
  awardOn: saved?.awardOn ?? addDays(week, 7),
})
const sameForm = (a, b) => JSON.stringify([cleanPrize(a.prize), a.partner.trim(), a.awardOn.trim()]) ===
  JSON.stringify([cleanPrize(b.prize), b.partner.trim(), b.awardOn.trim()])

const EMPTY_READ = { value: null, code: null }
// A failed reload keeps what was already on screen.
const merge = (prev, res, field) => (res.ok ? { value: res[field], code: null } : { value: prev.value, code: res.code })

function Message({ msg }) {
  if (!msg) return null
  return <Text style={[s.msg, msg.ok ? s.ok : s.error]} accessibilityRole="alert">{msg.text}</Text>
}

function ReadError({ read, onRetry, what }) {
  if (!read.code) return null
  return (
    <View style={s.readError}>
      <Text style={s.error} accessibilityRole="alert">{what}: {read.code === 'MISSING' ? NOT_INSTALLED : codeLine(read.code)}</Text>
      <Button title="Try again" variant="secondary" onPress={onRetry} accessibilityLabel={`Try again: ${what}`} style={s.gapTop} />
    </View>
  )
}

function Section({ title, children }) {
  // Two views: the clip trims the block's top line at the corners, and would cut the shadow on the same view.
  return <View style={s.card}><View style={s.clip}><Block title={title}>{children}</Block></View></View>
}

// Not the organiser card's control: that one is 40 pt on a live screen.
function Segmented({ options, value, onChange, label }) {
  return (
    <View style={s.segTrack} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map(o => {
        const on = o.value === value
        return (
          <TouchableOpacity key={o.value} style={[s.seg, on && s.segOn]} onPress={() => onChange(o.value)} activeOpacity={press.small}
            accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${label}: ${o.label}`}>
            <Text style={[s.segText, on && s.segTextOn]}>{o.label}</Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

function Arrow({ icon, label, disabled, onPress }) {
  return (
    <TouchableOpacity style={[s.arrow, disabled && s.dim]} onPress={onPress} disabled={disabled} activeOpacity={press.small}
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}>
      <Ionicons name={icon} size={20} color={colors.primaryDark} />
    </TouchableOpacity>
  )
}

function visibilityLine(saved, draw) {
  if (saved.outcome === 'cancelled') return 'Cancelled. Nobody sees it.'
  if (saved.outcome) return 'Already drawn. It cannot change.'
  if (!saved.publishedAt) return 'Saved, not published. Nobody sees it and it earns no tickets.'
  const at = `Published ${instantLabel(saved.publishedAt)}.`
  if (saved.isTest) return `${at} ${draw?.mode === 'testers' ? 'Testers see it during that week.' : 'Nobody sees it while the switch is not on Testers only.'}`
  if (!draw) return at
  const live = draw.mode === 'on' && !!draw.liveFrom && saved.week >= draw.liveFrom
  return `${at} ${live ? 'Everyone sees it during that week.' : 'Users do not see it: the draw is not on for everyone for that week.'}`
}

function PrizeSection({ weeks, draw, busy, msg, onSave, onPublish }) {
  const [kind, setKind] = useState('test')
  const [picked, setPicked] = useState(null)
  const [drafts, setDrafts] = useState({})

  const isTest = kind === 'test'
  const choices = weekChoices(isTest)
  const week = choices.includes(picked) ? picked : choices[0]
  const at = choices.indexOf(week)
  const key = `${week}|${kind}`
  const saved = weeks.find(w => w.week === week && w.isTest === isTest) ?? null
  const base = formOf(saved, week)
  const form = drafts[key] ?? base
  const dirty = !!drafts[key] && !sameForm(drafts[key], base)
  const locked = !!saved?.outcome

  const edit = patch => setDrafts(d => ({ ...d, [key]: { ...(d[key] ?? base), ...patch } }))
  // Only the text that was sent is dropped: anything typed while it saved stays.
  const forget = sent => setDrafts(d => {
    if (d[key] !== sent) return d
    const next = { ...d }
    delete next[key]
    return next
  })

  const missingLanguage = REQUIRED_LANGUAGES.filter(l => !form.prize[l].trim())
  const awardOk = isDate(form.awardOn.trim()) && form.awardOn.trim() > addDays(week, 6)
  const canSave = !busy && !locked && missingLanguage.length === 0 && awardOk && (dirty || !saved)
  const canPublish = !busy && !!saved && !saved.publishedAt && !locked && !dirty

  return (
    <Section title="Next prize">
      <Segmented options={KIND_OPTIONS} value={kind} onChange={setKind} label="Week type" />
      <Text style={s.hint}>{isTest ? 'Test week: only testers see it, and you run its draw by hand below.' : 'Real week: for everyone, drawn automatically on the Monday after it.'}</Text>

      <View style={s.stepper}>
        <Arrow icon="chevron-back" label="Earlier week" disabled={at <= 0} onPress={() => setPicked(choices[at - 1])} />
        <View style={s.stepperText}>
          <Text style={s.weekTitle} accessibilityRole="header">{isTest ? 'TEST' : 'REAL'} · Week {weekLabel(week)}</Text>
          <Text style={s.hint}>Starts {dayLabel(week)}. The server decides what is allowed.</Text>
        </View>
        <Arrow icon="chevron-forward" label="Later week" disabled={at >= choices.length - 1} onPress={() => setPicked(choices[at + 1])} />
      </View>

      <Text style={s.status}>{saved ? visibilityLine(saved, draw) : 'No prize saved = no draw, and ticket counts stay hidden.'}</Text>

      {locked ? (
        <Text style={s.body}>{saved.prize.English}</Text>
      ) : (
        <View>
          {PRIZE_LANGUAGES.map(l => (
            <Field key={`${key}-${l}`} label={`Prize in ${l}${REQUIRED_LANGUAGES.includes(l) ? ' (required)' : ''}`} value={form.prize[l]}
              onChangeText={v => edit({ prize: { ...form.prize, [l]: v } })} autoCapitalize="sentences" />
          ))}
          <Text style={s.hint}>People whose language is left empty see the English text.</Text>
          <Field label="Partner (optional)" value={form.partner} onChangeText={v => edit({ partner: v })} autoCapitalize="words" style={s.gapTop} />
          <Field label="Prize award date (YYYY-MM-DD)" value={form.awardOn} onChangeText={v => edit({ awardOn: v })}
            keyboardType="numbers-and-punctuation" maxLength={10} invalid={!awardOk} hint={awardOk ? dayLabel(form.awardOn.trim()) : 'A date after the Sunday of that week.'} />
          <Text style={s.hint}>A winning code is valid for 14 days from the draw. It is not set here.</Text>
          {dirty && <Text style={s.unsaved}>Unsaved changes. Save before publishing.</Text>}
          <Button title="Save prize" loading={busy === 'save'} disabled={!canSave} style={s.gapTop}
            disabledHint={missingLanguage.length ? `Missing prize text: ${missingLanguage.join(', ')}.` : undefined}
            onPress={() => onSave({ week, isTest, ...form, awardOn: form.awardOn.trim() }, saved, () => forget(drafts[key]))} />
          {!!saved && !saved.publishedAt && (
            <Button title="Publish" variant="secondary" loading={busy === 'publish'} disabled={!canPublish} style={s.gapTop}
              onPress={() => onPublish(week, isTest)} />
          )}
        </View>
      )}
      <Message msg={msg} />
    </Section>
  )
}

function stateLine(w) {
  if (w.outcome === 'cancelled') return `Cancelled${w.cancelReason ? `: ${w.cancelReason}` : ''}`
  if (w.outcome === 'no_tickets') return 'No tickets, no winner'
  if (w.outcome === 'drawn') return w.winnerLeft ? 'Winner picked, but that account was since deleted' : 'Winner picked'
  if (!w.publishedAt) return 'Saved, not published'
  return w.waiting ? 'Week over, waiting for the draw' : 'Published, not drawn yet'
}

function codeStateLine(winner) {
  switch (winner.codeState) {
    case 'used': return `Code used ${instantLabel(winner.usedAt)}`
    case 'expired': return `Code expired ${instantLabel(winner.expiresAt)} without being used`
    case 'cancelled': return 'Code cancelled'
    case 'active': return `Code not used yet, valid until ${instantLabel(winner.expiresAt)}`
    default: return 'Code state unknown'
  }
}

function WeekRow({ w, mode, busy, onRunTest, onCancelWeek, onCancelCode }) {
  const [cancelling, setCancelling] = useState(false)
  const [reason, setReason] = useState('')
  const name = `${w.isTest ? 'test' : 'real'} week ${weekLabel(w.week)}`
  const open = !w.outcome
  const winner = w.winner
  const tickets = w.ticketsInDraw != null ? `${w.tickets ?? 0} tickets, ${w.ticketsInDraw} in the draw` : `${w.tickets ?? 0} tickets`

  return (
    <View style={s.week}>
      <Text style={s.weekTitle}>{w.isTest ? 'TEST' : 'REAL'} · {weekLabel(w.week)}</Text>
      <Text style={s.body}>{w.prize.English}{w.partner ? ` · ${w.partner}` : ''}</Text>
      <Text style={s.meta}>Award date {dayLabel(w.awardOn)} · {tickets}</Text>
      <Text style={s.state}>{stateLine(w)}</Text>
      {!!w.faultCode && <Text style={s.error}>The draw job failed (code {w.faultCode}). It is tried again every hour.</Text>}
      {!!winner && (
        <View style={s.winner}>
          <Text style={s.body}>Winner: {winner.name ?? 'No name'}</Text>
          <Text style={s.meta}>{codeStateLine(winner)}</Text>
          {winner.guardianMissing && <Text style={s.error}>Winner has no guardian right now. The code is safe and appears once a new guardian is linked.</Text>}
          {winner.needsGuardian && !winner.guardianMissing && (
            <Text style={winner.hasGuardian ? s.meta : s.error}>
              {winner.hasGuardian ? 'Under-18 rules: the guardian collects the prize.' : 'Needs a guardian, and there is no valid guardian right now.'}
            </Text>
          )}
          {winner.familyWarning && <Text style={s.error}>Check before handing over: linked family accounts checked in at the same place within minutes.</Text>}
          {winner.banned && <Text style={s.error}>The winner is banned.</Text>}
          {winner.banned && (winner.codeState === 'active' || winner.codeState === 'expired') && (
            <Button title="Cancel the code" variant="danger" disabled={!!busy} style={s.gapTop}
              accessibilityLabel={`Cancel the code, ${name}`} onPress={() => onCancelCode(w)} />
          )}
        </View>
      )}
      {w.isTest && open && !!w.publishedAt && (
        <Button title="Run test draw" disabled={!!busy || mode !== 'testers'} loading={busy === `test|${w.week}`} style={s.gapTop}
          disabledHint={mode !== 'testers' ? 'Set the switch to Testers only to run it.' : undefined}
          accessibilityLabel={`Run test draw, ${name}`} onPress={() => onRunTest(w)} />
      )}
      {open && !cancelling && (
        <Button title="Cancel this week" variant="text" disabled={!!busy} accessibilityLabel={`Cancel this week, ${name}`} onPress={() => setCancelling(true)} />
      )}
      {open && cancelling && (
        <View style={s.gapTop}>
          <Field label={`Reason for cancelling the ${name}`} value={reason} onChangeText={setReason} maxLength={500} autoCapitalize="sentences" />
          <Button title="Cancel week" variant="danger" disabled={!!busy || !reason.trim()} accessibilityLabel={`Cancel week, ${name}`}
            onPress={() => onCancelWeek(w, reason)} />
          <Button title="Keep it" variant="text" accessibilityLabel={`Keep it, ${name}`} onPress={() => setCancelling(false)} />
        </View>
      )}
    </View>
  )
}

export default function WeeklyDraw() {
  const [draw, setDraw] = useState(EMPTY_READ)
  const [weeks, setWeeks] = useState(EMPTY_READ)
  const [flags, setFlags] = useState(EMPTY_READ)
  const [misses, setMisses] = useState(EMPTY_READ)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(null)
  const [msgs, setMsgs] = useState({})
  const [confirm, setConfirm] = useState(null)
  const [code, setCode] = useState('')
  const [email, setEmail] = useState('')
  const seq = useRef(0)
  const busyRef = useRef(false)
  const alive = useRef(true)

  const load = useCallback(async () => {
    const mine = ++seq.current
    setLoading(true)
    const [a, b, c, d] = await Promise.all([loadDrawSwitch(supabase), loadPrizeWeeks(supabase), loadDrawFlags(supabase), loadDrawMisses(supabase)])
    if (!alive.current || mine !== seq.current) return false
    setDraw(p => merge(p, a, 'draw'))
    setWeeks(p => merge(p, b, 'weeks'))
    setFlags(p => merge(p, c, 'flags'))
    setMisses(p => merge(p, d, 'misses'))
    setLoading(false)
    return b.ok
  }, [])

  useEffect(() => {
    alive.current = true
    load()
    return () => { alive.current = false }
  }, [load])

  // One write at a time: the ref closes the gap before the disabled state is drawn.
  const act = useCallback(async (key, section, action, run, done) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(key)
    setMsgs({})
    const res = await run()
    if (alive.current) {
      // `fresh` says whether the weeks were read again after the write.
      const fresh = await load()
      if (alive.current) setMsgs({ [section]: res.ok ? done(res, fresh) : { ok: false, text: codeLine(res.code, action) } })
    }
    busyRef.current = false
    if (alive.current) { setBusy(null); setConfirm(null) }
  }, [load])

  const said = text => () => ({ ok: true, text })

  function save(form, saved, forget) {
    const run = () => act('save', 'prize', 'save', () => savePrizeWeek(supabase, form), (_, fresh) => { if (fresh) forget(); return { ok: true, text: saved?.publishedAt ? 'Saved. The published prize is updated.' : 'Saved, not published yet.' } })
    if (!saved?.publishedAt) return run()
    setConfirm({ title: 'Change a published prize?', message: 'The new text shows to everyone who can see this week, at once.', label: 'Save', run })
  }

  function publish(week, isTest) {
    setConfirm({
      title: `Publish the ${isTest ? 'test' : 'real'} prize?`,
      message: `Week ${weekLabel(week)}. It cannot be unpublished, only cancelled.${isTest ? '' : ' After Monday 00:00 of that week it cannot be edited.'}`,
      label: 'Publish',
      run: () => act('publish', 'prize', 'publish', () => publishPrizeWeek(supabase, week, isTest), said('Published.')),
    })
  }

  function runTest(w) {
    setConfirm({
      title: 'Run the test draw?',
      message: `Week ${weekLabel(w.week)}. It runs once and cannot be repeated or undone. The winner and all admins get a notification.`,
      label: 'Run draw',
      run: () => act(`test|${w.week}`, 'weeks', 'testDraw', () => runTestDraw(supabase, w.week), res => TEST_DRAW_TEXT[res.outcome]),
    })
  }

  function cancelWeek(w, reason) {
    setConfirm({
      title: `Cancel this ${w.isTest ? 'test' : 'real'} week?`,
      message: `Week ${weekLabel(w.week)}. No draw will happen, and this week can never be saved or published again.`,
      label: 'Cancel week', destructive: true,
      run: () => act('cancelWeek', 'weeks', 'cancelWeek', () => cancelPrizeWeek(supabase, w.week, w.isTest, reason), said('Week cancelled.')),
    })
  }

  function cancelCode(w) {
    setConfirm({
      title: 'Cancel the winner\'s code?',
      message: `Week ${weekLabel(w.week)}. The code stops working for good. No new winner is picked.`,
      label: 'Cancel code', destructive: true,
      run: () => act('cancelCode', 'weeks', 'cancelCode', () => cancelPrizeCode(supabase, w.week, w.isTest), said('Code cancelled.')),
    })
  }

  function markUsed() {
    const clean = normalizePrizeCode(code)
    if (!clean) { setMsgs({ code: { ok: false, text: codeLine('BAD_INPUT', 'markUsed') } }); return }
    setConfirm({
      title: 'Mark this code as used?',
      message: `${formatPrizeCode(clean)}. Do this when the prize is handed over. It cannot be undone.`,
      label: 'Mark used',
      run: () => act('markUsed', 'code', 'markUsed', () => markPrizeUsed(supabase, clean), () => { setCode(''); return { ok: true, text: 'Code marked as used.' } }),
    })
  }

  function changeMode(next) {
    const mode = draw.value.mode
    if (next === mode || busyRef.current) return
    const run = () => act('setMode', 'switch', 'setMode', () => setDrawMode(supabase, next), said(`Switch is now: ${MODE_NAMES[next]}.`))
    if (next !== 'off' && mode !== 'on') return run()
    setConfirm({
      title: next === 'off' ? 'Turn the draw off?' : 'Limit the draw to testers?',
      message: (next === 'off' ? 'Draw screens and prize codes disappear from the app, no tickets are given and no draw runs.' : 'Only testers keep the draw screens, and only for test weeks.') +
        (mode === 'on' ? ' It is on for everyone now, and switching it back on needs a database migration.' : ''),
      label: next === 'off' ? 'Turn off' : 'Testers only', destructive: true, run,
    })
  }

  function add() {
    act('addTester', 'testers', 'addTester', () => addTester(supabase, email), () => { setEmail(''); return { ok: true, text: 'Tester added.' } })
  }

  function remove() {
    setConfirm({
      title: 'Remove this tester?',
      message: `${email.trim()} stops being a tester for every check-in part.`,
      label: 'Remove', destructive: true,
      run: () => act('removeTester', 'testers', 'removeTester', () => removeTester(supabase, email), () => { setEmail(''); return { ok: true, text: 'Tester removed.' } }),
    })
  }

  function clearFlag(f) {
    setConfirm({
      title: 'Clear this age flag?',
      message: `${f.name ?? 'This account'} will count by the birth date on the profile again. Clear it only after checking their age.`,
      label: 'Clear flag', destructive: true,
      run: () => act('clearFlag', 'flags', 'clearFlag', () => clearDrawFlag(supabase, f.userId), said('Flag cleared.')),
    })
  }

  const notInstalled = draw.code === 'MISSING' && weeks.code === 'MISSING'
  const nothing = !draw.value && !weeks.value

  if (loading && nothing && !draw.code && !weeks.code) return <View style={s.pad}><ActivityIndicator color={colors.primary} accessibilityLabel="Loading the weekly draw" /></View>
  if (notInstalled || (nothing && draw.code && draw.code === weeks.code)) {
    return (
      <View style={s.pad}>
        <Text style={notInstalled ? s.body : s.error} accessibilityRole="alert">{codeLine(draw.code)}</Text>
        <Button title="Try again" variant="secondary" onPress={load} loading={loading} style={s.gapTop} />
      </View>
    )
  }

  const value = draw.value

  return (
    <KeyboardAwareForm>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.content}>
        <Button title="Refresh" variant="text" onPress={load} loading={loading} disabled={!!busy} />

        {!!weeks.value && (
          <Section title="Mark a code as used">
            <Field label="Prize code" value={code} onChangeText={setCode} autoCapitalize="characters" placeholder="XXXX-XXXX" maxLength={12} />
            <Button title="Mark code as used" loading={busy === 'markUsed'} disabled={!!busy || !code.trim()} onPress={markUsed} />
            <Message msg={msgs.code} />
          </Section>
        )}

        <ReadError read={weeks} onRetry={load} what="Prize weeks" />
        {!!weeks.value && (
          <>
            <PrizeSection weeks={weeks.value} draw={value} busy={busy} msg={msgs.prize} onSave={save} onPublish={publish} />

            <Section title="Weeks and results">
              {weeks.value.length === 0 && <Text style={s.meta}>No prize has been saved yet.</Text>}
              {weeks.value.map(w => (
                <WeekRow key={`${w.week}|${w.isTest}`} w={w} mode={value?.mode} busy={busy} onRunTest={runTest} onCancelWeek={cancelWeek} onCancelCode={cancelCode} />
              ))}
              <Message msg={msgs.weeks} />
            </Section>
          </>
        )}

        <ReadError read={draw} onRetry={load} what="Switch and testers" />
        {!!value && (
          <>
            <Section title="Draw switch">
              <Text style={s.status}>Now: {MODE_NAMES[value.mode] ?? value.mode}{value.liveFrom ? ` · real weeks from ${dayLabel(value.liveFrom)}` : ''}</Text>
              <Segmented options={MODE_OPTIONS} value={value.mode} onChange={changeMode} label="Draw switch" />
              {value.mode !== 'on' && <Text style={s.hint}>On for everyone: not available here. It needs its own database migration.</Text>}
              <Text style={s.hint}>Testers see test weeks only. This changes the draw and no other check-in part.</Text>
              <Message msg={msgs.switch} />
            </Section>

            <Section title={`Testers (${value.testers.length})`}>
              {value.testers.length === 0 && <Text style={s.meta}>No testers.</Text>}
              {value.testers.map(t => <Text key={t.userId} style={s.listRow}>{t.name ?? 'No name'}</Text>)}
              <Text style={s.hint}>One list for all check-in parts. It holds no email, so type the email to add or remove. Admin and provider accounts earn no tickets.</Text>
              <Field label="Tester email" value={email} onChangeText={setEmail} keyboardType="email-address" placeholder="name@example.com" style={s.gapTop} />
              <Button title="Add tester" loading={busy === 'addTester'} disabled={!!busy || !email.trim()} onPress={add} />
              <Button title="Remove tester" variant="secondary" loading={busy === 'removeTester'} disabled={!!busy || !email.trim()} style={s.gapTop} onPress={remove} />
              <Message msg={msgs.testers} />
            </Section>
          </>
        )}

        <Section title="Age checks">
          <ReadError read={flags} onRetry={load} what="Age flags" />
          {flags.value?.length === 0 && <Text style={s.meta}>No open age flags.</Text>}
          {!!flags.value?.length && <Text style={s.hint}>An under-18 birth date was changed to 18 or older. Until cleared, the account is not treated as an adult.</Text>}
          {flags.value?.map(f => (
            <View key={f.userId} style={s.flagRow}>
              <View style={s.flagText}>
                <Text style={s.body}>{f.name ?? 'No name'}</Text>
                <Text style={s.meta}>Flagged {instantLabel(f.flaggedAt)}</Text>
                <Text style={s.meta}>{f.drawOn === true ? 'Made with the draw on' : f.drawOn === false ? 'Made with the draw off' : 'Draw on or off: not recorded'}</Text>
              </View>
              <Button title="Clear" variant="secondary" disabled={!!busy} accessibilityLabel={`Clear the age flag of ${f.name ?? 'an account with no name'}`} onPress={() => clearFlag(f)} />
            </View>
          ))}
          <Message msg={msgs.flags} />
        </Section>

        <Section title="Missed tickets">
          <ReadError read={misses} onRetry={load} what="Missed tickets" />
          {misses.value?.length === 0 && <Text style={s.meta}>No missed tickets.</Text>}
          {!!misses.value?.length && <Text style={s.hint}>Check-ins that were saved but whose ticket failed. The newest {Math.min(20, misses.value.length)} of {misses.value.length} read.</Text>}
          {misses.value?.slice(0, 20).map((m, i) => <Text key={i} style={s.listRow}>{instantLabel(m.at)} · code {m.errorCode ?? 'unknown'}</Text>)}
        </Section>
      </ScrollView>

      <ConfirmDialog visible={!!confirm} lang="English" loading={!!busy} title={confirm?.title} message={confirm?.message}
        confirmLabel={confirm?.label} destructive={confirm?.destructive === true} cancelLabel="Back"
        onConfirm={() => confirm?.run()} onCancel={() => { if (!busyRef.current) setConfirm(null) }} />
    </KeyboardAwareForm>
  )
}

const s = StyleSheet.create({
  content:     { paddingBottom: space[32] },
  pad:         { padding: space[16], alignItems: 'center' },
  card:        { backgroundColor: colors.card, borderRadius: radii.card, marginBottom: space[12], ...elevation.card },
  clip:        { borderRadius: radii.card, overflow: 'hidden' },
  readError:   { marginBottom: space[12] },
  gapTop:      { marginTop: space[8] },
  segTrack:    { flexDirection: 'row', backgroundColor: colors.soft, borderRadius: radii.md, padding: 3 },
  seg:         { flex: 1, minHeight: TAP, borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center' },
  segOn:       { backgroundColor: colors.card, ...elevation.card },
  segText:     { ...type.small, fontFamily: font.medium, color: colors.textSecondary },
  segTextOn:   { fontFamily: font.semibold, color: colors.primaryDark },
  stepper:     { flexDirection: 'row', alignItems: 'center', gap: space[8], marginTop: space[12] },
  stepperText: { flex: 1, alignItems: 'center' },
  arrow:       { width: TAP, height: TAP, borderRadius: radii.md, backgroundColor: colors.soft, alignItems: 'center', justifyContent: 'center' },
  dim:         { opacity: 0.4 },
  weekTitle:   { ...type.rowTitle, color: colors.textPrimary },
  status:      { ...type.small, fontFamily: font.semibold, color: colors.textPrimary, marginVertical: space[12] },
  state:       { ...type.small, fontFamily: font.semibold, color: colors.primaryDark, marginTop: space[4] },
  body:        { ...type.body, color: colors.textPrimary },
  meta:        { ...type.meta, color: colors.textSecondary, marginTop: space[4] },
  hint:        { ...type.meta, color: colors.textSecondary, marginTop: space[4], marginBottom: space[4] },
  unsaved:     { ...type.small, fontFamily: font.semibold, color: colors.dangerInk, marginTop: space[8] },
  msg:         { ...type.small, marginTop: space[12] },
  ok:          { color: colors.successInk },
  error:       { ...type.small, color: colors.dangerInk, marginTop: space[4] },
  week:        { paddingVertical: space[12], borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  winner:      { backgroundColor: colors.soft, borderRadius: radii.md, padding: space[12], marginTop: space[8] },
  listRow:     { ...type.body, color: colors.textPrimary, paddingVertical: space[4] },
  flagRow:     { flexDirection: 'row', alignItems: 'center', gap: space[12], paddingVertical: space[8] },
  flagText:    { flex: 1 },
})
