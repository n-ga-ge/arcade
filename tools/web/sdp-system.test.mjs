// The fork's test of the service record an N-Gage has of its own
// (docs/multiplayer.md, "Service discovery"): node --test tools/web/sdp-system.test.mjs
// (or npm test).
//
// That part of the emulator is C++ that needs nothing else of it, and its test
// is a program beside it. This compiles the two with the machine's own C++
// compiler and runs the result. Where the fork is not checked out (a git
// worktree) or no compiler is installed, the test is skipped and says so.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SERVICES = path.join(ROOT, 'eka2l1', 'src', 'emu', 'services');
const SOURCES = ['sdp_system.cpp', 'sdp_system_test.cpp'].map((name) => path.join(SERVICES, 'src', 'bluetooth', 'protocols', 'web', name));

const compiler = () => [process.env.CXX, 'c++', 'g++', 'clang++'].find((name) => name && spawnSync(name, ['--version']).status === 0);

test('the phone\'s own service record answers as the phone\'s SDP server does', (t) => {
  if (!SOURCES.every((file) => fs.existsSync(file))) {
    t.skip('the eka2l1 submodule is not checked out here');
    return;
  }
  const cxx = compiler();
  if (!cxx) {
    t.skip('no C++ compiler on this machine (c++, g++, clang++ or $CXX)');
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdp-system-'));
  try {
    const program = path.join(dir, 'sdp_system_test');
    const built = spawnSync(cxx, ['-std=c++17', '-I', path.join(SERVICES, 'include'), ...SOURCES, '-o', program], { encoding: 'utf8' });
    assert.equal(built.status, 0, `${cxx} could not compile the test:\n${built.stderr}`);
    const run = spawnSync(program, [], { encoding: 'utf8' });
    if (run.error) {
      // A compiler for another machine ($CXX set for a cross build).
      t.skip(`${cxx} made a program this machine cannot run (${run.error.code})`);
      return;
    }
    assert.equal(run.status, 0, `the test failed:\n${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /^\d+ checks, 0 failed$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
