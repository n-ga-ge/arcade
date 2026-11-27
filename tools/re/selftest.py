#!/usr/bin/env python3
"""Checks of tools/re that need no game: python3 -I tools/re/selftest.py"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import dbg  # noqa: E402
import e32  # noqa: E402
import hostprof  # noqa: E402
import hot  # noqa: E402
import render  # noqa: E402
import sig  # noqa: E402


def check(name, condition):
    print(('ok   ' if condition else 'FAIL ') + name)
    return bool(condition)


def main():
    ok = True

    # Published XXH32 test values.
    ok &= check('xxh32 of nothing', e32.xxh32(b'', 0) == 0x02CC5D05)
    ok &= check('xxh32 of "abc"', e32.xxh32(b'abc', 0) == 0x32D153FF)
    ok &= check('xxh32 over 16 bytes', e32.xxh32(b'Nobody inspects the spammish repetition', 0) == 0xE2293B2F)

    import tempfile
    pixels = bytes((x * 7 + y * 13 + c * 31) & 255 for y in range(9) for x in range(11) for c in range(4))
    with tempfile.TemporaryDirectory() as scratch:
        path = Path(scratch) / 'p.png'
        dbg.write_png(path, 11, 9, pixels)
        width, height, back = dbg.read_png(path.read_bytes())
    ok &= check('a PNG comes back as written', (width, height, bytes(back)) == (11, 9, pixels))

    def vertex(x, y, colour=0xFFFF0000, u=0, v=0, w=1, z=0, row=0):
        return [x, y, z, w, u, v, colour, row]

    frame = {'width': 8, 'height': 8, 'textures': [],
             'vertices': vertex(0, 0) + vertex(8, 0) + vertex(0, 8),
             'draws': [{'first': 0, 'count': 3, 'texture': -1, 'blend': 'none', 'depth': 'none'}]}
    width, height, rgba, coverage = render.render(frame, {}, 4)
    ok &= check('a triangle over half the square covers half of it', abs(sum(coverage) / len(coverage) - 0.5) < 0.04)
    ok &= check('and is drawn in its colour', rgba[0:4] == bytes((255, 0, 0, 255)) and rgba[-4:] == bytes((0, 0, 0, 255)))

    # The nearer triangle wins whatever the order, when depth is compared.
    far = vertex(0, 0, 0xFF00FF00, z=5) + vertex(8, 0, 0xFF00FF00, z=5) + vertex(0, 8, 0xFF00FF00, z=5)
    near = vertex(0, 0, 0xFF0000FF, z=1) + vertex(8, 0, 0xFF0000FF, z=1) + vertex(0, 8, 0xFF0000FF, z=1)
    frame = {'width': 8, 'height': 8, 'textures': [], 'vertices': near + far,
             'draws': [{'first': 0, 'count': 6, 'texture': -1, 'blend': 'none', 'depth': 'less'}]}
    _, _, rgba, _ = render.render(frame, {}, 1)
    ok &= check('depth keeps the nearer triangle', rgba[0:3] == bytes((0, 0, 255)))

    # A 2x2 texture over a square: each quarter takes one texel.
    texture = (2, 2, bytes((255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 0)))
    square = (vertex(0, 0, 0xFFFFFFFF, 0, 0) + vertex(8, 0, 0xFFFFFFFF, 2, 0) + vertex(0, 8, 0xFFFFFFFF, 0, 2)
              + vertex(8, 0, 0xFFFFFFFF, 2, 0) + vertex(8, 8, 0xFFFFFFFF, 2, 2) + vertex(0, 8, 0xFFFFFFFF, 0, 2))
    frame = {'width': 8, 'height': 8, 'textures': [{}], 'vertices': square,
             'draws': [{'first': 0, 'count': 6, 'texture': 0, 'blend': 'key', 'depth': 'none'}]}
    _, _, rgba, coverage = render.render(frame, {0: texture}, 1)

    def at(x, y):
        return bytes(rgba[(y * 8 + x) * 4:(y * 8 + x) * 4 + 3])

    ok &= check('texels land in their quarters', at(1, 1) == b'\xff\0\0' and at(6, 1) == b'\0\xff\0' and at(1, 6) == b'\0\0\xff')
    ok &= check('a keyed texel is not drawn', at(6, 6) == b'\0\0\0' and coverage[6 * 8 + 6] == 0)

    # Textures repeat below zero too: u and v moved by a whole texture give the same picture.
    shifted = list(square)
    for corner in range(0, len(shifted), len(vertex(0, 0))):
        shifted[corner + 4] -= 2
        shifted[corner + 5] -= 2
    moved = dict(frame, vertices=shifted)
    _, _, rgba, _ = render.render(moved, {0: texture}, 1)
    ok &= check('negative texture coordinates wrap downwards', at(1, 1) == b'\xff\0\0' and at(6, 1) == b'\0\xff\0' and at(1, 6) == b'\0\0\xff')

    width, height, rgba, coverage = render.render(frame, {0: texture}, 4)
    sw, sh, small, covered = render.shrink(width, height, rgba, coverage, 4)
    _, _, once, _ = render.render(frame, {0: texture}, 1)
    cover, diff = render.compare(small, once, covered)
    ok &= check('four times the size, scaled back, is the same picture', (sw, sh) == (8, 8) and diff < 1 and cover > 0.7)

    # The layer test's reference: away from the key colour the picture stays
    # as the game drew it, and on it the triangles show.
    import layertest
    frame, textures = layertest.scene()
    screen = layertest.picture(frame)
    shown = layertest.composite(frame, textures, screen, 1)
    keyed = [layertest.is_key(*screen[at:at + 3]) for at in range(0, len(screen), 4)]
    plain = [at * 4 for at, k in enumerate(keyed) if not k and layertest.key_share(*screen[at * 4:at * 4 + 3]) < 0.2]
    ok &= check('the layer\'s reference keeps the picture away from the key colour',
                all(shown[at:at + 3] == screen[at:at + 3] for at in plain))
    ok &= check('and shows no key colour', not any(layertest.is_key(*shown[at:at + 3]) for at in range(0, len(shown), 4)))

    # Palette rows: a texture of two indices through a table of four palettes,
    # the row running from 0 at the left to 3.99 at the right, so each pixel
    # takes the palette floor(row) names; rows outside the table are clamped.
    rows = 4
    stacked = bytearray()
    for r in range(rows):
        for index in (0, 1, 0, 1):
            stacked += bytes((r * 60, 0, 0, 255)) if index == 0 else bytes((0, r * 60, 0, 255))
    texture = (2, 2 * rows, bytes(stacked))

    def lit(left, right):
        return (vertex(0, 0, 0xFFFFFFFF, 0, 0, row=left) + vertex(8, 0, 0xFFFFFFFF, 2, 0, row=right)
                + vertex(0, 8, 0xFFFFFFFF, 0, 2, row=left) + vertex(8, 0, 0xFFFFFFFF, 2, 0, row=right)
                + vertex(8, 8, 0xFFFFFFFF, 2, 2, row=right) + vertex(0, 8, 0xFFFFFFFF, 0, 2, row=left))

    def lit_frame(corners):
        return {'width': 8, 'height': 8, 'textures': [{'paletteRows': rows}], 'vertices': corners,
                'draws': [{'first': 0, 'count': 6, 'texture': 0, 'blend': 'none', 'depth': 'none'}]}

    _, _, rgba, _ = render.render(lit_frame(lit(0, 3.99)), {0: texture}, 1)
    # Pixel centres at x + 0.5 have row (x + 0.5) / 8 * 3.99: 0, 0, 1, 1, 2, 2, 3, 3;
    # the left half shows index 0 (red), the right half index 1 (green).
    ok &= check('each pixel takes the palette its interpolated row names',
                [at(x, 1)[0] for x in range(4)] == [0, 0, 60, 60] and [at(x, 1)[1] for x in range(4, 8)] == [120, 120, 180, 180])
    _, _, rgba, _ = render.render(lit_frame(lit(-5, -5)), {0: texture}, 1)
    low = at(1, 1)
    _, _, rgba, _ = render.render(lit_frame(lit(40, 40)), {0: texture}, 1)
    ok &= check('a row outside the table is clamped to it', low == b'\0\0\0' and at(6, 1) == bytes((0, 180, 0)))

    # A frame saved with seven numbers a vertex still renders.
    old = {'width': 8, 'height': 8, 'textures': [], 'vertexLayout': ['x', 'y', 'z', 'w', 'u', 'v', 'color'],
           'vertices': [0, 0, 0, 1, 0, 0, 0xFF00FF00, 8, 0, 0, 1, 0, 0, 0xFF00FF00, 0, 8, 0, 1, 0, 0, 0xFF00FF00],
           'draws': [{'first': 0, 'count': 3, 'texture': -1, 'blend': 'none', 'depth': 'none'}]}
    _, _, rgba, _ = render.render(old, {}, 1)
    ok &= check('a frame of seven numbers a vertex is read as one', at(0, 0) == b'\0\xff\0')

    # Subtracting takes the colour from what is there and stops at black.
    grey = vertex(0, 0, 0xFF808080) + vertex(8, 0, 0xFF808080) + vertex(0, 8, 0xFF808080)
    shade = vertex(0, 0, 0xFF40C000) + vertex(8, 0, 0xFF40C000) + vertex(0, 8, 0xFF40C000)
    frame = {'width': 8, 'height': 8, 'textures': [], 'vertices': grey + shade,
             'draws': [{'first': 0, 'count': 3, 'texture': -1, 'blend': 'none', 'depth': 'none'},
                       {'first': 3, 'count': 3, 'texture': -1, 'blend': 'subtract', 'depth': 'none'}]}
    _, _, rgba, _ = render.render(frame, {}, 1)
    ok &= check('subtract darkens and does not go below black', rgba[0:3] == bytes((0x40, 0, 0x80)))
    ok &= check_sig()

    # hot.py: routines found in ARM and Thumb code, shares, the table (it stops at the first that fails).
    try:
        hot.self_test(quiet=True)
        ok &= check('hot: routines, shares and the table of a made-up profile', True)
    except AssertionError as error:
        ok &= check(f'hot: routines, shares and the table of a made-up profile ({error})', False)

    # hostprof.py: the threads of a made-up browser profile, their roles, own and inclusive time.
    try:
        hostprof.self_test(quiet=True)
        ok &= check('hostprof: threads, shares and trees of a made-up browser profile', True)
    except AssertionError as error:
        ok &= check(f'hostprof: threads, shares and trees of a made-up browser profile ({error})', False)

    # A profile written by a script is what the script writes now (edit the script, not the JSON).
    import exient_profile
    ok &= check('catalog/enhance/exient.json is what tools/re/exient_profile.py writes',
                (exient_profile.ROOT / 'catalog' / 'enhance' / 'exient.json').read_text() == exient_profile.text())
    import subprocess
    import tempfile
    for engine in ('airplay', 'stormvm'):
        with tempfile.TemporaryDirectory() as scratch:
            written = Path(scratch) / f'{engine}.json'
            subprocess.run([sys.executable, '-I', str(HERE / f'{engine}_profile.py'), str(written)],
                           check=True, stdout=subprocess.DEVNULL)
            ok &= check(f'catalog/enhance/{engine}.json is what tools/re/{engine}_profile.py writes',
                        (HERE.parent.parent / 'catalog' / 'enhance' / f'{engine}.json').read_text() == written.read_text())

    ok &= check_expressions()

    sys.exit(0 if ok else 1)


def profile_expressions(root):
    """Every expression of every profile in catalog/enhance/, as text."""
    import json
    plain = {'note', 'about', 'name', 'hash', 'game', 'engine', 'do', 'mode', 'blend', 'depth', 'format', 'paletteFormat', 'at'}
    found = set()

    def walk(value):
        if isinstance(value, dict):
            for key, inner in value.items():
                if key not in plain:
                    walk(inner)
        elif isinstance(value, list):
            for inner in value:
                walk(inner)
        elif isinstance(value, (str, int, float)) and not isinstance(value, bool):
            found.add(str(value))

    for path in sorted((root / 'catalog' / 'enhance').glob('*.json')):
        walk(json.loads(path.read_text()))
    return sorted(found)


def check_expressions():
    """The emulator's program for an expression against its walk (exprcheck.cpp), where that can be built."""
    import shutil
    import subprocess
    import tempfile
    root = HERE.parent.parent
    source = root / 'eka2l1' / 'src' / 'emu' / 'enhance'
    compiler = shutil.which('g++') or shutil.which('clang++')
    header = source / 'include' / 'enhance' / 'expr.h'
    if not (source / 'src' / 'expr.cpp').exists() or not compiler:
        print('skip the expressions as a program against their walk: needs the fork checked out (eka2l1/) and g++ or clang++')
        return True
    if 'eval_tree' not in header.read_text():
        print('skip the expressions as a program against their walk: this checkout of the fork walks every expression (no program yet)')
        return True
    with tempfile.TemporaryDirectory() as scratch:
        binary = Path(scratch) / 'exprcheck'
        built = subprocess.run([compiler, '-O1', '-std=c++20', '-I', str(source / 'include'), str(HERE / 'exprcheck.cpp'),
                                str(source / 'src' / 'expr.cpp'), '-o', str(binary)], capture_output=True, text=True)
        if built.returncode:
            print(built.stderr[-2000:])
            return check('exprcheck.cpp builds', False)
        listed = Path(scratch) / 'expressions.txt'
        listed.write_text('\n'.join(profile_expressions(root)) + '\n')
        ran = subprocess.run([str(binary), str(listed)], capture_output=True, text=True)
        said = ran.stdout.strip().splitlines()
        if ran.returncode:
            print('\n'.join(said[-12:]))
        return check(f'every expression of the profiles gives the same as a program as when walked ({said[-1] if said else "no answer"})',
                     ran.returncode == 0)


class FakeImage:
    """Just enough of an e32.Image for sig.Code: words, and which of them the loader relocates."""

    def __init__(self, words, relocated=()):
        import struct
        self.code = struct.pack('<%dI' % len(words), *words)
        self.text_size = len(self.code)
        self.base = 0x10000000
        self._relocated = list(relocated)

    def word(self, offset):
        import struct
        return struct.unpack_from('<I', self.code, offset)[0]

    def relocations(self):
        return self._relocated


def check_sig():
    ok = True
    push, pop, mov, add, sub, cmp = 0xE92D4010, 0xE8BD4010, 0xE1A04000, 0xE2800001, 0xE2411001, 0xE3500000
    other = [push, add, add, sub, pop]
    # The function to find: a call, a literal loaded from the pool, and the pool word.
    def function(call, literal, extra=()):
        return [push, mov, call, 0xE59F0004, *extra, cmp, add, sub, pop, literal]

    first = sig.Code(FakeImage(other + function(0xEB000010, 0x10001234), relocated=[4 * (len(other) + 8)]))
    second = sig.Code(FakeImage(other + other + function(0xEBFFFF80, 0x10004444), relocated=[4 * (2 * len(other) + 8)]))
    at = 4 * len(other) + 8                     # the call, inside the function
    found, likeness, note = sig.find(first, at, second)
    ok &= check('sig: a function is found whatever its branch distances and relocated words',
                found == 4 * 2 * len(other) + 8 and note == 'exact')

    longer = sig.Code(FakeImage(other + function(0xEB000001, 0x10000000, extra=[0xE3A00000] * 2) + other,
                                relocated=[4 * (len(other) + 10)]))
    later = 4 * len(other) + 4 * 6              # add, after the inserted instructions in the other copy
    found, likeness, note = sig.find(first, later, longer, least=0.7)
    ok &= check('sig: an offset is carried over through an inserted instruction',
                note == 'alike' and found == 4 * len(other) + 4 * 8)
    return ok


if __name__ == '__main__':
    main()
