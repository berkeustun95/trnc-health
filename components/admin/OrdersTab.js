import { useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { colors, press, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'
import RestaurantAutoOrdersTab from './RestaurantAutoOrdersTab'
import AutoOrdersSummaryTab from './AutoOrdersSummaryTab'

const VIEWS = [{ key: 'auto', label: 'adminAutoOrderTab' }, { key: 'summary', label: 'adminAutoSummaryTab' }]

// Admin "Orders": the WhatsApp order switches and the order summary in one tool. busy = a switch or number is being saved;
// changing view then would lose the answer, so the switch locks with the rest of the shell.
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
          : <AutoOrdersSummaryTab lang={lang} />}
      </View>
    </View>
  )
}

const s = StyleSheet.create({
  root:   { flex: 1 },
  row:    { flexDirection: 'row', gap: 8, marginBottom: 12, flexShrink: 0 },
  btn:    { flex: 1, minHeight: TAP, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, borderRadius: 999, backgroundColor: colors.cardBg, borderWidth: 1, borderColor: colors.border },
  btnOn:  { backgroundColor: colors.primaryLight, borderColor: colors.primaryDark },
  locked: { opacity: 0.45 },
  text:   { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary },
  textOn: { fontFamily: 'Inter_700Bold', color: colors.primaryDark },
  body:   { flex: 1 },
})
