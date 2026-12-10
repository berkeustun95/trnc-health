// AdminTabBar: the active Reports pill keeps a fixed right padding so the badge appearing or going away does not move it.
jest.mock('@expo/vector-icons', () => {
  const { Text } = require('react-native')
  return { Ionicons: ({ name }) => <Text>{`icon:${name}`}</Text> }
})
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))

import { render, screen } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'
import AdminTabBar from '../components/admin/AdminTabBar'

const padRight = label => StyleSheet.flatten(screen.getByLabelText(label).props.style).paddingRight

describe('active Reports pill padding', () => {
  test.each([
    ['a badge', 3, 'Reports, 3 waiting'],
    ['no waiting reports', 0, 'Reports'],
    ['the count still loading', undefined, 'Reports'],
    ['a failed count', null, 'Reports, Reports count could not be checked'],
  ])('a fixed 20 with %s', async (_, count, label) => {
    await render(<AdminTabBar active="reports" onTabPress={() => {}} reportsCount={count} />)
    expect(padRight(label)).toBe(20)
  })
  test('30 when the badge reads 99+', async () => {
    await render(<AdminTabBar active="reports" onTabPress={() => {}} reportsCount={150} />)
    expect(padRight('Reports, 99+ waiting')).toBe(30)
  })
  test('other active tabs keep their own padding', async () => {
    await render(<AdminTabBar active="home" onTabPress={() => {}} reportsCount={3} />)
    const st = StyleSheet.flatten(screen.getByLabelText('Home').props.style)
    expect([st.paddingRight, st.paddingHorizontal]).toEqual([undefined, 8])
  })
})
