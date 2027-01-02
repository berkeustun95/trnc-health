// Paste a block, check it, read the preview, then save. The import only ever saves, and a save is stored switched off.
// The pasted text can be around 200 KB: it lives in a ref, and typing does not re-render unless there is a preview to discard.
import { useState, useEffect, useRef } from 'react'
import { View, Text, TextInput, ScrollView, Keyboard } from 'react-native'
import { supabase } from '../../lib/supabase'
import { ANSWER_LOST, IMPORT_BUSY, prepareImport, runImport, importFinished, storedLast, willWrite, previewLine, resultLine, refusalText } from '../../utils/adminQuestions'
import KeyboardAwareForm from '../KeyboardAwareForm'
import Button from '../ui/Button'
import { colors } from '../../constants/theme'
import { s } from './historyQuestionsUi'

const OUTCOMES = [['new', 'new'], ['change', 'will change'], ['same', 'identical'], ['live', 'switched on, left alone'], ['twice', 'refused']]
const PASTE_AGAIN = 'Wait a minute, then paste the same block again: nothing is stored twice.'
const itemName = item => `${item.placeName}, ${item.type === 'story' ? 'story ' : 'question '}${item.ref}`

function Items({ rows, line }) {
  return rows.map((row, i) => {
    const item = row.item ?? row
    return (
      <View key={`${item.placeId}-${item.type}-${item.ref}-${i}`} style={s.item} accessible>
        <Text style={s.heading}>{itemName(item)}</Text>
        <Text style={s.body}>{line(row)}</Text>
        {!!row.note && <Text style={s.state}>{row.note}</Text>}
      </View>
    )
  })
}

function Places({ rows }) {
  return rows.map(p => (
    <View key={p.placeId} style={s.item} accessible>
      <Text style={s.heading}>{p.name}</Text>
      <Text style={s.body}>{p.line}</Text>
    </View>
  ))
}

const Heading = ({ children }) => <Text style={[s.title, s.gapTop]} accessibilityRole="header">{children}</Text>

function Report({ report }) {
  if (report.busy) {
    return (
      <View style={s.card}>
        <Text style={s.error} accessibilityRole="alert" accessibilityLiveRegion="polite">{IMPORT_BUSY}</Text>
      </View>
    )
  }
  const { results, stopped, confirmed, places, stories, questions } = report
  return (
    <View style={s.card}>
      <Text style={s.title} accessibilityRole="header">Result</Text>
      {confirmed ? (
        <>
          <Text style={s.body}>{`Stories found on the server: ${stories.found} of ${stories.expected} expected`}</Text>
          <Text style={s.body}>{`Questions found on the server: ${questions.found} of ${questions.expected} expected`}</Text>
        </>
      ) : (
        <Text style={s.error} accessibilityRole="alert" accessibilityLiveRegion="polite">{`Unconfirmed: the server could not be read back. ${PASTE_AGAIN}`}</Text>
      )}
      {!!stopped && (
        <Text style={s.error} accessibilityRole="alert" accessibilityLiveRegion="polite">
          {`The run stopped. ${refusalText(stopped)}${confirmed && ANSWER_LOST.includes(stopped) ? ` ${PASTE_AGAIN}` : ''}`}
        </Text>
      )}
      <Text style={s.meta}>Nothing was switched on.</Text>
      <Heading>{`Items (${results.length})`}</Heading>
      <Items rows={storedLast(report)} line={r => resultLine(r, confirmed)} />
      {!!places && (
        <>
          <Heading>{`Places (${places.length})`}</Heading>
          <Places rows={places} />
        </>
      )}
    </View>
  )
}

export default function HistoryImport({ busy, exclusive, dirtyRef, onClose, onSaved }) {
  const textRef = useRef('')
  const version = useRef(0)
  const shown = useRef(false)
  const done = useRef(false)
  const checkingRef = useRef(false)
  const alive = useRef(true)
  const scroller = useRef(null)
  const barHeight = useRef(0)
  const toResults = useRef(false)
  const [shownCount, setShownCount] = useState(0)
  const [checking, setChecking] = useState(false)
  const [preview, setPreview] = useState(null)
  const [report, setReport] = useState(null)
  const [progress, setProgress] = useState(null)

  useEffect(() => {
    alive.current = true
    dirtyRef.current = () => textRef.current.trim() !== '' && !done.current
    return () => { alive.current = false; dirtyRef.current = null }
  }, [dirtyRef])

  const show = (nextPreview, nextReport) => {
    shown.current = !!(nextPreview || nextReport)
    toResults.current = shown.current
    if (shown.current) setShownCount(n => n + 1)
    setPreview(nextPreview)
    setReport(nextReport)
  }

  const changeText = value => {
    textRef.current = value
    version.current += 1
    done.current = false
    if (shown.current) show(null, null)
  }

  const check = async () => {
    if (checkingRef.current) return
    Keyboard.dismiss()
    checkingRef.current = true
    setChecking(true)
    show(null, null)
    const at = version.current
    const res = await prepareImport(supabase, textRef.current)
    checkingRef.current = false
    if (!alive.current) return
    setChecking(false)
    if (at === version.current) show(res, null)
  }

  const save = () => exclusive(async () => {
    Keyboard.dismiss()
    const result = await runImport(supabase, preview.items, (n, of) => alive.current && setProgress(`Saving ${n + 1} of ${of}…`), () => !alive.current)
    if (!result.busy) done.current = importFinished(result)
    if (alive.current) { setProgress(null); show(null, result) }
    if (!result.busy) await onSaved(result.results.some(r => r.result === 'saved'))
  })

  // The bar is pinned over the top of the scroll view, so the results start one bar lower.
  const showResults = e => {
    if (!toResults.current) return
    toResults.current = false
    scroller.current?.scrollTo({ y: Math.max(0, e.nativeEvent.layout.y - barHeight.current), animated: true })
  }

  const writes = preview?.ok ? preview.items.filter(willWrite).length : 0
  return (
    <KeyboardAwareForm>
      <ScrollView ref={scroller} testID="import-scroll" style={s.fill} contentContainerStyle={s.content} stickyHeaderIndices={[1]}
        keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        <View style={s.card}>
          <Text style={s.title} accessibilityRole="header">Import questions and stories</Text>
          <TextInput style={[s.input, s.paste, s.gapTop]} multiline onChangeText={changeText} editable={!busy} placeholder="Paste the JSON block here"
            placeholderTextColor={colors.textSecondary} nestedScrollEnabled autoCorrect={false} autoCapitalize="none" spellCheck={false}
            accessibilityLabel="Block to import" />
        </View>
        <View style={s.barGround} onLayout={e => { barHeight.current = e.nativeEvent.layout.height }}>
          <View style={s.bar}>
            <View style={[s.actions, s.barActions]}>
              <Button title="Check" variant="secondary" wrap loading={checking} disabled={busy} onPress={check} accessibilityLabel="Check the block" />
              {(writes > 0 || busy) && (
                <Button title={writes > 0 ? `Save ${writes}` : 'Save'} wrap loading={busy} disabled={checking} onPress={save} accessibilityLabel={writes > 0 ? `Save ${writes} imported ${writes === 1 ? 'item' : 'items'}` : 'Saving'} />
              )}
              <Button title="Back" variant="text" wrap disabled={busy} onPress={onClose} accessibilityLabel="Back to the list" />
            </View>
            {busy && !!progress && <Text style={s.meta} accessibilityLiveRegion="polite">{progress}</Text>}
          </View>
        </View>
        {(preview || report) && (
          <View key={shownCount} testID="import-results" onLayout={showResults}>
            {preview && !preview.ok && (
              <View style={s.card}>
                <Text style={s.title} accessibilityRole="alert" accessibilityLiveRegion="polite">
                  {preview.unread ? 'Could not check the block' : `Nothing can be saved: ${preview.problems.length} problem${preview.problems.length === 1 ? '' : 's'}`}
                </Text>
                {preview.problems.map((p, i) => <Text key={i} style={s.error}>{p}</Text>)}
              </View>
            )}
            {preview?.ok && (
              <View style={s.card}>
                <Text style={s.title} accessibilityRole="header">Preview. Nothing is saved yet</Text>
                <Text style={s.body}>{OUTCOMES.map(([k, label]) => `${preview.items.filter(i => i.outcome === k).length} ${label}`).join(' · ')}</Text>
                {writes === 0 && <Text style={s.state}>There is nothing to save.</Text>}
                <Heading>{`Places (${preview.places.length})`}</Heading>
                <Places rows={preview.places} />
                <Heading>{`Items (${preview.items.length})`}</Heading>
                <Items rows={preview.items} line={previewLine} />
              </View>
            )}
            {report && <Report report={report} />}
          </View>
        )}
      </ScrollView>
    </KeyboardAwareForm>
  )
}
