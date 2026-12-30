// The draw screen's views, one component file each. A view not listed here opens the main one, so a
// route to a view that is not built yet never lands on a blank page.
import DrawMain from './DrawMain'
import DrawRules from './DrawRules'

export const DRAW_VIEWS = {
  main: DrawMain,
  rules: DrawRules,
}

export const viewFor = view => (DRAW_VIEWS[view] ? view : 'main')
