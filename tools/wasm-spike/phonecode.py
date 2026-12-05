#!/usr/bin/env python3
"""Bytes of the N-Gage 2.0 phone's firmware as hex, for a test that runs them.

    python3 -I tools/wasm-spike/phonecode.py ADDRESS LENGTH

From the ROM image in the main checkout's testdata/devices/rm-409.zip, which is
mapped at 0x80000000. Prints nothing and fails when the archive is not there:
the firmware is not in the repository, and a test that wants it goes without.
"""
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 're'))
import e32  # noqa: E402

BASE = 0x80000000
ROM = 'data/roms/rm-409/SYM.ROM'


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    address, length = int(sys.argv[1], 0), int(sys.argv[2], 0)
    archive = e32.main_checkout() / 'testdata' / 'devices' / 'rm-409.zip'
    if not archive.exists():
        raise SystemExit(1)
    with zipfile.ZipFile(archive) as device, device.open(ROM) as image:
        data = image.read(address - BASE + length)[address - BASE:]
    if len(data) != length:
        raise SystemExit(1)
    print(data.hex())


if __name__ == '__main__':
    main()
