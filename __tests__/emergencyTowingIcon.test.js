// The towing row at the bottom of the Acil sheet shows the same icon as the towing tile on Home.
import React from 'react'
import { render, screen } from '@testing-library/react-native'
import { EmergencySheet } from '../components/shell/Sheets'

jest.mock('@expo/vector-icons', () => {
  const { Text } = require('react-native')
  return { Ionicons: ({ name }) => <Text>{`ion:${name}`}</Text> }
})
// Every picture is the same stub under jest, so each gets its own name here.
jest.mock('../constants/moduleIconImages', () => {
  const real = jest.requireActual('../constants/moduleIconImages').default
  return { __esModule: true, default: Object.fromEntries(Object.keys(real).map(k => [k, { uri: k }])) }
})
jest.mock('expo', () => ({ requireOptionalNativeModule: () => null }))
jest.mock('../components/ui', () => ({ IconButton: () => null, BottomSheet: ({ children }) => children,
  CategoryIcon: jest.requireActual('../components/ui/CategoryIcon').default }))

test('the towing row shows the icon of its tile; the state numbers keep theirs', async () => {
  await render(<EmergencySheet visible lang="Turkish" onClose={() => {}} />)
  const uris = screen.container.queryAll(e => e.type === 'Image').map(e => [e.props.source].flat()[0].uri)
  expect(uris).toEqual(['towing'])
  expect(screen.getAllByText(/^ion:(shield|medkit|flame|boat|paw)-outline$/, { includeHiddenElements: true })).toHaveLength(5)
})
