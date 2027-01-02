// ADA Preview only: show the organiser states a tester cannot reach without the admin actions of slice 4 (no spots left, the daily brake, a fix
// request, an edit waiting beside a live event). UI only: nothing here, and nothing that reads it, calls submit, cancel, copy or any other RPC.
// In memory only. The store app "ADA" never gets it: ORG_STATE_PREVIEW_ENABLED is IS_PREVIEW_BUILD, false there.
import { useState, useEffect } from 'react'
import { IS_PREVIEW_BUILD } from '../constants/redesign'

export const ORG_STATE_PREVIEW_ENABLED = IS_PREVIEW_BUILD
export const ORG_STATE_KINDS = ['zero', 'brake', 'fix', 'fixmulti', 'editlive', 'hidden', 'removed']
const subs = new Set()
let current = null

export const getOrgStatePreview = () => (ORG_STATE_PREVIEW_ENABLED ? current : null)

// Same kind again switches it off.
export function setOrgStatePreview(kind) {
  if (!ORG_STATE_PREVIEW_ENABLED) return
  const next = ORG_STATE_KINDS.includes(kind) && kind !== current ? kind : null
  current = next
  subs.forEach(f => f(next))
}

export function onOrgStatePreview(f) {
  if (!ORG_STATE_PREVIEW_ENABLED) return () => {}
  subs.add(f)
  return () => { subs.delete(f) }
}

// A sample row for the lists, built from the kind. Never reaches the server: `raw.preview` makes every tap open a view-only sheet.
export function previewRows(kind, now = new Date()) {
  if (!ORG_STATE_PREVIEW_ENABLED) return []
  const start = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000)
  start.setHours(21, 0, 0, 0)
  const base = { title: 'Örnek etkinlik (test)', start_date: start.toISOString(), venue_name: 'Örnek mekan', category: 'music', is_free: true, organizer_name: 'Örnek organizatör', photos: [], preview: kind }
  const sub = extra => ({ ...base, type: 'submission', id: 'preview-fix', kind: 'new', state: 'needs_fix', owner_place_id: null, ...extra })
  if (kind === 'fix') return [sub({ fix_items: [{ field: 'poster', reason_key: 'poster_rules', note: null }] })]
  if (kind === 'fixmulti') {
    return [sub({ fix_items: [
      { field: 'poster', reason_key: 'poster_rules', note: null },
      { field: 'title', reason_key: 'title_unclear', note: null },
      { field: 'price', reason_key: 'price_wrong', note: null },
      { field: 'other', reason_key: 'other', note: 'Etkinlik açıklamasındaki telefon numarasını kaldır.' },
    ] })]
  }
  if (kind === 'hidden') return [{ ...base, type: 'event', id: 'preview-hidden', status: 'hidden', going: 0, images: [], owner_place_id: null }]
  if (kind === 'removed') {
    return [{ ...base, type: 'event', id: 'preview-removed', status: 'removed', going: 0, images: [], owner_place_id: null,
      admin_note: 'Afişte içki kampanyası vardı.', start_date: new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString() }]
  }
  if (kind === 'editlive') {
    return [
      { ...base, type: 'event', id: 'preview-live', status: 'live', going: 14, images: [], owner_place_id: null, edit_submission_id: 'preview-edit' },
      { ...base, type: 'submission', id: 'preview-edit', kind: 'edit', state: 'pending', event_id: 'preview-live', owner_place_id: null, fix_items: [] },
    ]
  }
  return []
}

export function useOrgStatePreview() {
  const [kind, setKind] = useState(getOrgStatePreview)
  useEffect(() => onOrgStatePreview(setKind), [])
  return kind
}
