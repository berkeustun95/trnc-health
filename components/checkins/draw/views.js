// The draw screen's views, one component file each. A view not listed here opens the main one.
import DrawMain from './DrawMain'
import DrawRules from './DrawRules'
import GuardianView from './GuardianView'
import TeenView from './TeenView'
import PrizeView from './PrizeView'

export const DRAW_VIEWS = {
  main: DrawMain,
  rules: DrawRules,
  guardian: GuardianView,
  teen: TeenView,
  prize: PrizeView,
}

export const viewFor = view => (DRAW_VIEWS[view] ? view : 'main')
