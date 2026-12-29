// The More tool bar scrolls to a tool that was opened from elsewhere, stays put on a tap, and never scrolls past its end.
import { ScrollView, Text, TouchableOpacity } from 'react-native'
import { render, screen, fireEvent } from '@testing-library/react-native'
import ToolTabs from '../components/admin/ToolTabs'

const TOOLS = ['A', 'B', 'C', 'D', 'E', 'F']
const W = 100
const onSelect = jest.fn()
const bar = active => (
  <ToolTabs tools={TOOLS} active={active} onSelect={onSelect}
    renderTool={(k, h) => <TouchableOpacity key={k} testID={k} {...h}><Text>{k}</Text></TouchableOpacity>} />
)
const layOut = async () => {
  for (const [i, k] of TOOLS.entries()) await fireEvent(screen.getByTestId(k), 'layout', { nativeEvent: { layout: { x: i * W, y: 0, width: W, height: 40 } } })
  const view = screen.getByTestId('A').parent.parent
  await fireEvent(view, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 40 } } })
  await fireEvent(view, 'contentSizeChange', TOOLS.length * W, 40)
}
let scrollTo
beforeEach(() => { onSelect.mockClear(); scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {}); scrollTo.mockClear() })
afterEach(() => jest.restoreAllMocks())

test('a tool past the right edge is centred once the bar is measured', async () => {
  await render(bar('D'))
  expect(scrollTo).not.toHaveBeenCalled()
  await layOut()
  expect(scrollTo).toHaveBeenCalledTimes(1)
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 200, animated: false })
})
test.each([['F', 300], ['A', 0]])('%s stops at the end of the bar', async (tool, x) => {
  await render(bar(tool))
  await layOut()
  expect(scrollTo).toHaveBeenLastCalledWith({ x, animated: false })
})
test('a tool opened from elsewhere while the bar is up scrolls too', async () => {
  await render(bar('A'))
  await layOut()
  await screen.rerender(bar('E'))
  expect(scrollTo).toHaveBeenCalledTimes(2)
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 300, animated: false })
})
test('a tap selects the tool and leaves the bar where it is', async () => {
  await render(bar('A'))
  await layOut()
  scrollTo.mockClear()
  await fireEvent.press(screen.getByTestId('C'))
  expect(onSelect).toHaveBeenCalledWith('C')
  await screen.rerender(bar('C'))
  expect(scrollTo).not.toHaveBeenCalled()
})
