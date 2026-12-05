import { createContext, useContext } from 'react'
import { StatusBar } from 'expo-status-bar'
import { statusBarFor } from '../utils/splashSeason'

// 'light' | 'dark' while the boot splash covers the app (App.js `splashUp`), false otherwise: the value is the
// bar style the splash itself wants (teal Christmas launch = 'light', the white original = 'dark'). RN's
// StatusBar is a stack where the last-mounted entry wins, and Home / Onboarding / the loaders mount UNDER the
// splash after it, so a screen asking for its own style would beat the splash's. Screens render this instead:
// the splash's style until the splash exit has finished, then their own.
export const SplashUpContext = createContext(false)

export default function SplashStatusBar({ style }) {
  const splashUp = useContext(SplashUpContext)
  return <StatusBar style={statusBarFor(splashUp, style)} />
}
