import { useState } from 'react'
import { RemoteImage } from '../ui'
import { eventThumbUrl } from '../../utils/eventThumb'

// An event poster shown small (map pin card, Explore tile): serves the 384 px thumbnail made at
// import time. Existing events may have none yet, so if it fails to load this switches ONCE to the
// poster (never loops, never blank). No thumbnail for the URL (organiser upload, other host) → poster.
export default function EventThumbImage({ poster, style, resizeMode = 'cover', ...rest }) {
  const [failedPoster, setFailedPoster] = useState(null)   // per poster: a recycled list cell starts fresh
  const thumb = eventThumbUrl(poster)
  const failed = failedPoster === poster
  const showThumb = !!thumb && !failed
  return (
    <RemoteImage source={{ uri: showThumb ? thumb : poster }} style={style} resizeMode={resizeMode}
      onError={showThumb ? () => setFailedPoster(poster) : undefined} {...rest} />
  )
}
