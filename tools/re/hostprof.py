#!/usr/bin/env python3
"""Where the emulator's own time goes: the host functions of a browser's
processor profile, by thread.

tools/re/hot.py says which guest routines the interpreter spends its time in.
This is the other half: the emulator's own code (a system call's work, a
bitmap's upload, the sound mixer), which no guest profile sees. The profile is
Chrome's, of every thread of the page at once, taken through a session of
tools/web/explore.mjs:

    curl 'http://127.0.0.1:8091/trace?ms=8000&name=play'      -> DIR/play.trace.json

    python3 -I tools/re/hostprof.py threads FILE                 the threads, how busy each was, what it mostly ran
    python3 -I tools/re/hostprof.py top FILE --thread T [--top 40] [--match RE]
                                                                 its functions by their own time
    python3 -I tools/re/hostprof.py tree FILE --thread T --under RE [--depth 4] [--min 0.5]
                                                                 what a function's time is made of, callees first
    python3 -I tools/re/hostprof.py callers FILE --thread T --of RE
                                                                 who calls a function, by the time spent under it
    python3 -I tools/re/hostprof.py split FILE --thread T --of RE [--of RE ...] [--frames N]
                                                                 the time under each function, as work and as waiting
                                                                 (with --frames, the frames drawn meanwhile: per frame)
    python3 -I tools/re/hostprof.py --self-test

A thread is named by a number from `threads` or by a role: `emulation` (the
thread that runs the guest), `graphics`, `audio` (the mixer), `timer`, `page`
(the page's own thread); the roles are told from the functions a thread ran.

The functions have names only in a build linked with `--profiling-funcs`
(configure a second build folder with
`-DCMAKE_EXE_LINKER_FLAGS=--profiling-funcs`); the player's own build shows
`wasm-function[N]`. A share is of the time the profile covers: a thread that
slept is idle for the rest. The profiler samples about once a millisecond, so
a function under a tenth of a percent is noise, and the interpreter's own
functions run slower while it samples: compare shares, not frame rates.

A trace holds names of functions and no guest code, but it is large: keep it
in a scratch folder.
"""
import argparse
import json
import re
import sys
from collections import defaultdict

# The functions that tell a thread's role, tried in this order.
ROLES = [
    ('emulation', re.compile(r'InterpreterMainLoop|dyncom_core::run|system_impl::loop')),
    ('graphics', re.compile(r'ogl_graphics_driver::(run|run_until_present|dispatch)')),
    ('audio', re.compile(r'web_audio_driver::(mixer_loop|mix)|web_audio_output_stream|dsp_output_stream')),
    ('timer', re.compile(r'ntimer::(loop|advance)')),
]

# What a thread does when it does nothing. `(program)` (the browser's own
# native code, WebGL's encoding of commands among it) and `(garbage
# collector)` are work.
IDLE = re.compile(r'^\(idle\)$|^(__timedwait(_cp)?|__wait|emscripten_futex_wait|__syscall_poll|wait)$|Atomics\.wait')


class Thread:
    def __init__(self, pid, tid):
        self.pid = pid
        self.tid = tid
        self.name = ''
        self.nodes = {}  # id -> (parent id or None, function)
        self.self_us = defaultdict(int)  # node id -> microseconds
        self.total_us = 0
        self.role = ''
        self.clock = 0  # microseconds since the profile's start, while it is read
        self.last_node = None
        self.last_clock = 0

    def function_self(self):
        out = defaultdict(int)
        for node, us in self.self_us.items():
            out[self.nodes[node][1]] += us
        return out

    def stack(self, node):
        """The functions from the node up to the root."""
        seen = 0
        while node is not None and node in self.nodes and seen < 4096:
            parent, name = self.nodes[node]
            yield name
            node = parent
            seen += 1

    def inclusive(self):
        """Function -> microseconds with it anywhere on the stack (counted once a sample)."""
        out = defaultdict(int)
        for node, us in self.self_us.items():
            for name in set(self.stack(node)):
                out[name] += us
        return out

    def busy_us(self):
        return sum(us for name, us in self.function_self().items() if not IDLE.search(name))


def function_name(frame):
    name = frame.get('functionName') or ''
    if not name:
        name = '(anonymous)'
    url = frame.get('url') or ''
    if url and not url.startswith('wasm://') and not url.split('?')[0].endswith('.wasm') and not name.startswith('('):
        name = f"{name} [{url.rsplit('/', 1)[-1].split('?')[0]}]"
    return name


def load(events):
    """The threads of a trace: a list of Thread, the busiest first."""
    if isinstance(events, dict):
        events = events.get('traceEvents', [])
    names = {}
    profiles = {}  # profile id -> Thread
    threads = {}
    chunks = []
    for event in events:
        kind = event.get('name')
        if kind == 'thread_name' and event.get('ph') == 'M':
            names[(event.get('pid'), event.get('tid'))] = event.get('args', {}).get('name', '')
        elif kind == 'Profile':
            key = (event.get('pid'), event.get('tid'))
            thread = threads.get(key)
            if thread is None:
                thread = threads[key] = Thread(*key)
            profiles[(event.get('pid'), event.get('id'))] = thread
        elif kind == 'ProfileChunk':
            chunks.append(event)
    for event in chunks:
        thread = profiles.get((event.get('pid'), event.get('id')))
        if thread is None:
            continue
        data = event.get('args', {}).get('data', {})
        profile = data.get('cpuProfile', {})
        for node in profile.get('nodes', []):
            thread.nodes[node['id']] = (node.get('parent'), function_name(node.get('callFrame', {})))
        # A sample stands for the time until the next one, as the browser's
        # own profiler counts it: `timeDeltas` is the time since the one
        # before. The clock runs across chunks, and a delta that goes
        # backwards is made up by the next.
        for node, delta in zip(profile.get('samples', []), data.get('timeDeltas', [])):
            thread.clock += delta
            if thread.last_node is not None:
                took = max(0, thread.clock - thread.last_clock)
                thread.self_us[thread.last_node] += took
                thread.total_us += took
            if thread.last_node is None or thread.clock >= thread.last_clock:
                thread.last_node, thread.last_clock = node, thread.clock
            else:
                thread.last_node = node
    out = [t for t in threads.values() if t.total_us]
    for thread in out:
        thread.name = names.get((thread.pid, thread.tid), '')
        thread.role = role_of(thread)
    # One thread per role: the busiest of those that match.
    best = {}
    for thread in sorted(out, key=lambda t: -t.busy_us()):
        if thread.role and thread.role in best:
            thread.role = ''
        elif thread.role:
            best[thread.role] = thread
    out.sort(key=lambda t: -t.busy_us())
    return out


def role_of(thread):
    if thread.name == 'CrRendererMain':
        return 'page'
    inclusive = thread.inclusive()
    busy = thread.busy_us() or 1
    for role, pattern in ROLES:
        # A thread is what it spends a twentieth of its work under: the mixer and
        # the timer thread mostly wake up and go back to sleep.
        if max((us for name, us in inclusive.items() if pattern.search(name)), default=0) > busy * 0.05:
            return role
    return ''


def pick(threads, wanted):
    if wanted is None:
        raise SystemExit('name a thread with --thread (a number or a role from `threads`)')
    if wanted.isdigit():
        index = int(wanted)
        if index >= len(threads):
            raise SystemExit(f'no thread {index}: the trace has {len(threads)}')
        return threads[index]
    for thread in threads:
        if thread.role == wanted:
            return thread
    raise SystemExit(f'no thread with the role "{wanted}" in this trace (see `threads`)')


def percent(part, whole):
    return f'{100.0 * part / whole:5.1f}%' if whole else '    –'


def short(name, width=110):
    return name if len(name) <= width else name[:width - 1] + '…'


def show_threads(threads):
    lines = []
    for index, thread in enumerate(threads):
        busy = thread.busy_us()
        top = sorted(((us, name) for name, us in thread.function_self().items() if not IDLE.search(name)), reverse=True)[:3]
        lines.append(f"{index:2d}  {thread.role or '-':9s} {thread.name or '-':24s} busy {percent(busy, thread.total_us)} of "
                     f"{thread.total_us / 1e6:.1f} s   " + '; '.join(f'{short(name, 48)} {percent(us, thread.total_us).strip()}' for us, name in top))
    return lines


def show_top(thread, top, match):
    own = thread.function_self()
    inclusive = thread.inclusive()
    pattern = re.compile(match) if match else None
    rows = sorted(((us, name) for name, us in own.items() if not pattern or pattern.search(name)), reverse=True)[:top]
    lines = [f'thread {thread.role or thread.name} ({thread.total_us / 1e6:.1f} s, busy {percent(thread.busy_us(), thread.total_us).strip()}):   own   with callees']
    for us, name in rows:
        lines.append(f'  {percent(us, thread.total_us)} {percent(inclusive[name], thread.total_us)}  {short(name)}')
    return lines


def show_tree(thread, under, depth, minimum):
    """The time under the first frame matching `under` on each stack, by the callees below it."""
    pattern = re.compile(under)
    tree = {}  # path tuple (from the matched frame down) -> us
    total = 0
    for node, us in thread.self_us.items():
        stack = list(thread.stack(node))[::-1]  # root first
        for index, name in enumerate(stack):
            if pattern.search(name):
                total += us
                path = tuple(stack[index:index + depth + 1])
                for cut in range(1, len(path) + 1):
                    tree[path[:cut]] = tree.get(path[:cut], 0) + us
                # Time in frames deeper than `depth` counts with the last frame shown.
                break
    lines = [f'under /{under}/ on thread {thread.role or thread.name}: {percent(total, thread.total_us).strip()} of the thread\'s time '
             f'({total / 1000:.0f} ms of {thread.total_us / 1e6:.1f} s)']

    def walk(path, indent):
        children = sorted(((us, p) for p, us in tree.items() if len(p) == len(path) + 1 and p[:len(path)] == path), reverse=True)
        for us, child in children:
            if 100.0 * us / (thread.total_us or 1) < minimum:
                continue
            lines.append(f'  {percent(us, thread.total_us)} {"  " * indent}{short(child[-1], 100)}')
            walk(child, indent + 1)

    for us, root in sorted(((us, p) for p, us in tree.items() if len(p) == 1), reverse=True):
        lines.append(f'  {percent(us, thread.total_us)} {short(root[0], 100)}')
        walk(root, 1)
    return lines


def show_callers(thread, of):
    pattern = re.compile(of)
    callers = defaultdict(int)
    total = 0
    for node, us in thread.self_us.items():
        stack = list(thread.stack(node))  # leaf first
        matched = [i for i, name in enumerate(stack) if pattern.search(name)]
        if not matched:
            continue
        outer = matched[-1]
        total += us
        callers[stack[outer + 1] if outer + 1 < len(stack) else '(root)'] += us
    lines = [f'callers of /{of}/ on thread {thread.role or thread.name}: {percent(total, thread.total_us).strip()} of the thread\'s time']
    for name, us in sorted(callers.items(), key=lambda item: -item[1])[:25]:
        lines.append(f'  {percent(us, thread.total_us)}  {short(name)}')
    return lines


def split_of(thread, pattern):
    """(work, waiting) microseconds with a function matching `pattern` on the stack."""
    work = waiting = 0
    for node, us in thread.self_us.items():
        stack = list(thread.stack(node))
        if any(pattern.search(name) for name in stack):
            if IDLE.search(stack[0]):
                waiting += us
            else:
                work += us
    return work, waiting


def show_split(thread, patterns, frames):
    per = f', per frame of {frames}' if frames else ''
    lines = [f'thread {thread.role or thread.name} ({thread.total_us / 1e6:.1f} s, busy {percent(thread.busy_us(), thread.total_us).strip()}): '
             f'work and waiting under a function, in ms{per}']
    for text in patterns:
        work, waiting = split_of(thread, re.compile(text))
        row = f'  work {work / 1000:8.1f} ({percent(work, thread.total_us).strip():>5s})   waiting {waiting / 1000:8.1f} ({percent(waiting, thread.total_us).strip():>5s})'
        if frames:
            row += f'   a frame: {work / 1000 / frames:6.3f} + {waiting / 1000 / frames:6.3f}'
        lines.append(f'{row}   /{text}/')
    return lines


# --- self-test ------------------------------------------------------------------------------------------------------

def self_test(quiet=False):
    def frame(name, wasm=True):
        return {'functionName': name, 'url': 'wasm://wasm/1' if wasm else 'http://x/app.js', 'codeType': 'Wasm' if wasm else 'JS'}

    events = [
        {'ph': 'M', 'name': 'thread_name', 'pid': 1, 'tid': 10, 'args': {'name': 'DedicatedWorker thread'}},
        {'ph': 'M', 'name': 'thread_name', 'pid': 1, 'tid': 11, 'args': {'name': 'DedicatedWorker thread'}},
        {'ph': 'M', 'name': 'thread_name', 'pid': 1, 'tid': 1, 'args': {'name': 'CrRendererMain'}},
        {'ph': 'P', 'name': 'Profile', 'pid': 1, 'tid': 10, 'id': '0x1', 'args': {'data': {'startTime': 0}}},
        {'ph': 'P', 'name': 'Profile', 'pid': 1, 'tid': 11, 'id': '0x2', 'args': {'data': {'startTime': 0}}},
        {'ph': 'P', 'name': 'Profile', 'pid': 1, 'tid': 1, 'id': '0x3', 'args': {'data': {'startTime': 0}}},
        # The emulation thread: the interpreter, a system call with a hash under it, and idle time.
        {'ph': 'P', 'name': 'ProfileChunk', 'pid': 1, 'tid': 99, 'id': '0x1', 'args': {'data': {
            'cpuProfile': {'nodes': [
                {'id': 1, 'callFrame': frame('(root)', False)},
                {'id': 2, 'parent': 1, 'callFrame': frame('InterpreterMainLoop(ARMul_State*)')},
                {'id': 3, 'parent': 2, 'callFrame': frame('eka2l1::kernel_system::call_svc(int)')},
                {'id': 4, 'parent': 3, 'callFrame': frame('eka2l1::epoc::bitmap_cache::add_or_get()')},
                {'id': 5, 'parent': 4, 'callFrame': frame('XXH64_update')},
                {'id': 6, 'parent': 1, 'callFrame': frame('(idle)', False)},
            ], 'samples': [2, 2, 5, 4, 6]}, 'timeDeltas': [500, 1000, 1000, 3000, 1000]}}},
        # A second chunk of the same profile: nodes are sent once, samples go on.
        {'ph': 'P', 'name': 'ProfileChunk', 'pid': 1, 'tid': 99, 'id': '0x1', 'args': {'data': {
            'cpuProfile': {'nodes': [], 'samples': [5, 2]}, 'timeDeltas': [4000, 1000]}}},
        {'ph': 'P', 'name': 'ProfileChunk', 'pid': 1, 'tid': 99, 'id': '0x2', 'args': {'data': {
            'cpuProfile': {'nodes': [
                {'id': 1, 'callFrame': frame('(root)', False)},
                {'id': 2, 'parent': 1, 'callFrame': frame('eka2l1::drivers::ogl_graphics_driver::run_until_present()')},
                {'id': 3, 'parent': 2, 'callFrame': frame('eka2l1::drivers::shared_graphics_driver::update_bitmap()')},
                {'id': 4, 'parent': 1, 'callFrame': frame('(idle)', False)},
            ], 'samples': [3, 4, 4]}, 'timeDeltas': [200, 500, 9500]}}},
        {'ph': 'P', 'name': 'ProfileChunk', 'pid': 1, 'tid': 99, 'id': '0x3', 'args': {'data': {
            'cpuProfile': {'nodes': [
                {'id': 1, 'callFrame': frame('(root)', False)},
                {'id': 2, 'parent': 1, 'callFrame': frame('sample', False)},
            ], 'samples': [2, 2]}, 'timeDeltas': [100, 100]}}},
    ]
    threads = load({'traceEvents': events})
    assert [t.role for t in threads] == ['emulation', 'graphics', 'page'], [t.role for t in threads]
    emulation = pick(threads, 'emulation')
    assert emulation.total_us == 11000 and emulation.busy_us() == 7000, (emulation.total_us, emulation.busy_us())
    own = emulation.function_self()
    assert own['XXH64_update'] == 4000 and own['InterpreterMainLoop(ARMul_State*)'] == 2000
    inclusive = emulation.inclusive()
    assert inclusive['eka2l1::kernel_system::call_svc(int)'] == 5000 and inclusive['InterpreterMainLoop(ARMul_State*)'] == 7000
    tree = '\n'.join(show_tree(emulation, 'call_svc', 4, 0))
    assert '45.5%' in tree.splitlines()[0] and 'XXH64_update' in tree and 'add_or_get' in tree, tree
    callers = '\n'.join(show_callers(emulation, 'XXH64'))
    assert 'add_or_get' in callers and '36.4%' in callers, callers
    top = '\n'.join(show_top(emulation, 5, None))
    assert top.splitlines()[1].strip().startswith('36.4%'), top
    assert split_of(emulation, re.compile('call_svc')) == (5000, 0) and split_of(emulation, re.compile('root')) == (7000, 4000)
    assert 'a frame:  0.500 +  0.000' in show_split(emulation, ['call_svc'], 10)[1], show_split(emulation, ['call_svc'], 10)
    assert pick(threads, '1').role == 'graphics'
    assert function_name(frame('sample', False)) == 'sample [app.js]'
    assert len(show_threads(threads)) == 3
    if not quiet:
        print('hostprof self-test: ok')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--self-test', action='store_true')
    parser.add_argument('command', nargs='?', choices=['threads', 'top', 'tree', 'callers', 'split'])
    parser.add_argument('file', nargs='?')
    parser.add_argument('--thread')
    parser.add_argument('--top', type=int, default=40)
    parser.add_argument('--match')
    parser.add_argument('--under')
    parser.add_argument('--of', action='append')
    parser.add_argument('--frames', type=int, default=0)
    parser.add_argument('--depth', type=int, default=4)
    parser.add_argument('--min', type=float, default=0.3, dest='minimum')
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return
    if not args.command or not args.file:
        parser.error('a command and a trace file are needed')
    with open(args.file, encoding='utf-8') as handle:
        threads = load(json.load(handle))
    if not threads:
        raise SystemExit('the trace has no processor profile (was it taken with /trace of explore.mjs?)')
    if args.command == 'threads':
        lines = show_threads(threads)
    elif args.command == 'top':
        lines = show_top(pick(threads, args.thread), args.top, args.match)
    elif args.command == 'tree':
        if not args.under:
            parser.error('tree needs --under')
        lines = show_tree(pick(threads, args.thread), args.under, args.depth, args.minimum)
    elif args.command == 'split':
        if not args.of:
            parser.error('split needs --of')
        lines = show_split(pick(threads, args.thread), args.of, args.frames)
    else:
        if not args.of:
            parser.error('callers needs --of')
        lines = show_callers(pick(threads, args.thread), args.of[0])
    print('\n'.join(lines))


if __name__ == '__main__':
    main()
