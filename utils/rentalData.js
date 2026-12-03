import { supabase } from '../lib/supabase'
import { RENTAL_DEALER_COLS, RENTAL_CAR_COLS } from '../constants/cars'

// Query Supabase -> state -> render, for the rental section. Every read compares the exact count with the rows it got
// and fails (never shows a short list) when they differ: PostgREST's max-rows truncates silently. A rental fleet on
// this island is a few hundred cars, so the list is read whole and filtered / sorted on the phone (utils/rentalFirm.js).
const PAGE = 500

async function readAll(build) {
  const rows = []
  let total = null
  for (let from = 0; from < 5000; from += PAGE) {
    const { data, count, error } = await build().range(from, from + PAGE - 1)
    if (error || !data) throw error || new Error('empty read')
    total = count
    rows.push(...data)
    if (data.length < PAGE) break
  }
  if (total == null || rows.length !== total) throw new Error(`rental read ${rows.length} of ${total}`)
  return rows
}

// Every rental car with its firm joined on as car.firm. The firms come first: RLS decides which are visible
// (live firms; Preview also the demo firms), and a car whose firm is not visible is dropped.
export async function loadRentalList() {
  const firms = await readAll(() => supabase.from('dealers').select(RENTAL_DEALER_COLS, { count: 'exact' })
    .eq('is_rental_company', true).order('id'))
  const byId = new Map(firms.map(f => [f.id, f]))
  const cars = await readAll(() => supabase.from('vehicles').select(RENTAL_CAR_COLS, { count: 'exact' })
    .eq('status', 'active').eq('intent', 'rent').not('dealer_id', 'is', null).order('id'))
  return cars.filter(c => byId.has(c.dealer_id)).map(c => ({ ...c, firm: byId.get(c.dealer_id) }))
}

export async function loadFirmCars(firm) {
  const cars = await readAll(() => supabase.from('vehicles').select(RENTAL_CAR_COLS, { count: 'exact' })
    .eq('status', 'active').eq('intent', 'rent').eq('dealer_id', firm.id).order('published_at', { ascending: true }).order('id'))
  return cars.map(c => ({ ...c, firm }))
}
