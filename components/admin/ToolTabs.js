import { useEffect, useRef } from 'react'
import { ScrollView } from 'react-native'

// The More tool bar. A tool opened from elsewhere (Home, a push) is scrolled into view; a tap on the bar never moves it.
export default function ToolTabs({ tools, active, renderTool, onSelect, style, contentContainerStyle }) {
  const scroll = useRef(null)
  const chips = useRef({})
  const size = useRef({ view: 0, content: 0 })
  const shown = useRef(null)

  const reveal = () => {
    const chip = chips.current[active]
    const { view, content } = size.current
    if (shown.current === active || !chip || !view || !content) return
    shown.current = active
    const x = Math.max(0, Math.min(chip.x - (view - chip.width) / 2, content - view))
    scroll.current?.scrollTo({ x, animated: false })
  }
  useEffect(reveal, [active])

  return (
    <ScrollView
      ref={scroll}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={style}
      contentContainerStyle={contentContainerStyle}
      onLayout={e => { size.current.view = e.nativeEvent.layout.width; reveal() }}
      onContentSizeChange={w => { size.current.content = w; reveal() }}
    >
      {tools.map(k => renderTool(k, {
        onLayout: e => { chips.current[k] = e.nativeEvent.layout; if (k === active) reveal() },
        onPress: () => { shown.current = k; onSelect(k) },
      }))}
    </ScrollView>
  )
}
