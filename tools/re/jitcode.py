#!/usr/bin/env python3
"""Read what the recompiler made: the WebAssembly of a compiled piece of guest
code, the machine code V8 makes of it, and which pieces a profile says are hot.

The recompiler (the fork's src/emu/cpu/src/dyncom/wasmjit) turns hot guest
code into WebAssembly functions at run time. A browser's profiler shows them
as `wasm-function[6]`, all alike. Two switches of `PUT /v1/web/recompiler`
make them readable: "names" has every function named after the guest address
it starts at (`j_50012344`; an odd address is Thumb code) and has each
block begin with a store of its address to a word nobody reads (which is
still there in the machine code), and "keep" keeps the modules' bytes.
This tool sets them and reads the result, through a session of
tools/web/explore.mjs (--control-port, default 8091 or $RE_CONTROL_PORT):

    python3 -I tools/re/jitcode.py on                     names and keep on, everything compiled anew
    python3 -I tools/re/jitcode.py off
    python3 -I tools/re/jitcode.py regions [--top 30]     what is kept, largest first
    python3 -I tools/re/jitcode.py hot TRACE [--top 20]   the compiled functions of a profile by their own time
                                                          (TRACE: explore.mjs /trace, taken while "names" was on)
    python3 -I tools/re/jitcode.py save KEY --out DIR     the module that has the function at KEY -> DIR/j_KEY.wasm
    python3 -I tools/re/jitcode.py text FILE.wasm [KEY]   its text (one function with KEY), by binaryen's wasm-dis
    python3 -I tools/re/jitcode.py x64 FILE.wasm KEY      the machine code V8's optimising compiler makes of it
                                                          (Node's V8, which is not the browser's version)
    python3 -I tools/re/jitcode.py on --blocks            the same, and every block counts how often it runs
    python3 -I tools/re/jitcode.py blocks [--seconds 10] [--top 30] [--out RUNS.json]
                                                          the blocks and the functions by guest instructions
                                                          executed in that many seconds
    python3 -I tools/re/jitcode.py cut FILE.wasm KEY [--runs RUNS.json] [--top 25] [--print BLOCK]
                                                          the function's machine code block by block: machine
                                                          instructions a guest instruction, weighted by the runs;
                                                          --print: one block's machine code
    python3 -I tools/re/jitcode.py guest ADDRESS [--count 16]
                                                          the guest's code there, disassembled (odd: Thumb)
    python3 -I tools/re/jitcode.py --self-test

KEY is the guest address in hex, as the profile names it (j_50012345 or
50012345). The modules hold nothing of the game but its code's shape; keep
them in a scratch folder all the same.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))


def key_of(text):
    text = text.lower()
    if text.startswith('j_'):
        text = text[2:]
    if text.startswith('0x'):
        text = text[2:]
    return int(text, 16)


class Session:
    def __init__(self, port):
        self.base = f'http://127.0.0.1:{port}'

    def raw(self, method, target, body=None):
        url = f'{self.base}/api?raw=1&method={method}&target={urllib.request.quote(target, safe="")}'
        request = urllib.request.Request(url, data=body.encode() if body else None, method='POST' if body else 'GET')
        with urllib.request.urlopen(request, timeout=120) as response:
            return int(response.headers.get('X-Status', '200')), response.read()

    def call(self, method, target, body=None):
        status, data = self.raw(method, target, json.dumps(body) if body is not None else None)
        if status != 200:
            raise SystemExit(f'{method} {target}: {status} {data[:200]!r}')
        return json.loads(data)


def toolchain_binary(name):
    """binaryen's tools come with Emscripten (tools/env.sh puts it on PATH)."""
    for folder in os.environ.get('PATH', '').split(os.pathsep):
        candidate = Path(folder) / name
        if candidate.exists():
            return str(candidate)
    emsdk = os.environ.get('EMSDK')
    if emsdk and (Path(emsdk) / 'upstream' / 'bin' / name).exists():
        return str(Path(emsdk) / 'upstream' / 'bin' / name)
    raise SystemExit(f'{name} not found: run `. tools/env.sh` first')


# ---------------------------------------------------------------- the module

def uleb(data, at):
    value = shift = 0
    while True:
        byte = data[at]
        at += 1
        value |= (byte & 0x7F) << shift
        shift += 7
        if not byte & 0x80:
            return value, at


def function_names(data):
    """{function index: name} from a module's name section."""
    names = {}
    at = 8
    while at < len(data):
        section = data[at]
        size, at = uleb(data, at + 1)
        end = at + size
        if section == 0:
            length, body = uleb(data, at)
            if data[body:body + length] == b'name':
                body += length
                while body < end:
                    kind = data[body]
                    sub_size, body = uleb(data, body + 1)
                    sub_end = body + sub_size
                    if kind == 1:
                        count, body = uleb(data, body)
                        for _ in range(count):
                            index, body = uleb(data, body)
                            length, body = uleb(data, body)
                            names[index] = data[body:body + length].decode()
                            body += length
                    body = sub_end
        at = end
    return names


def index_of(data, key):
    wanted = 'j_%08x' % key
    for index, name in function_names(data).items():
        if name == wanted:
            return index
    raise SystemExit(f'the module has no function {wanted} (was "names" on when it was compiled?)')


def text_of(path, key=None):
    """wasm-dis's text; with a key, that function alone."""
    text = subprocess.run([toolchain_binary('wasm-dis'), '--enable-threads', '--enable-tail-call', '--enable-sign-ext', str(path)],
                          check=True, capture_output=True, text=True).stdout
    if key is None:
        return text
    wanted = '(func $j_%08x' % key
    lines = text.split('\n')
    out = []
    taking = False
    for line in lines:
        if line.startswith(' (func '):
            taking = line.startswith(' ' + wanted)
        elif line.startswith(' (') and taking:
            taking = False
        if taking:
            out.append(line)
    if not out:
        raise SystemExit(f'no function j_{key:08x} in the text')
    return '\n'.join(out) + '\n'


NODE_PRINTER = r'''
const fs = require('fs');
const bytes = fs.readFileSync(process.argv[1]);
const module = new WebAssembly.Module(bytes);
const imports = { e: {} };
for (const entry of WebAssembly.Module.imports(module)) {
  if (entry.kind === 'memory') {
    imports.e[entry.name] = new WebAssembly.Memory(process.argv[2] === 'shared' ? { initial: 1, maximum: 65536, shared: true } : { initial: 1 });
  } else if (entry.kind === 'table') {
    imports.e[entry.name] = new WebAssembly.Table({ element: 'anyfunc', initial: 1 });
  } else {
    imports.e[entry.name] = () => 0;
  }
}
new WebAssembly.Instance(module, imports);
'''


def machine_code(path, key):
    """V8's optimised code for the function, as Node prints it: a list of
    (offset, text) instructions."""
    data = Path(path).read_bytes()
    index = index_of(data, key)
    # A shared memory is imported with a maximum (flags 3).
    shared = b'\x01e\x01m\x02\x03' in data
    result = subprocess.run(['node', '--no-liftoff', '--no-wasm-lazy-compilation', '--print-wasm-code',
                             f'--print-wasm-code-function-index={index}', '-e', NODE_PRINTER, str(path), 'shared' if shared else 'plain'],
                            capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f'node could not load the module: {result.stderr.strip()[:400]}')
    instructions = []
    for line in result.stdout.split('\n'):
        match = re.match(r'^0x[0-9a-f]+\s+([0-9a-f]+)\s+([0-9a-f]+)\s+(.*)$', line)
        if match:
            instructions.append((int(match.group(1), 16), match.group(3).strip()))
    if not instructions:
        raise SystemExit('node printed no code (it needs a build of Node with the disassembler; the toolchain\'s has it)')
    return instructions


MARK = re.compile(r'^movl \[\w+\+0x([0-9a-f]+)\],0x([0-9a-f]+)$')


def cut_blocks(instructions, known=()):
    """The machine code of a function compiled with "names", block by block:
    [(block key, [(offset, text)])] in the order of the code, and what comes
    before the first mark under the key None. A block begins with a store of
    its key to one fixed word: of all words that constants are stored to,
    the one that gets the most of the block keys that are `known` (from the
    block counts), then the most different constants, then the most that
    look like guest addresses.

    The code of a block's rare paths (a helper call, a way out to the
    interpreter) is not with the block: V8 puts it behind the function's
    common code, so it is counted with the last block of the listing."""
    stored = {}
    for _, text in instructions:
        match = MARK.match(text)
        if match:
            stored.setdefault(match.group(1), set()).add(match.group(2))
    if not stored:
        return [(None, list(instructions))]
    known = {'%x' % key for key in known}
    word = max(stored, key=lambda w: (len(stored[w] & known), len(stored[w]), sum(int(v, 16) >= 0x100000 for v in stored[w])))
    out = [(None, [])]
    for offset, text in instructions:
        match = MARK.match(text)
        if match and match.group(1) == word:
            out.append((int(match.group(2), 16), []))
        out[-1][1].append((offset, text))
    return out


def cut(path, key, runs_file, top, show):
    runs = {}
    if runs_file:
        with open(runs_file) as file:
            saved = json.load(file)
        seconds = saved.get('seconds', 1) or 1
        for b in saved['blocks']:
            if int(b['region'], 16) == key:
                runs[int(b['key'], 16)] = (b['runs'] / seconds, int(b['instructions']))
    pieces = cut_blocks(machine_code(path, key), runs)
    if show is not None:
        for block, code in pieces:
            if block == show:
                for offset, text in code:
                    print('%6x  %s' % (offset, text))
                return
        raise SystemExit(f'no block {show:08x} in the function ({len(pieces) - 1} blocks are marked)')
    last = pieces[-1][0]
    rows = []
    for block, code in pieces:
        if block is None:
            continue
        per_second, guest = runs.get(block, (0, 0))
        rows.append((per_second * guest, block, guest, len(code), per_second))
    total_machine = sum(len(code) for _, code in pieces)
    print('j_%08x: %d machine instructions, %d blocks marked, %d instructions in front of the first' % (
        key, total_machine, len(pieces) - 1, len(pieces[0][1])))
    if not runs:
        for _, block, guest, machine, _ in sorted(rows, key=lambda r: -r[3])[:top]:
            print('  %08x  %5d machine instructions%s' % (block, machine, '  (the last: with every block\'s rare paths)' if block == last else ''))
        return
    guest_total = sum(r[0] for r in rows) or 1
    weighted = [(r[0], r[4] * r[3]) for r in rows if r[1] != last and r[2]]
    print('  guest instructions executed in it: %.1f M/s; machine instructions for one, weighted by the runs: %.1f' % (
        guest_total / 1e6, sum(m for _, m in weighted) / max(sum(g for g, _ in weighted), 1)))
    running = 0
    for share, block, guest, machine, per_second in sorted(rows, reverse=True)[:top]:
        running += share
        print('  %08x  %5.1f%% (%5.1f%% so far)  %2d guest instructions, %4d machine (%5.1f each)%s, %8.2f M runs/s' % (
            block, 100 * share / guest_total, 100 * running / guest_total, guest, machine, machine / max(guest, 1),
            '*' if block == last else ' ', per_second / 1e6))
    print('  (* the last block of the listing has every block\'s rare paths behind it and is left out of the weighted figure)')


def blocks(session, seconds, top, out):
    import time
    state = session.call('GET', '/v1/web/recompiler?blocks=1&zero=1')
    if not state.get('switches', {}).get('countBlocks'):
        raise SystemExit('"countBlocks" is off: `jitcode.py on --blocks` first, and let the game run until its code is compiled again')
    time.sleep(seconds)
    listing = session.call('GET', '/v1/web/recompiler?blocks=20000')['blocks']
    if out:
        with open(out, 'w') as file:
            json.dump({'seconds': seconds, 'blocks': listing}, file)
    total = sum(b['runs'] * b['instructions'] for b in listing) or 1
    print('%d blocks ran, %.1f M guest instructions a second in them, %.1f instructions a block' % (
        len(listing), total / seconds / 1e6, total / max(sum(b['runs'] for b in listing), 1)))
    by_region = {}
    for b in listing:
        by_region[b['region']] = by_region.get(b['region'], 0) + b['runs'] * b['instructions']
    print('the functions:')
    running = 0
    for region, count in sorted(by_region.items(), key=lambda kv: -kv[1])[:max(top // 2, 8)]:
        running += count
        print('  %5.1f%%  (%5.1f%% so far)  j_%08x' % (100 * count / total, 100 * running / total, int(region, 16)))
    print('the blocks:')
    running = 0
    for b in listing[:top]:
        count = b['runs'] * b['instructions']
        running += count
        print('  %5.1f%%  (%5.1f%% so far)  %08x in j_%08x  %2d instructions, %8.2f M runs/s' % (
            100 * count / total, 100 * running / total, int(b['key'], 16), int(b['region'], 16), b['instructions'], b['runs'] / seconds / 1e6))


def guest(port, address, count):
    import dbg
    import e32
    thumb = bool(address & 1)
    size = 2 if thumb else 4
    start = address & ~(size - 1)
    data = dbg.Session(port).memory(start, count * size)
    for at, raw, body in e32.objdump(data, thumb):
        print('  %08x  %-8s  %s' % (start + at, raw, body))


# ------------------------------------------------------------------ profiles

JIT_NAME = re.compile(r'^j_[0-9a-f]{8}$')
UNNAMED = re.compile(r'^wasm-function\[\d+\]$')


def hot(trace, top):
    """The compiled functions of a profile by their own time. The thread is
    the one that spent most in them (the emulation thread). A share is of the
    time the thread spent in WebAssembly and JavaScript that has a name or is
    compiled code: in the player's own build a thread that waits shows as one
    unnamed function of the emulator, which is left out."""
    import hostprof
    with open(trace) as file:
        threads = hostprof.load(json.load(file))

    def compiled_us(thread):
        return sum(us for name, us in thread.function_self().items() if JIT_NAME.match(name))

    thread = max(threads, key=compiled_us, default=None)
    if thread is None or not compiled_us(thread):
        raise SystemExit('no function named j_... in this trace: take it while "names" is on (`jitcode.py on`)')
    own = thread.function_self()
    compiled = compiled_us(thread)
    unnamed = sorted(((us, name) for name, us in own.items() if UNNAMED.match(name)), reverse=True)
    rows = sorted(((us, name) for name, us in own.items() if JIT_NAME.match(name)), reverse=True)
    print('compiled code: %.2f s of the thread\'s %.2f s, in %d functions' % (compiled / 1e6, thread.total_us / 1e6, len(rows)))
    running = 0
    for us, name in rows[:top]:
        running += us
        print('  %5.1f%%  (%5.1f%% so far)  %s' % (100 * us / compiled, 100 * running / compiled, name))
    rest = sorted(((us, name) for name, us in own.items() if not JIT_NAME.match(name)), reverse=True)[:8]
    print('  beside it, in seconds: ' + '; '.join('%s %.2f' % (hostprof.short(name, 40), us / 1e6) for us, name in rest))


# --------------------------------------------------------------------- tests

def self_test():
    # A module with a name section: one function, index 6, named j_00400123.
    names = bytes([1]) + bytes([6, 10]) + b'j_00400123'
    section = bytes([4]) + b'name' + bytes([1, len(names)]) + names
    module = b'\x00asm\x01\x00\x00\x00' + bytes([0, len(section)]) + section
    assert function_names(module) == {6: 'j_00400123'}, function_names(module)
    assert index_of(module, 0x00400123) == 6
    assert key_of('j_00400123') == 0x00400123 and key_of('0x400123') == 0x400123 and key_of('50012345') == 0x50012345
    assert uleb(bytes([0xE5, 0x8E, 0x26]), 0) == (624485, 3)
    code = [(0, 'push rbp'), (1, 'movl [rdi+0x10],0x5'), (2, 'movl [rdi+0x500],0x70001000'), (3, 'addl rax,rbx'),
            (4, 'movl [rdi+0x10],0x5'), (5, 'movl [rdi+0x500],0x70001010'), (6, 'ret')]
    pieces = cut_blocks(code)
    assert [(k, len(c)) for k, c in pieces] == [(None, 2), (0x70001000, 3), (0x70001010, 2)], pieces
    assert cut_blocks([(0, 'ret')]) == [(None, [(0, 'ret')])]
    # One block: the word that gets a guest address is the mark, not the one that gets a small constant first.
    one = cut_blocks([(0, 'movl [rdi+0x10],0x5'), (1, 'movl [rdi+0x500],0x70001000'), (2, 'ret')])
    assert [(k, len(c)) for k, c in one] == [(None, 1), (0x70001000, 2)], one
    known = cut_blocks([(0, 'movl [rdi+0x10],0x70002000'), (1, 'movl [rdi+0x500],0x5'), (2, 'ret')], {5})
    assert [(k, len(c)) for k, c in known] == [(None, 1), (5, 2)], known
    print('jitcode: self-test passed')


def main():
    if '--self-test' in sys.argv:
        self_test()
        return
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--control-port', type=int, default=int(os.environ.get('RE_CONTROL_PORT', 8091)))
    sub = parser.add_subparsers(dest='command', required=True)
    sub.add_parser('on').add_argument('--blocks', action='store_true')
    sub.add_parser('off')
    blocks_parser = sub.add_parser('blocks')
    blocks_parser.add_argument('--seconds', type=float, default=10)
    blocks_parser.add_argument('--top', type=int, default=30)
    blocks_parser.add_argument('--out')
    cut_parser = sub.add_parser('cut')
    cut_parser.add_argument('file')
    cut_parser.add_argument('key')
    cut_parser.add_argument('--runs')
    cut_parser.add_argument('--top', type=int, default=25)
    cut_parser.add_argument('--print', dest='show')
    guest_parser = sub.add_parser('guest')
    guest_parser.add_argument('address')
    guest_parser.add_argument('--count', type=int, default=16)
    regions = sub.add_parser('regions')
    regions.add_argument('--top', type=int, default=30)
    hot_parser = sub.add_parser('hot')
    hot_parser.add_argument('trace')
    hot_parser.add_argument('--top', type=int, default=20)
    save = sub.add_parser('save')
    save.add_argument('key')
    save.add_argument('--out', required=True)
    text = sub.add_parser('text')
    text.add_argument('file')
    text.add_argument('key', nargs='?')
    x64 = sub.add_parser('x64')
    x64.add_argument('file')
    x64.add_argument('key')
    args = parser.parse_args()

    if args.command in ('on', 'off'):
        on = args.command == 'on'
        counting = on and args.blocks
        state = Session(args.control_port).call('PUT', '/v1/web/recompiler', {'names': on, 'keep': on, 'countBlocks': counting, 'again': True})
        print(f'names and keep {"on" if on else "off"}{", blocks counted" if counting else ""}; {int(state["live"])} functions live, compiled anew from here')
    elif args.command == 'blocks':
        blocks(Session(args.control_port), args.seconds, args.top, args.out)
    elif args.command == 'cut':
        cut(args.file, key_of(args.key), args.runs, args.top, key_of(args.show) if args.show else None)
    elif args.command == 'guest':
        guest(args.control_port, key_of(args.address), args.count)
    elif args.command == 'regions':
        listing = Session(args.control_port).call('GET', '/v1/web/recompiler?regions=1').get('regions', [])
        listing.sort(key=lambda r: -r['bytes'])
        print(f'{len(listing)} functions kept, {sum(r["bytes"] for r in listing) / 1e6:.1f} MB of bodies')
        for r in listing[:args.top]:
            print('  j_%08x  module %-5d index %-2d  %4d instructions in %3d blocks, %6d bytes (%.1f a guest instruction)' % (
                int(r['key'], 16), r['module'], r['index'], r['instructions'], r['blocks'], r['bytes'], r['bytes'] / max(r['instructions'], 1)))
        # A function thrown away since (its code changed) is still listed: the later entry of an address is the one that runs.
    elif args.command == 'hot':
        hot(args.trace, args.top)
    elif args.command == 'save':
        key = key_of(args.key)
        session = Session(args.control_port)
        listing = session.call('GET', '/v1/web/recompiler?regions=1').get('regions', [])
        found = [r for r in listing if int(r['key'], 16) == key]
        if not found:
            raise SystemExit(f'no kept function starts at {key:08x} ({len(listing)} kept; `jitcode.py on` first, and the code must have run since)')
        status, data = session.raw('GET', f'/v1/web/recompiler?module={int(found[-1]["module"])}')
        if status != 200:
            raise SystemExit(f'module {found[-1]["module"]}: {status}')
        out = Path(args.out)
        out.mkdir(parents=True, exist_ok=True)
        path = out / ('j_%08x.wasm' % key)
        path.write_bytes(data)
        r = found[-1]
        print(f'{path}: {len(data)} bytes; the function has {int(r["instructions"])} guest instructions in {int(r["blocks"])} blocks, '
              f'{int(r["bytes"])} bytes')
    elif args.command == 'text':
        sys.stdout.write(text_of(args.file, key_of(args.key) if args.key else None))
    elif args.command == 'x64':
        for offset, line in machine_code(args.file, key_of(args.key)):
            print('%6x  %s' % (offset, line))


if __name__ == '__main__':
    main()
