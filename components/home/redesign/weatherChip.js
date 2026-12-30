import { weatherGroup, weatherLabelKey } from '../../../utils/facilityUtils'
import { t } from '../../../constants/i18n'
import { isNightNow } from '../../../constants/weatherPhotos'

const WEATHER_ION = {
  clear: 'sunny', partlyCloudy: 'partly-sunny', overcast: 'cloudy', fog: 'cloudy',
  drizzle: 'rainy', rain: 'rainy', snow: 'snow', showers: 'rainy', thunder: 'thunderstorm',
}

// What Home's weather button shows and says, shared by the hero and the city line.
// temp is null until the weather has loaded (or when the call failed): no button then.
export function weatherChip(weatherData, lang) {
  const cur = weatherData?.current
  if (cur?.temperature_2m == null) return { temp: null }
  const group = weatherGroup(cur.symbol)
  const temp = `${Math.round(cur.temperature_2m)}°`
  // The tile's short forecast term for "partly cloudy" (ru/fr/es), as the tile had.
  const condKey = weatherLabelKey(cur.symbol)
  const cond = condKey ? t(condKey === 'weatherPartlyCloudy' ? 'hrWxPartlyTile' : condKey, lang) : null
  return {
    temp,
    icon: group === 'clear' && isNightNow(weatherData) ? 'moon' : WEATHER_ION[group] || 'thermometer',
    label: [t('homeWeatherTitle', lang), temp, cond].filter(Boolean).join(', '),
  }
}
