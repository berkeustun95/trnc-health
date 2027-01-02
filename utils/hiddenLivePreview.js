// ADA Preview only: show bar C ("a live event whose photos are hidden") on the admin organiser list with a made-up event, for the Preview video.
// In memory only: nothing is stored, read or sent. The store app "ADA" never gets it: HIDDEN_LIVE_PREVIEW_ENABLED is IS_PREVIEW_BUILD, false there.
import { IS_PREVIEW_BUILD } from '../constants/redesign'

export const HIDDEN_LIVE_PREVIEW_ENABLED = IS_PREVIEW_BUILD

const SAMPLE = Object.freeze({ id: 'preview-hidden-live', title: 'Sample Night (test)', preview: true })

export const sampleHiddenLive = () => (HIDDEN_LIVE_PREVIEW_ENABLED ? SAMPLE : null)
