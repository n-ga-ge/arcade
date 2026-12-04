#!/usr/bin/env python3
"""Compare two settings of the recompiler inside one session of a game.

The machine's speed drifts by a quarter within minutes, so two runs of a game
do not compare. This flips a setting of `PUT /v1/web/recompiler` back and
forth in one running game (with "again", which has everything compiled anew
under the new setting), lets the game settle after each flip, and measures a
window each time: the speed of the guest's own code (`mipsCode`: million
instructions for every second that code ran, system calls and stand-ins left
out), how busy the emulation thread was, and the frames drawn.

It talks to a session of tools/web/explore.mjs (--control-port, default 8091
or $RE_CONTROL_PORT) that has the game in play:

    python3 -I tools/re/jitab.py '{"accessGroups": false}' '{"accessGroups": true}'
    python3 -I tools/re/jitab.py A B --rounds 4 --settle 6 --window 8 [--slow 4] [--out FILE.json]

A and B are the bodies of the PUT (JSON). Each round measures A, then B. The
last lines give every window and the two medians; B's gain over A is the
ratio of the medians of `mipsCode`. Run it under the batch's measurement
lock, and take a game that runs the same scene throughout: a change of scene
between two windows looks like a change of speed.

A setting may also name the stand-ins' switch, `"standins": true|false`
(`PATCH /v1/debug/standins`, which needs nothing compiled anew and is taken
out of the PUT): `jitab.py '{"standins": false}' '{"standins": true}'`. A
stand-in's instructions are not in `mipsCode` though its time is, so for that
comparison read `mipsAll` (every guest instruction, the stood-in ones too,
for every second the thread was busy) and the frames.

The route takes no notice of a name it does not know, so a misspelt switch
would compare a setting with itself. Where the emulator says what its
switches are (the answer's "switches"), every flip is checked against it, and
the switches the session began with are put back at the end.

    python3 -I tools/re/jitab.py --self-test
"""
import argparse
import json
import os
import statistics
import sys
import time
import urllib.request


class Session:
    def __init__(self, port):
        self.base = f'http://127.0.0.1:{port}'

    def call(self, method, target, body=None):
        url = f'{self.base}/api?raw=1&method={method}&target={urllib.request.quote(target, safe="")}'
        request = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None,
                                         method='POST' if body is not None else 'GET')
        with urllib.request.urlopen(request, timeout=120) as response:
            status = int(response.headers.get('X-Status', '200'))
            data = response.read()
        if status != 200:
            raise SystemExit(f'{method} {target}: {status} {data[:200]!r}')
        return json.loads(data)


def window(before, after):
    """What happened between two answers of GET /v1/web/diag."""
    a, b = before['speed'], after['speed']
    seconds = (after['uptimeMs'] - before['uptimeMs']) / 1000
    idle = (b['idleUs'] - a['idleUs']) / 1e6
    calls = (b['callUs'] - a['callUs']) / 1e6
    instructions = b['instructions'] - a['instructions']
    stood_in = b.get('standins', {}).get('instructions', 0) - a.get('standins', {}).get('instructions', 0)
    compiled = b.get('recompiler', {}).get('instructions', 0) - a.get('recompiler', {}).get('instructions', 0)
    code_seconds = max(seconds - idle - calls, 1e-9)
    return {
        'seconds': round(seconds, 2),
        'mipsCode': round((instructions - stood_in) / 1e6 / code_seconds, 1),
        'mipsAll': round(instructions / 1e6 / max(seconds - idle, 1e-9), 1),
        'busy': round(1 - idle / max(seconds, 1e-9), 3),
        'fps': round((after['graphics']['frames'] - before['graphics']['frames']) / max(seconds, 1e-9), 1),
        'compiled': round(compiled / max(instructions, 1), 3),
        'compileMs': round((b.get('recompiler', {}).get('compileUs', 0) - a.get('recompiler', {}).get('compileUs', 0)) / 1000),
    }


def self_test():
    before = {'uptimeMs': 1000, 'speed': {'idleUs': 0, 'callUs': 0, 'instructions': 0, 'standins': {'instructions': 0},
                                           'recompiler': {'instructions': 0, 'compileUs': 0}}, 'graphics': {'frames': 10}}
    after = {'uptimeMs': 3000, 'speed': {'idleUs': 1000000, 'callUs': 500000, 'instructions': 110e6, 'standins': {'instructions': 10e6},
                                          'recompiler': {'instructions': 99e6, 'compileUs': 4000}}, 'graphics': {'frames': 52}}
    got = window(before, after)
    assert got == {'seconds': 2.0, 'mipsCode': 200.0, 'mipsAll': 110.0, 'busy': 0.5, 'fps': 21.0, 'compiled': 0.9, 'compileMs': 4}, got
    print('jitab: self-test passed')


def main():
    if '--self-test' in sys.argv:
        self_test()
        return
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('a')
    parser.add_argument('b')
    parser.add_argument('--control-port', type=int, default=int(os.environ.get('RE_CONTROL_PORT', 8091)))
    parser.add_argument('--rounds', type=int, default=4)
    parser.add_argument('--settle', type=float, default=6, help='seconds after a flip before the window starts')
    parser.add_argument('--window', type=float, default=8)
    parser.add_argument('--slow', type=float, help='the slowdown switch\'s factor for the whole comparison')
    parser.add_argument('--out')
    args = parser.parse_args()

    if args.rounds < 1:
        raise SystemExit('--rounds must be at least 1')
    session = Session(args.control_port)
    settings = {'A': json.loads(args.a), 'B': json.loads(args.b)}
    began_with = session.call('GET', '/v1/web/recompiler').get('switches')
    standins_began = session.call('GET', '/v1/debug/standins').get('enabled') if any('standins' in v for v in settings.values()) else None
    if began_with is None:
        print('this build does not say what its switches are: a misspelt name cannot be told', flush=True)

    def flip(setting):
        setting = dict(setting)
        if 'standins' in setting:
            wanted = bool(setting.pop('standins'))
            if session.call('PATCH', '/v1/debug/standins', {'enabled': wanted}).get('enabled') != wanted:
                raise SystemExit('the stand-ins\' switch did not take')
            if not setting:
                # Nothing of the recompiler's changes: what is compiled stays.
                return session.call('GET', '/v1/web/recompiler')
        answer = session.call('PUT', '/v1/web/recompiler', dict(setting, again=True))
        for name, value in setting.items():
            now = (answer.get('switches') or {}).get(name)
            if now is not None and now != value:
                raise SystemExit(f'"{name}" was set to {value!r} and reads {now!r}')
        return answer

    if args.slow:
        session.call('PATCH', '/v1/web/slow', {'factor': args.slow})
    rows = {'A': [], 'B': []}
    try:
        for round_number in range(args.rounds):
            for side in ('A', 'B'):
                flipped = flip(settings[side])
                time.sleep(args.settle)
                before = session.call('GET', '/v1/web/diag')
                time.sleep(args.window)
                row = window(before, session.call('GET', '/v1/web/diag'))
                # What compiling everything anew under this setting took, from the flip to the window's start.
                settled = before['speed'].get('recompiler', {})
                row['recompileMs'] = round((settled.get('compileUs', 0) - flipped.get('compileUs', 0)) / 1000)
                row['recompileKB'] = round((settled.get('moduleBytes', 0) - flipped.get('moduleBytes', 0)) / 1024)
                row['recompileRegions'] = round(settled.get('regions', 0) - flipped.get('regions', 0))
                rows[side].append(row)
                print(f'round {round_number + 1} {side}: mipsCode {row["mipsCode"]:7.1f}  mipsAll {row["mipsAll"]:7.1f}  busy {row["busy"]:.3f}  fps {row["fps"]:5.1f}  '
                      f'compiled {row["compiled"]:.3f}; compiled anew: {row["recompileRegions"]} functions, {row["recompileKB"]} KB in '
                      f'{row["recompileMs"]} ms', flush=True)
    finally:
        if args.slow:
            session.call('PATCH', '/v1/web/slow', {'factor': 1})
        if standins_began is not None:
            session.call('PATCH', '/v1/debug/standins', {'enabled': standins_began})
        if began_with:
            touched = {name: began_with[name] for name in {**settings['A'], **settings['B']} if name in began_with}
            if touched:
                session.call('PUT', '/v1/web/recompiler', dict(touched, again=True))
        if args.out:
            with open(args.out, 'w') as file:
                json.dump({'settings': settings, 'windows': rows, 'slow': args.slow or 1,
                           'medians': {side: statistics.median(row['mipsCode'] for row in rows[side]) if rows[side] else None for side in rows},
                           'mediansAll': {side: statistics.median(row['mipsAll'] for row in rows[side]) if rows[side] else None for side in rows},
                           'fps': {side: statistics.median(row['fps'] for row in rows[side]) if rows[side] else None for side in rows}},
                          file, indent=1)

    if not rows['A'] or not rows['B']:
        raise SystemExit('no window was measured on both sides')
    medians = {side: statistics.median(row['mipsCode'] for row in rows[side]) for side in rows}
    busy = {side: statistics.median(row['busy'] for row in rows[side]) for side in rows}
    every = {side: statistics.median(row['mipsAll'] for row in rows[side]) for side in rows}
    frames = {side: statistics.median(row['fps'] for row in rows[side]) for side in rows}
    for side in ('A', 'B'):
        print(f'{side} {json.dumps(settings[side])}: mipsCode {[row["mipsCode"] for row in rows[side]]}, median {medians[side]:.1f}; '
              f'mipsAll {[row["mipsAll"] for row in rows[side]]}, median {every[side]:.1f}; busy {busy[side]:.3f}, fps {frames[side]:.1f}')
    if every['A'] > 0:
        print(f'B over A: {100 * (every["B"] / every["A"] - 1):+.1f}% mipsAll, {100 * (frames["B"] / max(frames["A"], 1e-9) - 1):+.1f}% frames')
    if medians['A'] > 0:
        print(f'B over A: {100 * (medians["B"] / medians["A"] - 1):+.1f}% mipsCode')
    else:
        print('B over A: nothing to say, the guest ran no code in A\'s windows (did the game stop?)')


if __name__ == '__main__':
    main()
