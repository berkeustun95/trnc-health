// The hook's state as BottomSheet props, for both check-in entry points.
import { t } from '../../../constants/i18n'
import CloseConfirm from './CloseConfirm'
import QuestionCard, { resultHeading } from './QuestionCard'
import { isRunning } from './useCheckinQuestion'

// One-line end states have no title: the line itself is the heading.
function title(q, lang) {
  if (q.phase === 'offer' || q.phase === 'tried') return t('checkinQHere', lang)
  if (q.phase === 'result') return resultHeading(q, lang)
  if (q.phase === 'timeUp') return t('checkinQTimeUp', lang)
  if (q.phase === 'left') return t('checkinQLeft', lang)
  if (['starting', 'startFailed', 'live', 'sending', 'sendFailed'].includes(q.phase)) return t('checkinQHave', lang)
  return undefined
}

export function questionSheetProps(q, lang, onClose) {
  const running = q.open && isRunning(q.phase)
  return {
    onClose, lang, title: title(q, lang), adaHeading: true,
    locked: running, onLockedClose: q.askClose, onBackFirst: q.back, onCloseStart: q.sheetClosing,
    overlay: running && q.confirm ? <CloseConfirm lang={lang} onKeep={q.keepGoing} onClose={q.confirmClose} /> : null,
    overlayModal: true,
    children: <QuestionCard q={q} lang={lang} onClose={onClose} />,
  }
}
