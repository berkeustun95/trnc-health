#!/usr/bin/env python3
"""Module icons: assets/icons/modules/*.svg -> assets/fonts/AdaModules.ttf + constants/moduleIconGlyphs.json

The SVGs are the source; the font is generated. A font and not react-native-svg because that is a
native package (store build); a .ttf travels over the air like Manrope and Roboto do.
Strokes become outlines geometrically (no tracing), so edges stay exact.

  python3 -m venv /tmp/v && /tmp/v/bin/pip install fonttools shapely
  /tmp/v/bin/python scripts/build-module-icons.py
"""
import json, pathlib, re, xml.etree.ElementTree as ET
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.recordingPen import RecordingPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import parse_path
from shapely import affinity
from shapely.geometry import LineString, Point, box
from shapely.geometry.polygon import orient
from shapely.ops import unary_union

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / 'assets/icons/modules'
FONT = ROOT / 'assets/fonts/AdaModules.ttf'
MAP = ROOT / 'constants/moduleIconGlyphs.json'
FAMILY = 'AdaModules'
UPM, GRID = 1024, 24
# Ionicons' own vertical metrics at this UPM, so an icon sits exactly where the Ionicon sat.
ASCENT, DESCENT, LINE_GAP, TOP = 908, -142, 92, 896
FIRST = 0xE000
STEPS = 24
# The drawings are enlarged, not the stroke: at 1 they look smaller than the Ionicons they replace.
SCALE = 1.14


def bezier(pts):
    n, out = len(pts) - 1, []
    for i in range(1, STEPS + 1):
        t, p = i / STEPS, list(pts)
        for k in range(n):
            p = [((1 - t) * a[0] + t * b[0], (1 - t) * a[1] + t * b[1]) for a, b in zip(p, p[1:])]
        out.append(p[0])
    return out


def path_lines(d):
    pen = RecordingPen()
    parse_path(d, pen)
    lines, cur = [], []
    for op, args in pen.value:
        if op == 'moveTo':
            cur = [args[0]]
        elif op == 'lineTo':
            cur.append(args[0])
        elif op == 'curveTo':
            cur += bezier([cur[-1], *args])
        elif op == 'qCurveTo':
            assert len(args) == 2, 'one control point expected'
            cur += bezier([cur[-1], *args])
        elif op in ('closePath', 'endPath'):
            if op == 'closePath' and cur[0] != cur[-1]:
                cur.append(cur[0])
            lines.append(LineString(cur))
    return lines


def shapes(el):
    tag, a = el.tag.split('}')[-1], el.attrib
    f = lambda k: float(a.get(k, 0))
    if tag == 'path':
        return path_lines(a['d'])
    if tag == 'circle':
        return [Point(f('cx'), f('cy')).buffer(f('r'), quad_segs=32).exterior]
    if tag == 'ellipse':
        c = Point(0, 0).buffer(1, quad_segs=32)
        return [affinity.translate(affinity.scale(c, f('rx'), f('ry')), f('cx'), f('cy')).exterior]
    if tag == 'rect':
        x, y, w, h, r = f('x'), f('y'), f('width'), f('height'), f('rx')
        return [box(x + r, y + r, x + w - r, y + h - r).buffer(r, quad_segs=16).exterior]
    raise SystemExit(f'unsupported element <{tag}>')


def outline(svg):
    root = ET.parse(svg).getroot()
    assert root.get('viewBox') == '0 0 24 24', svg.name
    w = float(root.get('stroke-width'))
    lines = unary_union([s for el in root for s in shapes(el)])
    ink = affinity.scale(lines, SCALE, SCALE, origin=(GRID / 2, GRID / 2)).buffer(w / 2, quad_segs=16)
    assert box(0, 0, GRID, GRID).contains(ink), f'{svg.name} leaves its 24 grid: {ink.bounds}'
    k = UPM / GRID
    ink = affinity.affine_transform(ink, [k, 0, 0, -k, 0, TOP]).simplify(0.4)
    return list(getattr(ink, 'geoms', [ink]))


def glyph(polys):
    pen = TTGlyphPen(None)
    for p in polys:
        p = orient(p, -1.0)  # TrueType: outer clockwise, holes the other way
        for ring in [p.exterior, *p.interiors]:
            pts = []
            for x, y in ring.coords[:-1]:
                q = (round(x), round(y))
                if not pts or pts[-1] != q:
                    pts.append(q)
            if pts[0] == pts[-1]:
                pts.pop()
            pen.moveTo(pts[0])
            for q in pts[1:]:
                pen.lineTo(q)
            pen.closePath()
    return pen.glyph()


# Codepoints are kept for ids that already have one, so an older map never points at another icon.
old = json.loads(MAP.read_text()) if MAP.exists() else {}
ids = sorted(p.stem for p in SRC.glob('*.svg'))
glyphs = {i: old[i] for i in ids if i in old}
nxt = max([FIRST - 1, *old.values()]) + 1
for i in ids:
    if i not in glyphs:
        glyphs[i], nxt = nxt, nxt + 1

order = ['.notdef', *ids]
fb = FontBuilder(UPM, isTTF=True)
fb.setupGlyphOrder(order)
fb.setupCharacterMap({cp: i for i, cp in glyphs.items()})
fb.setupGlyf({'.notdef': TTGlyphPen(None).glyph(), **{i: glyph(outline(SRC / f'{i}.svg')) for i in ids}})
glyf = fb.font['glyf']
fb.setupHorizontalMetrics({g: (UPM, getattr(glyf[g], 'xMin', 0)) for g in order})
fb.setupHorizontalHeader(ascent=ASCENT, descent=DESCENT, lineGap=LINE_GAP)
fb.setupNameTable({'familyName': FAMILY, 'styleName': 'Regular', 'psName': FAMILY})
fb.setupOS2(sTypoAscender=TOP, sTypoDescender=TOP - UPM, sTypoLineGap=LINE_GAP, usWinAscent=ASCENT, usWinDescent=-DESCENT)
fb.setupPost()
fb.font['head'].created = fb.font['head'].modified = 0  # same SVGs, same bytes
fb.font.recalcTimestamp = False
fb.save(FONT)
MAP.write_text(json.dumps(dict(sorted(glyphs.items())), indent=2) + '\n')
print(f'{len(ids)} icons, {FONT.stat().st_size} bytes')
