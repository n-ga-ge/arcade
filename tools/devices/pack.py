#!/usr/bin/env python3
"""Pack an installed phone firmware into the zip the player installs as a device.

  python3 -I tools/devices/pack.py --data DIR [--code CODE] [--out FILE] [--full]
  python3 -I tools/devices/pack.py --zip FILE --out FILE      pack a device zip again (e.g. one made with --full)
  python3 -I tools/devices/pack.py --self-test

--data is the data folder tools/devices/install.py installed a firmware into;
--code is the firmware code, the name of its folders there (e.g. rm-409). Without --code, the one device in the
folder's devices.yml is packed. The zip (default testdata/devices/<code>.zip of
the main checkout) holds the layout the fork's archive install calls a data
dump (loader::install_archive, POST /v1/devices {"archive": path}):

  data/roms/<code>/...       SYM.ROM, the firmware's ROM image
  data/drives/z/<code>/...   drive Z, unpacked from the ROFS images
  data/drives/c/...          drive C, only when the install put files there and
                             devices.yml lists no other device (drive C is shared)

devices.yml is left out: the archive install reads the device's name from
drive Z, as the firmware install did. The player's install ignores drive C
today; it is kept so the zip carries everything the firmware installed.

**Stubs.** A firmware install writes every file of the ROM image a second
time, on drive Z: on the Nokia 5320 2,850 programs, 69 MB of the 187 MB,
each byte for byte what SYM.ROM holds for it. The emulator never reads those
copies (a file the ROM image lists is read from the image), it only needs
them to be there: for a directory listing, and for the UIDs a listing by UID
reads from a file's first sixteen bytes. So a file of drive Z that the ROM
image's own directory lists under the same path, with the same size and the
same bytes, is packed as its first 120 bytes (a ROM image's header), unless
it is no longer than 256. The fork's ROM drive tells such a stub from
another version of a program by its being short and being the ROM's own
first bytes (`rom_file_system::is_rom_stub`, web build): a build older than
that rule cannot start a phone from a zip with stubs. --full packs every
file whole, as before.

The zip is reproducible: entries sorted by path, no folder entries, a fixed
timestamp (2009-01-01) and mode, deflate at level 6. The same data folder
gives the same bytes with the same zlib (another zlib may compress differently). The script prints the zip's size and SHA-256.

Firmware is copyrighted: the data folder and the zip stay in testdata/ or
private/ and never enter the repository.
"""
import argparse
import hashlib
import os
import re
import shutil
import struct
import sys
import tempfile
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATE = (2009, 1, 1, 0, 0, 0)
LEVEL = 6
STUB = 0x78  # what is kept of a file the ROM image holds: a ROM image's header
STUB_MAX = 256  # the longest file the fork's ROM drive takes for a stub; nothing this short is cut
ROM_DIRECTORY = 0x10  # a ROM entry's attribute: a directory


def main_checkout():
    """The checkout that holds testdata/: this one, or the main one of a worktree."""
    env = os.environ.get("ARCADE_MAIN")
    if env:
        return env
    git = os.path.join(ROOT, ".git")
    if os.path.isfile(git):  # a worktree: ".git" is a file pointing into <main>/.git/worktrees/<name>
        with open(git) as fh:
            target = fh.read().strip().removeprefix("gitdir:").strip()
        marker = os.sep + ".git" + os.sep
        if marker in target:
            return target.split(marker)[0]
    return ROOT


def installed_codes(data):
    """The firmware codes devices.yml lists (its top-level keys), less those marked for deletion."""
    path = os.path.join(data, "devices.yml")
    if not os.path.isfile(path):
        return []
    with open(path, encoding="utf-8") as fh:
        blocks = re.split(r"^(?=[^\s#])", fh.read(), flags=re.M)
    return [m.group(1).strip().strip("'\"") for block in blocks
            if (m := re.match(r"([^:]*):\s*$", block, re.M))
            and not re.search(r"^\s+pending-deletion:\s*true\b", block, re.M)]


def walk(folder, prefix):
    """Map of path-in-zip -> file on disk for every file under folder."""
    files = {}
    for current, dirs, names in os.walk(folder):
        dirs.sort()
        for name in sorted(names):
            path = os.path.join(current, name)
            if not os.path.isfile(path):
                continue
            files[prefix + os.path.relpath(path, folder).replace(os.sep, "/")] = path
    return files


def collect(data, code):
    """Map of path-in-zip -> file on disk, in the archive install's layout."""
    rom = os.path.join(data, "roms", code)
    drive_z = os.path.join(data, "drives", "z", code)
    drive_c = os.path.join(data, "drives", "c")
    if not os.path.isfile(os.path.join(rom, "SYM.ROM")):
        raise ValueError(f"no roms/{code}/SYM.ROM in {data}")
    if not os.path.isdir(drive_z):
        raise ValueError(f"no drives/z/{code}/ in {data}")
    files = walk(rom, f"data/roms/{code}/")
    z_files = walk(drive_z, f"data/drives/z/{code}/")
    if not z_files:
        raise ValueError(f"drives/z/{code}/ in {data} is empty")
    files.update(z_files)
    c_files = walk(drive_c, "data/drives/c/") if os.path.isdir(drive_c) else {}
    others = [other for other in installed_codes(data) if other.lower() != code]
    if c_files and others:
        # Drive C is shared by the folder's devices: it is not this firmware's alone.
        print(f"pack.py: drive C left out, it is shared with {', '.join(others)}", file=sys.stderr)
    else:
        files.update(c_files)
    return files


def rom_directory(image):
    """Every file the ROM image's own directory lists: path (lower case, "/") -> (offset in the image, size).

    The walk of the fork's loader (loader/src/rom.cpp), from the first root
    directory, which is the one its ROM drive looks files up in. A ROM image
    this cannot read gives an empty map, and then nothing becomes a stub.
    """
    entries = {}
    try:
        base, _, root_list = struct.unpack_from("<III", image, 0x8C)
        count, = struct.unpack_from("<I", image, root_list - base)
        if count < 1:
            return {}
        _, root = struct.unpack_from("<II", image, root_list - base + 4)

        def walk(at, prefix, depth):
            if depth > 32:
                raise ValueError("the ROM directory is nested too deep")
            size, = struct.unpack_from("<I", image, at)
            pos = at + 4
            while pos - at < size:
                length, address, attrib, name_len = struct.unpack_from("<IIBB", image, pos)
                pos += 10
                name = image[pos:pos + 2 * name_len].decode("utf-16-le").lower()
                pos += 2 * name_len
                if pos % 4:
                    pos += 2
                if attrib & ROM_DIRECTORY:
                    walk(address - base, prefix + name + "/", depth + 1)
                elif 0 <= address - base and address - base + length <= len(image):
                    entries[prefix + name] = (address - base, length)

        walk(root - base, "", 0)
    except (struct.error, UnicodeDecodeError, ValueError, RecursionError):
        return {}
    return entries


def stubs(files, code):
    """Map of path-in-zip -> the bytes to pack in place of the file: the files of drive Z the ROM image holds."""
    with open(files[f"data/roms/{code}/SYM.ROM"], "rb") as fh:
        image = fh.read()
    listed = rom_directory(image)
    prefix = f"data/drives/z/{code}/"
    cut = {}
    for inside, path in files.items():
        entry = listed.get(inside[len(prefix):].lower()) if inside.startswith(prefix) else None
        if not entry or entry[1] <= STUB_MAX or os.path.getsize(path) != entry[1]:
            continue
        with open(path, "rb") as fh:
            content = fh.read()
        if content == image[entry[0]:entry[0] + entry[1]]:
            cut[inside] = content[:STUB]
    return cut


def write_zip(files, target, contents=None):
    """Write the zip atomically; same files, same bytes. `contents` has the bytes of the entries not packed whole."""
    os.makedirs(os.path.dirname(os.path.abspath(target)), exist_ok=True)
    partial = target + ".part"
    try:
        add_files(files, partial, contents or {})
    except BaseException:
        if os.path.exists(partial):
            os.remove(partial)
        raise
    os.replace(partial, target)


def add_files(files, path, contents):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, compresslevel=LEVEL) as archive:
        for inside in sorted(files):
            info = zipfile.ZipInfo(inside, date_time=DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            info.file_size = len(contents[inside]) if inside in contents else os.path.getsize(files[inside])
            # A streamed entry takes its level from the ZipInfo, not from the ZipFile.
            try:
                info.compress_level = LEVEL
            except AttributeError:  # Python before 3.13
                info._compresslevel = LEVEL
            if inside in contents:
                with archive.open(info, "w") as sink:
                    sink.write(contents[inside])
                continue
            with open(files[inside], "rb") as source, archive.open(info, "w") as sink:
                shutil.copyfileobj(source, sink, 1 << 20)


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def pack(data, code, target, full=False):
    """Pack the device; returns the number of files, of stubs among them, and the bytes the stubs left out."""
    files = collect(data, code)
    cut = {} if full else stubs(files, code)
    write_zip(files, target, cut)
    return len(files), len(cut), sum(os.path.getsize(files[inside]) - len(cut[inside]) for inside in cut)


def unpacked(archive_path, folder):
    """Unpack a device zip into folder and return the data folder and the firmware code in it."""
    with zipfile.ZipFile(archive_path) as archive:
        for info in archive.infolist():
            parts = info.filename.split("/")
            if info.is_dir() or parts[0] != "data" or ".." in parts or info.filename.startswith("/"):
                continue
            path = os.path.join(folder, *parts)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with archive.open(info) as source, open(path, "wb") as sink:
                shutil.copyfileobj(source, sink, 1 << 20)
    data = os.path.join(folder, "data")
    codes = sorted(os.listdir(os.path.join(data, "roms"))) if os.path.isdir(os.path.join(data, "roms")) else []
    if len(codes) != 1:
        raise ValueError(f"{archive_path} holds {len(codes)} devices under data/roms/")
    return data, codes[0]


def self_test():
    """Pack a small fake data folder twice and check the bytes and the layout."""
    with tempfile.TemporaryDirectory(prefix="devices-pack-test-") as tmp:
        def make(root, with_c, order):
            entries = {
                "roms/ab-1/SYM.ROM": b"rom" * 1000,
                "drives/z/ab-1/sys/bin/euser.dll": b"dll" * 500,
                "drives/z/ab-1/resource/apps/b.rsc": b"b",
                "drives/z/ab-1/resource/apps/a.rsc": b"a",
                "drives/z/other/ignored.txt": b"another device",
                "roms/other/SYM.ROM": b"another rom",
                "devices.yml": b"AB-1:\n  firmcode: AB-1\n",
            }
            if with_c:
                entries["drives/c/data/settings.ini"] = b"x=1\n"
            os.makedirs(os.path.join(root, "drives", "c"), exist_ok=True)
            for i, name in enumerate(sorted(entries, reverse=order)):
                path = os.path.join(root, name)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "wb") as fh:
                    fh.write(entries[name])
                os.utime(path, (1_000_000 + i * 7919, 1_000_000 + i * 7919))
                os.chmod(path, 0o600 if i % 2 else 0o755)

        first, second, empty_c = (os.path.join(tmp, n) for n in ("one", "two", "three"))
        make(first, True, False)
        make(second, True, True)
        make(empty_c, False, False)
        assert installed_codes(first) == ["AB-1"], installed_codes(first)
        with open(os.path.join(empty_c, "devices.yml"), "w") as fh:
            fh.write("AB-1:\n  firmcode: AB-1\nOLD:\n  firmcode: OLD\n  pending-deletion: true\n")
        assert installed_codes(empty_c) == ["AB-1"], installed_codes(empty_c)
        zips = [os.path.join(tmp, n + ".zip") for n in ("one", "two", "three")]
        pack(first, "ab-1", zips[0])
        pack(second, "ab-1", zips[1])
        pack(empty_c, "ab-1", zips[2])
        assert sha256(zips[0]) == sha256(zips[1]), "same files gave different zips"
        with zipfile.ZipFile(zips[0]) as archive:
            names = archive.namelist()
            assert names == [
                "data/drives/c/data/settings.ini",
                "data/drives/z/ab-1/resource/apps/a.rsc",
                "data/drives/z/ab-1/resource/apps/b.rsc",
                "data/drives/z/ab-1/sys/bin/euser.dll",
                "data/roms/ab-1/SYM.ROM",
            ], names
            assert archive.read("data/roms/ab-1/SYM.ROM") == b"rom" * 1000
            assert archive.testzip() is None
            for info in archive.infolist():
                assert info.date_time == DATE and info.external_attr == 0o644 << 16, info
                assert info.compress_type == zipfile.ZIP_DEFLATED, info
        with zipfile.ZipFile(zips[2]) as archive:
            assert not any(n.startswith("data/drives/c/") for n in archive.namelist()), archive.namelist()
        try:
            pack(first, "missing", os.path.join(tmp, "missing.zip"))
        except ValueError:
            pass
        else:
            raise AssertionError("a missing device was packed")

        # Stubs: a ROM image with a directory of its own, and a drive Z that has its files again.
        base = 0x80000000

        def directory(at, entries):
            """A ROM directory at offset `at`: (name, address, size, attribute) each, padded as the loader reads it."""
            body = b""
            for name, address, size, attrib in entries:
                body += struct.pack("<IIBB", size, address, attrib, len(name)) + name.encode("utf-16-le")
                if (at + 4 + len(body)) % 4:
                    body += b"\0\0"
            return struct.pack("<I", 4 + len(body)) + body

        whole = bytes(range(256)) * 3  # 768 bytes: a program the image holds
        short = b"s" * 200             # one too short to be worth a stub
        image = bytearray(0x4000)
        struct.pack_into("<III", image, 0x8C, base, len(image), base + 0x100)
        struct.pack_into("<III", image, 0x100, 1, 0, base + 0x120)
        for at, entries in ((0x120, [("Sys", base + 0x200, 0, ROM_DIRECTORY)]),
                            (0x200, [("Bin", base + 0x300, 0, ROM_DIRECTORY)]),
                            (0x300, [("EUser.dll", base + 0x1000, len(whole), 0), ("small.dll", base + 0x2000, len(short), 0),
                                     ("other.dll", base + 0x3000, len(whole), 0), ("longer.dll", base + 0x1000, len(whole) - 1, 0)])):
            blob = directory(at, entries)
            image[at:at + len(blob)] = blob
        image[0x1000:0x1000 + len(whole)] = whole
        image[0x2000:0x2000 + len(short)] = short
        image[0x3000:0x3000 + len(whole)] = whole[::-1]
        assert rom_directory(bytes(image)) == {
            "sys/bin/euser.dll": (0x1000, len(whole)), "sys/bin/small.dll": (0x2000, len(short)),
            "sys/bin/other.dll": (0x3000, len(whole)), "sys/bin/longer.dll": (0x1000, len(whole) - 1)}, rom_directory(bytes(image))
        assert rom_directory(b"rom" * 1000) == {} and rom_directory(b"") == {}
        phone = os.path.join(tmp, "phone")
        on_z = {
            "sys/bin/euser.dll": whole,       # listed, the same bytes: a stub
            "sys/bin/small.dll": short,       # the same bytes, too short: whole
            "sys/bin/other.dll": whole,       # listed with that size, other bytes (a newer version from the ROFS): whole
            "sys/bin/longer.dll": whole,      # listed one byte shorter: whole
            "sys/bin/unlisted.dll": whole,    # the image has the bytes but lists no such file: whole
            "resource/apps/a.rsc": b"a" * 400,
        }
        for name, content in {"roms/ab-1/SYM.ROM": bytes(image), **{"drives/z/ab-1/" + n: c for n, c in on_z.items()}}.items():
            path = os.path.join(phone, name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "wb") as fh:
                fh.write(content)
        with_stubs, full_zip, again = (os.path.join(tmp, n + ".zip") for n in ("stubs", "full", "again"))
        assert pack(phone, "ab-1", with_stubs) == (7, 1, len(whole) - STUB), pack(phone, "ab-1", with_stubs)
        assert pack(phone, "ab-1", full_zip, full=True) == (7, 0, 0)
        with zipfile.ZipFile(with_stubs) as archive:
            for name, content in on_z.items():
                packed = archive.read("data/drives/z/ab-1/" + name)
                assert packed == (content[:STUB] if name == "sys/bin/euser.dll" else content), name
            assert archive.read("data/roms/ab-1/SYM.ROM") == bytes(image)
        with zipfile.ZipFile(full_zip) as archive:
            assert archive.read("data/drives/z/ab-1/sys/bin/euser.dll") == whole
        # A full zip packed again gives the zip with stubs, byte for byte; one with stubs stays as it is.
        for source in (full_zip, with_stubs):
            folder = os.path.join(tmp, "unpacked-" + os.path.basename(source))
            data, code = unpacked(source, folder)
            assert code == "ab-1", code
            pack(data, code, again)
            assert sha256(again) == sha256(with_stubs), source
    print("self-test passed")


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--data", help="the data folder the firmware was installed into")
    parser.add_argument("--zip", help="a device zip to pack again, in place of --data (needs --out)")
    parser.add_argument("--code", help="the firmware code (default: the one device in devices.yml)")
    parser.add_argument("--out", help="the zip to write (default: testdata/devices/<code>.zip)")
    parser.add_argument("--full", action="store_true",
                        help="pack the files of drive Z that the ROM image holds whole, not as stubs")
    parser.add_argument("--self-test", action="store_true", help="check the packer on a fake data folder")
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return
    if bool(args.data) == bool(args.zip):
        parser.error("one of --data and --zip is required")
    if args.zip and not args.out:
        parser.error("--zip needs --out")
    with tempfile.TemporaryDirectory(prefix="devices-pack-", dir=os.path.dirname(os.path.abspath(args.out))
                                     if args.zip else None) as scratch:
        try:
            if args.zip:
                data, code = unpacked(os.path.abspath(args.zip), scratch)
            else:
                data = os.path.abspath(args.data)
                code = args.code
                if not code:
                    codes = installed_codes(data)
                    if len(codes) != 1:
                        parser.error(f"devices.yml in {data} lists {len(codes)} devices ({', '.join(codes) or 'none'}): "
                                     "name one with --code")
                    code = codes[0]
            # The installer names the folders after the lowercased code.
            code = code.lower()
            target = args.out or os.path.join(main_checkout(), "testdata", "devices", code + ".zip")
            count, cut, saved = pack(data, code, target, args.full)
        except (ValueError, OSError, zipfile.BadZipFile) as error:
            print(f"pack.py: {error}", file=sys.stderr)
            sys.exit(1)
    print(f"{target}: {count} files, {os.path.getsize(target)} bytes, sha256 {sha256(target)}")
    if not args.full:
        print(f"{cut} files of drive Z are in the ROM image and were packed as stubs of {STUB} bytes ({saved} bytes left out)")


if __name__ == "__main__":
    main()
