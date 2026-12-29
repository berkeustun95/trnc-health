import { useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { colors, press, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'
import RestaurantAutoOrdersTab from './RestaurantAutoOrdersTab'
import AutoOrdersSummaryTab from './AutoOrdersSummaryTab'

const VIEWS = [{ key: 'auto', label: 'adminAutoOrderTab' }, { key: 'summary', label: 'adminAutoSummaryTab' }]

// Admin "Orders": the WhatsApp order switches and the order summary in one tool. busy = a switch or number is being saved;
// changing view then would lose the answer, so the switch locks with the rest of the shell.
// initialView 'summary' = Home sent the admin here for a waiting order, so the summary starts with the order list.
export default function OrdersTab({ lang, initialView = 'auto', busy, onBusyChange }) {
  const [view, setView] = useState(initialView)
  return (
    <View style={s.root}>
      <View style={s.row}>
        {VIEWS.map(v => {
          const on = view === v.key
          return (
            <TouchableOpacity key={v.key} style={[s.btn, on && s.btnOn, busy && !on && s.locked]} onPress={() => setView(v.key)} disabled={!!busy}
              activeOpacity={press.small} accessibilityRole="button" accessibilityState={{ selected: on, disabled: !!busy }}>
              <Text style={[s.text, on && s.textOn]}>{t(v.label, lang)}</Text>
            </TouchableOpacity>
          )
        })}
      </View>
      <View style={s.body}>
        {view === 'auto'
          ? <RestaurantAutoOrdersTab lang={lang} onBusyChange={onBusyChange} />
          : <AutoOrdersSummaryTab lang={lang} peopleFirst={initialView === 'summary'} />}
      </View>
    </View>
  )
}

const s = StyleSheet.create({
  root:   { flex: 1 },
  row:    { flexDirection: 'row', padding: 4, borderRadius: 16, backgroundColor: colors.border, marginBottom: 12, flexShrink: 0 },
  btn:    { flex: 1, minHeight: TAP, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6, paddingVertical: 8, borderRadius: 12 },
  btnOn:  { backgroundColor: colors.primaryDark },
  locked: { opacity: 0.45 },
  text:   { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary, textAlign: 'center' },
  textOn: { fontFamily: 'Inter_700Bold', color: '#fff' },
  body:   { flex: 1 },
})
