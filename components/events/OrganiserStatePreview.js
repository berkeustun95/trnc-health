// ADA Preview only (utils/orgStatePreview.js): the view-only screen a sample row opens, so a tester can see screen 5 (a fix request) and the
// grey "your change is in review" page without an admin action. Nothing here calls the server: every button just closes it.
import { useEffect, useState } from 'react'
import { addBackListener } from '../../utils/backHandler'
import OrganiserFixView from './OrganiserFixView'
import OrganiserSentView from './OrganiserSentView'

export default function OrganiserStatePreview({ row, lang, onClose }) {
  const [otherFixed, setOtherFixed] = useState(false)
  useEffect(() => { setOtherFixed(false) }, [row])
  useEffect(() => {
    if (!row) return undefined
    const sub = addBackListener(() => { onClose(); return true })
    return () => sub.remove()
  }, [row, onClose])
  if (!row) return null
  const raw = row.raw
  if (raw.preview === 'fix' || raw.preview === 'fixmulti') {
    return (
      <OrganiserFixView lang={lang} raw={raw} items={raw.fix_items} changed={raw.preview === 'fixmulti' ? ['title'] : []} hasLimit canCancel busy={false} errText={null} otherFixed={otherFixed}
        onJump={onClose} onToggleOther={() => setOtherFixed(v => !v)} onResend={onClose} onCancel={onClose} onBack={onClose} />
    )
  }
  return (
    <OrganiserSentView lang={lang} title={raw.title} startIso={raw.start_date} venue={raw.venue_name} kind="edit" busy={false} errText={null}
      onEdit={onClose} onCancel={onClose} onBack={onClose} onAddAnother={null} />
  )
}
