// Where the landmark photo sits at the top of Home, and how the status-bar icons stay readable on it.
// Pure (no images), so scripts/bake-home-landmarks.mjs can measure the same geometry the app draws.
//
// The fade is baked into the photo's alpha and ends at its bottom edge, so the photo is anchored by that
// edge: LANDMARK_END below the status bar, just inside the city line (44 logo row + 12 + 160 slider + 12 = 228).
export const LANDMARK_END = 238
export const LANDMARK_ASPECT = 0.75   // height / width of every baked photo
export const LANDMARK_FADE = 0.383    // the last part that fades out, as a share of the width

export function landmarkFrame(screenW, insetTop) {
  const height = insetTop + LANDMARK_END
  // Full width, unless a tall status bar on a narrow phone needs more photo than that gives: then zoom, never a gap.
  const width = Math.max(screenW, height / LANDMARK_ASPECT)
  return { height, imageW: width, imageH: width * LANDMARK_ASPECT, imageLeft: (screenW - width) / 2 }
}

// Day only; at night the photo is dark and the icons are white with no shade.
// shade = strength of the black behind the clock row (0 = none).
export const LANDMARK_LOOK = {
  nicosia:   { dayBar: 'dark',  shade: 0 },
  kyrenia:   { dayBar: 'light', shade: 0.38 },
  famagusta: { dayBar: 'dark',  shade: 0 },
  iskele:    { dayBar: 'dark',  shade: 0 },
  karpaz:    { dayBar: 'light', shade: 0.38 },
}
export const SHADE_BELOW = 20        // the shade ends this far under the status bar
export const SHADE_SOLID = 0.55      // solid down to this share of its height, then fades out
