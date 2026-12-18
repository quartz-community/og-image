"""Generate the tiny test fonts in this folder (needs fontTools: `pip install fonttools`).

    python3 test/fixtures/fonts/generate.py

- static.ttf: a plain TrueType font with glyphs for " " and "a"; satori reads it.
- variable.ttf: the same font with an fvar table (a weight axis), i.e. a variable
  font; satori's parser fails on it in parseFvarAxis, like macOS's SFNS.ttf.
- collection.ttc: a TrueType collection header ("ttcf"), like macOS's Helvetica.ttc;
  satori's parser rejects it ("Unsupported OpenType signature ttcf").
"""

import os
import struct

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

HERE = os.path.dirname(os.path.abspath(__file__))


def box(width=500, height=700):
    pen = TTGlyphPen(None)
    pen.moveTo((50, 0))
    pen.lineTo((50, height))
    pen.lineTo((width - 50, height))
    pen.lineTo((width - 50, 0))
    pen.closePath()
    return pen.glyph()


def build(path, variable):
    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder([".notdef", "space", "a"])
    fb.setupCharacterMap({0x20: "space", 0x61: "a"})
    fb.setupGlyf({".notdef": box(), "space": TTGlyphPen(None).glyph(), "a": box()})
    fb.setupHorizontalMetrics({".notdef": (500, 50), "space": (250, 0), "a": (500, 50)})
    fb.setupHorizontalHeader(ascent=800, descent=-200)
    fb.setupNameTable({"familyName": "OgTest", "styleName": "Regular"})
    fb.setupOS2(sTypoAscender=800, usWinAscent=800, usWinDescent=200)
    fb.setupPost()
    if variable:
        fb.setupFvar([("wght", 100, 400, 900, "Weight")], [])
    fb.save(path)


build(os.path.join(HERE, "static.ttf"), variable=False)
build(os.path.join(HERE, "variable.ttf"), variable=True)
# TTC header v1.0 with one font at offset 16 (the font itself is left out)
with open(os.path.join(HERE, "collection.ttc"), "wb") as f:
    f.write(b"ttcf" + struct.pack(">HHII", 1, 0, 1, 16))
