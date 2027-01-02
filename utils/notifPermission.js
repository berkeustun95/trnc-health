import { Platform } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Notifications from 'expo-notifications'

// Android's canAskAgain is shouldShowRequestPermissionRationale once the app has asked (PermissionsService.kt), so
// canAskAgain === false after a no means two refusals OR one swipe-away on a phone that never refused. This key
// records "refused once" so the two can be told apart (directAnswer). The phone's permission survives the
// onboarding reset, so the key is not in RESET_ONBOARDING_KEYS either.
export const KEY_NOTIF_DENIED_ONCE = '@ada_notif_denied_once'

// The ONE place that asks the OS for notifications. Returns the OS answer unchanged; a throwing request rethrows.
export async function requestNotifications() {
  const perm = await Notifications.requestPermissionsAsync()
  if (Platform.OS === 'android' && perm?.status !== 'granted' && perm?.canAskAgain === true) await markDeniedOnce()
  return perm
}

export async function wasDeniedOnce() {
  try { return (await AsyncStorage.getItem(KEY_NOTIF_DENIED_ONCE)) === 'true' } catch { return false }
}

export async function markDeniedOnce() {
  try { await AsyncStorage.setItem(KEY_NOTIF_DENIED_ONCE, 'true') } catch {}
}
