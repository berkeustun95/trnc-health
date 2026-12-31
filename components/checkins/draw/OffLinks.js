// The draw is switched off on the server: the links that already exist, and how to end one. An open prize is
// shown above this by DrawScreen (`paused`).
import { useState, useRef } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { colors, type, space } from '../../../constants/theme'
import { t } from '../../../constants/i18n'
import { supabase } from '../../../lib/supabase'
import { Card, Button } from '../../ui'
import { Body, fill, cyprusDay, guardianButtonScale, endLink, removeErrorKey, removeWords, RemoveDialog } from './common'

const idOf = l => `${l.kind} ${l.link_id} ${l.since}`

export default function OffLinks({ lang, links: listed, prizes, paused = false, reload }) {
  const [removing, setRemoving] = useState(null)   // the link being ended
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [ended, setEnded] = useState([])           // gone even when the re-read fails
  const lock = useRef(false)
  const links = listed.filter(l => !ended.includes(idOf(l)))

  const guardian = links.find(l => l.kind === 'guardian')
  const teens = links.filter(l => l.kind === 'teen')
  const nameOf = l => l.other_name || t(l.kind === 'teen' ? 'drawChildAccount' : 'drawGuardianName', lang)
  const ask = link => { setError(null); setRemoving(link) }

  async function remove() {
    if (lock.current || !removing) return
    lock.current = true
    setBusy(true); setError(null)
    const res = await endLink(supabase, removing.link_id, async r => {
      if (r.ok || r.code === 'NOT_LINKED') { setEnded(e => [...e, idOf(removing)]); await reload() }
    })
    if (res.ok || res.code === 'NOT_LINKED') setRemoving(null)
    else setError(t(removeErrorKey(res.code), lang))
    setBusy(false)
    lock.current = false
  }

  return (
    <>
      {!paused && <Body text={t('drawUnavailable', lang)} />}
      {!!guardian && (
        <Card style={s.group}>
          <Text style={s.title}>{nameOf(guardian)}</Text>
          {!!guardian.since && <Text style={s.sub}>{fill('drawGuardianSince', lang, { date: cyprusDay(guardian.since, lang) })}</Text>}
          <Button maxScale={guardianButtonScale(lang)} variant="outline" title={t('drawRemove', lang)} accessibilityLabel={`${t('drawRemove', lang)}, ${nameOf(guardian)}`} onPress={() => ask(guardian)} fullWidth wrap />
        </Card>
      )}
      {teens.length > 0 && (
        <Card style={s.group}>
          <Text style={s.head} accessibilityRole="header">{t('drawMyLinks', lang)}</Text>
          <View style={s.teens}>{teens.map((l, i) => (
            <View key={l.link_id ?? i} style={s.link}>
              <Text style={s.title}>{nameOf(l)}</Text>
              {!!l.since && <Text style={s.sub}>{fill('drawSince', lang, { date: cyprusDay(l.since, lang) })}</Text>}
              {!!l.link_id && <Button maxScale={guardianButtonScale(lang)} variant="outline" title={t('drawRemove', lang)} accessibilityLabel={`${t('drawRemove', lang)}, ${nameOf(l)}`} onPress={() => ask(l)} fullWidth wrap />}
            </View>
          ))}</View>
        </Card>
      )}
      <RemoveDialog lang={lang} words={removing && removeWords({ link: removing, links, prizes, off: true, lang })}
        onConfirm={remove} onCancel={() => { if (!lock.current) setRemoving(null) }} busy={busy} error={error} />
    </>
  )
}

const s = StyleSheet.create({
  group: { gap: space[8] },
  teens: { gap: space[24] },
  link:  { gap: space[4] },
  head:  { ...type.sectionHeading, color: colors.textPrimary },
  title: { ...type.rowTitle, color: colors.textPrimary },
  sub:   { ...type.body, color: colors.textSecondary },
})
