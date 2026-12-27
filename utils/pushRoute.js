// Push-tap routing, pure (no React Native imports) so __tests__/pushRoute.test.js runs it as is.
// App.js has ONE place that acts on these (routePush / takePushResponse); the warm listener, the cold-start read and a
// tap parked before the session restored all go through it.

// Which screen a push asks for, or null. Precedence is the order of the branches.
export function pushRoute(data, { studentHub, ktffFollow } = {}) {
  if (!data || typeof data !== 'object') return null
  // The gift wheel reminder carries `route` + `key`, not `screen`. It opens the partner's page in ADA, never a URL.
  if (data.route === 'partner_promo') return data.key === 'crunchy-wheel' ? 'partner_promo' : null
  const screen = data.screen
  if (screen === 'duty') return 'duty'
  if (screen === 'weekend') return 'weekend'
  if (screen === 'profile') return 'profile'
  if (screen === 'notifications') return 'notifications'
  // Gated on the flag: a tap must never land on Coming Soon. This push can only come from 20261029's messaging, so on a
  // bundle where the module is dark the notification is from a feature this build lacks; doing nothing is honest.
  if (screen === 'conversation') return studentHub === true ? 'conversation' : null
  if (screen === 'eatery_order') return 'eatery_order'
  // Canlı Skor follow reminders and results (ktff-follow-push). Gated like the module's other entry points: a bundle where the
  // follow UI is dark has no follow rows to answer for, so the tap does nothing rather than open a half-feature.
  if (screen === 'live_scores') return ktffFollow === true ? 'live_scores' : null
  if (screen === 'admin') return 'admin'
  if (screen === 'marketplace' || screen === 'marketplace_conversation') return 'marketplace'
  // Event reminders (send-event-reminders). Not flag-gated: while the module is dark a production user has no going rows, so
  // no such push exists for them; and a tap on one must never be dropped because this bundle's flag differs.
  if (screen === 'event' || screen === 'event_directions') return screen
  return null
}

// What to do with a tap response. 'dup' = this notification id was already routed in this runtime (the warm listener and
// the cold-start read can both see the same tap); 'park' = no session yet, keep it and route once there is one.
// The caller adds `id` to `handled` on 'route'.
export function pushIntake(response, { hasSession, handled } = {}) {
  try {
    const request = response?.notification?.request
    if (!request) return { action: 'none', id: null, data: {} }
    // Android expo-notifications sets the identifier to the push's `tag`, so two pushes can share it; the date tells them apart
    // (warm and cold reads of ONE tap carry the same notification, hence the same date).
    const id = request.identifier == null ? null : `${request.identifier}|${response.notification.date ?? ''}`
    const data = request.content?.data ?? {}
    if (id != null && handled?.has(id)) return { action: 'dup', id, data }
    if (!hasSession) return { action: 'park', id, data }
    return { action: 'route', id, data }
  } catch {
    return { action: 'none', id: null, data: {} }
  }
}
