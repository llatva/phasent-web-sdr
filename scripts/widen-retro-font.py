#!/usr/bin/env python3
"""Makes web/src/fonts/retro-wide.woff2: VT323 with every shape 25 % wider.

Only needed to change the font. Requires: pip install fonttools brotli
"""
from pathlib import Path
from fontTools.ttLib import TTFont

WIDER = 1.25
NAME = "Phasent Retro Wide"
web = Path(__file__).resolve().parent.parent / "web"

font = TTFont(web / "node_modules/@fontsource/vt323/files/vt323-latin-400-normal.woff2")
glyphs = font["glyf"]
for name in font.getGlyphOrder():
    glyph = glyphs[name]
    if glyph.isComposite():
        for part in glyph.components:
            part.x = round(part.x * WIDER)
    elif glyph.numberOfContours > 0:
        glyph.coordinates.scale((WIDER, 1))
        glyph.coordinates.toInt()
    glyph.removeHinting()
for name in font.getGlyphOrder():
    glyphs[name].recalcBounds(glyphs)
    advance, _ = font["hmtx"][name]
    font["hmtx"][name] = (round(advance * WIDER), getattr(glyphs[name], "xMin", 0))
font["OS/2"].xAvgCharWidth = round(font["OS/2"].xAvgCharWidth * WIDER)
# Hinting and positioning were made for the original width.
for table in ("fpgm", "prep", "cvt ", "gasp", "GPOS", "GSUB", "GDEF"):
    if table in font:
        del font[table]
for record in font["name"].names:
    if record.nameID in (1, 4):
        record.string = NAME
    elif record.nameID == 6:
        record.string = NAME.replace(" ", "")
    elif record.nameID == 3:
        record.string = f"{NAME}, modified from VT323 2.000"

out = web / "src/fonts/retro-wide.woff2"
out.parent.mkdir(exist_ok=True)
font.flavor = "woff2"
font.save(out)
print(f"{out}: {out.stat().st_size} bytes")
