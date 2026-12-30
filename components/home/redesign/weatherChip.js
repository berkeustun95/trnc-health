import { weatherGroup, weatherLabelKey } from '../../../utils/facilityUtils'
import { t } from '../../../constants/i18n'
import { isNightNow } from '../../../constants/weatherPhotos'

const WEATHER_ION = {
  clear: 'sunny', partlyCloudy: 'partly-sunny', overcast: 'cloudy', fog: 'cloudy',
  drizzle: 'rainy', rain: 'rainy', snow: 'snow', showers: 'rainy', thunder: 'thunderstorm',
}
const NIGHT_ION = { clear: 'moon', partlyCloudy: 'cloudy-night' }

// After dark, a clear or partly cloudy sky gets a moon; null by day and for every other sky.
export const nightWeatherIcon = weatherData =>
  (isNightNow(weatherData) && NIGHT_ION[weatherGroup(weatherData?.current?.symbol)]) || null

// What Home's weather button shows and says, shared by the hero and the city line.
// temp is null until the weather has loaded (or when the call failed): no button then.
export function weatherChip(weatherData, lang) {
  const cur = weatherData?.current
  if (cur?.temperature_2m == null) return { temp: null }
  const temp = `${Math.round(cur.temperature_2m)}°`
  // The tile's short forecast term for "partly cloudy" (ru/fr/es), as the tile had.
  const condKey = weatherLabelKey(cur.symbol)
  const cond = condKey ? t(condKey === 'weatherPartlyCloudy' ? 'hrWxPartlyTile' : condKey, lang) : null
  return {
    temp,
    icon: nightWeatherIcon(weatherData) || WEATHER_ION[weatherGroup(cur.symbol)] || 'thermometer',
    label: [t('homeWeatherTitle', lang), temp, cond].filter(Boolean).join(', '),
  }
}
