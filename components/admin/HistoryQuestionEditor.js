// The editor of one stored question or story, all nine languages. Saving always stores it switched off (the server's rule),
// so the page warns first when it is on. The typed text stays here until the server has accepted it.
import { useState, useEffect } from 'react'
import { View, Text, TextInput, ScrollView, TouchableOpacity, Platform } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, press } from '../../constants/theme'
import {
  LANGS, MAIN_LANGS, LIMITS, KINDS, textLength, refOf, dateOf, editedVerifiedAt, questionProblems, storyProblems,
  closesPlace, saveQuestion, saveStory, writeErrorText, ANSWER_LOST,
} from '../../utils/adminQuestions'
import KeyboardAwareForm from '../KeyboardAwareForm'
import Button from '../ui/Button'
import { Message, textDirection, s } from './historyQuestionsUi'

// phone-pad is the Android keyboard with digits and a hyphen.
const DATE_KEYBOARD = Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'phone-pad'

const byLanguage = map => Object.fromEntries(LANGS.map(l => [l, String(map?.[l] ?? '')]))

const formOf = (type, row) => ({
  text: byLanguage(type === 'story' ? row.story_i18n : row.question_i18n),
  options: type === 'story' ? null : [0, 1, 2].map(i => byLanguage(row.options_i18n?.[i])),
  correct: row.correct_index,
  kind: row.kind,
  note: String(row.source_note ?? ''),
  date: dateOf(row.verified_at),
})

function Input({ label, value, onChange, limit, lang, multiline = true, editable, keyboardType }) {
  const length = textLength(value)
  const over = limit && length > limit
  return (
    <View>
      <Text style={s.label}>{label}</Text>
      <TextInput style={[s.input, textDirection(lang), over && s.inputBad]} value={value} onChangeText={onChange} multiline={multiline}
        editable={editable} keyboardType={keyboardType} autoCorrect={false} autoCapitalize="none" spellCheck={false} accessibilityLabel={label} />
      {!!limit && <Text style={[s.meta, over && s.error]}>{length} / {limit}{over ? ' (too long)' : ''}</Text>}
    </View>
  )
}

function Choice({ label, selected, onPress, disabled }) {
  return (
    <TouchableOpacity style={s.choice} onPress={onPress} disabled={disabled} activeOpacity={press.small}
      accessibilityRole="radio" accessibilityState={{ selected, disabled }} accessibilityLabel={label}>
      <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={22} color={colors.primaryDark} />
      <Text style={[s.body, s.rowText]}>{label}</Text>
    </TouchableOpacity>
  )
}

export default function HistoryQuestionEditor({ type, row, isOn, place, placeName, busy, ask, exclusive, dirtyRef, onCancel, onSaved }) {
  const [initial] = useState(() => formOf(type, row))
  const [form, setForm] = useState(initial)
  const [others, setOthers] = useState(false)
  const [msg, setMsg] = useState(null)

  useEffect(() => {
    dirtyRef.current = () => JSON.stringify(form) !== JSON.stringify(initial)
    return () => { dirtyRef.current = null }
  }, [dirtyRef, form, initial])

  const story = type === 'story'
  const set = patch => { setForm(f => ({ ...f, ...patch })); setMsg(null) }
  const setText = (lang, v) => set({ text: { ...form.text, [lang]: v } })
  const setOption = (i, lang, v) => set({ options: form.options.map((o, n) => (n === i ? { ...o, [lang]: v } : o)) })

  const when = editedVerifiedAt(row.verified_at, form.date)
  const next = story
    ? { place_id: row.place_id, story_i18n: form.text, source_note: form.note, verified_at: when.value }
    : { id: row.id, place_id: row.place_id, kind: form.kind, question_i18n: form.text, options_i18n: form.options, correct_index: form.correct, source_note: form.note, verified_at: when.value }
  const problems = [...(story ? storyProblems(next) : questionProblems(next)), ...(when.problem ? [when.problem] : [])]
  const inHidden = p => LANGS.slice(MAIN_LANGS.length).some(l => p.includes(` in ${l}`))
  const hiddenProblem = problems.some(inHidden)
  // Opened when such a problem appears, not held open: fixing it must not fold the fields away mid-typing.
  useEffect(() => { if (hiddenProblem) setOthers(true) }, [hiddenProblem])
  const oldRef = refOf(row.source_note)
  const refChanged = !story && !!oldRef && refOf(form.note) !== oldRef
  const refWarning = `The source note no longer starts with "${oldRef}". The next import would not recognise this question and would add a second copy.`
  const what = story ? `the story of ${placeName}` : `question ${oldRef || 'without a ref'} of ${placeName}`

  const save = () => exclusive(async () => {
    const res = story ? await saveStory(supabase, next) : await saveQuestion(supabase, next)
    // A lost answer is "not known", never "not saved".
    if (!res.ok) setMsg({ ok: false, text: `${ANSWER_LOST.includes(res.code) ? '' : 'Not saved. '}${writeErrorText(res.code)} Your text is still here.` })
    await onSaved(res.ok, `Saved ${what}. It is switched off.`)
  })

  const pressSave = () => {
    const warnings = []
    if (isOn) warnings.push('It is switched on now. Saving switches it off.')
    if (isOn && closesPlace(place, type, row.id)) warnings.push(`This closes ${placeName}: a place needs its story and at least 2 questions switched on.`)
    if (refChanged) warnings.push(refWarning)
    if (!warnings.length) return save()
    ask({ title: 'Save this change?', message: warnings.join('\n\n'), confirmLabel: 'Save', run: save })
  }

  const languages = others ? LANGS : MAIN_LANGS
  return (
    <KeyboardAwareForm>
      <ScrollView style={s.fill} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <View style={s.card}>
          <Text style={s.title} accessibilityRole="header">{`Edit ${what}`}</Text>
          <Text style={s.meta}>Saving stores it switched off.</Text>
          {languages.map(lang => (
            <View key={lang}>
              <Text style={s.heading} accessibilityRole="header">{lang}</Text>
              <Input label={`${story ? 'Story' : 'Question'} (${lang})`} value={form.text[lang]} lang={lang} editable={!busy}
                limit={story ? LIMITS.story : LIMITS.question} onChange={v => setText(lang, v)} />
              {!story && [0, 1, 2].map(i => (
                <Input key={i} label={`Option ${i + 1} (${lang})`} value={form.options[i][lang]} lang={lang} editable={!busy}
                  limit={LIMITS.option} onChange={v => setOption(i, lang, v)} />
              ))}
            </View>
          ))}
          <Button title={others ? 'Hide the other seven languages' : 'Show the other seven languages'} variant="text" onPress={() => setOthers(o => !o)} wrap
            accessibilityLabel={`${others ? 'Hide' : 'Show'} the other languages in the editor`} />

          {!story && (
            <View accessibilityRole="radiogroup" accessibilityLabel="Right answer">
              <Text style={s.label}>Right answer</Text>
              {[0, 1, 2].map(i => (
                <Choice key={i} label={`Option ${i + 1}: ${form.options[i].English || form.options[i].Turkish || 'blank'}`}
                  selected={form.correct === i} disabled={busy} onPress={() => set({ correct: i })} />
              ))}
            </View>
          )}
          {!story && (
            <View accessibilityRole="radiogroup" accessibilityLabel="Kind">
              <Text style={s.label}>Kind</Text>
              {KINDS.map(k => <Choice key={k} label={k === 'look' ? 'Look' : 'History'} selected={form.kind === k} disabled={busy} onPress={() => set({ kind: k })} />)}
            </View>
          )}

          <Input label="Source note" value={form.note} limit={LIMITS.note} editable={!busy} onChange={v => set({ note: v })} />
          {refChanged && <Text style={s.error} accessibilityRole="alert" accessibilityLiveRegion="polite">{refWarning}</Text>}
          <Input label="Checked date (YYYY-MM-DD)" value={form.date} multiline={false} editable={!busy} keyboardType={DATE_KEYBOARD} onChange={v => set({ date: v })} />

          {problems.map(p => (
            <Text key={p} style={s.error} accessibilityLiveRegion="polite">{`Fix: ${p}${!others && inHidden(p) ? ' (under the other seven languages)' : ''}`}</Text>
          ))}
          <Message msg={msg} />
          <View style={s.actions}>
            <Button title="Save" wrap loading={busy} disabled={problems.length > 0} onPress={pressSave} accessibilityLabel={`Save ${what}`} />
            <Button title="Cancel" variant="secondary" wrap disabled={busy} onPress={onCancel} accessibilityLabel={`Cancel editing ${what}`} />
          </View>
        </View>
      </ScrollView>
    </KeyboardAwareForm>
  )
}
