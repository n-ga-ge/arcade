#!/usr/bin/env python3
"""Test the emulator's stand-ins against the guest routines they stand in for.

    python3 -I tools/standins/test.py [--cases 20000] [--seed 1] [--only TEXT] [--verbose]

Builds test.cpp with the interpreter's sources (natively, a few seconds) and
runs it: every routine goes through the interpreter twice from the same state
made up at random, once as the guest's own code and once with its stand-in,
and registers, flags, memory and the instruction count must come out the same.

The guest's code is read from where it is, never copied into the repository:

  the firmware                testdata/NGAGE.ROM of the main checkout
  the N-Gage 2.0 phone's      the ROM image in testdata/devices/rm-409.zip of
  firmware                    the main checkout, of which the first 2 MB are
                              unpacked into tools/standins/out (ignored)
  the N-Gage 2.0 runtime's    --backbuffer FILE: the code of ngibackbuffer.dll
  back buffer                 as a running game has it. The library is packed
                              inside the N-Gage application's installer, which
                              nothing here unpacks, so it is taken from a game
                              in play (tools/web/explore.mjs with any N-Gage
                              2.0 game): `dbg.py segs` names its address and
                              size, `dbg.py mem ADDRESS SIZE --out FILE` writes
                              it. Keep the file out of the repository.
  the emulator's screen       eka2l1/src/patch/scdv/group/scdv_v81a.dll, which
  driver for the N-Gage       this script relocates the way the loader does

A routine whose code is missing is skipped with a note; --need-all makes that
a failure. The interpreter is taken from eka2l1/ of this checkout, or with
--fork DIR from another one (in a worktree whose eka2l1/ is empty: the main
checkout's).
"""
import argparse
import os
import struct
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE.parent / 're'))
import e32  # noqa: E402

SCDV_BASE = 0x51900000
PHONE_ROM = 'data/roms/rm-409/SYM.ROM'
# All the test runs of the phone's firmware lies below this.
PHONE_HEAD = 0x200000


def relocated(path, base):
    """An E32 image's code as it is in memory when loaded at `base`."""
    image = e32.Image(path)
    code = bytearray(image.code)
    for offset in image.relocations():
        word = struct.unpack_from('<I', code, offset)[0]
        struct.pack_into('<I', code, offset, (word + base - image.base) & 0xFFFFFFFF)
    return bytes(code)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--cases', type=int, default=20000)
    parser.add_argument('--seed', type=int, default=1)
    parser.add_argument('--only', help='the stand-ins with this in their name')
    parser.add_argument('--fork', help='the emulator checkout to take the interpreter from')
    parser.add_argument('--backbuffer', help='the code of ngibackbuffer.dll from a running game\'s memory (see above)')
    parser.add_argument('--need-all', action='store_true', help='fail when the code of a routine is not at hand')
    parser.add_argument('--verbose', action='store_true')
    args = parser.parse_args()

    main_checkout = e32.main_checkout()
    if args.fork:
        fork = Path(args.fork).resolve()
    else:
        fork = ROOT / 'eka2l1'
        if not (fork / 'src' / 'emu' / 'cpu').is_dir():
            fork = main_checkout / 'eka2l1'  # a worktree, where eka2l1/ is empty
    emu = fork / 'src' / 'emu'
    if not (emu / 'cpu' / 'src' / 'dyncom' / 'standin.cpp').exists():
        raise SystemExit(f'{fork} has no stand-ins (src/emu/cpu/src/dyncom/standin.cpp)')

    out = HERE / 'out'
    out.mkdir(exist_ok=True)
    binary = out / 'standin_test'
    sources = [str(HERE / 'test.cpp'), str(emu / 'common' / 'src' / 'bytes.cpp')]
    sources += sorted(str(p) for p in (emu / 'cpu' / 'src' / 'dyncom').glob('*.cpp'))
    sources += sorted(str(p) for p in (emu / 'cpu' / 'src' / 'dyncom' / 'vfp').glob('*.cpp'))
    sources += [str(emu / 'cpu' / 'src' / '12l1r' / name) for name in ('exclusive_monitor.cpp', 'common.cpp')]
    # The shim of the interpreter benchmark: logging compiled out.
    build = ['g++', '-std=c++20', '-O2', '-DNDEBUG', '-w', f'-I{HERE.parent / "wasm-spike" / "shim"}',
             f'-I{emu / "cpu" / "include"}', f'-I{emu / "common" / "include"}', *sources, '-o', str(binary)]
    # Built again when a source or a header it is made of is newer, or when the
    # last build was of another checkout's interpreter.
    made_of = sources + [str(p) for folder in (emu / 'cpu' / 'include', emu / 'cpu' / 'src' / 'dyncom',
                                                emu / 'common' / 'include' / 'common', HERE.parent / 'wasm-spike' / 'shim')
                         for p in folder.rglob('*.h')]
    stamp = out / 'standin_test.from'
    newest = max(os.path.getmtime(s) for s in made_of)
    if (not binary.exists() or os.path.getmtime(binary) < newest
            or not stamp.exists() or stamp.read_text() != str(fork)):
        print('building the test...', flush=True)
        subprocess.run(build, check=True)
        stamp.write_text(str(fork))

    command = [str(binary), '--cases', str(args.cases), '--seed', str(args.seed)]
    missing = []
    rom = main_checkout / 'testdata' / 'NGAGE.ROM'
    if rom.exists():
        command += ['--rom', str(rom)]
    else:
        missing.append(str(rom))
    scdv = fork / 'src' / 'patch' / 'scdv' / 'group' / 'scdv_v81a.dll'
    if scdv.exists():
        flat = out / 'scdv_v81a.code'
        flat.write_bytes(relocated(scdv, SCDV_BASE))
        command += ['--scdv', str(flat)]
    else:
        missing.append(str(scdv))
    device = main_checkout / 'testdata' / 'devices' / 'rm-409.zip'
    if device.exists():
        import zipfile
        head = out / 'rm-409.rom.head'
        with zipfile.ZipFile(device) as archive, archive.open(PHONE_ROM) as image:
            head.write_bytes(image.read(PHONE_HEAD))
        command += ['--phone', str(head)]
    else:
        missing.append(str(device))
    if args.backbuffer:
        command += ['--backbuffer', args.backbuffer]
    else:
        missing.append('the code of ngibackbuffer.dll (--backbuffer FILE)')
    if args.only:
        command += ['--only', args.only]
    if args.verbose:
        command.append('--verbose')
    for path in missing:
        print(f'not at hand: {path}')
    status = subprocess.run(command).returncode
    if status == 0 and missing and args.need_all:
        raise SystemExit('some routines were not tested')
    sys.exit(status)


if __name__ == '__main__':
    main()
