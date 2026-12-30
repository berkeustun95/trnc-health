import { useState, useEffect } from 'react'
import { View, Modal, ScrollView, TouchableOpacity, StyleSheet, useWindowDimensions } from 'react-native'
import Text, { HOME_TEXT_CAP, useLargeText } from '../ui/ScaledText'
import { Ionicons } from '@expo/vector-icons'
import { colors, radius, TAP, type, scale, category as CATEGORY } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { headingFace } from '../../utils/headingFace'
import { tileLabel } from '../../constants/homeModules'
import { moduleById, categoryOf, HOME_GROUPS } from '../../constants/homeGroups'
import { FAVOURITE_SLOTS, resolveFavourites, resolveThirdTile, canBeThirdTile, thirdTileLabelKey, thirdTileFit, TRIO_NARROW_BELOW, SLOT_LABEL_PX, SLOT_LABEL_FIT } from '../../constants/homeFavourites'
import ModuleTile from './ModuleTile'
import ModuleIcon from '../ui/ModuleIcon'
import Pulse from '../ui/Pulse'
import { Swap } from '../ui/IconSwap'
import { haptic } from '../ui/haptics'
import { PAGE_INSET, PANEL_GUTTER, TILE_PAD, TILE_WIDTH, labelCap } from './redesign/ServicePanels'

// Düzenle — pin or replace the eight favourite slots.
//
// ─── THE INTERACTION, AND WHY IT IS PICK-SLOT-THEN-PICK-MODULE ──────────────
//
// Drag-to-reorder is the obvious design and the wrong one here. It needs a gesture
// handler this repo does not install, it is fiddly on 52pt targets, and it cannot express
// the actual operation — which is not "move this tile" but "put THAT module in THIS box",
// where `that` is usually not on screen yet. Two taps say it exactly, work with
// VoiceOver, and need no library.
//
// A slot is selected (highlighted); tapping any module in the list below assigns it there
// and advances the selection to the next slot, so pinning all eight is sixteen taps in a
// straight line with no mode to understand.
//
// ─── A PIN IS AN OVERRIDE, NOT A SNAPSHOT ───────────────────────────────────
//
// Slots the user never touches stay `null` and keep auto-filling by usage forever. That
// is why the sheet opens showing the RESOLVED row (what they see on Home) while storing
// only what they explicitly chose: taking a snapshot of the current eight and calling them
// pins would silently freeze the whole row the first time somebody edited one box.
//
// "Otomatik sırala" clears every pin and hands the row back to usage.

const SLOT_LINE_H = 13

// Each slot is one Home "Sık kullandıkların" tile wide: the same PAGE_INSET + PANEL_GUTTER
// row inset, the same TILE_WIDTH column and TILE_PAD, so the two cannot drift apart.
function SlotBox({ mod, index, selected, lang, onPress, bump }) {
  const large = useLargeText()
  const cap = labelCap(useWindowDimensions().width)
  const px = (mod && SLOT_LABEL_FIT[lang]?.[mod.id]) || SLOT_LABEL_PX
  return (
    <Pulse trigger={bump} style={s.slotCell}>
      <TouchableOpacity
        style={[s.slot, selected && s.slotSelected]}
        onPress={() => onPress(index)}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityLabel={`${index + 1}. ${mod ? t(mod.labelKey, lang) : t('favSlotEmpty', lang)}`}
      >
        {mod
          ? <ModuleIcon mod={mod} size={22} color={selected ? colors.primary : colors.textSecondary} />
          : <Ionicons name="add" size={22} color={colors.textSecondary} />}
        <Text
          style={[s.slotLabel, { fontSize: px, height: Math.ceil(SLOT_LINE_H * 2 * cap) }, large && { height: 'auto', minHeight: Math.ceil(SLOT_LINE_H * 2 * cap) }, selected && s.slotLabelSelected]}
          numberOfLines={large ? 3 : 2}
          maxFontSizeMultiplier={cap}
        >
          {mod ? t(mod.labelKey, lang) : t('favSlotEmpty', lang)}
        </Text>
      </TouchableOpacity>
    </Pulse>
  )
}

// The three tiles at the top of Home, in Home's order: two that never change, and the third, which does.
export const TOP_LABEL_PX = 10.5
function TopBox({ mod, locked, selected, lang, onPress, bump }) {
  const { width } = useWindowDimensions()
  const cap = labelCap(width)
  const px = Math.min(thirdTileFit(lang, mod?.id, width < TRIO_NARROW_BELOW) ?? TOP_LABEL_PX, TOP_LABEL_PX)
  return (
    <Pulse trigger={bump} style={s.topCell}>
      <TouchableOpacity
        style={[s.topBox, locked && s.topLocked, selected && s.slotSelected]}
        onPress={onPress}
        disabled={locked}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityState={{ selected: !!selected, disabled: !!locked }}
        accessibilityLabel={`${mod ? t(mod.labelKey, lang) : t('favSlotEmpty', lang)}, ${t(locked ? 'favTileFixed' : 'favTileThird', lang)}`}
      >
        {locked
          ? <Ionicons name="lock-closed" size={14} color={colors.textSecondary} />
          : mod && <ModuleIcon mod={mod} size={18} color={colors.primary} />}
        <Text style={[s.topLabel, { fontSize: px }, selected && s.slotLabelSelected]} numberOfLines={3} maxFontSizeMultiplier={cap}>
          {mod ? t(thirdTileLabelKey(mod, lang), lang) : ''}
        </Text>
      </TouchableOpacity>
    </Pulse>
  )
}

const THIRD = 'third'
const LARGE_FROM = 1.15   // labelCap's limit: above it the boxes stop growing and only the free text does

// `third` = the module in Home's third tile, or undefined on the layout that has none (then nothing here changes).
export default function FavouritesEditSheet({ visible, pins, usage, visibleIds, third, lang, onSave, onClose }) {
  const hasThird = third !== undefined
  const { height: screenH, fontScale } = useWindowDimensions()
  const large = fontScale > LARGE_FROM
  // The top row takes most of the picker's room on a short phone, so the sheet may grow there; with large text too.
  const tall = large || (screenH < 700 && hasThird)
  const [thirdDraft, setDraftOfThird] = useState(third)
  // Told to Home on Bitti: an untouched third tile may be a stand-in for a hidden choice, which must stay stored.
  const [thirdTouched, setThirdTouched] = useState(false)
  const setThirdDraft = id => { setDraftOfThird(id); setThirdTouched(true) }
  const [draft, setDraft]       = useState(pins)
  const [bump, setBump]         = useState({ slot: -1, n: 0 })   // the slot a module just landed in bounces
  const [selected, setSelected] = useState(0)

  // Re-seed from storage each time the sheet OPENS, not on every prop change: editing is
  // a session with a Bitti at the end, and a pin written elsewhere mid-edit must not
  // reach in and rewrite what the user is looking at.
  useEffect(() => {
    if (visible) { setDraft(pins); setDraftOfThird(third); setThirdTouched(false); setSelected(0) }
  }, [visible])

  // What Home would show given the current draft — so the slot boxes preview the real
  // outcome, auto-filled entries included, rather than showing eight holes.
  const resolved = resolveFavourites({ pins: draft, usage, visible: visibleIds, exclude: hasThird ? thirdDraft : null })
  const options  = visibleIds.map(moduleById).filter(m => m && (selected !== THIRD || canBeThirdTile(m.id)))
  const isPinned = id => draft.includes(id) || (hasThird && id === thirdDraft)
  // Under the same four headings as Tüm hizmetler (feel pass, Berke 22 Dec). Built from visibleIds, never a fresh
  // liveGroups(): the picker must offer exactly what Home can show. visibleIds is already in group order, so the
  // filter keeps every module's place; only the headings are new.
  const groups = HOME_GROUPS
    .map(g => ({ key: g.key, titleKey: g.titleKey, mods: options.filter(m => categoryOf(m.id) === g.key) }))
    .filter(g => g.mods.length > 0)

  // The third tile and the eight never show the same module: whatever moves into the third tile leaves the eight.
  function putInThird(id) {
    setThirdDraft(id)
    setDraft(d => d.map(x => (x === id ? null : x)))
  }

  function assign(mod) {
    if (selected === THIRD) {
      putInThird(mod.id)
      setBump(b => ({ slot: THIRD, n: b.n + 1 }))
      haptic()
      return
    }
    // Taking the third tile's module into one of the eight swaps the two: the third tile gets what that box held.
    const swaps = hasThird && mod.id === thirdDraft
    if (swaps) {
      // Nöbetçi and Acil cannot go up there; the stand-in is then never one the user pinned in another box.
      const otherPins = draft.filter((id, i) => id && i !== selected)
      setThirdDraft(resolveThirdTile({ id: resolved[selected], visible: visibleIds, not: [mod.id, ...otherPins] }))
    }
    const next = [...draft]
    // No duplicates: a module already pinned elsewhere MOVES rather than appearing twice.
    // Eight boxes showing seven modules is a bug the user cannot undo without guessing
    // which box to clear.
    for (let i = 0; i < FAVOURITE_SLOTS; i++) if (next[i] === mod.id) next[i] = null
    next[selected] = mod.id
    setDraft(next)
    setBump(b => ({ slot: selected, n: b.n + 1, third: swaps }))
    haptic()
    setSelected(sel => (sel + 1) % FAVOURITE_SLOTS)
  }

  function clearSlot() {
    if (selected === THIRD) { putInThird(resolveThirdTile({ visible: visibleIds })); return }
    const next = [...draft]
    next[selected] = null
    setDraft(next)
  }

  const boxes = (
    <>
      <Text style={s.hint} maxFontSizeMultiplier={HOME_TEXT_CAP}>{t('favEditHint', lang)}</Text>

      {hasThird && (
        <View style={s.top}>
          <TopBox mod={moduleById('duty')} locked lang={lang} />
          <TopBox mod={moduleById('emergency')} locked lang={lang} />
          <TopBox mod={moduleById(thirdDraft)} selected={selected === THIRD} lang={lang}
            onPress={() => setSelected(THIRD)} bump={bump.slot === THIRD || bump.third ? bump.n : 0} />
        </View>
      )}

      <View style={s.slots}>
        {Array.from({ length: FAVOURITE_SLOTS }).map((_, i) => (
          <SlotBox
            key={i}
            index={i}
            mod={moduleById(resolved[i])}
            selected={selected === i}
            lang={lang}
            onPress={setSelected}
            bump={bump.slot === i ? bump.n : 0}
          />
        ))}
      </View>

      <View style={s.actions}>
        <TouchableOpacity onPress={clearSlot} style={s.action} accessibilityRole="button" accessibilityLabel={t('favClearSlot', lang)}>
          <Ionicons name="backspace-outline" size={15} color={colors.textSecondary} />
          <Text style={s.actionText} maxFontSizeMultiplier={HOME_TEXT_CAP}>{t('favClearSlot', lang)}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => {
            setDraft(new Array(FAVOURITE_SLOTS).fill(null))
            if (hasThird) setThirdDraft(resolveThirdTile({ visible: visibleIds }))
          }}
          style={s.action}
          accessibilityRole="button"
          accessibilityLabel={t('favReset', lang)}
        >
          <Ionicons name="sparkles-outline" size={15} color={colors.textSecondary} />
          <Text style={s.actionText} maxFontSizeMultiplier={HOME_TEXT_CAP}>{t('favReset', lang)}</Text>
        </TouchableOpacity>
      </View>
    </>
  )

  // Only VISIBLE modules are offered (the same list Home uses). A sheet that let you pin a dark module
  // would be a way to put a Coming Soon tile on Home by hand — the one thing the
  // resolver refuses to do on its own, so the editor must refuse it too.
  const list = groups.map(g => [
    <View key={`h-${g.key}`} style={s.groupHead}>
      <View style={[s.groupDot, { backgroundColor: CATEGORY[g.key].ink }]} />
      <Text style={s.groupTitle} maxFontSizeMultiplier={HOME_TEXT_CAP} accessibilityRole="header">{t(g.titleKey, lang)}</Text>
    </View>,
    ...g.mods.map(mod => (
    <ModuleTile
      key={mod.id}
      mod={mod}
      lang={lang}
      onPress={assign}
      selected={isPinned(mod.id)}
      width="25%"
      // The grid's own label (and, with the sheet inset matching the page's 16, the
      // grid's own box), so the picker reads exactly like Home. Since 2026-10-09.
      labelOverride={tileLabel(mod, lang)}
      trailing={
        <Swap swapKey={isPinned(mod.id)} style={s.pinSpot}>
          {isPinned(mod.id) ? <View style={s.pinDot}><Ionicons name="pin" size={11} color="#fff" /></View> : null}
        </Swap>}
    />
    )),
  ])

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.backdrop}>
        {/* The backdrop dismisses WITHOUT saving, and the sheet is its sibling so a tap
            inside it never reaches this. Same arrangement HeroCreditSheet uses. */}
        <TouchableOpacity style={s.backdropTap} activeOpacity={1} onPress={onClose}
          accessibilityRole="button" accessibilityLabel={t('uiClose', lang)} />
        <View style={[s.sheet, tall && s.sheetTall]}>
          <View style={s.header}>
            {/* Greek "συντομεύσεων" must stay whole beside Done at the largest text size. */}
            <Text accessibilityRole="header" style={[s.title, scale.heading, headingFace(lang)]} maxFontSizeMultiplier={HOME_TEXT_CAP}>{t('favEditTitle', lang)}</Text>
            <TouchableOpacity onPress={() => (hasThird ? onSave(draft, thirdDraft, thirdTouched) : onSave(draft))} style={s.doneBtn} accessibilityRole="button">
              <Text style={s.done} maxFontSizeMultiplier={HOME_TEXT_CAP}>{t('favDone', lang)}</Text>
            </TouchableOpacity>
          </View>

          {/* Large text: the boxes alone would fill a small phone, so everything under the title scrolls as one. */}
          {large ? (
            <ScrollView style={s.scroll} showsVerticalScrollIndicator={false}>
              {boxes}
              <View style={[s.list, s.listContent]}>{list}</View>
            </ScrollView>
          ) : (
            <>
              {boxes}
              <ScrollView style={s.list} contentContainerStyle={s.listContent} showsVerticalScrollIndicator={false}>{list}</ScrollView>
            </>
          )}
        </View>
      </View>
    </Modal>
  )
}

const s = StyleSheet.create({
  backdrop:    { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  backdropTap: { flex: 1 },
  // maxHeight rather than a fixed one: the module list scrolls, and on a short screen the
  // sheet must not push its own Bitti button off the bottom.
  sheet:       { backgroundColor: colors.cardBg, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl,
                 padding: 20, paddingHorizontal: PAGE_INSET, paddingBottom: 24, maxHeight: '78%' },
  sheetTall:   { maxHeight: '92%' },
  // The title shrinks and wraps, never Bitti: at 2x text in Spanish the title pushed Bitti off the screen edge.
  header:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  title:       { flexShrink: 1, fontSize: 17, fontFamily: 'Inter_600SemiBold', color: colors.textPrimary },
  // 44 x 44 on the box itself: on Android a hitSlop does not reach past the header row, which is only as tall as the title.
  // The negative margins keep the row and the sheet exactly as they were. The box reaches up into the sheet's padding
  // and stops at the hint below: Android hands a tap on the hint text to the hint, not to Bitti (measured on the phone).
  doneBtn:     { minWidth: TAP, minHeight: TAP, marginTop: -16, marginBottom: -6, marginRight: -8, paddingHorizontal: 8,
                 alignItems: 'flex-end', justifyContent: 'center', flexShrink: 0 },
  done:        { fontSize: 15, fontFamily: 'Inter_600SemiBold', color: colors.primary },
  hint:        { fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 6, lineHeight: 18 },
  top:         { flexDirection: 'row', gap: 8, marginTop: 10 },
  topCell:     { flex: 1 },
  topBox:      { flexGrow: 1, minHeight: 52, alignItems: 'center', justifyContent: 'center', gap: 3, paddingVertical: 6, paddingHorizontal: 6,
                 borderRadius: 14, borderWidth: 1.5, borderColor: colors.border, backgroundColor: 'transparent' },
  topLocked:   { backgroundColor: colors.soft, borderColor: colors.soft },
  topLabel:    { lineHeight: SLOT_LINE_H, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary, textAlign: 'center' },
  slots:       { flexDirection: 'row', flexWrap: 'wrap', rowGap: 8, marginTop: 12, paddingHorizontal: PANEL_GUTTER },
  slotCell:    { width: TILE_WIDTH, paddingHorizontal: TILE_PAD },
  slot:        { alignItems: 'center', gap: 4, paddingVertical: 8, paddingHorizontal: 0,
                 borderRadius: 14, borderWidth: 1.5, borderColor: colors.border,
                 backgroundColor: 'transparent' },
  // Selection is carried by BORDER + BACKGROUND + label colour, not by colour alone —
  // the same requirement the grid's tint families carry, so the selected box is
  // identifiable in greyscale and to a red-green colourblind reader.
  slotSelected:{ borderColor: colors.primary, backgroundColor: colors.primaryLight },
  // TWO lines in a FIXED box, the same trick the grid's label uses and for the same
  // reason twice over: a quarter-width box at 10pt fits ~14 characters, so "Nöbetçi
  // Eczaneler" and "Yeni Gelenler Rehberi" would both ellipse to near-identical stubs on
  // one line — and a preview whose whole job is to say WHICH module is in the slot must
  // not render two different modules as the same string. Fixed height so all eight boxes
  // stay the same size whatever the locale does. Size and height are set inline: SlotBox
  // reads the per-label size (SLOT_LABEL_FIT) and the font-scale cap.
  slotLabel:   { lineHeight: SLOT_LINE_H, fontFamily: 'Inter_500Medium',
                 color: colors.textSecondary, textAlign: 'center' },
  // primaryDark, not primary: primary on primaryLight is 4.44:1, under the 4.5 floor for
  // 10pt text. primaryDark is 6.71:1 on the same tint.
  slotLabelSelected: { color: colors.primaryDark },
  // flexWrap is the degradation path, not the design. Every locale's pair fits one line
  // at 320dp (measured; the numbers are in the Slice 3 log), but the widest — Greek and
  // German — sat within a few points of the edge on a 0.52em ESTIMATE, and an estimate
  // that close is a coin toss rather than a fit. Wrapping costs a line; overflowing a
  // row pushes a button off the sheet where it cannot be pressed at all.
  // rowGap 26 = TAP - 18: when the two buttons wrap (2x text, long languages) their 44 dp boxes meet but never overlap.
  actions:     { flexDirection: 'row', flexWrap: 'wrap', gap: 18, rowGap: TAP - 18, marginTop: 13, marginBottom: 4 },
  // 44 tall to tap, 18 in the layout: the negative margin keeps the slots and the list where they were.
  action:      { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: TAP, marginVertical: -13 },
  actionText:  { fontSize: 12, fontFamily: 'Inter_500Medium', color: colors.textSecondary },
  scroll:      { marginTop: 4 },
  list:        { marginTop: 8, borderTopWidth: 1, borderTopColor: colors.border },
  // paddingBottom: the last row's second label line sat under Android's button bar at the end of the scroll
  // ("Hoş Geldin Rehberi", test phone, 22 Dec). 48 = the 3-button bar.
  listContent: { flexDirection: 'row', flexWrap: 'wrap', paddingTop: 6, paddingBottom: 48 },
  // Full width so each heading starts its own line in the wrapping grid; the dot and title match Tüm hizmetler.
  groupHead:   { width: '100%', flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: PANEL_GUTTER + 4,
                 paddingTop: 12, paddingBottom: 2 },
  groupDot:    { width: 8, height: 8, borderRadius: 4 },
  groupTitle:  { flexShrink: 1, ...type.rowTitle, color: colors.textPrimary },
  // Sits on the icon's top-right corner. `pin`, not a check: a check reads as "selected"
  // and these are already-pinned modules the user may be about to move.
  pinSpot:     { position: 'absolute', top: 8, right: 12, width: 18, height: 18 },
  pinDot:      { width: 18, height: 18, borderRadius: 9,
                 backgroundColor: colors.primary, justifyContent: 'center', alignItems: 'center',
                 borderWidth: 1.5, borderColor: colors.cardBg },
})
