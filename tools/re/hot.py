#!/usr/bin/env python3
"""Which guest routines cost the most: a processor profile by routine, over the
game's own code and the firmware's libraries alike.

It talks to a session of tools/web/explore.mjs (start one first, get the game
into play), on --control-port (default 8091, or $RE_CONTROL_PORT):

    python3 -I tools/re/hot.py take --out FILE [--ms 5000]   sample, and keep the code the samples fell in
    python3 -I tools/re/hot.py show FILE [--top 30]          the routines of one profile, by share
    python3 -I tools/re/hot.py dis FILE ADDRESS [--length N] disassemble a routine of a profile
    python3 -I tools/re/hot.py table FILE... [--min 1.0]     the routines over a share, across profiles
    python3 -I tools/re/hot.py --self-test

A share is of the time the interpreter spent in guest code: samples taken
while the emulator worked for the guest (a system call) or while no thread ran
are left out (`POST /v1/debug/profile` with `guest`), and the head of `show`
says how large those parts were.

A routine is the stretch of code from one start to the next, where a start is
the target of a call or an instruction that pushes the link register; whether
a stretch is ARM or Thumb is told from its words. That is a guess good enough
to rank, so look at a routine (`dis`) before deciding what it is. A routine in
the firmware is named by its library and address, which are the same for every
game. One in a game's own code is also given a signature, a hash of its first
bytes, so that a helper each game links in its own copy of (the compiler's
division, a memory copy) shows as one line in `table`.

A file written by `take` holds guest code: it belongs in a scratch folder and
is never committed. Addresses, shares and signatures are fine to write down.
"""
import argparse
import base64
import hashlib
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
from bisect import bisect_right
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import dbg  # noqa: E402
import e32  # noqa: E402

PAGE = 0x1000
SIGNATURE_BYTES = 48
# Pairs of program counter and link register asked for. What does not fit is
# counted by the emulator all the same and shown as its own part.
ROWS = 200000


# --- taking a profile -----------------------------------------------------------------------------------------------

def take(session, ms):
    """A profile with the code its samples fell in: {segments, samples, blobs}."""
    result = session.call('POST', '/v1/debug/profile', {'ms': ms, 'limit': ROWS, 'guest': True}, timeout=ms / 1000 + 120)
    app = session.call('GET', '/v1/session')
    segments = []
    for seg in session.call('GET', '/v1/debug/codesegs')['codesegs']:
        bases = [int(a['code'], 16) for a in seg['attaches']]
        if seg.get('romCode'):
            bases.append(int(seg['romCode'], 16))
        for base in sorted(set(bases)):
            if base:
                segments.append({'name': seg['name'], 'rom': bool(seg['rom']), 'base': base, 'size': seg['codeSize'],
                                 'hash': seg['hash']})
    segments.sort(key=lambda s: s['base'])

    samples = [(int(pc, 16), int(lr, 16), count) for pc, lr, count in result['top']]
    wanted = {}  # base -> size of each stretch to read
    for pc, _lr, _count in samples:
        seg = segment_of(segments, pc)
        if seg:
            wanted[seg['base']] = seg['size']
        else:
            # Code no segment describes (a game that unpacks itself): the page and its neighbours.
            for page in range((pc & ~(PAGE - 1)) - 2 * PAGE, (pc & ~(PAGE - 1)) + 3 * PAGE, PAGE):
                # Not a page of a segment: that one is read whole when a sample fell in it.
                if page >= 0 and not segment_of(segments, page) and not segment_of(segments, page + PAGE - 1):
                    wanted.setdefault(page, PAGE)
    blobs = []
    for base, size in sorted(wanted.items()):
        status, data = session.raw('GET', f'/v1/debug/mem?addr={base:#x}&len={size}' + (f'&process={app["uid"]}' if app.get('uid') else ''))
        if status == 200 and any(data):
            blobs.append({'base': base, 'data': base64.b64encode(data).decode()})
    return {'app': app.get('name'), 'uid': app.get('uid'), 'ms': ms, 'samples': result['samples'],
            'guest': result.get('guest'), 'inCall': result.get('inCall'), 'guestOnly': result.get('guestOnly', False),
            'distinct': result.get('distinct'),
            'counted': sum(count for _pc, _lr, count in samples), 'segments': segments,
            'top': [[pc, lr, count] for pc, lr, count in samples], 'calls': result.get('calls', []), 'blobs': blobs}


def segment_of(segments, addr):
    for seg in segments:
        if seg['base'] <= addr < seg['base'] + seg['size']:
            return seg
    return None


# --- finding routines in a stretch of code --------------------------------------------------------------------------

def arm_like(words):
    """Whether a stretch of words reads as ARM code. Most ARM instructions are
    unconditional, with 1110 in the top four bits of the word; hand-written code
    full of conditional ones still has that in half its words. In Thumb code a
    word's top four bits are those of every second instruction, and 1110 there
    is an unconditional branch: a few in a hundred. Three words in eight
    divides the two."""
    return 8 * sum(1 for w in words if w >> 28 == 0xE) >= 3 * len(words) > 0


class Code:
    """Bytes at a guest address, with the starts of the routines in them."""

    def __init__(self, base, data, name=None, rom=False):
        self.base, self.data, self.name, self.rom = base, data, name, rom
        self._starts = None

    def __contains__(self, addr):
        return self.base <= addr < self.base + len(self.data)

    def is_arm(self, addr, end=None):
        """Whether the code from an address on (to `end`, at most 64 bytes) is ARM."""
        if addr & 2:
            return False
        offset = addr - self.base
        length = min(64, (end - addr) if end else 64, len(self.data) - offset) & ~3
        if length <= 0:
            return False
        return arm_like(struct.unpack_from('<%dI' % (length // 4), self.data, offset))

    def starts(self):
        if self._starts is not None:
            return self._starts
        data, size = self.data, len(self.data)
        found = set()
        after_return = set()  # the instruction after one that returns: a start unless it is a literal or padding
        literals = set()      # words an instruction loads relative to the program counter
        # Decide ARM or Thumb per 64-byte window, then read calls, pushes and returns as that.
        halves = struct.unpack_from('<%dH' % (size // 2), data, 0)
        for window in range(0, size - 63, 64):
            words = struct.unpack_from('<16I', data, window)
            if arm_like(words):
                for n, w in enumerate(words):
                    at = window + 4 * n
                    if w & 0xFFFF4000 == 0xE92D4000:  # stmdb sp!, {..., lr}
                        found.add(at)
                    elif w & 0x0F000000 == 0x0B000000 and w >> 28 != 0xF:  # bl
                        displacement = w & 0x00FFFFFF
                        if displacement & 0x00800000:
                            displacement -= 0x01000000
                        target = at + 8 + displacement * 4
                        if 0 <= target < size:
                            found.add(target)
                    elif w & 0x0F7F0000 == 0x051F0000:  # ldr rX, [pc, #+-n]
                        offset = w & 0xFFF
                        literals.add(at + 8 + (offset if w & 0x00800000 else -offset))
                    if w & 0xFFFFFFF0 == 0xE12FFF10 or w == 0xE1A0F00E or w & 0xFFFF8000 == 0xE8BD8000:
                        after_return.add((at + 4, 4))  # bx rN, mov pc, lr, ldm sp!, {..., pc}
            else:
                for n in range(window // 2, window // 2 + 32):
                    h = halves[n]
                    if h & 0xFF00 == 0xB500:  # push {..., lr}
                        found.add(2 * n)
                    elif h & 0xF800 == 0xF000 and n + 1 < len(halves) and halves[n + 1] & 0xF800 == 0xF800:  # bl
                        high = h & 0x7FF
                        if high & 0x400:
                            high -= 0x800
                        target = 2 * n + 4 + (high << 12) + ((halves[n + 1] & 0x7FF) << 1)
                        if 0 <= target < size:
                            found.add(target)
                    elif h & 0xF800 == 0x4800:  # ldr rX, [pc, #n]
                        literals.add(((2 * n + 4) & ~3) + 4 * (h & 0xFF))
                    if h & 0xFF87 == 0x4700 or h & 0xFF00 == 0xBD00:  # bx rN, pop {..., pc}
                        after_return.add((2 * n + 2, 2))
        for at, step in after_return:
            # Skip what is loaded as data and what pads: a zero or a `mov r8, r8` half, a zero or `mov r0, r0` word.
            while at + 4 <= size:
                if (at & ~3) in literals:
                    at = (at & ~3) + 4
                elif step == 2 and data[at:at + 2] in (b'\0\0', b'\xc0\x46'):
                    at += 2
                elif step == 4 and data[at:at + 4] in (b'\0\0\0\0', b'\0\0\xa0\xe1'):
                    at += 4
                else:
                    found.add(at)
                    break
        self._starts = sorted(found)
        return self._starts

    def routine(self, addr):
        """(start address, end address) of the routine around an address."""
        starts = self.starts()
        offset = addr - self.base
        n = bisect_right(starts, offset)
        start = starts[n - 1] if n else 0
        end = starts[n] if n < len(starts) else len(self.data)
        return self.base + start, self.base + end

    def signature(self, start, end):
        """A hash of a routine's first bytes: the same in every game that links the same routine."""
        chunk = self.data[start - self.base:min(end, start + SIGNATURE_BYTES) - self.base]
        return hashlib.sha256(chunk).hexdigest()[:12]

    def bytes_at(self, start, length):
        return self.data[start - self.base:start - self.base + length]


def codes_of(profile):
    """The stretches of code a profile kept, each as a Code."""
    codes = []
    for blob in profile['blobs']:
        seg = segment_of(profile['segments'], blob['base'])
        codes.append(Code(blob['base'], base64.b64decode(blob['data']), seg['name'] if seg else None, bool(seg and seg['rom'])))
    # Neighbouring pages outside any segment belong together.
    merged = []
    for code in sorted(codes, key=lambda c: c.base):
        last = merged[-1] if merged else None
        if last and last.name is None and code.name is None and last.base + len(last.data) == code.base:
            last.data += code.data
        else:
            merged.append(code)
    return merged


def routines(profile):
    """[{name, start, end, arm, rom, signature, count, callers}] by count, and the samples in no code that was kept."""
    codes = codes_of(profile)
    bases = [code.base for code in codes]

    def find(addr):
        n = bisect_right(bases, addr)
        return codes[n - 1] if n and addr in codes[n - 1] else None

    out, unplaced = {}, 0
    for pc, lr, count in profile['top']:
        code = find(pc)
        if not code:
            unplaced += count
            continue
        start, end = code.routine(pc)
        entry = out.get(start)
        if not entry:
            entry = out[start] = {'code': code, 'start': start, 'end': end, 'count': 0, 'callers': {}, 'pcs': {}}
        entry['count'] += count
        entry['pcs'][pc] = entry['pcs'].get(pc, 0) + count
        caller = find(lr & ~1)
        if caller:
            caller_start = caller.routine(lr & ~1)[0]
            if caller_start != start:
                entry['callers'][caller_start] = entry['callers'].get(caller_start, 0) + count
    result = []
    for entry in out.values():
        code = entry['code']
        result.append({'name': label(code, entry['start']), 'start': entry['start'], 'end': entry['end'],
                       'arm': code.is_arm(entry['start'], entry['end']), 'rom': code.rom, 'code': code,
                       'signature': code.signature(entry['start'], entry['end']), 'count': entry['count'],
                       'callers': sorted(((label(find(c), c), n) for c, n in entry['callers'].items()), key=lambda item: -item[1]),
                       'pcs': entry['pcs']})
    result.sort(key=lambda r: -r['count'])
    return result, unplaced


def label(code, addr):
    if code is None or code.name is None:
        return f'{addr:#010x}'
    return f'{code.name}+{addr - code.base:#x}' if not code.rom else f'{code.name}@{addr:#010x}'


# --- printing -------------------------------------------------------------------------------------------------------

def whole(profile):
    """What a share is of: every sample of guest code, or on a build that
    cannot tell, every sample. Rows the emulator did not return for want of
    room are part of it, and belong to no routine."""
    if profile.get('guestOnly') and profile.get('guest'):
        return max(profile['guest'], profile['counted'], 1)
    return max(profile['counted'], 1)


def head(profile):
    samples = max(profile['samples'], 1)
    lines = [f'{profile.get("app")}: {profile["samples"]} samples in {profile["ms"]} ms']
    if profile.get('guestOnly'):
        guest, calls = profile['guest'] or 0, profile['inCall'] or 0
        lines.append(f'  guest code {100 * guest / samples:.1f}%, the emulator working for the guest (system calls) '
                     f'{100 * calls / samples:.1f}%, no thread running {100 * (samples - guest - calls) / samples:.1f}%')
    else:
        lines.append('  this build cannot tell guest code from waiting: the shares are of all time')
    return lines


def cmd_show(args):
    profile = json.loads(Path(args.file).read_text())
    found, unplaced = routines(profile)
    total = whole(profile)
    print('\n'.join(head(profile)))
    rom = sum(r['count'] for r in found if r['rom'])
    own = sum(r['count'] for r in found if not r['rom'])
    print(f'  of the guest code: firmware {100 * rom / total:.1f}%, the game\'s own {100 * own / total:.1f}%, '
          f'in no code that was read {100 * unplaced / total:.1f}%, '
          f'in rows the profile had no room for {100 * (total - profile["counted"]) / total:.1f}%')
    print('  share   sum  mode  bytes  signature     routine')
    running = 0
    for r in found[:args.top]:
        running += r['count']
        print(f'{100 * r["count"] / total:6.2f}% {100 * running / total:5.1f}  {"arm  " if r["arm"] else "thumb"} '
              f'{r["end"] - r["start"]:5d}  {r["signature"]}  {r["name"]}')
        for name, count in r['callers'][:args.callers]:
            print(f'{"":46}link register in {name} ({100 * count / r["count"]:.0f}%)')


def cmd_dis(args):
    profile = json.loads(Path(args.file).read_text())
    addr = int(args.address, 0)
    for code in codes_of(profile):
        if addr in code:
            start, end = code.routine(addr)
            thumb = not code.is_arm(start, end) if args.mode is None else args.mode == 'thumb'
            length = args.length or min(end - start, 0x400)
            print(f'{label(code, start)}: {end - start} bytes, {"thumb" if thumb else "arm"}, signature {code.signature(start, end)}')
            for at, raw, body in disassemble(code.bytes_at(start, length), start, thumb):
                print(f'{at:08x}:  {raw:>8}  {body}')
            return
    raise SystemExit(f'{addr:#x} is in no code this profile kept')


def disassemble(data, base, thumb):
    """[(address, raw word, text)] of code at a guest address: branch targets and
    the literals an instruction names become addresses."""
    out = []
    for at, raw, body in e32.objdump(data, thumb):
        body = e32.TARGET.sub(lambda m: f'{m.group(1)} {base + int(m.group(2), 16):#x}', body)
        body = re.sub(r'@ (0x[0-9a-f]+)', lambda m: f'@ {base + int(m.group(1), 16):#x}', body)
        out.append((base + at, raw, body))
    return out


def table_rows(profiles, minimum):
    """(rows, firmware shares): the routines with at least `minimum` percent in
    some profile, one row per firmware address or per signature, with the share
    in each profile; and the firmware's share of each profile."""
    rows = {}
    firmware = []
    for n, profile in enumerate(profiles):
        found, _unplaced = routines(profile)
        total = whole(profile)
        firmware.append(100 * sum(r['count'] for r in found if r['rom']) / total)
        for r in found:
            key = ('rom', r['start']) if r['rom'] else ('sig', r['signature'])
            row = rows.setdefault(key, {'name': r['name'] if r['rom'] else None, 'names': {}, 'arm': r['arm'],
                                        'bytes': r['end'] - r['start'], 'shares': [0.0] * len(profiles), 'rom': r['rom'],
                                        'signature': r['signature']})
            row['shares'][n] += 100 * r['count'] / total
            row['names'][n] = r['name']
    kept = [row for row in rows.values() if max(row['shares']) >= minimum]
    kept.sort(key=lambda row: (-sum(1 for s in row['shares'] if s >= minimum / 4), -sum(row['shares'])))
    return kept, firmware


def cmd_table(args):
    profiles = [json.loads(Path(name).read_text()) for name in args.files]
    titles = [Path(name).stem for name in args.files]
    rows, firmware = table_rows(profiles, args.min)
    print('| Routine | ' + ' | '.join(titles) + ' |')
    print('|---|' + '---:|' * len(titles))
    for row in rows:
        if row['rom']:
            name = row['name']
        else:
            first = min(row['names'])
            name = f'`{row["signature"]}` ({row["names"][first]}' + (f', {len(row["names"])} games)' if len(row['names']) > 1 else ')')
        cells = [f'{share:.1f}' if share >= 0.05 else '' for share in row['shares']]
        print(f'| {name}, {"ARM" if row["arm"] else "Thumb"}, {row["bytes"]} bytes | ' + ' | '.join(cells) + ' |')
    print('| **all of the firmware** | ' + ' | '.join(f'{share:.1f}' for share in firmware) + ' |')
    print('| rows the profile had no room for | '
          + ' | '.join(f'{100 * (whole(p) - p["counted"]) / whole(p):.1f}' for p in profiles) + ' |')


# --- self test ------------------------------------------------------------------------------------------------------

def self_test(quiet=False):
    # An ARM stretch: a function that pushes lr and calls a leaf 0x40 further on.
    arm = bytearray()
    arm += struct.pack('<I', 0xE92D4010)           # 0x00 stmdb sp!, {r4, lr}
    arm += struct.pack('<I', 0xEB00000E)           # 0x04 bl 0x44
    arm += struct.pack('<I', 0xE8BD8010)           # 0x08 ldmia sp!, {r4, pc}
    arm += struct.pack('<I', 0xE1A00000) * 14      # padding (nop)
    arm += struct.pack('<I', 0xE0800001)           # 0x44 add r0, r0, r1   (the leaf)
    arm += struct.pack('<I', 0xE12FFF1E)           # 0x48 bx lr
    arm += struct.pack('<I', 0xE1A00000) * 13
    # A Thumb stretch after it: push {lr}; bl +0x20; pop {pc}; ...; leaf.
    thumb = bytearray()
    thumb += struct.pack('<H', 0xB500)             # 0x80 push {lr}
    thumb += struct.pack('<HH', 0xF000, 0xF80E)    # 0x82 bl 0xa2
    thumb += struct.pack('<H', 0xBD00)             # 0x86 pop {pc}
    thumb += struct.pack('<H', 0x46C0) * 13        # nop
    thumb += struct.pack('<H', 0x1840)             # 0xa2 adds r0, r0, r1  (the leaf)
    thumb += struct.pack('<H', 0x4770)             # 0xa4 bx lr
    thumb += struct.pack('<H', 0x46C0) * 45
    code = Code(0x50001000, bytes(arm + thumb), 'TEST', True)
    assert code.starts() == [0x00, 0x44, 0x80, 0xA2], [hex(s) for s in code.starts()]
    assert code.is_arm(0x50001044) and not code.is_arm(0x500010A2)
    # The first ARM routine after Thumb code and the first Thumb one after ARM code are told by their own words.
    mixed = Code(0x1000, bytes(thumb) + bytes(arm), 'm', False)
    assert not mixed.is_arm(0x1000) and mixed.is_arm(0x1000 + len(thumb)) and not code.is_arm(0x50001080)
    assert code.routine(0x50001048) == (0x50001044, 0x50001080)
    assert code.routine(0x500010A4) == (0x500010A2, 0x50001000 + len(code.data))
    profile = {'app': 'test', 'ms': 1000, 'samples': 100, 'guest': 80, 'inCall': 10, 'guestOnly': True, 'counted': 80,
               'segments': [{'name': 'TEST', 'rom': True, 'base': 0x50001000, 'size': len(code.data), 'hash': '0x0'}],
               'top': [[0x50001048, 0x50001008, 50], [0x500010A4, 0x50001086, 20], [0x50001004, 0, 6], [0x60000000, 0, 4]],
               'blobs': [{'base': 0x50001000, 'data': base64.b64encode(code.data).decode()}]}
    found, unplaced = routines(profile)
    assert unplaced == 4 and [r['count'] for r in found] == [50, 20, 6]
    assert found[0]['name'] == 'TEST@0x50001044' and found[0]['arm'] and not found[1]['arm']
    assert found[0]['callers'] == [('TEST@0x50001000', 50)]
    assert found[1]['callers'] == [('TEST@0x50001080', 20)]
    rows, firmware = table_rows([profile, profile], 10)
    assert len(rows) == 2 and rows[0]['shares'] == [62.5, 62.5] and firmware == [95.0, 95.0]
    # Samples in rows the emulator had no room for are part of the whole.
    cut = dict(profile, top=profile['top'][:2], counted=70)
    assert whole(cut) == 80 and [round(row['shares'][0], 1) for row in table_rows([cut], 10)[0]] == [62.5, 25.0]
    # A page next to a segment is not kept twice.
    assert segment_of(profile['segments'], 0x50001010) and not segment_of(profile['segments'], 0x50002000)
    # The same routine at another address in another game is one row.
    a = Code(0x10000000, bytes(thumb), 'a.app', False)
    b = Code(0x20000000, bytes(8) + bytes(thumb), 'b.app', False)
    assert a.signature(*a.routine(0x10000024)) == b.signature(*b.routine(0x2000002C))
    if not quiet:
        print('hot.py: self-test passed')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--control-port', type=int, default=int(os.environ.get('RE_CONTROL_PORT', '8091')))
    parser.add_argument('--self-test', action='store_true')
    sub = parser.add_subparsers(dest='command')
    take_parser = sub.add_parser('take')
    take_parser.add_argument('--out', required=True)
    take_parser.add_argument('--ms', type=int, default=5000)
    show = sub.add_parser('show')
    show.add_argument('file')
    show.add_argument('--top', type=int, default=30)
    show.add_argument('--callers', type=int, default=2)
    dis = sub.add_parser('dis')
    dis.add_argument('file')
    dis.add_argument('address')
    dis.add_argument('--length', type=lambda text: int(text, 0))
    dis.add_argument('--mode', choices=('arm', 'thumb'))
    table = sub.add_parser('table')
    table.add_argument('files', nargs='+')
    table.add_argument('--min', type=float, default=1.0)
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    if args.command == 'take':
        profile = take(dbg.Session(args.control_port), args.ms)
        Path(args.out).write_text(json.dumps(profile))
        print('\n'.join(head(profile)))
        print(f'wrote {args.out} ({sum(len(b["data"]) for b in profile["blobs"]) * 3 // 4} bytes of code)')
    elif args.command == 'show':
        cmd_show(args)
    elif args.command == 'dis':
        cmd_dis(args)
    elif args.command == 'table':
        cmd_table(args)
    else:
        parser.print_help()


if __name__ == '__main__':
    main()
