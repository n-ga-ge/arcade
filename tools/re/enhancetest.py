#!/usr/bin/env python3
"""Prove an enhancement profile: what it captures, drawn at 4x and scaled back, must be the game's own picture.

    python3 -I tools/re/enhancetest.py --game SLUG --out DIR [--profile FILE] [--scale 4]
                                       [--control-port 8091] [--boot --port 8080] [--keys "ok,ok"]

It needs the game running where its 3D is on screen, in a session of
tools/web/explore.mjs. With --boot it starts that session itself (the dev
server must be running on --port), replays the catalogue's test script and
quits it at the end; --keys presses more keys after the script.

The profile is --profile, or catalog/enhance/<engine>.json for the engine the
game's catalogue entry names (`enhance.engine`).

It loads the profile, waits for captured frames, pauses the game, takes the
last captured frame, its textures and the emulator's own screenshot, and
writes to DIR:

    guest.png      what the game drew (176x208)
    render-Nx.png  the captured triangles drawn at N times that
    render-1x.png  that picture scaled back down
    frame.json, texture-<n>.png   what was captured

and compares render-1x with guest where the triangles cover the picture.
It passes when they cover at least --min-cover of the screen (default 0.15)
Where the game draws its own 2D over the 3D (a status bar, a HUD), the
comparison counts that 2D against the triangles; leave such rectangles out
with --exclude X,Y,W,H in guest pixels (repeatable), and say so where the
result is reported.

and differ by at most --max-diff per colour channel on average (default 24
of 255; the guest shows 4 bits a channel and its rasteriser rounds its own
way, so a correct profile lands around 5 to 15).

A pass means the geometry, textures and colours are read correctly. Look at
render-Nx.png all the same: the number cannot see a missing blend mode on a
small object, or what is wrong only at the higher resolution.

With --layer N it proves something else: that the picture the emulator shows
with the GPU layer on at N times the size and the game's own rasteriser
skipped is the game's own picture. N = 1 is the speed mode, which a game's
entry may only allow ("enhance": { "speed": true }) when this passes and the
picture was looked at in play. It takes the emulator's screenshot (which
stays 176x208, the layer's picture scaled down into it) three times in a
row, the game paused for each: with the layer off, on, and off again. It
writes

    layer-own.png, layer-own-after.png   the game's own picture, before and after
    layer-Nx.png                         the layer's
    layer-diff.png                       where the layer's differs from the nearer of the two, four times as bright

and passes when the layer's picture differs from the nearer of the game's
own two by at most --max-diff on average over the whole screen (--exclude
applies), has no pixel in the key colour that the game's own has not, and
the layer did draw. The scene moves between the three screenshots: the
difference between the game's own two says by how much, and a scene that
stands still makes the number mean the most.

Exit status: 0 pass, 1 fail, 2 could not run.
"""
import argparse
import json
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))
import dbg  # noqa: E402
import render  # noqa: E402


def fail(message, code=2):
    print(message)
    sys.exit(code)


def answer(port, path, timeout=30):
    with urllib.request.urlopen(f'http://127.0.0.1:{port}{path}', timeout=timeout) as res:
        return res.read().decode()


def boot(args, out):
    log = open(out / 'explore.log', 'w')
    process = subprocess.Popen(['node', str(ROOT / 'tools' / 'web' / 'explore.mjs'), '--game', args.game, '--script',
                                '--port', str(args.port), '--control-port', str(args.control_port),
                                '--out', str(out / 'explore')], stdout=log, stderr=subprocess.STDOUT)
    deadline = time.time() + 600
    while time.time() < deadline:
        if process.poll() is not None:
            fail(f'explore.mjs stopped; see {out / "explore.log"}')
        try:
            answer(args.control_port, '/status', 5)
            return process
        except OSError:
            time.sleep(2)
    process.kill()
    fail('the game did not start within ten minutes')


def is_key(rgba, at):
    return rgba[at] > 240 and rgba[at + 1] < 16 and rgba[at + 2] > 240


def layer_proof(session, args, out):
    """The layer's picture at --layer times the size against the game's own. Returns True on a pass."""
    def own_picture(name):
        session.call('PATCH', '/v1/enhance', {'scale': 0})
        time.sleep(0.8)
        session.call('POST', '/v1/emulator/pause')
        time.sleep(0.3)
        try:
            shot = session.screenshot()
        finally:
            session.call('POST', '/v1/emulator/resume')
        (out / name).write_bytes(shot)
        return dbg.read_png(shot)

    width, height, before = own_picture('layer-own.png')
    excluded = excluded_pixels(args.exclude, width, height)

    # A few pictures drawn by the layer, with the game's own drawing skipped
    # and keyed in them, before one is looked at: the first ones after the
    # switch still show what the game drew itself.
    start = session.call('PATCH', '/v1/enhance', {'scale': args.layer})
    deadline = time.time() + 20
    status = start
    while time.time() < deadline:
        time.sleep(0.3)
        status = session.call('GET', '/v1/enhance')
        if status['composed'] >= start['composed'] + 4 and status.get('keyPixels', 0) > start.get('keyPixels', 0):
            break
    session.call('POST', '/v1/emulator/pause')
    time.sleep(0.3)
    try:
        shot = session.screenshot()
        status = session.call('GET', '/v1/enhance')
    finally:
        session.call('POST', '/v1/emulator/resume')
    (out / f'layer-{args.layer}x.png').write_bytes(shot)
    lw, lh, layered = dbg.read_png(shot)

    aw, ah, after = own_picture('layer-own-after.png')
    if (lw, lh) != (width, height) or (aw, ah) != (width, height):
        fail(f'the screenshots differ in size: {width}x{height}, {lw}x{lh}, {aw}x{ah}')

    count = 0
    sums = {'before': 0, 'after': 0, 'scene': 0}
    keyed = 0
    diff = bytearray(width * height * 4)
    for at in range(0, width * height * 4, 4):
        diff[at + 3] = 255
        if excluded[at // 4]:
            continue
        count += 1
        to_before = sum(abs(layered[at + c] - before[at + c]) for c in range(3))
        to_after = sum(abs(layered[at + c] - after[at + c]) for c in range(3))
        sums['before'] += to_before
        sums['after'] += to_after
        sums['scene'] += sum(abs(before[at + c] - after[at + c]) for c in range(3))
        nearer = before if to_before <= to_after else after
        for c in range(3):
            diff[at + c] = min(255, 4 * abs(layered[at + c] - nearer[at + c]))
        if is_key(layered, at) and not is_key(before, at) and not is_key(after, at):
            keyed += 1
    dbg.write_png(out / 'layer-diff.png', width, height, bytes(diff))

    count = max(count, 1)
    differs = min(sums['before'], sums['after']) / (3 * count)
    scene = sums['scene'] / (3 * count)
    drew = status['composed'] - start['composed']
    replaced = status.get('replace') and status.get('scale') == args.layer
    print(f'{args.game}: the layer at {args.layer}x drew {drew} pictures ({status.get("triangles", 0)} triangles in the last frame, '
          f'{status.get("keyPixels", 0) - start.get("keyPixels", 0)} pixels keyed)')
    print(f'its picture differs from the game\'s own by {differs:.1f} of 255 (at most {args.max_diff:g}); '
          f'the game\'s own two differ by {scene:.1f}; {keyed} pixels in the key colour'
          + (f'; leaving out {"; ".join(args.exclude)}' if args.exclude else ''))
    print(f'pictures in {out}: layer-own.png, layer-{args.layer}x.png, layer-own-after.png, layer-diff.png')
    problems = []
    if status.get('layerFailed'):
        problems.append('the layer could not draw (layerFailed)')
    if not replaced:
        problems.append(f'the emulator did not take the scale (it says {status.get("scale")}, replace {status.get("replace")})')
    if drew < 4:
        problems.append(f'the layer drew {drew} pictures in 20 s: what was compared is not its picture')
    if status.get('keyPixels', 0) <= start.get('keyPixels', 0):
        problems.append('nothing of the game\'s own drawing was skipped and keyed: the picture is the game\'s own')
    if differs > args.max_diff:
        problems.append('the pictures differ too much')
    if keyed:
        problems.append('the key colour shows')
    for problem in problems:
        print(f'  {problem}')
    return not problems


def excluded_pixels(specs, width, height):
    """The mask of --exclude: one byte per pixel, set where it is left out."""
    mask = bytearray(width * height)
    for spec in specs:
        try:
            x, y, w, h = (int(v) for v in spec.split(','))
        except ValueError:
            fail(f'--exclude takes X,Y,W,H, not {spec}')
        for row in range(max(0, y), min(height, y + h)):
            for col in range(max(0, x), min(width, x + w)):
                mask[row * width + col] = 1
    return mask


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--game', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--profile')
    parser.add_argument('--scale', type=int, default=4)
    parser.add_argument('--layer', type=int, choices=range(1, 9), metavar='N',
                        help='compare the GPU layer\'s picture at N times the size with the game\'s own (1: the speed mode)')
    parser.add_argument('--control-port', type=int, default=8091)
    parser.add_argument('--boot', action='store_true')
    parser.add_argument('--port', type=int, default=8080)
    parser.add_argument('--keys', default='')
    parser.add_argument('--min-cover', type=float, default=0.15)
    parser.add_argument('--max-diff', type=float, default=24)
    parser.add_argument('--exclude', action='append', default=[],
                        help='X,Y,W,H in guest pixels: leave this rectangle out of the comparison (repeatable)')
    args = parser.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    profile = args.profile
    if not profile:
        entry = json.loads((ROOT / 'catalog' / 'games' / f'{args.game}.json').read_text())
        engine = (entry.get('enhance') or {}).get('engine')
        if not engine:
            fail(f'{args.game} names no enhancement engine in its catalogue entry; pass --profile FILE')
        profile = ROOT / 'catalog' / 'enhance' / f'{engine}.json'

    process = boot(args, out) if args.boot else None
    session = dbg.Session(args.control_port)
    try:
        for key in filter(None, args.keys.split(',')):
            answer(args.control_port, f'/key?name={key.strip()}&hold=300&wait=1200')

        status = session.call('PUT', '/v1/enhance/profile', json.loads(Path(profile).read_text()))
        if not status['active']:
            names = ', '.join(sorted({seg['name'] + ' ' + seg['hash'] for seg in session.segments()}))
            fail(f'the profile matches no loaded code. It names: '
                 f'{", ".join(sorted({hook["image"] for hook in status["hooks"]}))}; loaded: {names}', 1)

        before = status['frames']
        deadline = time.time() + 30
        while time.time() < deadline:
            time.sleep(1)
            status = session.call('GET', '/v1/enhance')
            if status['frames'] >= before + 3 and status['triangles']:
                break
        else:
            hits = ', '.join(f'{hook["do"]}@{hook["at"]}: {hook["hits"]} hits, {hook["faults"]} faults' for hook in status['hooks'])
            fail(f'no frame with triangles in 30 s ({status["frames"] - before} frames). {hits}', 1)

        if args.layer:
            passed = layer_proof(session, args, out)
            print('PASS' if passed else 'FAIL')
            sys.exit(0 if passed else 1)

        # A paused game keeps its last frame on screen and in memory.
        session.call('POST', '/v1/emulator/pause')
        time.sleep(0.5)
        try:
            frame = session.call('GET', '/v1/enhance/frame')
            textures = {}
            for index in range(len(frame['textures'])):
                status_code, data = session.raw('GET', f'/v1/enhance/texture?index={index}')
                if status_code < 400:
                    import struct
                    tw, th = struct.unpack_from('<II', data, 0)
                    textures[index] = (tw, th, data[8:])
                    dbg.write_png(out / f'texture-{index}.png', tw, th, data[8:])
                else:
                    print(f'texture {index} could not be read: {data.decode("latin1")[:120]}')
            shot = session.screenshot()
            final = session.call('GET', '/v1/enhance')
        finally:
            session.call('POST', '/v1/emulator/resume')
    finally:
        if process:
            try:
                answer(args.control_port, '/quit', 10)
            except OSError:
                process.kill()

    (out / 'frame.json').write_text(json.dumps(frame))
    (out / 'guest.png').write_bytes(shot)
    gw, gh, guest = dbg.read_png(shot)
    if (gw, gh) != (frame['width'], frame['height']):
        fail(f'the screenshot is {gw}x{gh} but the profile\'s viewport is {frame["width"]}x{frame["height"]}')

    started = time.time()
    width, height, rgba, coverage = render.render(frame, textures, args.scale)
    dbg.write_png(out / f'render-{args.scale}x.png', width, height, rgba)
    sw, sh, small, covered = render.shrink(width, height, rgba, coverage, args.scale)
    dbg.write_png(out / 'render-1x.png', sw, sh, small)
    # The GPU layer keys only inside the frame's target, so the 3D never shows outside it
    # (the black bars around a view smaller than the screen): those pixels are not compared.
    target = frame.get('target') or {}
    tw, th = int(target.get('width') or sw), int(target.get('height') or sh)
    if tw < sw or th < sh:
        covered = bytearray(on and (at % sw) < tw and (at // sw) < th for at, on in enumerate(covered))
    for spec in args.exclude:
        try:
            x, y, w, h = (int(v) for v in spec.split(','))
        except ValueError:
            fail(f'--exclude takes X,Y,W,H, not {spec}')
        for row in range(max(0, y), min(sh, y + h)):
            for col in range(max(0, x), min(sw, x + w)):
                covered[row * sw + col] = 0
    cover, diff = render.compare(small, guest, covered)

    triangles = len(frame['vertices']) // (3 * render.stride_of(frame))
    faults = sum(hook['faults'] for hook in final['hooks'])
    print(f'{args.game}: frame {frame["frame"]}, {triangles} triangles in {len(frame["draws"])} draws, '
          f'{len(textures)}/{len(frame["textures"])} textures read, {faults} faults, '
          f'drawn in {time.time() - started:.1f} s')
    print(f'covers {100 * cover:.1f}% of the screen (needs {100 * args.min_cover:.0f}%), '
          f'differs by {diff:.1f} of 255 there (at most {args.max_diff:g})'
          + (f', leaving out {"; ".join(args.exclude)}' if args.exclude else ''))
    print(f'pictures in {out}: guest.png, render-{args.scale}x.png, render-1x.png')
    passed = cover >= args.min_cover and diff <= args.max_diff
    print('PASS' if passed else 'FAIL')
    sys.exit(0 if passed else 1)


if __name__ == '__main__':
    main()
