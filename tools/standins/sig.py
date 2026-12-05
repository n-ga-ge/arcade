#!/usr/bin/env python3
"""The signature of a stretch of guest code, as the emulator's stand-in table wants it
(eka2l1/src/emu/cpu/src/dyncom/standin_routines.cpp): the first word and the FNV-1a hash.

    python3 -I tools/standins/sig.py rom ADDRESS LENGTH [...]        from the firmware (testdata/NGAGE.ROM)
    python3 -I tools/standins/sig.py image FILE OFFSET LENGTH [...]  from an E32 image, offsets from its code
    python3 -I tools/standins/sig.py phone ADDRESS LENGTH [...]      from the N-Gage 2.0 phone's firmware (the ROM
                                                                     image in testdata/devices/rm-409.zip, at 0x80000000)
    python3 -I tools/standins/sig.py raw FILE BASE ADDRESS LENGTH [...]
                                                                     from bytes that are at BASE in memory: code a
                                                                     running game was asked for (dbg.py mem --out)
    python3 -I tools/standins/sig.py --self-test

ADDRESS LENGTH pairs may repeat. A stretch must hold no word the loader relocates
when the image is not in the firmware; the tool refuses one that does.
"""
import struct
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 're'))
import e32  # noqa: E402

ROM_BASE = 0x50000000
PHONE_BASE = 0x80000000
PHONE_ROM = 'data/roms/rm-409/SYM.ROM'
# The longest stretch the emulator hashes (the buffer in standin.cpp's matches()).
LONGEST = 1024


def fnv1a(data):
    value = 0xCBF29CE484222325
    for byte in data:
        value = ((value ^ byte) * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    return value


def stretch(code, offset, length, where):
    """The bytes of a stretch, which must be inside the code and no longer than the emulator hashes."""
    if not 0 < length <= LONGEST:
        raise SystemExit(f'{where}: a stretch is 1 to {LONGEST:#x} bytes; split a longer one')
    if offset < 0 or offset + length > len(code):
        raise SystemExit(f'{where}: not inside the code ({len(code):#x} bytes)')
    return code[offset:offset + length]


def line(where, data):
    first = struct.unpack_from('<I', data + b'\0\0\0\0', 0)[0]
    return f'{where}  length {len(data):#x}  first word {first:#010x}  hash {fnv1a(data):#018x}'


def pairs(values):
    if not values or len(values) % 2:
        raise SystemExit('give ADDRESS LENGTH pairs')
    return [(int(values[n], 0), int(values[n + 1], 0)) for n in range(0, len(values), 2)]


def main():
    args = sys.argv[1:]
    if args == ['--self-test']:
        assert fnv1a(b'') == 0xCBF29CE484222325 and fnv1a(b'a') == 0xAF63DC4C8601EC8C
        assert fnv1a(b'foobar') == 0x85944171F73967E8
        assert stretch(bytes(16), 4, 8, 'x') == bytes(8)
        for offset, length in ((-4, 8), (12, 8), (0, 0), (0, LONGEST + 1)):
            try:
                stretch(bytes(LONGEST + 8) if length > 16 else bytes(16), offset, length, 'x')
            except SystemExit:
                continue
            raise AssertionError(f'a stretch at {offset} of {length} bytes was taken')
        print('sig.py: self-test passed')
        return
    if len(args) >= 3 and args[0] == 'rom':
        rom = (e32.main_checkout() / 'testdata' / 'NGAGE.ROM').read_bytes()
        for address, length in pairs(args[1:]):
            print(line(f'{address:#010x}', stretch(rom, address - ROM_BASE, length, f'{address:#010x}')))
    elif len(args) >= 3 and args[0] == 'phone':
        import zipfile
        wanted = pairs(args[1:])
        with zipfile.ZipFile(e32.main_checkout() / 'testdata' / 'devices' / 'rm-409.zip') as archive, archive.open(PHONE_ROM) as image:
            rom = image.read(max(address + length for address, length in wanted) - PHONE_BASE)
        for address, length in wanted:
            print(line(f'{address:#010x}', stretch(rom, address - PHONE_BASE, length, f'{address:#010x}')))
    elif len(args) >= 5 and args[0] == 'raw':
        with open(args[1], 'rb') as file:
            data = file.read()
        base = int(args[2], 0)
        for address, length in pairs(args[3:]):
            print(line(f'{address:#010x}', stretch(data, address - base, length, f'{address:#010x}')))
    elif len(args) >= 4 and args[0] == 'image':
        image = e32.Image(args[1])
        relocated = set(image.relocations())
        for offset, length in pairs(args[2:]):
            inside = sorted(r for r in relocated if offset - 3 <= r < offset + length)
            if inside:
                raise SystemExit(f'{offset:#x}+{length:#x} holds relocated words at ' + ', '.join(f'{r:#x}' for r in inside))
            print(line(f'code+{offset:#x}', stretch(image.code, offset, length, f'code+{offset:#x}')))
    else:
        raise SystemExit(__doc__)


if __name__ == '__main__':
    main()
