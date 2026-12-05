import { useState, useEffect, useCallback, useMemo } from 'react'
import { View, Text, FlatList, TouchableOpacity, ActivityIndicator, RefreshControl, StyleSheet, useWindowDimensions } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Feather } from '@expo/vector-icons'
import {
  ScreenHeader, FilterBar, Dropdown, CardSkeleton, EmptyState, ErrorState, ModuleScreen, OnPhotoLabel, InlineAlert,
} from '../components/ui'
import RentalCarCard from '../components/cars/RentalCarCard'
import { loadKktcFx, todayStr } from '../utils/kktcFx'
import { loadRentalList } from '../utils/rentalData'
import { filterRentalCars, sortRentalCars } from '../utils/rentalFirm'
import { colors, type, radii, TAP, press, listBottomPad } from '../constants/theme'
import { t } from '../constants/i18n'
import { REGIONS, REGION_LABEL_KEY } from '../constants/regions'
import {
  FUEL_LABEL_KEY, GEARBOX_LABEL_KEY, RENTAL_MAX_PRICES, RENTAL_SEAT_OPTIONS, CURRENCY_SYMBOL, groupDigits, fxComplete,
} from '../constants/cars'

// ─── Araç Kiralama: the list ────────────────────────────────────────────────
// ONE list of every rental car, firms' own order first (founding firms, then sort_rank), with filters. A card opens its
// firm's page over this list from App.js (carsStack), so filters and scroll survive the round trip and Android back
// walks the layers. The list is read whole and filtered on the phone (utils/rentalData.js, utils/rentalFirm.js).

// Rates older than this are not used for the price filter: a week-old cache is close enough to sort cars into £-bands.
const FX_MAX_AGE_DAYS = 7
const daysOld = iso => (Date.parse(todayStr()) - Date.parse(iso)) / 86400000

// The price pill while it cannot work: says why instead of offering a filter that would be wrong.
function PricePillOff({ text, loading = false }) {
  return (
    <View style={s.pillOff} hitSlop={PILL_SLOP} accessibilityRole="button" accessibilityState={{ disabled: true, busy: loading }} accessibilityLabel={text}>
      {loading ? <ActivityIndicator size="small" color={colors.textSecondary} /> : <Feather name="slash" size={13} color={colors.textSecondary} />}
      <Text style={s.pillOffText} numberOfLines={1}>{text}</Text>
    </View>
  )
}

// This screen's filter pills (Showroom look): a soft shadow on the photo and a 44 dp touch height (38 drawn + hitSlop).
const PILL = { minHeight: 38, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 4, shadowOffset: { width: 0, height: 1 }, elevation: 2 }
const PILL_SLOP = { top: 3, bottom: 3, left: 0, right: 0 }

export default function CarsScreen({ lang, onBack, onOpenFirm }) {
  const insets = useSafeAreaInsets()
  const { width } = useWindowDimensions()
  const [cars, setCars] = useState(null)             // null = loading
  const [loadError, setLoadError] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [region, setRegion] = useState(null)
  const [gearbox, setGearbox] = useState(null)
  const [fuel, setFuel] = useState(null)
  const [minSeats, setMinSeats] = useState(null)
  const [maxPrice, setMaxPrice] = useState(null)
  const [sort, setSort] = useState(null)
  const [fx, setFx] = useState({ state: 'loading', data: null })

  useEffect(() => {
    let off = false
    loadKktcFx().then(({ data, failed }) => {
      if (off) return
      const usable = fxComplete(data) && (!failed || (data?.fetchedOn && daysOld(data.fetchedOn) <= FX_MAX_AGE_DAYS))
      setFx(usable ? { state: 'ok', data } : { state: 'none', data: null })
    })
    return () => { off = true }
  }, [])

  const load = useCallback(async (pull = false) => {
    if (pull) { setRefreshing(true); setRefreshFailed(false) } else { setCars(null); setLoadError(false) }
    try {
      setCars(await loadRentalList())
      setLoadError(false)
    } catch (e) {
      if (__DEV__) console.warn('CarsScreen:', e?.message || e)
      if (!pull) { setCars([]); setLoadError(true) } else setRefreshFailed(true)
    }
    setRefreshing(false)
  }, [])
  useEffect(() => { load() }, [load])

  const fxData = fx.state === 'ok' ? fx.data : null
  const shown = useMemo(() => {
    if (!cars) return []
    // A price filter or price sort without usable rates would drop or misorder cars: they are held back (the pill says so).
    const f = { region, gearbox, fuel, minSeats, maxPrice: fxData ? maxPrice : null }
    return sortRentalCars(filterRentalCars(cars, f, fxData), fxData ? sort : null, fxData)
  }, [cars, region, gearbox, fuel, minSeats, maxPrice, sort, fxData])

  const activeCount = [region, gearbox, fuel, minSeats, maxPrice].filter(v => v != null).length
  function clearAll() { setRegion(null); setGearbox(null); setFuel(null); setMinSeats(null); setMaxPrice(null) }

  const loading = cars === null
  return (
    <ModuleScreen topic="cars">
      <SafeAreaView style={s.safe} edges={['top']}>
        <ScreenHeader onBack={onBack} title={t('menuCarRental', lang)} lang={lang} />
        <FilterBar>
          {activeCount > 0 && (
            <TouchableOpacity style={s.clear} hitSlop={{ top: 4, bottom: 4, left: 0, right: 0 }} onPress={clearAll} activeOpacity={press.small} accessibilityRole="button">
              <Feather name="x" size={14} color={colors.dangerInk} />
              <Text style={s.clearText}>{t('carsClear', lang)}</Text>
            </TouchableOpacity>
          )}
          <Dropdown style={PILL} hitSlop={PILL_SLOP} label={t('carsFilterDistrict', lang)} lang={lang}
            options={REGIONS.map(r => ({ value: r, label: t(REGION_LABEL_KEY[r], lang) }))} value={region} onChange={setRegion} />
          <Dropdown style={PILL} hitSlop={PILL_SLOP} label={t('carsRentalFilterGearbox', lang)} lang={lang}
            options={Object.entries(GEARBOX_LABEL_KEY).map(([v, k]) => ({ value: v, label: t(k, lang) }))} value={gearbox} onChange={setGearbox} />
          <Dropdown style={PILL} hitSlop={PILL_SLOP} label={t('carsRentalFilterFuel', lang)} lang={lang}
            options={Object.entries(FUEL_LABEL_KEY).map(([v, k]) => ({ value: v, label: t(k, lang) }))} value={fuel} onChange={setFuel} />
          <Dropdown style={PILL} hitSlop={PILL_SLOP} label={t('carsRentalFilterSeats', lang)} lang={lang}
            options={RENTAL_SEAT_OPTIONS.map(n => ({ value: n, label: t('carsRentalSeatsMin', lang).replace('{n}', String(n)) }))}
            value={minSeats} onChange={setMinSeats} />
          {fx.state === 'ok'
            ? <Dropdown style={PILL} hitSlop={PILL_SLOP} label={t('carsRentalFilterPrice', lang)} title={t('carsPriceTitle', lang)} lang={lang}
                options={RENTAL_MAX_PRICES.map(p => ({
                  value: p, label: `${t('carsRentalPriceUpTo', lang).replace('{p}', `${CURRENCY_SYMBOL.GBP}${groupDigits(p)}`)}${t('carsPerDay', lang)}`,
                }))}
                value={maxPrice} onChange={setMaxPrice} />
            : fx.state === 'loading'
              ? <PricePillOff text={t('carsRentalFilterPrice', lang)} loading />
              : <PricePillOff text={t('carsPriceNoRates', lang)} />}
          {fx.state === 'ok' && (
            <Dropdown style={PILL} hitSlop={PILL_SLOP} label={t('carsRentalSort', lang)} lang={lang}
              options={[{ value: 'price', label: t('carsRentalSortPrice', lang) }]} value={sort} onChange={setSort} />
          )}
        </FilterBar>

        <View style={s.pane}>
          {loading ? (
            <View style={s.listContent}>{[0, 1, 2].map(i => <CardSkeleton key={i} height={Math.round((width - 32) * 208 / 358) + 110} style={{ marginBottom: 12 }} />)}</View>
          ) : loadError && cars.length === 0 ? (
            <ErrorState lang={lang} onRetry={() => load()} style={{ marginTop: 40 }} />
          ) : (
            <FlatList
              data={shown}
              keyExtractor={c => c.id}
              renderItem={({ item }) => <RentalCarCard car={item} lang={lang} hint={t('carsRentalOpensFirm', lang)} onPress={() => onOpenFirm(item.firm)} />}
              contentContainerStyle={[s.listContent, { paddingBottom: listBottomPad(insets) + TAP }]}
              showsVerticalScrollIndicator={false}
              refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor="#FFFFFF" colors={[colors.primary]} />}
              windowSize={5}
              initialNumToRender={4}
              maxToRenderPerBatch={4}
              // No removeClippedSubviews: on the 1.4.4 Preview (2026-12-05) a list cover stayed undrawn (card teal, not the
              // grey loading colour) while the photo came from cache, a known Android detach/reattach blank (see AccommodationScreen).
              ListHeaderComponent={<>
                {refreshFailed && <InlineAlert message={t('uiLoadFailed', lang)} style={s.refreshErr} />}
                {shown.length > 0 && <OnPhotoLabel style={s.count}>{t('carsRentalCount', lang).replace('{count}', String(shown.length))}</OnPhotoLabel>}
              </>}
              ListEmptyComponent={
                <EmptyState icon="car-outline" category="city" style={{ marginTop: 28 }}
                  title={t(activeCount > 0 ? 'carsEmptyFiltered' : 'carsRentalEmptyNone', lang)}
                  message={t(activeCount > 0 ? 'carsEmptyFilteredSub' : 'carsRentalEmptyNoneSub', lang)}
                  action={activeCount > 0 ? { label: t('carsClear', lang), onPress: clearAll } : undefined} />
              }
            />
          )}
        </View>
      </SafeAreaView>
    </ModuleScreen>
  )
}

const s = StyleSheet.create({
  safe:        { flex: 1, backgroundColor: 'transparent' },
  pillOff:     { ...PILL, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20,
                 borderWidth: 1.5, borderColor: colors.border, borderStyle: 'dashed', backgroundColor: colors.soft, maxWidth: 220, shadowOpacity: 0, elevation: 0 },
  pillOffText: { flexShrink: 1, fontSize: 13, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary },
  clear:       { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, minHeight: 36,
                 borderRadius: radii.pill, backgroundColor: colors.dangerLight },
  clearText:   { ...type.small, fontFamily: 'Inter_700Bold', color: colors.dangerInk },
  pane:        { flex: 1 },
  listContent: { paddingHorizontal: 16, paddingTop: 4 },
  count:       { marginBottom: 10 },
  refreshErr:  { marginBottom: 10 },
})
