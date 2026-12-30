// The draw is switched off on the server: the links that already exist, and how to end one. Nothing else.
import { useState, useRef } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { colors, type, space } from '../../../constants/theme'
import { t } from '../../../constants/i18n'
import { supabase } from '../../../lib/supabase'
import { endGuardianLink } from '../../../utils/checkinDraw'
import { Card, Button, ConfirmDialog } from '../../ui'
import { Body, fill, errorKey, cyprusDay, guardianButtonScale } from './common'

const idOf = l => `${l.kind} ${l.link_id} ${l.since}`

export default function OffLinks({ lang, links: listed, reload }) {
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
    // A teen ends their own link without an id; a guardian names the one.
    const res = await endGuardianLink(supabase, removing.kind === 'teen' ? removing.link_id : null)
    if (res.ok || res.code === 'NOT_LINKED') {
      setEnded(e => [...e, idOf(removing)])
      await reload()
      setRemoving(null)
    } else setError(t(errorKey(res.code), lang))
    setBusy(false)
    lock.current = false
  }

  return (
    <>
      <Body text={t('drawUnavailable', lang)} />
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
          {teens.map((l, i) => (
            <View key={l.link_id ?? i} style={s.link}>
              <Text style={s.title}>{nameOf(l)}</Text>
              {!!l.since && <Text style={s.sub}>{fill('drawSince', lang, { date: cyprusDay(l.since, lang) })}</Text>}
              {!!l.link_id && <Button variant="outline" title={t('drawRemove', lang)} accessibilityLabel={`${t('drawRemove', lang)}, ${nameOf(l)}`} onPress={() => ask(l)} fullWidth wrap />}
            </View>
          ))}
        </Card>
      )}
      <ConfirmDialog visible={!!removing} lang={lang} destructive title={t('drawRemoveTitle', lang)}
        message={removing ? `${nameOf(removing)}\n${t(removing.kind === 'teen' ? 'drawRemoveAdultBody' : 'drawRemoveTeenBody', lang)}` : null} confirmLabel={t('drawRemove', lang)}
        onConfirm={remove} onCancel={() => { if (!lock.current) setRemoving(null) }} loading={busy} error={error} />
    </>
  )
}

const s = StyleSheet.create({
  group: { gap: space[8] },
  link:  { gap: space[4] },
  head:  { ...type.sectionHeading, color: colors.textPrimary },
  title: { ...type.rowTitle, color: colors.textPrimary },
  sub:   { ...type.body, color: colors.textSecondary },
})
