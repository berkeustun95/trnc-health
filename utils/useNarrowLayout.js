import { useWindowDimensions } from 'react-native'

// True when two labels side by side no longer fit at full size: a 320dp phone, or a larger system text size
// (360dp at 1.1 and up). An ordinary 360dp phone at normal text size is not narrow.
export const NARROW_BELOW = 340
export const isNarrowLayout = ({ width, fontScale }) => width / (fontScale || 1) < NARROW_BELOW
export default function useNarrowLayout() {
  return isNarrowLayout(useWindowDimensions())
}
