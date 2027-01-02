// The "this row continues" arrow for a horizontally scrolling chip row, and the measuring that decides when it shows (events
// 1A/1B). Shared by the dropdown row and the Popüler / Yeni eklenenler row, so they cannot disagree.
import { useRef, useState } from 'react'
import { View, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { colors } from '../../constants/theme'
import { t } from '../../constants/i18n'

// True while more than 12 dp of the row is hidden behind its right edge. `props` goes on the ScrollView; `view` holds x / width /
// content width for callers that also need to scroll to a pill.
export function useRowMore() {
  const ref = useRef(null)
  const view = useRef({ x: 0, w: 0, content: 0 })
  const [more, setMore] = useState(false)
  const measure = patch => {
    const v = Object.assign(view.current, patch)
    setMore(v.w > 0 && v.content - v.x - v.w > 12)
  }
  const props = {
    scrollEventThrottle: 16,
    onContentSizeChange: w => measure({ content: w }),
    onLayout: ev => measure({ w: ev.nativeEvent.layout.width }),
    onScroll: ev => measure({ x: ev.nativeEvent.contentOffset.x }),
  }
  return { ref, view, more, props }
}

// Says the row continues and takes you there. Place it over the row's right edge (the row's wrapper is position-relative).
export function RowMoreArrow({ onPress, lang }) {
  return (
    <View style={s.moreWrap} pointerEvents="box-none">
      <TouchableOpacity style={s.more} onPress={onPress} activeOpacity={0.8} hitSlop={MORE_SLOP}
        accessibilityRole="button" accessibilityLabel={t('checkinShowMore', lang)}>
        <Ionicons name="chevron-forward" size={16} color={colors.primary} />
      </TouchableOpacity>
    </View>
  )
}

const MORE_SLOP = { top: 10, bottom: 10, left: 10, right: 10 }
const s = StyleSheet.create({
  moreWrap: { position: 'absolute', right: 0, top: 0, bottom: 0, justifyContent: 'center' },
  more:     { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
              backgroundColor: colors.primaryLight, borderWidth: 1, borderColor: colors.primary },
})
