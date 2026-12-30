import React from 'react'
import { render } from '@testing-library/react-native'
import { weatherChip } from '../components/home/redesign/weatherChip'
import WeatherSheet from '../components/home/WeatherSheet'

jest.mock('@expo/vector-icons', () => {
  const { Text } = require('react-native')
  return { Ionicons: ({ name }) => <Text>{`ion:${name}`}</Text> }
})

const NIGHT = new Date('2026-12-31T23:49:00+02:00')
const DAY = new Date('2026-12-31T12:00:00+02:00')

const weather = symbol => ({
  current: {
    symbol, temperature_2m: 7, uv_index: 0, relative_humidity_2m: 60, wind_speed_10m: 5, apparent_temperature: 5,
  },
  daily: { time: ['2026-12-31'], symbol: ['clearsky'], temperature_2m_max: [15], temperature_2m_min: [6] },
})
const iconAt = (symbol, now) => {
  jest.setSystemTime(now)
  return weatherChip(weather(symbol), 'Turkish').icon
}

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

test('a clear sky is a moon at night and a sun by day', () => {
  expect(iconAt('clearsky', NIGHT)).toBe('moon')
  expect(iconAt('clearsky', DAY)).toBe('sunny')
})

test('partly cloudy is a moon behind a cloud at night and a sun behind one by day', () => {
  expect(iconAt('partlycloudy', NIGHT)).toBe('cloudy-night')
  expect(iconAt('fair', NIGHT)).toBe('cloudy-night')
  expect(iconAt('partlycloudy', DAY)).toBe('partly-sunny')
})

test('it switches at sunset and at sunrise', () => {
  expect(iconAt('clearsky', new Date('2026-12-31T16:35:00+02:00'))).toBe('sunny')
  expect(iconAt('clearsky', new Date('2026-12-31T16:50:00+02:00'))).toBe('moon')
  expect(iconAt('clearsky', new Date('2026-12-31T06:45:00+02:00'))).toBe('moon')
  expect(iconAt('clearsky', new Date('2026-12-31T07:00:00+02:00'))).toBe('sunny')
})

test('every other sky keeps its icon at night', () => {
  for (const symbol of ['cloudy', 'fog', 'rain', 'snow', 'thunder', 'unknown']) {
    expect([symbol, iconAt(symbol, NIGHT)]).toEqual([symbol, iconAt(symbol, DAY)])
  }
})

test.each([['clearsky', 'moon', '☀️', 2], ['partlycloudy', 'cloudy-night', '🌤️', 1]])(
  'the weather sheet, %s: night icon for now, day icon for the forecast', async (symbol, ion, emoji, byDay) => {
    const sheet = () => render(<WeatherSheet visible weatherData={weather(symbol)} lang="Turkish" locale="tr" onClose={() => {}} />)
    jest.setSystemTime(NIGHT)
    const night = await sheet()
    expect(night.getAllByText(`ion:${ion}`)).toHaveLength(1)
    expect(night.queryAllByText(emoji)).toHaveLength(byDay - 1)
    expect(night.getAllByText('☀️')).toHaveLength(1)
    await night.unmount()

    jest.setSystemTime(DAY)
    const day = await sheet()
    expect(day.queryByText(`ion:${ion}`)).toBeNull()
    expect(day.getAllByText(emoji)).toHaveLength(byDay)
  })
