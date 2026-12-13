// Differential test of the ARM to WebAssembly recompiler against the interpreter it
// replaces. Built for WebAssembly only and run under Node (difftest.sh).
//
// Every case is one guest program with one start state. It is run twice, on two
// processors with their own memory: once interpreted, once with the recompiler on. Each
// run is cut into the same time slices, and after every slice the two must agree on all
// sixteen registers, the status register, the number of instructions executed and the
// faults, system calls and hooks seen; at the end, on every byte of memory.
//
// The programs: random ARM and Thumb instruction streams (weighted towards what
// compilers emit, with raw random words mixed in so that the two also agree on what
// neither understands), loops, calls and returns, calls between ARM and Thumb, hooks,
// system calls that stop the processor, flip a flag or return to LR (as an EKA1 kernel
// makes them), the interpreter's bulk loop, a loop that rewrites a function it calls and
// says so with a system call that stands for IMB_Range, a routine that has a stand-in
// (host code that does its work, called from compiled code as from the interpreter),
// and the benchmark's guest program as a long run. The machine's data pages are scattered in host memory, and one
// of them may only be read (machine::at, machine::read_only).
//
// A program that jumps out of its code, or writes into it without saying so, is left
// out: there the two may rightly differ, because each reads the changed code at a
// different moment and nothing told them to throw their translations away.
#include <cpu/dyncom/arm_dyncom.h>
#include <cpu/dyncom/armstate.h>
#include <cpu/dyncom/standin.h>
#include <cpu/dyncom/wasmjit/wasmjit.h>

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "guest_arm.h"
#include "guest_thumb.h"

using namespace eka2l1;
using u8 = std::uint8_t;
using u16 = std::uint16_t;
using u32 = std::uint32_t;
using u64 = std::uint64_t;

static constexpr u32 BASE = 0x00400000, RAM_SIZE = 0x00400000, PAGE_BITS = 12, PAGE = 1u << PAGE_BITS;
// Random programs live in the first 256 KB: two pages of code, a data area, a stack.
static constexpr u32 SMALL_SIZE = 0x40000;
static constexpr u32 CODE = BASE, CODE_SIZE = 2 * PAGE;
static constexpr u32 DATA = BASE + 0x10000, DATA_SIZE = 0x20000;
static constexpr u32 STACK_TOP = BASE + 0x3C000;
static constexpr u32 READ_ONLY = DATA + 0x6000; // machine::read_only
// The system call a program makes after it wrote an instruction: the machine
// then tells the processor, as the kernel's IMB_Range does (R1: the address).
static constexpr u32 IMB_SWI = 0x0C;

struct rng {
    u64 s;
    explicit rng(u64 seed)
        : s(seed * 0x9E3779B97F4A7C15ull + 0x1234567ull) {
        next();
        next();
    }
    u32 next() {
        s ^= s >> 12;
        s ^= s << 25;
        s ^= s >> 27;
        return static_cast<u32>((s * 0x2545F4914F6CDD1Dull) >> 32);
    }
    u32 below(u32 n) {
        return n ? next() % n : 0;
    }
    bool chance(u32 percent) {
        return below(100) < percent;
    }
};

struct machine;

// LDREX and STREX need a monitor; this one is as simple as a single processor allows.
struct monitor final : arm::exclusive_monitor {
    machine *m = nullptr;
    bool held = false;
    u32 where = 0;

    template <typename T>
    T load(u32 addr);
    template <typename T>
    bool store(u32 addr, T value);

    std::uint8_t exclusive_read8(arm::core *, arm::address a) override { return load<u8>(a); }
    std::uint16_t exclusive_read16(arm::core *, arm::address a) override { return load<u16>(a); }
    std::uint32_t exclusive_read32(arm::core *, arm::address a) override { return load<u32>(a); }
    std::uint64_t exclusive_read64(arm::core *, arm::address a) override { return load<u64>(a); }
    void clear_exclusive() override { held = false; }
    bool exclusive_write8(arm::core *, arm::address a, std::uint8_t v) override { return store(a, v); }
    bool exclusive_write16(arm::core *, arm::address a, std::uint16_t v) override { return store(a, v); }
    bool exclusive_write32(arm::core *, arm::address a, std::uint32_t v) override { return store(a, v); }
    bool exclusive_write64(arm::core *, arm::address a, std::uint64_t v) override { return store(a, v); }
};

struct machine {
    std::vector<u8> ram;
    u32 limit = SMALL_SIZE; // bytes of `ram` the guest can reach
    monitor mon;
    std::unique_ptr<arm::dyncom_core> core;

    u64 faults = 0, syscalls = 0, hooks = 0, undefined = 0;
    u32 events = 0; // a hash of what the handlers were told, in order
    bool stopped = false; // a system call just stopped the processor
    u32 stop_every = 0; // a system call stops the processor every so many calls
    u32 hook_skip = 0; // a hook moves the PC on by this much, every other time
    bool calls_return = false; // a system call returns to LR, as an EKA1 kernel makes it do
    u32 imb_size = 8; // the bytes IMB_SWI names from R1 on

    // Where the host has a guest address. The guest's pages are not in a row
    // there, as they are not in the emulator: every second page of the data
    // lies in the upper half of `ram`. Code that takes one page's place for
    // another's (a page remembered from an earlier access) reads and writes
    // the wrong bytes here. An access that runs over the end of a page goes
    // on in the host's next bytes, as it does through the emulator's TLB.
    bool scattered() const {
        return limit <= RAM_SIZE / 2;
    }
    u32 at(u32 addr) const {
        const u32 off = addr - BASE;
        const bool up = scattered() && addr >= DATA && addr < DATA + DATA_SIZE && ((off >> PAGE_BITS) & 1);
        return up ? off + RAM_SIZE / 2 : off;
    }
    // One page of the data may only be read. The memory system refuses to
    // write it; the interpreter writes it all the same once the page is in
    // its TLB (a read put it there), because a hit asks for no permission.
    // The recompiler must do the one and the other at the same moments.
    static bool read_only(u32 addr) {
        return addr >= READ_ONLY && addr < READ_ONLY + PAGE;
    }
    // The same memory in the guest's order, for comparing two machines.
    bool same_memory(const machine &o) const {
        return !std::memcmp(ram.data(), o.ram.data(), limit)
            && (!scattered() || !std::memcmp(&ram[RAM_SIZE / 2], &o.ram[RAM_SIZE / 2], limit));
    }

    template <typename T>
    bool rd(u32 addr, T *out) {
        if (addr < BASE || addr - BASE > limit - sizeof(T)) return false;
        std::memcpy(out, &ram[at(addr)], sizeof(T));
        const u32 page = addr & ~(PAGE - 1);
        core->set_tlb_page(page, &ram[at(page)], read_only(addr) ? prot_read : prot_read_write_exec); // as the real memory system does
        return true;
    }
    template <typename T>
    bool wr(u32 addr, T *in) {
        if (addr < BASE || addr - BASE > limit - sizeof(T)) return false;
        if (read_only(addr) || read_only(addr + sizeof(T) - 1)) return false;
        std::memcpy(&ram[at(addr)], in, sizeof(T));
        const u32 page = addr & ~(PAGE - 1);
        core->set_tlb_page(page, &ram[at(page)], prot_read_write_exec);
        return true;
    }

    machine() {
        ram.assign(RAM_SIZE + 16, 0);
        mon.m = this;
        core = std::make_unique<arm::dyncom_core>(&mon, PAGE_BITS);
        core->read_8bit = [this](u32 a, u8 *v) { return rd(a, v); };
        core->read_16bit = [this](u32 a, u16 *v) { return rd(a, v); };
        core->read_32bit = [this](u32 a, u32 *v) { return rd(a, v); };
        core->read_64bit = [this](u32 a, u64 *v) { return rd(a, v); };
        core->read_code = [this](u32 a, u32 *v) { return rd(a, v); };
        core->write_8bit = [this](u32 a, u8 *v) { return wr(a, v); };
        core->write_16bit = [this](u32 a, u16 *v) { return wr(a, v); };
        core->write_32bit = [this](u32 a, u32 *v) { return wr(a, v); };
        core->write_64bit = [this](u32 a, u64 *v) { return wr(a, v); };
        core->exception_handler = [this](arm::exception_type t, u32 data) {
            faults++;
            if (t == arm::exception_type_undefined_inst) undefined++;
            events = events * 31 + static_cast<u32>(t) * 7 + data;
            return false;
        };
        core->system_call_handler = [this](u32 number) {
            if (number == IMB_SWI) core->imb_range(core->get_reg(1), imb_size);
            syscalls++;
            events = events * 31 + 0x51000000u + number;
            core->set_reg(0, core->get_reg(0) + number + 1);
            // Some calls change a flag, which the code after them must see.
            if (number & 4) core->set_cpsr(core->get_cpsr() ^ 0x20000000u);
            if (calls_return) {
                const u32 lr = core->get_reg(14);
                core->set_pc((lr & 1) ? (lr & ~1u) : (lr & ~3u)); // aligned for the state it returns to
                core->set_cpsr((core->get_cpsr() & ~0x20u) | ((lr & 1) << 5));
            }
            if (stop_every && syscalls % stop_every == 0) {
                stopped = true;
                core->stop();
            }
        };
        core->hook_handler = [this](u32 addr) {
            hooks++;
            events = events * 31 + 0x40000000u + addr;
            if (hook_skip && (hooks & 1)) core->set_pc(addr + hook_skip);
        };
    }
};

template <typename T>
T monitor::load(u32 addr) {
    T v{};
    m->rd(addr, &v);
    held = true;
    where = addr;
    return v;
}
template <typename T>
bool monitor::store(u32 addr, T value) {
    if (!held || where != addr) return false;
    held = false;
    return m->wr(addr, &value);
}

enum case_kind { KIND_WORKLOAD, KIND_ARM, KIND_THUMB, KIND_INTERWORKING, KIND_BULK, KIND_SMC, KIND_STANDIN, KIND_DIVISION, KIND_COUNT };
static const char *const KIND_NAMES[KIND_COUNT] = { "benchmark guest", "random ARM", "random Thumb", "ARM and Thumb", "bulk loop",
    "code that changes itself", "a routine with a stand-in", "the ARM runtime's division" };


struct test_case {
    case_kind kind = KIND_ARM;
    std::string what;
    bool thumb = false; // the instruction set execution starts in
    std::vector<u8> image; // loaded at BASE
    u32 limit = SMALL_SIZE;
    u32 code_end = CODE + CODE_SIZE; // execution must stay inside [BASE, code_end)
    u32 reg[16] = {};
    u32 flags = 0; // N, Z, C and V, in the status register's places
    std::vector<u32> slices;
    std::vector<u32> hook_addrs;
    u32 stop_every = 0, hook_skip = 0;
    bool calls_return = false; // machine::calls_return
    arm::wasmjit::settings tune;
    bool check_wild = true;
    bool bulk = false; // made for the interpreter's bulk loop step
    bool kernel_cpsr = false; // the status register as the kernel sets it up
    bool writes_code = false; // changes its code (and says so with IMB_SWI), which the first pass allows

    // Address spaces (process_setup). The slices are run in `spaces` address
    // spaces in turn, `space_run` slices in each, with the TLB emptied at
    // every change as the scheduler does it. All of them hold the same
    // program, so a case means the same with one address space and with
    // several; with `shared_code` the processor is told so, and may then use
    // in one what it compiled in another.
    u32 spaces = 1, space_run = 1;
    bool shared_code = false;
    // Where the code that is said to be mapped alike ends: at the end of the
    // code, or in the middle of it, so that a process has functions for all
    // processes and functions of its own side by side.
    u32 shared_end = 0;
    u32 imb_size = 8; // machine::imb_size
    // Before every so many slices the interpreter's translations start again,
    // as when their cache is full: the compiled functions may stay. 0: never.
    u32 restart_every = 0;
    // The hooks are placed before this slice and taken away again before
    // that one (0 and 0: there from the start and for good), as when a
    // profile is loaded into a running game: the code translated and
    // compiled without them, or with them, must go, and only that.
    u32 hooks_from = 0, hooks_until = 0;
    bool hooked(const u32 slice) const {
        return slice >= hooks_from && (!hooks_until || slice < hooks_until);
    }
};

struct snap {
    u32 reg[16];
    u32 cpsr;
    u32 executed;
    u32 events;
    u64 faults, syscalls, hooks;
};

static void load(machine &m, const test_case &c) {
    m.limit = c.limit;
    // With a few bytes past each end: an access that runs over the last page
    // through the TLB reaches them, and a case before may have left them unlike.
    std::memset(m.ram.data(), 0, std::min<std::size_t>(c.limit + 16, m.ram.size()));
    if (m.scattered()) std::memset(&m.ram[RAM_SIZE / 2], 0, std::min<std::size_t>(c.limit + 16, m.ram.size() - RAM_SIZE / 2));
    for (u32 off = 0; off < c.image.size(); off += PAGE) {
        std::memcpy(&m.ram[m.at(BASE + off)], &c.image[off], std::min<std::size_t>(PAGE, c.image.size() - off));
    }
    m.faults = m.syscalls = m.hooks = m.undefined = 0;
    m.events = 0;
    m.stop_every = c.stop_every;
    m.hook_skip = c.hook_skip;
    m.calls_return = c.calls_return;
    m.imb_size = c.imb_size;
    m.mon.held = false;
    m.core->reset_state_for_test(); // also throws the translations away and empties the TLB
    m.core->set_asid(1);
    if (c.shared_code) m.core->set_shared_ranges({ { BASE, c.shared_end - 1 } });
    else m.core->set_shared_ranges({});
    m.core->set_hooks(c.hooked(0) ? c.hook_addrs : std::vector<u32>{});
    for (int i = 0; i < 16; i++) m.core->set_reg(i, c.reg[i]);
    // The kernel starts a thread with the mode bits of its status register clear;
    // the interpreter keeps the mode elsewhere and stays in user mode.
    m.core->set_cpsr((c.kernel_cpsr ? 0 : 0x10) | (c.thumb ? 0x20 : 0) | c.flags);
}

static snap look(machine &m, u32 executed) {
    snap s{};
    for (int i = 0; i < 16; i++) s.reg[i] = m.core->get_reg(i);
    s.cpsr = m.core->get_cpsr();
    s.executed = executed;
    s.events = m.events;
    s.faults = m.faults;
    s.syscalls = m.syscalls;
    s.hooks = m.hooks;
    return s;
}

static bool same(const snap &a, const snap &b) {
    return !std::memcmp(a.reg, b.reg, sizeof(a.reg)) && a.cpsr == b.cpsr && a.executed == b.executed
        && a.events == b.events && a.faults == b.faults && a.syscalls == b.syscalls && a.hooks == b.hooks;
}

static bool g_verbose = false;

// What a caller of execute() does around every slice (the watched pass).
struct slice_watcher {
    std::function<void()> before;
    std::function<bool(std::size_t)> after; // false: stop, the case has failed
};

static std::vector<snap> execute(machine &m, const test_case &c, bool recompile, const slice_watcher *watcher = nullptr) {
    // The firmware's division is run as its own code on the interpreter's side,
    // with its stand-in off: that is what the other side's stand-in and the code
    // the recompiler writes out for it are held against.
    arm::standin::set_enabled(recompile || c.kind != KIND_DIVISION);
    arm::wasmjit::tune() = c.tune;
    // The interpreter alone forgets every translation when code changes or
    // a hook comes or goes, as it always did: what the recompiler's side
    // keeps of them (settings::forget_most) is held against that.
    if (!recompile) arm::wasmjit::tune().forget_most = 0;
    arm::wasmjit::set_enabled(recompile);
    load(m, c);
    std::vector<snap> trace;
    u32 index = 0;
    for (const u32 slice : c.slices) {
        if (c.spaces > 1 && index % c.space_run == 0) {
            // A thread of another process is switched to (kernel/src/scheduler.cpp).
            m.core->flush_tlb();
            m.core->set_asid(1 + (index / c.space_run) % c.spaces);
        }
        if (c.restart_every && index && index % c.restart_every == 0) m.core->restart_translations_for_test();
        if (index && c.hooked(index) != c.hooked(index - 1)) m.core->set_hooks(c.hooked(index) ? c.hook_addrs : std::vector<u32>{});
        index++;
        if (g_verbose) {
            std::printf("    %s: slice of %u from pc=%08x\n", recompile ? "recompiler" : "interpreter", slice, m.core->get_pc());
            std::fflush(stdout);
        }
        if (watcher) watcher->before();
        m.core->run(slice);
        trace.push_back(look(m, m.core->get_num_instruction_executed()));
        if (watcher && !watcher->after(trace.size() - 1)) break;
    }
    return trace;
}

// The first pass: one instruction at a time, cut into the same slices. It answers
// two questions. Does execution stay in the program, with the code what it was
// afterwards? And does the interpreter agree with itself: stepping and running blocks
// must come to the same state at the end of every slice, or the program's meaning
// depends on where the interpreter's blocks happen to start (an instruction that
// writes R15 on the side, which the interpreter does not take for a branch), and then
// the recompiler, which moves those starts, cannot be held to it.
static u64 g_base_r15 = 0; // cases left out for writing a base back into R15

static bool first_pass(machine &m, const test_case &c, std::vector<snap> &trace) {
    arm::standin::set_enabled(c.kind != KIND_DIVISION);
    arm::wasmjit::set_enabled(false);
    load(m, c);
    // The interpreter counts a hook as an instruction of its own, so a single step
    // onto a hooked address runs the hook and nothing else, every time. The hooks are
    // therefore done by hand here, the way the machine's handler does them.
    m.core->set_hooks({});

    // The interpreter keeps its translated blocks by address alone. Code that runs
    // one address as ARM and as Thumb gets whichever translation came first, and
    // which came first depends on where blocks happened to start.
    static std::vector<u8> mode_seen;
    mode_seen.assign((c.code_end - BASE) / 2, 0);

    u64 step_number = 0;
    u32 slice_index = 0;
    for (const u32 slice : c.slices) {
        const bool hooked = c.hooked(slice_index++);
        // The slice's budget as the interpreter keeps it: a system call takes what
        // was executed so far off it, and a stop ends it.
        u64 budget = slice;
        u64 count = 0;
        while (count < budget) {
            const u32 pc = m.core->get_pc();
            if (pc < BASE || pc >= c.code_end) return false;
            u8 &seen = mode_seen[(pc - BASE) / 2];
            const u8 mode = m.core->is_thumb_mode() ? 2 : 1;
            if (seen && seen != mode) return false;
            seen = mode;

            if (hooked && std::find(c.hook_addrs.begin(), c.hook_addrs.end(), pc) != c.hook_addrs.end()) {
                count++;
                m.hooks++;
                m.events = m.events * 31 + 0x40000000u + pc;
                if (c.hook_skip && (m.hooks & 1)) {
                    m.core->set_pc(pc + c.hook_skip);
                    continue;
                }
                if (count >= budget) break;
            }

            u32 w = 0;
            std::memcpy(&w, &m.ram[(pc & ~3u) - BASE], 4);
            // A coprocessor instruction made of random bits: the interpreter's VFP
            // block transfers index its register file with whatever the word says.
            if (!m.core->is_thumb_mode() && (((w >> 25) & 7) == 6 || ((w >> 24) & 15) == 14)) return false;
            // A load or store that writes its base back, with R15 for the base: the
            // interpreter then adds the instruction's length to what was written, and
            // where execution stops right after it (a slice of one instruction), R15 is
            // that sum when the instruction was translated in a block and the sum
            // aligned when it was translated alone. Which of the two it was depends on
            // where blocks began, which compiled code changes (it hands an instruction
            // it does not compile to the interpreter as the start of a block). The
            // comparison of stepping and blocks below does not see it, so by rule:
            if (!m.core->is_thumb_mode() && ((w >> 16) & 15) == 15) {
                const bool single = ((w >> 26) & 3) == 1 && !((w & (1u << 25)) && (w & 0x10)); // not the media instructions
                const bool misc = ((w >> 25) & 7) == 0 && (w & 0x90) == 0x90 && (w & 0x60) != 0;
                const bool multiple = ((w >> 25) & 7) == 4;
                const bool back = (single || misc) ? (!((w >> 24) & 1) || ((w >> 21) & 1)) : (multiple && ((w >> 21) & 1));
                if (back) {
                    g_base_r15++;
                    return false;
                }
            }
            if (g_verbose) {
                std::printf("    step %llu: pc=%08x word=%08x %s cpsr=%08x r7=%08x r13=%08x r14=%08x\n", (unsigned long long)step_number, pc, w,
                    m.core->is_thumb_mode() ? "T" : "A", m.core->get_cpsr(), m.core->get_reg(7), m.core->get_reg(13), m.core->get_reg(14));
                std::fflush(stdout);
            }
            step_number++;

            const u64 calls = m.syscalls;
            m.stopped = false;
            m.core->step();
            count++;
            if (m.syscalls != calls) budget = count >= budget ? 0 : budget - count;
            if (m.stopped) budget = 0;
        }
        trace.push_back(look(m, static_cast<u32>(count)));
    }

    const u32 code_bytes = c.code_end - BASE;
    return c.writes_code || !std::memcmp(m.ram.data(), c.image.data(), std::min<std::size_t>(code_bytes, c.image.size()));
}

static void print_snap(const char *name, const snap &s) {
    std::printf("  %-12s", name);
    for (int i = 0; i < 16; i++) std::printf(" r%d=%08x", i, s.reg[i]);
    std::printf(" cpsr=%08x executed=%u faults=%llu syscalls=%llu hooks=%llu events=%08x\n", s.cpsr, s.executed,
        (unsigned long long)s.faults, (unsigned long long)s.syscalls, (unsigned long long)s.hooks, s.events);
}

static void describe(const test_case &c) {
    std::printf("  case: %s, starts in %s at %08x, limit %x\n", c.what.c_str(), c.thumb ? "Thumb" : "ARM", c.reg[15], c.limit);
    std::printf("  settings: threshold %u, region %u instructions / %u blocks (%u copied), block %u, batch %u regions / %u bytes, one compilation in %u, %s\n",
        c.tune.threshold, c.tune.max_region_insts, c.tune.max_region_blocks, c.tune.max_copied_insts, c.tune.max_block_insts, c.tune.batch_regions,
        c.tune.batch_bytes, c.tune.defer_all_but_one_in ? c.tune.defer_all_but_one_in : 1, c.tune.link ? (c.tune.page_table ? "linked, page table" : "linked, TLB") : (c.tune.page_table ? "not linked, page table" : "not linked, TLB"));
    std::printf("  registers: %u, system calls %s%s\n", c.tune.registers, c.tune.system_calls ? "compiled" : "interpreted",
        c.calls_return ? ", returning to LR" : "");
    std::printf("  access groups %s (span %u, at least %u accesses, %s, span %u at the start), %s, branch hints %s, steps %s\n",
        c.tune.access_groups ? "on" : "off", c.tune.group_span, c.tune.group_least,
        c.tune.group_copies ? "blocks in two copies" : "each access asks its group", c.tune.copied_span,
        c.tune.aligned_test ? "one test for an aligned access" : "two tests for every access", c.tune.branch_hints ? "on" : "off",
        c.tune.direct_steps ? "with the room and the flags as arguments" : "through the state");
    std::printf("  after a stand-in %s, the division %s, shifts by a register %s, conditional instructions %s, late stores %s, self loops %s\n",
        c.tune.standin_returns ? "on at the caller" : "back through the block map", c.tune.written_out ? "written out" : "called",
        c.tune.short_shifts ? "short" : "through 64 bits",
        !c.tune.select_conditions ? "branches" : (c.tune.select_lone ? "selects on every condition" : "selects on the carry"),
        c.tune.late_stores ? "on" : "off", c.tune.self_loops ? "on" : "off");
    std::printf("  address spaces: %u, %u slices in each, code %s; functions %s, blocks %s, IMB of %u bytes forgets %s, translations start again every %u slices and functions %s\n",
        c.spaces, c.space_run, !c.shared_code ? "each its own" : (c.shared_end == c.code_end ? "mapped alike" : "mapped alike in part"), c.tune.share ? "shared" : "not shared", c.tune.adopt ? "adopt" : "do not adopt",
        c.imb_size, c.imb_size <= c.tune.forget_most ? "its own code" : "everything", c.restart_every, c.tune.keep_compiled ? "stay" : "go");
    std::printf("  start:");
    for (int i = 0; i < 16; i++) std::printf(" r%d=%08x", i, c.reg[i]);
    std::printf(" flags=%08x\n  slices:", c.flags);
    for (const u32 s : c.slices) std::printf(" %u", s);
    std::printf("\n  hooks (from slice %u, until slice %u):", c.hooks_from, c.hooks_until);
    for (const u32 h : c.hook_addrs) std::printf(" %08x", h);
    std::printf(" (skip %u), stop every %u system calls\n", c.hook_skip, c.stop_every);
    if (c.limit == SMALL_SIZE) {
        // The code, without the idle instructions that fill the rest of the page.
        std::size_t used = CODE_SIZE;
        while (used >= 8 && !std::memcmp(&c.image[used - 4], &c.image[used - 8], 4)) used -= 4;
        std::printf("  code (as words):");
        for (std::size_t i = 0; i < used; i += 4) {
            u32 w;
            std::memcpy(&w, &c.image[i], 4);
            if (i % 32 == 0) std::printf("\n    %08x:", static_cast<u32>(BASE + i));
            std::printf(" %08x", w);
        }
        std::printf("\n");
    }
}

// The scout takes the first pass. Every case starts from a processor reset in full,
// banked registers, mode and coprocessors included, so a case run alone behaves as it
// does in the sequence.
static machine *g_ref, *g_jit, *g_scout, *g_watch;
static u64 g_inconsistent = 0;
static u64 g_made[KIND_COUNT] = {}, g_compared[KIND_COUNT] = {};
static u64 g_run = 0, g_skipped = 0, g_undefined = 0, g_undefined_one_sided = 0, g_bulk_left_out = 0, g_bulk_cases = 0;

// The watched pass. The browser build lets a guest thread that waits by reading the clock
// in a loop rest, once it has proven that a turn of the loop changes nothing; for the
// proof the interpreter runs the turn with its stores watched (arm::core::watch_stores,
// the fork's common/webdiag/spin.h). Two things are held here, slice by slice:
//
//   - a watched run does exactly what the interpreter does unwatched: the same state
//     after every slice and the same memory at the end, with the page that may only be
//     read, the address spaces, the hooks and the code that changes itself;
//   - what the watch says of memory is so: memory that differs after a slice from what
//     it was before must have been reported changed, and a word the watch names must
//     hold something else than before.
//
// A watched run is at most WATCHED_MOST instructions long, so a case with a longer
// slice is left out. Two kinds end their slices elsewhere under the watch, with the
// same result. A routine with a stand-in runs its own code there, instruction by
// instruction, where the stand-in counts them all at once: such a case is not held to
// the interpreter's slices, but its stand-in must not have been asked at all (what a
// stand-in stores would not be seen), and the watch must still be right about memory.
// And the bulk loop step finds the cache empty and leaves the loop to the
// interpreter: those cases are left out.
static constexpr u32 WATCHED_MOST = 1u << 15;
static u64 g_watched = 0, g_watched_slices = 0, g_watch_long = 0, g_watch_unchanged = 0, g_watch_changed = 0, g_watch_named = 0;
static u64 g_watched_standin = 0;
static u64 g_standin_ran = 0, g_standin_declined = 0; // the made-up stand-in (fn_standin): calls it did, and calls it left to the routine

static bool watched_pass(const test_case &c, const std::vector<snap> &expect) {
    if (c.bulk) {
        return true;
    }
    const bool own_slices = c.kind == KIND_STANDIN;
    const u64 standin_asked = g_standin_ran + g_standin_declined;
    for (const u32 slice : c.slices) {
        if (slice > WATCHED_MOST) {
            g_watch_long++;
            return true;
        }
    }

    machine &m = *g_watch;
    const std::size_t reach = std::min<std::size_t>(c.limit + 16, m.ram.size());
    const bool scattered = c.limit <= RAM_SIZE / 2;
    const std::size_t upper = scattered ? std::min<std::size_t>(c.limit + 16, m.ram.size() - RAM_SIZE / 2) : 0;
    std::vector<u8> before(reach + upper);
    bool ok = true;

    slice_watcher watcher;
    watcher.before = [&] {
        m.core->watch_stores(true);
        m.core->stores_changed(true); // what was stored before this slice is forgotten
        std::memcpy(before.data(), m.ram.data(), reach);
        if (upper) std::memcpy(&before[reach], &m.ram[RAM_SIZE / 2], upper);
    };
    watcher.after = [&](const std::size_t index) {
        g_watched_slices++;
        if (!m.core->watching_stores()) {
            std::printf("MISMATCH: the watched pass did not watch\n");
            return ok = false;
        }
        if (!own_slices && !same(look(m, m.core->get_num_instruction_executed()), expect[index])) {
            std::printf("MISMATCH after slice %zu of %zu: a watched run is not the interpreter's\n", index + 1, expect.size());
            print_snap("interpreter", expect[index]);
            print_snap("watched", look(m, m.core->get_num_instruction_executed()));
            return ok = false;
        }
        arm::core::changed_word word;
        const bool said = m.core->stores_changed(false, &word);
        const bool differs = std::memcmp(before.data(), m.ram.data(), reach) || (upper && std::memcmp(&before[reach], &m.ram[RAM_SIZE / 2], upper));
        if (differs && !said) {
            std::printf("MISMATCH after slice %zu: memory changed and the watch did not see it\n", index + 1);
            return ok = false;
        }
        if (said && word.address) {
            // The word it names, as the guest reads it now and as it was.
            u32 was = 0;
            const u32 host = m.at(word.address);
            std::memcpy(&was, host >= RAM_SIZE / 2 && upper ? &before[reach + (host - RAM_SIZE / 2)] : &before[host], sizeof(was));
            if (was != word.was || word.now == word.was) {
                std::printf("MISMATCH after slice %zu: the watch names %08x as changed from %08x to %08x; it held %08x\n", index + 1, word.address, word.was,
                    word.now, was);
                return ok = false;
            }
            g_watch_named++;
        }
        (said ? g_watch_changed : g_watch_unchanged)++;
        return true;
    };

    execute(m, c, false, &watcher);
    m.core->watch_stores(false);
    if (ok && !own_slices && !m.same_memory(*g_ref)) {
        std::printf("MISMATCH in memory: a watched run left another memory than the interpreter\n");
        ok = false;
    }
    if (ok && g_standin_ran + g_standin_declined != standin_asked) {
        std::printf("MISMATCH: a stand-in was asked while the stores were watched\n");
        ok = false;
    }
    if (!ok) describe(c);
    (own_slices ? g_watched_standin : g_watched)++;
    return ok;
}

// True when the two runs agree (or the case does not qualify).
static bool check(const test_case &c) {
    if (g_verbose) describe(c);
    g_made[c.kind]++;
    std::vector<snap> stepped;
    if (c.check_wild && !first_pass(*g_scout, c, stepped)) {
        g_skipped++;
        return true;
    }
    const u64 bulk_start = arm::dyncom_loop_accel_bulk_iterations_for_test();
    const u64 attach_start = arm::dyncom_loop_accel_attaches_for_test();
    const std::vector<snap> expect = execute(*g_ref, c, false);
    const u64 bulk_ref = arm::dyncom_loop_accel_bulk_iterations_for_test() - bulk_start;
    const u64 attach_ref = arm::dyncom_loop_accel_attaches_for_test() - attach_start;
    const std::vector<snap> got = execute(*g_jit, c, true);
    const u64 bulk_jit = arm::dyncom_loop_accel_bulk_iterations_for_test() - bulk_start - bulk_ref;
    const u64 attach_jit = arm::dyncom_loop_accel_attaches_for_test() - attach_start - attach_ref;

    // The interpreter's bulk loop step counts one instruction more for every entry of
    // the loop's block and may run past the end of a slice, so with it the two runs
    // agree on the result and not on the count. A case made for it runs to its idle
    // loop in one slice and is compared there, and the step must have been taken with
    // the recompiler on as well (compiled code must not replace it). Any other
    // program that happens to contain such a loop is left out: when the step ran,
    // and also when the interpreter only put it in front of a block, because the
    // recompiler leaves such a loop's first block to the interpreter, which then
    // starts a block there (and counts the step) in a program where, alone, it
    // would have come to the loop in the middle of a longer block.
    if (c.bulk) {
        if (!bulk_ref || bulk_jit * 2 < bulk_ref) {
            std::printf("MISMATCH: the bulk loop step ran %llu iterations interpreted and %llu with the recompiler on\n",
                (unsigned long long)bulk_ref, (unsigned long long)bulk_jit);
            describe(c);
            return false;
        }
        g_bulk_cases++;
    } else if (bulk_ref || bulk_jit || attach_ref || attach_jit) {
        g_bulk_left_out++;
        return true;
    }

    if (c.check_wild && !c.bulk) {
        bool agrees = g_scout->same_memory(*g_ref);
        for (std::size_t i = 0; agrees && i < expect.size(); i++) agrees = same(stepped[i], expect[i]);
        if (!agrees) {
            g_inconsistent++;
            return true;
        }
    }

    // The interpreter reports an instruction it cannot decode when it translates the
    // block the instruction is in, which may be long before execution gets there, or
    // without it ever getting there; and where its blocks start depends on where the
    // slices ended and on what ran compiled. Such a program is left out.
    if (g_ref->undefined || g_jit->undefined) {
        g_undefined++;
        if (!g_ref->undefined) g_undefined_one_sided++;
        return true;
    }
    g_run++;
    g_compared[c.kind]++;

    for (std::size_t i = 0; i < expect.size(); i++) {
        if (!same(expect[i], got[i])) {
            std::printf("MISMATCH after slice %zu of %zu\n", i + 1, expect.size());
            describe(c);
            if (i) print_snap("before", expect[i - 1]);
            print_snap("interpreter", expect[i]);
            print_snap("recompiler", got[i]);
            return false;
        }
    }
    if (!g_ref->same_memory(*g_jit)) {
        // The first guest address whose byte differs.
        u32 guest = BASE;
        while (guest < BASE + c.limit && g_ref->ram[g_ref->at(guest)] == g_jit->ram[g_jit->at(guest)]) guest++;
        std::printf("MISMATCH in memory at %08x: interpreter %02x, recompiler %02x\n", guest, g_ref->ram[g_ref->at(guest)],
            g_jit->ram[g_jit->at(guest)]);
        describe(c);
        print_snap("interpreter", expect.back());
        print_snap("recompiler", got.back());
        return false;
    }
    return watched_pass(c, expect);
}

// ---------------------------------------------------------------------------
// Start states
// ---------------------------------------------------------------------------

static u32 any_value(rng &r) {
    switch (r.below(8)) {
    case 0: return 0;
    case 1: return 0xFFFFFFFFu;
    case 2: return 0x80000000u;
    case 3: return 0x7FFFFFFFu;
    case 4: return r.below(64);
    case 5: return 0u - r.below(64);
    default: return r.next();
    }
}

static u32 any_pointer(rng &r) {
    u32 p = DATA + 0x200 + r.below(DATA_SIZE - 0x400);
    switch (r.below(10)) {
    case 0: break; // unaligned
    case 1: p = (p & ~(PAGE - 1)) - r.below(12); break; // just under a page boundary
    case 2: p = (p & ~(PAGE - 1)) + r.below(12); break; // just over one
    default: p &= ~3u; break;
    }
    return p;
}

static void fill_data(rng &r, std::vector<u8> &image) {
    image.resize(SMALL_SIZE);
    for (u32 i = DATA - BASE; i < DATA - BASE + DATA_SIZE; i += 4) {
        const u32 v = r.chance(20) ? any_value(r) : r.next();
        std::memcpy(&image[i], &v, 4);
    }
}

static void common_setup(rng &r, test_case &c, u32 total_hint) {
    c.flags = r.below(16) << 28;
    // Slices: a few long ones or many short ones, so that a slice ends at every
    // possible place in compiled code sooner or later.
    const u32 total = total_hint + r.below(total_hint);
    u32 sum = 0;
    const u32 longest = r.chance(40) ? 12 : (r.chance(50) ? 90 : 700);
    while (sum < total) {
        const u32 s = 1 + r.below(longest);
        c.slices.push_back(s);
        sum += s;
    }
    static const u32 thresholds[] = { 1, 1, 2, 3, 4, 7 };
    static const u32 blocks[] = { 2, 4, 96, 96 };
    static const u32 regions[] = { 6, 40, 600, 600 };
    static const u32 region_blocks[] = { 2, 6, 96, 96 };
    c.tune.threshold = thresholds[r.below(6)];
    c.tune.max_block_insts = blocks[r.below(4)];
    c.tune.max_region_insts = regions[r.below(4)];
    c.tune.max_region_blocks = region_blocks[r.below(4)];
    // Compilations are put off by count here, not by the clock, so that a case
    // compiles the same regions wherever and whenever it is run.
    c.tune.window_us = 1u << 30;
    c.tune.defer_all_but_one_in = r.chance(15) ? 2 + r.below(3) : 0;
    c.tune.count_exits = r.chance(10);
    c.tune.link = !r.chance(30); // functions that go on in one another, and the runtime's loop
    c.tune.page_table = !r.chance(25); // pages found in the recompiler's own table, and in the interpreter's TLB
    c.tune.direct_state = !r.chance(25);
    c.tune.system_calls = !r.chance(25);
    c.tune.split_transfers = !r.chance(25);
    c.tune.exclusive = !r.chance(25);
    c.tune.access_groups = !r.chance(25); // accesses through one base that find their page together
    static const u32 spans[] = { 8, 24, 64, 256, 256, 2048 };
    c.tune.group_span = spans[r.below(6)];
    c.tune.group_least = 2 + r.below(3);
    c.tune.aligned_test = !r.chance(25); // one test for an aligned access, or the two for every access
    c.tune.branch_hints = !r.chance(25); // the module says which branches are rare
    c.tune.direct_steps = !r.chance(30); // the room and the flags go from function to function as arguments
    c.tune.standin_returns = !r.chance(25); // after a stand-in, on at the caller inside the function
    c.tune.late_stores = r.chance(50); // a register reaches the state in front of what may leave the block
    c.tune.self_loops = r.chance(60); // a block that branches to itself has a loop of its own (with late stores)
    c.tune.written_out = !r.chance(25); // the ARM runtime's division as code of the function's own
    c.tune.short_shifts = r.chance(50); // a shift by a register without its carry, in 32 bits (off by default)
    c.tune.select_conditions = !r.chance(30); // a conditional instruction on registers alone as a select
    c.tune.select_lone = r.chance(50); // and those on every other condition, not only on the carry
    c.tune.group_copies = !r.chance(30); // a block with groups looked up at its start compiled twice
    c.tune.copied_span = spans[r.below(6)]; // and the most bytes such a group may cover
    c.calls_return = r.chance(35);
    c.tune.registers = r.below(4); // registers in locals and written through, stored where a function is left, or kept in the state
    c.tune.hold_after_flushes = false; // every case throws the translations away
    c.tune.max_copied_insts = r.chance(30) ? 0 : (r.chance(50) ? 12 : 200);
    c.tune.batch_regions = r.chance(40) ? 1 : 12;
    c.tune.batch_bytes = r.chance(30) ? 300 : 96 * 1024;
    if (r.chance(25)) c.stop_every = 1 + r.below(3);
    c.kernel_cpsr = r.chance(50);
}

// Processes, and translations that go: drawn after everything else of a case,
// so that a case's program and limits are what they were before this existed.
static void process_setup(rng &r, test_case &c) {
    if (r.chance(35)) {
        c.spaces = 2 + r.below(3);
        c.space_run = 1 + r.below(r.chance(50) ? 3 : 12);
        c.shared_code = !r.chance(25);
    }
    c.shared_end = r.chance(60) ? c.code_end : c.reg[15] + 16 + 4 * r.below(48);
    c.tune.share = !r.chance(20);
    c.tune.adopt = !r.chance(20);
    c.tune.keep_compiled = !r.chance(20);
    if (r.chance(15)) c.restart_every = 2 + r.below(12);
    // What an IMB names: a few bytes, a page, a megabyte (more pages than
    // there are pages with code: found by the block, not by the page), or
    // everything from its address up. And what such a range still forgets
    // by itself: any size, up to 64 KB (the rule before), or nothing.
    static const u32 sizes[] = { 8, 8, 8, 4096, 0x100000, 0xFFFFFFFFu };
    c.imb_size = sizes[r.below(6)];
    c.tune.forget_most = r.chance(80) ? 0xFFFFFFFFu : (r.chance(50) ? 65536 : 4);
    // A block of a page whose code was rewritten asks sooner: one entry, or
    // a few, short of the case's threshold, or as late as any other.
    c.tune.rewritten_threshold = r.chance(70) ? 1 + r.below(3) : 60;
    if (!c.hook_addrs.empty() && r.chance(50)) {
        const u32 count = static_cast<u32>(c.slices.size());
        c.hooks_from = r.chance(70) ? 1 + r.below(count) : 0;
        if (r.chance(50)) c.hooks_until = c.hooks_from + 1 + r.below(count);
    }
}

// ---------------------------------------------------------------------------
// ARM programs
// ---------------------------------------------------------------------------

static constexpr u32 ARM_IDLE = 0xEAFFFFFEu; // b .

static u32 a_reg(rng &r) {
    const u32 x = r.below(100);
    if (x < 62) return r.below(8);
    if (x < 82) return 8 + r.below(5);
    if (x < 90) return 13;
    if (x < 97) return 14;
    return 15;
}

// A destination: the registers that hold pointers and counters are mostly left alone,
// so that later loads and stores still hit memory and loops still end.
static u32 a_dest(rng &r) {
    u32 d = a_reg(r);
    if ((d == 7 || (d >= 8 && d <= 11) || d == 13 || d == 15) && r.chance(88)) d = r.below(7);
    return d;
}

static u32 a_cond(rng &r) {
    return r.chance(72) ? 14 : r.below(16);
}

static u32 a_operand2(rng &r) {
    const u32 x = r.below(100);
    if (x < 34) return (1u << 25) | (r.chance(50) ? 0 : (r.below(16) << 8)) | (r.chance(30) ? r.below(8) : r.below(256));
    if (x < 58) return a_reg(r);
    if (x < 84) return a_reg(r) | (r.below(4) << 5) | ((r.chance(20) ? 0 : r.below(32)) << 7);
    return a_reg(r) | (r.below(4) << 5) | 0x10 | (a_reg(r) << 8);
}

static u32 a_data_processing(rng &r) {
    const u32 opcode = r.below(16);
    u32 s = r.chance(45);
    if (opcode >= 8 && opcode <= 11) s = r.chance(96); // a compare without S is another instruction altogether
    return (a_cond(r) << 28) | (opcode << 21) | (s << 20) | (a_reg(r) << 16) | (a_dest(r) << 12) | a_operand2(r);
}

static u32 a_multiply(rng &r) {
    const u32 kind = r.below(6); // mul, mla, umull, umlal, smull, smlal
    static const u32 base[] = { 0x00000090, 0x00200090, 0x00800090, 0x00A00090, 0x00C00090, 0x00E00090 };
    return (a_cond(r) << 28) | base[kind] | (r.chance(40) << 20) | (a_dest(r) << 16) | (a_dest(r) << 12) | (a_reg(r) << 8) | a_reg(r);
}

static u32 a_base(rng &r) {
    const u32 x = r.below(100);
    if (x < 80) return 8 + r.below(4);
    if (x < 90) return 13;
    return a_reg(r);
}

static u32 a_load_store(rng &r) {
    u32 w = (a_cond(r) << 28) | (1u << 26) | (r.below(2) << 24) | (r.below(2) << 23) | (r.below(2) << 22) | (r.chance(30) << 21)
        | (r.below(2) << 20) | (a_base(r) << 16);
    const bool load = (w >> 20) & 1;
    w |= (load ? a_dest(r) : a_reg(r)) << 12;
    if (r.chance(60)) {
        w |= r.chance(90) ? r.below(64) * (r.chance(70) ? 4 : 1) : r.below(4096);
    } else {
        // An index register; 4 and 5 start small.
        w |= (1u << 25) | (r.chance(85) ? 4 + r.below(2) : a_reg(r));
        if (r.chance(50)) w |= (r.below(4) << 5) | ((r.chance(60) ? r.below(4) : r.below(32)) << 7);
    }
    return w;
}

// A function's variable or an object's field: [Rn, #offset] with nothing written back,
// mostly through one base and close to its neighbours, so that a block has several that
// the recompiler looks up together (its access groups). The pointers lie next to and
// across page boundaries often enough for the groups to fail as well.
static u32 a_frame_access(rng &r) {
    const u32 rn = r.chance(70) ? 9 : (r.chance(50) ? 13 : a_base(r));
    const u32 load = r.chance(55);
    const u32 rd = load ? a_dest(r) : a_reg(r);
    const u32 up = r.below(2);
    const u32 kind = r.below(10);
    if (kind < 7) { // a word, or a byte
        const u32 off = r.chance(80) ? r.below(24) * 4 : r.below(300);
        return (a_cond(r) << 28) | (1u << 26) | (1u << 24) | (up << 23) | (static_cast<u32>(kind == 6) << 22) | (load << 20) | (rn << 16) | (rd << 12) | off;
    }
    const u32 off = r.below(64); // a halfword, or a signed load
    return (a_cond(r) << 28) | (1u << 24) | (up << 23) | (1u << 22) | (load << 20) | (rn << 16) | (rd << 12) | ((off & 0xF0) << 4) | 0x90
        | ((load ? 1 + r.below(3) : 1) << 5) | (off & 15);
}

static u32 a_load_store_misc(rng &r) {
    u32 w = (a_cond(r) << 28) | (r.below(2) << 24) | (r.below(2) << 23) | (r.below(2) << 22) | (r.chance(30) << 21) | (r.below(2) << 20)
        | (a_base(r) << 16) | 0x90 | ((1 + r.below(3)) << 5);
    const bool load = (w >> 20) & 1;
    w |= (load ? a_dest(r) : a_reg(r)) << 12;
    if (w & (1u << 22)) {
        const u32 off = r.below(64);
        w |= ((off & 0xF0) << 4) | (off & 15);
    } else {
        w |= r.chance(85) ? 4 + r.below(2) : a_reg(r);
    }
    return w;
}

static u32 a_load_store_multiple(rng &r) {
    const bool load = r.below(2);
    const u32 rn = r.chance(60) ? 13 : 8 + r.below(4);
    u32 list = r.next() & 0xFFFF;
    if (r.chance(60)) list &= r.next(); // fewer registers
    if (load) {
        if (r.chance(92)) list &= ~0x8000u;
        if (r.chance(85)) list &= ~0x2F80u; // keep pointers, the counter and the stack pointer
    }
    if (!list && r.chance(95)) list = 1u << r.below(8);
    return (a_cond(r) << 28) | (4u << 25) | (r.below(2) << 24) | (r.below(2) << 23) | (r.chance(3) << 22) | (r.chance(60) << 21)
        | (static_cast<u32>(load) << 20) | (rn << 16) | list;
}

// A branch from instruction `at` to one in [lo, hi).
static u32 a_branch(rng &r, u32 at, u32 lo, u32 hi, bool link) {
    u32 to = at + 1 + r.below(5);
    if (r.chance(18)) to = at >= lo + 6 ? at - r.below(6) : lo;
    if (to >= hi) to = hi - 1;
    if (to < lo) to = lo;
    const u32 off = (to - (at + 2)) & 0xFFFFFF;
    return (a_cond(r) << 28) | (5u << 25) | (static_cast<u32>(link) << 24) | off;
}

static u32 a_other(rng &r) {
    switch (r.below(15)) {
    case 13: { // ldrex, ldrexb, ldrexh
        static const u32 ops[] = { 0x01900F9Fu, 0x01D00F9Fu, 0x01F00F9Fu };
        return (a_cond(r) << 28) | ops[r.below(3)] | (a_base(r) << 16) | (a_dest(r) << 12);
    }
    case 14: { // strex, strexb, strexh
        static const u32 ops[] = { 0x01800F90u, 0x01C00F90u, 0x01E00F90u };
        return (a_cond(r) << 28) | ops[r.below(3)] | (a_base(r) << 16) | (a_dest(r) << 12) | a_reg(r);
    }
    case 0: return 0xE16F0F10u | (a_dest(r) << 12) | a_reg(r); // clz
    case 1: return 0xE6AF0070u | (a_dest(r) << 12) | a_reg(r) | (r.below(4) << 10); // sxtb
    case 2: return 0xE6EF0070u | (a_dest(r) << 12) | a_reg(r) | (r.below(4) << 10); // uxtb
    case 3: return 0xE6BF0070u | (a_dest(r) << 12) | a_reg(r) | (r.below(4) << 10); // sxth
    case 4: return 0xE6FF0070u | (a_dest(r) << 12) | a_reg(r) | (r.below(4) << 10); // uxth
    case 5: return (a_cond(r) << 28) | 0x0F000000u | r.below(256); // swi
    case 6: return 0xE12FFF10u | 14; // bx lr
    case 7: return (a_cond(r) << 28) | 0x012FFF10u | a_reg(r); // bx
    case 8: return r.chance(50) ? 0xE1A0F00Eu : (0xF550F000u | (r.below(2) << 23) | (a_base(r) << 16) | r.below(256)); // mov pc, lr; pld
    case 9:
        switch (r.below(4)) {
        case 0: return (a_cond(r) << 28) | 0x010F0000u | (a_dest(r) << 12); // mrs
        case 1: return (a_cond(r) << 28) | 0x0120F000u | (r.below(16) << 16) | (r.below(2) << 22) | a_reg(r); // msr from a register
        case 2: return (a_cond(r) << 28) | 0x0128F000u | a_reg(r); // msr cpsr_f, the common one
        default: return (a_cond(r) << 28) | 0x0320F000u | (r.below(16) << 16) | (r.below(16) << 8) | r.below(256); // msr #imm
        }
    default:
        // Anything at all, except for a coprocessor: the interpreter's VFP block
        // transfers index its register file with whatever a random word says.
        for (;;) {
            const u32 w = r.next();
            if (((w >> 25) & 7) != 6 && ((w >> 24) & 15) != 14) return w;
        }
    }
}

static u32 a_instruction(rng &r, u32 at, u32 lo, u32 hi) {
    const u32 x = r.below(100);
    if (x < 36) return a_data_processing(r);
    if (x < 44) return a_frame_access(r);
    if (x < 50) return a_multiply(r);
    if (x < 70) return a_load_store(r);
    if (x < 78) return a_load_store_misc(r);
    if (x < 85) return a_load_store_multiple(r);
    if (x < 93) return a_branch(r, at, lo, hi, r.chance(15));
    return a_other(r);
}

static void put32(std::vector<u8> &image, u32 index, u32 w) {
    std::memcpy(&image[index * 4], &w, 4);
}

static void put16(std::vector<u8> &image, u32 index, u16 h) {
    std::memcpy(&image[index * 2], &h, 2);
}

static void arm_registers(rng &r, test_case &c, u32 end_index) {
    for (int i = 0; i < 4; i++) c.reg[i] = r.chance(25) ? any_pointer(r) : any_value(r);
    c.reg[4] = r.below(64) * 4;
    c.reg[5] = r.below(200);
    c.reg[6] = any_value(r);
    c.reg[7] = 1 + r.below(6);
    for (int i = 8; i < 12; i++) c.reg[i] = any_pointer(r);
    c.reg[12] = any_value(r);
    c.reg[13] = STACK_TOP - 4 * r.below(64);
    c.reg[14] = CODE + 4 * end_index;
    c.reg[15] = CODE;
}

// main: random instructions with loops and calls in them; then functions; then idle.
static test_case arm_case(rng &r) {
    test_case c;
    c.kind = KIND_ARM;
    c.what = "random ARM";
    fill_data(r, c.image);
    for (u32 i = 0; i < CODE_SIZE / 4; i++) put32(c.image, i, ARM_IDLE);

    const u32 main_len = 8 + r.below(48);
    const u32 fn_len = 6 + r.below(10);
    const u32 fn_count = r.below(3);
    const u32 end = main_len + 1 + fn_count * fn_len;

    u32 i = 0;
    while (i < main_len) {
        const u32 x = r.below(100);
        if (x < 6 && fn_count && i + 1 < main_len) {
            const u32 target = main_len + 1 + r.below(fn_count) * fn_len;
            put32(c.image, i, 0xEB000000u | ((target - (i + 2)) & 0xFFFFFF)); // bl
            i++;
        } else if (x < 14 && i + 6 < main_len) {
            // A counted loop: mov r7, #n; body; subs r7, r7, #1; bne body
            const u32 body = 1 + r.below(4);
            put32(c.image, i, 0xE3A07000u | (1 + r.below(5)));
            for (u32 k = 0; k < body; k++) put32(c.image, i + 1 + k, a_instruction(r, i + 1 + k, i + 1, i + 1 + body));
            put32(c.image, i + 1 + body, 0xE2577001u);
            put32(c.image, i + 2 + body, 0x1A000000u | ((0u - (body + 3)) & 0xFFFFFF));
            i += body + 3;
        } else {
            put32(c.image, i, a_instruction(r, i, 0, main_len));
            i++;
        }
    }
    put32(c.image, main_len, 0xEA000000u | ((end - (main_len + 2)) & 0xFFFFFF)); // b end

    for (u32 f = 0; f < fn_count; f++) {
        const u32 at = main_len + 1 + f * fn_len;
        if (r.chance(50)) {
            put32(c.image, at, 0xE92D4010u); // stmfd sp!, {r4, lr}
            for (u32 k = 1; k + 1 < fn_len; k++) put32(c.image, at + k, a_instruction(r, at + k, at + 1, at + fn_len - 1));
            put32(c.image, at + fn_len - 1, 0xE8BD8010u); // ldmfd sp!, {r4, pc}
        } else {
            // The frame GCC made for ARMv4: mov ip, sp; stmfd sp!, {fp, ip, lr, pc}; ...; ldmea
            put32(c.image, at, 0xE1A0C00Du);
            put32(c.image, at + 1, 0xE92DD800u);
            put32(c.image, at + 2, 0xE24CB004u); // sub fp, ip, #4
            for (u32 k = 3; k + 1 < fn_len; k++) {
                u32 w = a_data_processing(r);
                if (((w >> 12) & 15) >= 11) w &= ~0xF000u; // the frame registers stay
                put32(c.image, at + k, w);
            }
            put32(c.image, at + fn_len - 1, 0xE89DA800u); // ldmfd sp, {fp, sp, pc}
        }
    }

    arm_registers(r, c, end);
    common_setup(r, c, 60 + main_len * 3);

    if (r.chance(15)) {
        const u32 hooks = 1 + r.below(2);
        for (u32 k = 0; k < hooks; k++) c.hook_addrs.push_back(CODE + 4 * r.below(end));
        if (r.chance(30)) c.hook_skip = 4;
    }
    return c;
}

// ---------------------------------------------------------------------------
// Thumb programs
// ---------------------------------------------------------------------------

static constexpr u16 THUMB_IDLE = 0xE7FE; // b .

static u32 t_dest(rng &r) {
    // r4 and r5 hold pointers, r7 a counter.
    if (!r.chance(88)) return r.below(8);
    return r.chance(15) ? 6 : r.below(4);
}

static u16 t_branch(rng &r, u32 at, u32 lo, u32 hi, bool conditional) {
    u32 to = at + 1 + r.below(5);
    if (r.chance(18)) to = at >= lo + 6 ? at - r.below(6) : lo;
    if (to >= hi) to = hi - 1;
    if (to < lo) to = lo;
    const u32 off = to - (at + 2);
    if (conditional) return static_cast<u16>(0xD000 | (r.below(14) << 8) | (off & 0xFF));
    return static_cast<u16>(0xE000 | (off & 0x7FF));
}

static u16 t_instruction(rng &r, u32 at, u32 lo, u32 hi) {
    const u32 x = r.below(100);
    const u32 base = r.chance(85) ? 4 + r.below(2) : r.below(8);
    if (x < 8) return static_cast<u16>((r.below(3) << 11) | (r.below(32) << 6) | (r.below(8) << 3) | t_dest(r)); // shift by immediate
    if (x < 16) return static_cast<u16>(0x1800 | (r.below(4) << 9) | (r.below(8) << 6) | (r.below(8) << 3) | t_dest(r)); // add, sub
    if (x < 30) return static_cast<u16>(0x2000 | (r.below(4) << 11) | (t_dest(r) << 8) | r.below(256)); // mov, cmp, add, sub #imm8
    if (x < 44) return static_cast<u16>(0x4000 | (r.below(16) << 6) | (r.below(8) << 3) | t_dest(r)); // the sixteen ALU operations
    if (x < 50) {
        // High registers: add, cmp, mov; bx rarely.
        const u32 op = r.chance(92) ? r.below(3) : 3;
        u32 rd = r.below(16), rs = r.below(16);
        if ((rd == 13 || rd == 15 || rd == 4 || rd == 5 || rd == 7) && op != 1 && r.chance(90)) rd = r.below(4);
        if (op == 3) return static_cast<u16>(0x4700 | ((r.chance(70) ? 14 : rs) << 3));
        return static_cast<u16>(0x4400 | (op << 8) | ((rd & 8) << 4) | (rs << 3) | (rd & 7));
    }
    if (x < 53) return static_cast<u16>(0x4800 | (t_dest(r) << 8) | r.below(16)); // ldr rd, [pc, #imm]
    if (x < 61) return static_cast<u16>(0x5000 | (r.below(8) << 9) | ((r.chance(80) ? 6 : r.below(8)) << 6) | (base << 3) | t_dest(r)); // [rb, ro]
    if (x < 72) return static_cast<u16>(0x6000 | (r.below(4) << 11) | (r.below(32) << 6) | (base << 3) | t_dest(r)); // [rb, #imm5]
    if (x < 76) return static_cast<u16>(0x8000 | (r.below(2) << 11) | (r.below(32) << 6) | (base << 3) | t_dest(r)); // halfword
    if (x < 80) return static_cast<u16>(0x9000 | (r.below(2) << 11) | (t_dest(r) << 8) | r.below(32)); // [sp, #imm]
    if (x < 82) return static_cast<u16>(0xA000 | (r.below(2) << 11) | (t_dest(r) << 8) | r.below(256)); // add rd, pc/sp, #imm
    if (x < 83) return static_cast<u16>(0xB000 | (r.below(2) << 7) | r.below(8)); // add sp, #imm
    if (x < 86) {
        // push, pop; not the pointers, rarely the PC.
        u32 list = r.below(256) & (r.chance(85) ? 0x4F : 0xFF);
        if (!list) list = 1;
        const bool pop = r.below(2);
        return static_cast<u16>(0xB400 | (static_cast<u32>(pop) << 11) | ((pop ? r.chance(4) : r.chance(40)) << 8) | list);
    }
    if (x < 88) return static_cast<u16>(0xB200 | (r.below(4) << 6) | (r.below(8) << 3) | t_dest(r)); // sxth, sxtb, uxth, uxtb
    if (x < 91) {
        // ldmia, stmia
        u32 list = r.below(256) & (r.chance(85) ? 0x4F : 0xFF);
        if (!list) list = 2;
        return static_cast<u16>(0xC000 | (r.below(2) << 11) | (base << 8) | list);
    }
    if (x < 96) return t_branch(r, at, lo, hi, r.chance(75));
    if (x < 97) return static_cast<u16>(0xDF00 | r.below(256)); // swi
    return static_cast<u16>(r.next()); // anything, the halves of a BL included
}

static void t_call(std::vector<u8> &image, u32 at, u32 target) {
    const u32 off = (target - (at + 2)) * 2;
    put16(image, at, static_cast<u16>(0xF000 | ((off >> 12) & 0x7FF)));
    put16(image, at + 1, static_cast<u16>(0xF800 | ((off >> 1) & 0x7FF)));
}

static void thumb_registers(rng &r, test_case &c, u32 start, u32 end_address) {
    for (int i = 0; i < 4; i++) c.reg[i] = r.chance(25) ? any_pointer(r) : any_value(r);
    c.reg[4] = any_pointer(r);
    c.reg[5] = any_pointer(r);
    c.reg[6] = r.below(64) * 4;
    c.reg[7] = 1 + r.below(6);
    for (int i = 8; i < 13; i++) c.reg[i] = r.chance(40) ? any_pointer(r) : any_value(r);
    c.reg[13] = STACK_TOP - 4 * r.below(64);
    c.reg[14] = end_address | 1;
    c.reg[15] = start;
}

// Fills [first, first + main_len) with main and what follows with functions and the
// idle loop. Returns the index of the idle loop.
static u32 thumb_body(rng &r, std::vector<u8> &image, u32 first, u32 main_len) {
    const u32 fn_len = 6 + r.below(10);
    const u32 fn_count = r.below(3);
    const u32 main_end = first + main_len;
    const u32 end = main_end + 1 + fn_count * fn_len;

    u32 i = first;
    while (i < main_end) {
        const u32 x = r.below(100);
        if (x < 7 && fn_count && i + 2 < main_end) {
            t_call(image, i, main_end + 1 + r.below(fn_count) * fn_len);
            i += 2;
        } else if (x < 15 && i + 6 < main_end) {
            // mov r7, #n; body; sub r7, #1; bne body
            const u32 body = 1 + r.below(4);
            put16(image, i, static_cast<u16>(0x2700 | (1 + r.below(5))));
            for (u32 k = 0; k < body; k++) put16(image, i + 1 + k, t_instruction(r, i + 1 + k, i + 1, i + 1 + body));
            put16(image, i + 1 + body, 0x3F01);
            put16(image, i + 2 + body, static_cast<u16>(0xD100 | ((0u - (body + 3)) & 0xFF)));
            i += body + 3;
        } else {
            put16(image, i, t_instruction(r, i, first, main_end));
            i++;
        }
    }
    put16(image, main_end, static_cast<u16>(0xE000 | ((end - (main_end + 2)) & 0x7FF)));

    for (u32 f = 0; f < fn_count; f++) {
        const u32 at = main_end + 1 + f * fn_len;
        put16(image, at, 0xB510); // push {r4, lr}
        for (u32 k = 1; k + 1 < fn_len; k++) put16(image, at + k, t_instruction(r, at + k, at + 1, at + fn_len - 1));
        put16(image, at + fn_len - 1, 0xBD10); // pop {r4, pc}
    }
    return end;
}

static test_case thumb_case(rng &r) {
    test_case c;
    c.kind = KIND_THUMB;
    c.what = "random Thumb";
    c.thumb = true;
    fill_data(r, c.image);
    for (u32 i = 0; i < CODE_SIZE / 2; i++) put16(c.image, i, THUMB_IDLE);

    const u32 main_len = 8 + r.below(60);
    const u32 end = thumb_body(r, c.image, 0, main_len);

    thumb_registers(r, c, CODE, CODE + 2 * end);
    common_setup(r, c, 60 + main_len * 3);

    if (r.chance(15)) {
        const u32 hooks = 1 + r.below(2);
        for (u32 k = 0; k < hooks; k++) c.hook_addrs.push_back(CODE + 2 * r.below(end));
        if (r.chance(30)) c.hook_skip = 2;
    }
    return c;
}

// ARM code that calls Thumb functions the ARMv4T way and the ARMv5 way, and gets called
// back. The first page is ARM, the second Thumb.
static test_case interworking_case(rng &r) {
    test_case c;
    c.kind = KIND_INTERWORKING;
    c.what = "ARM and Thumb calling each other";
    fill_data(r, c.image);
    for (u32 i = 0; i < PAGE / 4; i++) put32(c.image, i, ARM_IDLE);
    for (u32 i = PAGE / 2; i < CODE_SIZE / 2; i++) put16(c.image, i, THUMB_IDLE);

    // Thumb functions at the start of the second page: push {r4, lr}; body; pop {r4};
    // pop {r3}; bx r3.
    const u32 t_fn_len = 8 + r.below(8);
    const u32 t_fn_count = 1 + r.below(2);
    for (u32 f = 0; f < t_fn_count; f++) {
        const u32 at = PAGE / 2 + f * t_fn_len;
        put16(c.image, at, 0xB510);
        for (u32 k = 1; k + 3 < t_fn_len; k++) {
            u16 h = t_instruction(r, at + k, at + 1, at + t_fn_len - 3);
            if ((h & 0xF000) == 0xB000 || (h & 0xF800) == 0x9800 || (h & 0xFF00) == 0x4700) h = 0x1C00; // the stack stays as it is
            put16(c.image, at + k, h);
        }
        put16(c.image, at + t_fn_len - 3, 0xBC10); // pop {r4}
        put16(c.image, at + t_fn_len - 2, 0xBC08); // pop {r3}
        put16(c.image, at + t_fn_len - 1, 0x4718); // bx r3
    }

    const u32 main_len = 10 + r.below(30);
    const u32 end = main_len + 1;

    // An ARM leaf function behind the idle loop, which the Thumb functions call with
    // the BL prefix and the BLX suffix: add r0, r0, r1; bx lr.
    const u32 leaf = end + 1;
    put32(c.image, leaf, 0xE0800001u);
    put32(c.image, leaf + 1, 0xE12FFF1Eu);
    for (u32 f = 0; f < t_fn_count; f++) {
        const u32 at = PAGE / 2 + f * t_fn_len;
        if (!r.chance(60)) continue;
        // The suffix must be an even offset from a word-aligned address.
        u32 slot = at + 1 + r.below(t_fn_len - 5);
        if (slot & 1) slot++;
        if (slot + 1 >= at + t_fn_len - 3) continue;
        const u32 off = (CODE + 4 * leaf) - (CODE + 2 * slot + 4);
        put16(c.image, slot, static_cast<u16>(0xF000 | ((off >> 12) & 0x7FF)));
        put16(c.image, slot + 1, static_cast<u16>(0xE800 | ((off >> 1) & 0x7FF)));
    }
    u32 i = 0;
    while (i < main_len) {
        const u32 x = r.below(100);
        const u32 target = CODE + PAGE + 2 * (r.below(t_fn_count) * t_fn_len);
        if (x < 12 && i + 4 < main_len) {
            // ldr r6, [pc, #8]; mov lr, pc; bx r6; b over; .word target | 1
            put32(c.image, i, 0xE59F6008u);
            put32(c.image, i + 1, 0xE1A0E00Fu);
            put32(c.image, i + 2, 0xE12FFF16u);
            put32(c.image, i + 3, 0xEA000000u);
            put32(c.image, i + 4, target | 1);
            i += 5;
        } else if (x < 20 && i + 3 < main_len) {
            // ldr r6, [pc, #4]; blx r6; b over; .word target | 1
            put32(c.image, i, 0xE59F6004u);
            put32(c.image, i + 1, 0xE12FFF36u);
            put32(c.image, i + 2, 0xEA000000u);
            put32(c.image, i + 3, target | 1);
            i += 4;
        } else if (x < 26) {
            // blx target
            const u32 off = target - (CODE + 4 * i + 8);
            put32(c.image, i, 0xFA000000u | ((off >> 2) & 0xFFFFFF) | ((off & 2) << 23));
            i++;
        } else {
            u32 w = a_instruction(r, i, 0, main_len);
            if (((w >> 12) & 15) == 13 || ((w >> 16) & 15) == 13) w = 0xE1A00000u; // the stack stays as it is
            put32(c.image, i, w);
            i++;
        }
    }
    put32(c.image, main_len, 0xEA000000u | ((end - (main_len + 2)) & 0xFFFFFF));

    arm_registers(r, c, end);
    common_setup(r, c, 120 + main_len * 4);
    return c;
}

// The loop the interpreter runs in bulk (a Thumb byte copy), inside a program.
static test_case bulk_loop_case(rng &r) {
    test_case c;
    c.kind = KIND_BULK;
    c.what = "Thumb copy loop (the interpreter's bulk step)";
    c.thumb = true;
    fill_data(r, c.image);
    for (u32 i = 0; i < CODE_SIZE / 2; i++) put16(c.image, i, THUMB_IDLE);

    static const u16 loop[] = {
        0x7803, // ldrb r3, [r0]
        0x700B, // strb r3, [r1]
        0x3001, // add r0, #1
        0x3101, // add r1, #1
        0x3A01, // sub r2, #1
        0xD1F9 // bne loop
    };
    const u32 lead = r.below(6);
    for (u32 i = 0; i < lead; i++) put16(c.image, i, static_cast<u16>(0x2000 | (3 << 8) | r.below(256))); // mov r3, #imm
    for (u32 i = 0; i < 6; i++) put16(c.image, lead + i, loop[i]);
    for (u32 i = 0; i < 4; i++) put16(c.image, lead + 6 + i, static_cast<u16>(0x1C00 | (r.below(8) << 6) | (r.below(4) << 3) | 3)); // add r3, rN, #imm

    thumb_registers(r, c, CODE, CODE + 2 * (lead + 10));
    c.reg[0] = DATA + 0x100 + r.below(0x800);
    c.reg[1] = DATA + 0x8000 + r.below(0x800);
    c.reg[2] = 20 + r.below(3000);
    common_setup(r, c, 100);
    c.slices.assign(1, 1000 + c.reg[2] * 8);
    c.stop_every = 0;
    c.bulk = true;
    return c;
}

// A loop that writes an instruction of a small function, makes the system call
// that stands for IMB_Range, and calls the function: what a game that makes
// code for itself does. Compiled code made from the old instruction must go.
// (That the rest stays compiled is not checked here: Crash Nitro Kart shows it.)
static test_case self_modifying_case(rng &r) {
    test_case c;
    c.kind = KIND_SMC;
    c.what = "a loop that rewrites an instruction of a function it calls";
    c.writes_code = true;
    fill_data(r, c.image);
    const u32 slot = r.chance(50) ? 20 + r.below(40) : 1024 + r.below(900); // in the loop's page, or in the next one
    const u32 lit = 14;
    put32(c.image, 0, 0xE3A06000u | (8 + r.below(50))); // mov r6, #n
    put32(c.image, 1, 0xE59F1000u | (lit * 4 - (1 * 4 + 8))); // loop: ldr r1, [pc, #lit]: the function
    put32(c.image, 2, 0xE20520FFu); // and r2, r5, #0xFF
    put32(c.image, 3, 0xE38224E2u); // orr r2, r2, #0xE2000000
    put32(c.image, 4, 0xE3822502u); // orr r2, r2, #0x00800000: "add r0, r0, #(r5 & 0xFF)"
    put32(c.image, 5, 0xE5812000u | (r.chance(50) ? 0 : 4)); // str r2, [r1] or [r1, #4]
    put32(c.image, 6, 0xEF000000u | IMB_SWI); // swi IMB
    put32(c.image, 7, 0xEB000000u | ((slot - (7 + 2)) & 0xFFFFFF)); // bl function
    put32(c.image, 8, 0xE2855000u | (1 + r.below(40))); // add r5, r5, #k
    put32(c.image, 9, 0xE0800005u); // add r0, r0, r5
    put32(c.image, 10, 0xE2566001u); // subs r6, r6, #1
    put32(c.image, 11, 0x1A000000u | ((1 - (11 + 2)) & 0xFFFFFF)); // bne loop
    put32(c.image, 12, 0xEAFFFFFEu); // idle: b idle
    put32(c.image, lit, CODE + slot * 4);
    put32(c.image, slot, 0xE2800000u); // function: add r0, r0, #0
    put32(c.image, slot + 1, 0xE2811000u); //           add r1, r1, #0 (or what the loop wrote)
    put32(c.image, slot + 2, 0xE1A0F00Eu); //           mov pc, lr
    if (slot < 1024 && r.chance(60)) {
        // The loop takes a detour through the next page, where it calls a
        // function that stays as it is. An IMB of the rewritten function
        // forgets the translations of the first page only, so blocks of the
        // second page are kept while the function they were sent to goes;
        // and where only the start of the code is mapped alike in every
        // process, the second page's code is each process's own, beside
        // code that is all processes'.
        const u32 far = 1024 + 2, helper = 1024 + 16;
        put32(c.image, 9, 0xEA000000u | ((far - (9 + 2)) & 0xFFFFFF)); // b far
        put32(c.image, far, 0xE0800005u); // far: add r0, r0, r5
        put32(c.image, far + 1, 0xEB000000u | ((helper - (far + 1 + 2)) & 0xFFFFFF)); // bl helper
        put32(c.image, far + 2, 0xEA000000u | ((10 - (far + 2 + 2)) & 0xFFFFFF)); // b back
        put32(c.image, helper, 0xE2800003u); // helper: add r0, r0, #3
        put32(c.image, helper + 1, 0xE0200005u); //         eor r0, r0, r5
        put32(c.image, helper + 2, 0xE1A0F00Eu); //         mov pc, lr
    }
    for (int i = 0; i < 16; i++) c.reg[i] = any_value(r);
    c.reg[13] = STACK_TOP;
    c.reg[15] = CODE;
    common_setup(r, c, 700);
    c.stop_every = 0;
    c.calls_return = false; // its system call goes on after itself
    c.hook_addrs.clear();
    c.hook_skip = 0;
    return c;
}

// The benchmark's guest program: a long run of compiler-made code.
static test_case workload_case(rng &r, bool thumb) {
    test_case c;
    c.kind = KIND_WORKLOAD;
    c.what = thumb ? "benchmark guest, Thumb" : "benchmark guest, ARM";
    c.limit = RAM_SIZE;
    c.code_end = BASE + 0x100000;
    c.check_wild = false; // too long to single-step, and it is ordinary code
    if (thumb) {
        c.image.assign(guest_thumb_bin, guest_thumb_bin + guest_thumb_bin_len);
        c.reg[15] = guest_thumb_entry;
    } else {
        c.image.assign(guest_arm_bin, guest_arm_bin + guest_arm_bin_len);
        c.reg[15] = guest_arm_entry;
    }
    c.reg[13] = BASE + RAM_SIZE - 16;
    u32 sum = 0;
    while (sum < 6000000) {
        const u32 s = 1 + r.below(r.chance(50) ? 2000 : 150000);
        c.slices.push_back(s);
        sum += s;
    }
    c.tune.threshold = 1 + r.below(80);
    c.tune.hold_after_flushes = false;
    c.tune.window_us = 1u << 30;
    return c;
}

// ---------------------------------------------------------------------------
// A routine with a stand-in
// ---------------------------------------------------------------------------

// The emulator has host code for some routines of the firmware (cpu/dyncom/standin.h),
// and compiled code calls it in front of the routine's block: the flags and the program
// counter go to the state first, the instructions it stood in for are counted, and
// execution goes on wherever it left the program counter, or with the routine's own
// code when it declines. The firmware is not here, so the test has a routine of its
// own, at a fixed place, and a stand-in for it that declines one call in four:
//
//     add r0, r0, r1 ; eor r0, r0, r0, ror #7 ; subs r2, r2, #1 ; bx lr
//
// The programs that call it are tame (they never leave their code), because with a
// stand-in a single step is not one instruction and the first pass cannot count.
static constexpr u32 FN_INDEX = 0x300; // the routine's place, in words from CODE
static const u32 FN_CODE[4] = { 0xE0800001u, 0xE02003E0u, 0xE2522001u, 0xE12FFF1Eu };

static std::uint32_t fn_standin(ARMul_State *cpu, std::uint32_t) {
    if ((cpu->Reg[1] & 3) == 3) {
        g_standin_declined++;
        return 0; // nothing changed: the routine's own code runs
    }
    g_standin_ran++;
    u32 r0 = cpu->Reg[0] + cpu->Reg[1];
    r0 ^= (r0 >> 7) | (r0 << 25);
    const u32 before = cpu->Reg[2], after = before - 1;
    cpu->Reg[0] = r0;
    cpu->Reg[2] = after;
    cpu->NFlag = after >> 31;
    cpu->ZFlag = after == 0;
    cpu->CFlag = before >= 1;
    cpu->VFlag = ((before ^ 1) & (before ^ after)) >> 31;
    const u32 lr = cpu->Reg[14];
    cpu->TFlag = lr & 1; // as BX does
    cpu->Reg[15] = lr & ~1u;
    return 4;
}

static u32 tame_cond(rng &r) {
    return r.chance(70) ? 14 : r.below(15);
}

// A case of the stand-in's kind with a stack frame's shape (standin_case): no calls, so
// that blocks are long, and the variables in three clusters up to 900 bytes from the base,
// so that one register's accesses make several access groups, looked up together at the
// block's start (the recompiler's group_copies).
static bool g_frame = false;
static int g_centers[3]; // where in such a frame its three clusters of variables lie

// Every number an instruction is made of is drawn into a name of its own, one statement
// each: C++ leaves open which operand of an expression is worked out first, and a case
// must be the same program whatever compiler builds the test.
static u32 tame_instruction(rng &r, u32 at) {
    u32 x = r.below(100);
    if (g_frame && x < 16) x = 50 + x; // an access instead of a call
    if (g_frame && x >= 95) {
        // The base moves within the block: the accesses after it make groups of their own,
        // looked up in front of their first access (not at the block's start).
        const u32 move = r.chance(50) ? 0xE2899000u : 0xE2499000u; // add or sub r9, r9, #n
        const u32 by = r.below(32) * 4;
        return move | by;
    }
    if (x < 12) return 0xEB000000u | ((FN_INDEX - (at + 2)) & 0xFFFFFF); // bl routine
    if (x < 16) return (r.below(14) << 28) | 0x0B000000u | ((FN_INDEX - (at + 2)) & 0xFFFFFF); // the same, on a condition
    if (x < 50) {
        // Data processing into r0 to r6: the pointers, the counter and the link stay.
        const u32 opcode = r.below(16);
        const u32 s = (opcode >= 8 && opcode <= 11) ? 1 : r.chance(45);
        u32 op2 = 0;
        switch (r.below(3)) {
        case 0: {
            const u32 rotate = r.below(16);
            const u32 imm = r.below(256);
            op2 = (1u << 25) | (rotate << 8) | imm;
            break;
        }
        case 1: op2 = r.below(13); break;
        default: {
            const u32 rm = r.below(13);
            const u32 shift = r.below(4);
            const u32 by = r.below(32);
            op2 = rm | (shift << 5) | (by << 7);
            break;
        }
        }
        const u32 cond = tame_cond(r);
        const u32 rn = r.below(13);
        const u32 rd = r.below(7);
        return (cond << 28) | (opcode << 21) | (s << 20) | (rn << 16) | (rd << 12) | op2;
    }
    // A variable in a frame or a field of an object: through r9 mostly, close together,
    // which is what the recompiler's access groups are made of.
    const u32 rn = g_frame ? 9 : r.chance(70) ? 9 : (r.chance(50) ? 13 : 8 + r.below(4));
    const u32 load = r.chance(55);
    const u32 rd = load ? r.below(7) : r.below(13);
    const u32 up = r.below(2);
    if (g_frame && r.chance(70)) {
        // A variable of one of the frame's three clusters, each 48 bytes wide.
        const int centre = g_centers[r.below(3)];
        const int o = centre + static_cast<int>(r.below(12) * 4) - 24;
        const u32 cond = tame_cond(r);
        const u32 byte = r.chance(15);
        return (cond << 28) | (1u << 26) | (1u << 24) | (static_cast<u32>(o >= 0) << 23) | (byte << 22)
            | (load << 20) | (rn << 16) | (rd << 12) | static_cast<u32>(o >= 0 ? o : -o);
    }
    if (r.chance(70)) {
        const u32 off = r.chance(80) ? r.below(24) * 4 : r.below(300);
        const u32 cond = tame_cond(r);
        const u32 byte = r.chance(15);
        return (cond << 28) | (1u << 26) | (1u << 24) | (up << 23) | (byte << 22) | (load << 20) | (rn << 16) | (rd << 12) | off;
    }
    const u32 off = r.below(64);
    const u32 cond = tame_cond(r);
    const u32 kind = load ? 1 + r.below(3) : 1; // a halfword, or loaded: a signed byte or halfword too
    return (cond << 28) | (1u << 24) | (up << 23) | (1u << 22) | (load << 20) | (rn << 16) | (rd << 12) | ((off & 0xF0) << 4) | 0x90
        | (kind << 5) | (off & 15);
}

static test_case standin_case(rng &r) {
    test_case c;
    c.kind = KIND_STANDIN;
    c.what = "a routine with a stand-in";
    fill_data(r, c.image);
    for (u32 i = 0; i < CODE_SIZE / 4; i++) put32(c.image, i, ARM_IDLE);
    for (u32 k = 0; k < 4; k++) put32(c.image, FN_INDEX + k, FN_CODE[k]);

    const u32 len = 12 + r.below(40);
    g_frame = r.chance(35);
    if (g_frame) {
        c.what = "a stack frame's accesses, without calls";
        for (int &centre : g_centers) centre = static_cast<int>(r.below(450) * 4) - 900;
    }
    u32 i = 0;
    while (i < len) {
        if (r.chance(15) && i + 6 < len) {
            // A counted loop: mov r7, #n; body; subs r7, r7, #1; bne body
            const u32 body = 1 + r.below(4);
            put32(c.image, i, 0xE3A07000u | (1 + r.below(5)));
            for (u32 k = 0; k < body; k++) put32(c.image, i + 1 + k, tame_instruction(r, i + 1 + k));
            put32(c.image, i + 1 + body, 0xE2577001u);
            put32(c.image, i + 2 + body, 0x1A000000u | ((0u - (body + 3)) & 0xFFFFFF));
            i += body + 3;
        } else {
            put32(c.image, i, tame_instruction(r, i));
            i++;
        }
    }

    const bool frame = g_frame;
    g_frame = false;
    arm_registers(r, c, len);
    for (int k = 0; k < 4; k++) c.reg[k] = any_value(r);
    // A frame's base with room for its clusters (900 bytes either way) and its moves.
    if (frame) c.reg[9] = DATA + 0x800 + 4 * r.below((DATA_SIZE - 0x1000) / 4);
    common_setup(r, c, 300);
    c.tune.count_exits = r.chance(30); // these are the cases with most access groups: more of them say what they saw
    c.tune.group_least = 2 + r.below(2);
    c.check_wild = false; // see above
    // No slice of one instruction: for that the interpreter translates the instruction
    // at hand alone, without the stand-in, and keeps that translation, so that it runs
    // the routine's own code from then on where compiled code still calls the stand-in.
    // Both are right, but the slices then end at different instructions.
    for (u32 &slice : c.slices) slice = std::max<u32>(slice, 2);
    // A hook on one of the routine's instructions: the stand-in then stays out.
    if (r.chance(10)) c.hook_addrs.push_back(CODE + 4 * (FN_INDEX + r.below(4)));
    return c;
}

// The ARM runtime's signed division, the routine every `/` of an N-Gage 2.0 game calls,
// has a stand-in, and the recompiler writes that stand-in out as code of its own in the
// function that calls it (settings::written_out). Held against the routine itself: the
// firmware's code for it, with the unsigned entry behind it, is handed over on the command line (division=<hex>, which
// difftest.sh takes from the phone's ROM image when testdata has it; it is not in the
// repository, and without it these cases are the test's own routine instead). The
// interpreter's side runs that code with the stand-ins off; the other side has the
// stand-in for what the interpreter still runs there and the written-out code for the
// rest. A program loads operands from a table, calls the routine, and folds everything
// the routine leaves (r0 to r3, r12, the flags through MRS and conditional additions)
// into r6; it goes round a few times and then counts in r5 for the rest of the one long
// slice, so that a wrong count of the routine's instructions shows there. One long
// slice, because the two sides do not stop at the same places inside the routine.
static std::vector<u32> g_division_code;
static constexpr u32 DIV_INDEX = 0x400;

static u32 division_operand_pair(rng &r, u32 &divisor) {
    // The routine takes a different way for every size of quotient and for the signs.
    if (r.chance(20)) {
        divisor = r.chance(4) ? 0 : any_value(r);
        return any_value(r);
    }
    const u32 bits = r.below(33);
    const u32 quotient = bits ? (r.next() >> (32 - bits)) : 0;
    u32 d = 1 + (r.next() >> (bits ? std::min<u32>(31, bits + r.below(3)) : r.below(32)));
    if (d == 0) d = 1; // the one word in four thousand million that wraps
    u64 n = static_cast<u64>(quotient) * d + r.below(d);
    const bool negative_n = r.chance(33), negative_d = r.chance(33);
    const u64 most = (negative_n || negative_d) ? 0x80000000ull : 0xFFFFFFFFull;
    if (n > most) n = most;
    if (d > 0x80000000u) d = 0x80000000u;
    divisor = negative_d ? (0 - d) : d;
    return negative_n ? (0 - static_cast<u32>(n)) : static_cast<u32>(n);
}

static test_case division_case(rng &r) {
    test_case c;
    c.kind = KIND_DIVISION;
    c.what = "the ARM runtime's division";
    fill_data(r, c.image);
    for (u32 i = 0; i < CODE_SIZE / 4; i++) put32(c.image, i, ARM_IDLE);
    for (u32 k = 0; k < g_division_code.size(); k++) put32(c.image, DIV_INDEX + k, g_division_code[k]);

    const u32 calls = 2 + r.below(6);
    const u32 turns = 2 + r.below(4);
    u32 i = 0;
    put32(c.image, i++, 0xE3A07000u | turns); // mov r7, #turns
    const u32 top = i;
    for (u32 k = 0; k < calls; k++) {
        put32(c.image, i++, 0xE5990000u | (8 * k)); // ldr r0, [r9, #8k]
        put32(c.image, i++, 0xE5991000u | (8 * k + 4)); // ldr r1, [r9, #8k+4]
        // The signed entry, or the unsigned one 0x174 bytes behind it when that was handed over too.
        const u32 entry = DIV_INDEX + ((g_division_code.size() >= 100 && r.chance(40)) ? 0x174 / 4 : 0);
        put32(c.image, i, 0xEB000000u | ((entry - (i + 2)) & 0xFFFFFF)); // bl the routine
        i++;
        put32(c.image, i++, 0xE10F4000u); // mrs r4, cpsr
        put32(c.image, i++, 0x22866001u); // addcs r6, r6, #1
        put32(c.image, i++, 0x42866002u); // addmi r6, r6, #2
        put32(c.image, i++, 0xE0266004u); // eor r6, r6, r4
        put32(c.image, i++, 0xE0266000u); // eor r6, r6, r0
        put32(c.image, i++, 0xE08661E1u); // add r6, r6, r1, ror #3
        put32(c.image, i++, 0xE0266002u); // eor r6, r6, r2
        put32(c.image, i++, 0xE0866003u); // add r6, r6, r3
        put32(c.image, i++, 0xE026600Cu); // eor r6, r6, r12
    }
    put32(c.image, i++, 0xE2577001u); // subs r7, r7, #1
    put32(c.image, i, 0x1A000000u | ((top - (i + 2)) & 0xFFFFFF)); // bne top
    i++;
    put32(c.image, i++, 0xE2855001u); // add r5, r5, #1
    put32(c.image, i, 0xEAFFFFFDu); // b the instruction before
    i++;

    arm_registers(r, c, i);
    common_setup(r, c, 300);
    c.reg[9] = DATA + 0x100;
    for (u32 k = 0; k < calls; k++) {
        u32 divisor = 0;
        const u32 dividend = division_operand_pair(r, divisor);
        put32(c.image, (DATA + 0x100 - BASE) / 4 + 2 * k, dividend);
        put32(c.image, (DATA + 0x100 - BASE) / 4 + 2 * k + 1, divisor);
    }
    c.tune.count_exits = r.chance(50);
    c.check_wild = false;
    // A call is 136 instructions at most and the code around it a dozen.
    c.slices = { calls * turns * 150 + 200 + r.below(300), 30 + r.below(60) };
    c.hook_addrs.clear();
    return c;
}

int main(int argc, char **argv) {
    // Named arguments, anywhere: division=<the routine's code as hex words>.
    for (int a = 1; a < argc;) {
        const std::string arg = argv[a];
        if (arg.rfind("division=", 0) == 0) {
            for (std::size_t at = 9; at + 8 <= arg.size(); at += 8) {
                // Bytes as they are in memory: the low byte of a word first.
                u32 word = 0;
                for (int b = 0; b < 4; b++) word |= static_cast<u32>(std::stoul(arg.substr(at + 2 * b, 2), nullptr, 16)) << (8 * b);
                g_division_code.push_back(word);
            }
            std::printf("    the ARM runtime's division: %zu words of the firmware's code were handed over\n", g_division_code.size());
            for (int b = a; b + 1 < argc; b++) argv[b] = argv[b + 1];
            argc--;
        } else {
            a++;
        }
    }
    const u64 seed = argc > 1 ? std::strtoull(argv[1], nullptr, 0) : 1;
    const u64 count = argc > 2 ? std::strtoull(argv[2], nullptr, 0) : 20000;
    const long long only = argc > 3 ? std::atoll(argv[3]) : -1; // one case, to look at a failure
    const bool trace = argc > 4; // any fourth argument: name every case as it starts
    g_verbose = trace && only >= 0; // and for one case, every instruction of its first pass

    machine ref, jit, scout;
    g_ref = &ref;
    g_jit = &jit;
    g_scout = &scout;
    static machine watch;
    g_watch = &watch;

    static arm::standin::routine routine{};
    routine.name = "the test's routine";
    routine.address = CODE + 4 * FN_INDEX;
    routine.thumb = false;
    routine.run = fn_standin;
    routine.code[0] = { 0, sizeof(FN_CODE), arm::standin::hash_bytes(reinterpret_cast<const u8 *>(FN_CODE), sizeof(FN_CODE)) };
    arm::standin::set_test_routine(&routine);

    for (u64 n = 0; n < count; n++) {
        if (only >= 0 && static_cast<u64>(only) != n) continue;
        rng r(seed * 1000003ull + n);
        test_case c;
        const u32 kind = r.below(100);
        if (n < 4) c = workload_case(r, n & 1);
        else if (kind < 40) c = arm_case(r);
        else if (kind < 80) c = thumb_case(r);
        else if (kind < 87) c = interworking_case(r);
        else if (kind < 91) c = bulk_loop_case(r);
        else if (kind < 95) c = self_modifying_case(r);
        else if (kind >= 98 && !g_division_code.empty()) c = division_case(r);
        else c = standin_case(r);
        process_setup(r, c);

        if (trace) {
            // The last line printed names the case a crash happened in.
            std::printf("case %llu: %s\n", (unsigned long long)n, c.what.c_str());
            std::fflush(stdout);
        }
        if (!check(c)) {
            std::printf("FAILED: seed %llu, case %llu (run it alone: difftest.sh %llu %llu %llu)\n", (unsigned long long)seed,
                (unsigned long long)n, (unsigned long long)seed, (unsigned long long)count, (unsigned long long)n);
            return 1;
        }
    }

    if (!arm::wasmjit::available()) {
        std::printf("FAILED: the recompiler did not run here\n");
        return 1;
    }
    const arm::wasmjit::counters t = arm::wasmjit::totals();
    std::printf("ok: seed %llu, %llu cases compared (%llu of them with the interpreter's bulk loop step); left out: %llu that "
                "left their code, changed it, ran it in both instruction sets or reached a coprocessor instruction, %llu with an "
                "undefined instruction (%llu of them seen only with the recompiler on), %llu with the bulk loop step attached or run by chance, %llu the "
                "interpreter runs differently stepped and in blocks; "
                "%llu regions compiled, %llu refused, %llu rejected by the host, %llu guest instructions in compiled code\n",
        (unsigned long long)seed, (unsigned long long)g_run, (unsigned long long)g_bulk_cases, (unsigned long long)g_skipped,
        (unsigned long long)g_undefined, (unsigned long long)g_undefined_one_sided, (unsigned long long)g_bulk_left_out,
        (unsigned long long)g_inconsistent, (unsigned long long)t.regions,
        (unsigned long long)t.refused, (unsigned long long)t.failed, (unsigned long long)t.insts);
    std::printf("    of those left out, %llu for a load or store that writes its base back into R15\n", (unsigned long long)g_base_r15);
    std::printf("    functions thrown away because their code changed %llu; regions compiled for all address spaces %llu, "
                "blocks given their function when they were translated %llu, times the translations started again and the functions stayed %llu\n",
        (unsigned long long)t.forgotten, (unsigned long long)t.shared, (unsigned long long)t.adopted, (unsigned long long)t.kept);
    std::printf("    blocks of all address spaces entered under a process with code of its own %llu, kept blocks taken off a function that went %llu, "
                "blocks of rewritten code that asked sooner %llu\n",
        (unsigned long long)t.aliased, (unsigned long long)t.unhooked, (unsigned long long)t.eager);
    std::printf("    by kind, compared of made:");
    for (int k = 0; k < KIND_COUNT; k++) {
        std::printf(" %s %llu of %llu%s", KIND_NAMES[k], (unsigned long long)g_compared[k], (unsigned long long)g_made[k], k + 1 < KIND_COUNT ? "," : "\n");
    }

    if (only >= 0) {
        return 0; // one case alone says nothing about the whole
    }
    if (t.regions == 0 || t.insts == 0 || t.failed) {
        std::printf("FAILED: nothing ran in compiled code, or the host rejected a module\n");
        return 1;
    }
    // What the cases that count (one in ten does) saw of the access groups, of blocks
    // that branch to themselves, of the ways from one function to the next and of the
    // stand-in: each path must have been taken. In a run of PATHS_FROM cases and more:
    // the rare ones are taken a handful of times in 5,000 cases, by a few counting cases,
    // and a shorter run can miss one with nothing wrong. Of 60 seeds of 5,000 cases seven
    // did (four times no stand-in after which compiled code went on at the caller, twice
    // no access of a group that had to ask for itself, once one of the ways compiled
    // code is kept and found again; a block's copy without groups ran once in the
    // leanest) and of 40 seeds of 20,000 none, the rarest path taken ten times in the
    // leanest.
    constexpr u64 PATHS_FROM = 20000; // the size of a run without a count given
    const std::uint32_t *seen = arm::wasmjit::exit_counts();
    using namespace arm::wasmjit;
    std::printf("    counted in one case in ten: %u access groups looked up, %u accesses served by one, %u that had to ask for themselves; "
                "%u branches to an earlier block, %u of them a block to itself, %u of those round a loop of the block's own; functions left for a known address %u times, for a computed one %u; "
                "the stand-in called from compiled code %u times, %u of them going on at the caller inside the function; in all %llu steps "
                "from one function to the next, and the stand-in ran %llu times and declined %llu times\n",
        seen[MIX_GROUP], seen[MIX_GROUPED], seen[MIX_GROUP_MISS], seen[MIX_BACK], seen[MIX_SELF], seen[MIX_LOOP],
        seen[MIX_OUT_KNOWN], seen[MIX_OUT_COMPUTED], seen[MIX_STANDIN], seen[MIX_STANDIN_BACK], (unsigned long long)t.chained,
        (unsigned long long)g_standin_ran, (unsigned long long)g_standin_declined);
    std::printf("    blocks compiled in two copies for their access groups ran the copy without them %u times (a group's page not found)\n",
        seen[MIX_SECOND_COPY]);
    if (count >= PATHS_FROM && !seen[MIX_SECOND_COPY]) {
        std::printf("FAILED: no block ran its copy without access groups\n");
        return 1;
    }
    if (!g_division_code.empty()) {
        std::printf("    the ARM runtime's division was done by written-out code %u times (counted in half of its cases)\n", seen[MIX_WRITTEN_OUT]);
        if (count >= PATHS_FROM && !seen[MIX_WRITTEN_OUT]) {
            std::printf("FAILED: the written-out division never ran\n");
            return 1;
        }
    }
    if (count >= PATHS_FROM && (!seen[MIX_GROUP] || !seen[MIX_GROUPED] || !seen[MIX_GROUP_MISS] || !seen[MIX_SELF] || !seen[MIX_LOOP] || !seen[MIX_OUT_KNOWN]
            || !seen[MIX_OUT_COMPUTED] || !seen[MIX_STANDIN] || !seen[MIX_STANDIN_BACK] || !t.chained || !g_standin_ran
            || !g_standin_declined)) {
        std::printf("FAILED: a path of the access groups, of the blocks that branch to themselves, of the steps between functions or of "
                    "the stand-in was never taken\n");
        return 1;
    }
    // The ways compiled code is kept and found again must have been taken.
    if (count >= PATHS_FROM && (!t.forgotten || !t.shared || !t.adopted || !t.kept || !t.aliased || !t.unhooked || !t.eager)) {
        std::printf("FAILED: no case reached one of: code forgotten by range, a function shared between address spaces, a block adopted, functions kept, "
                    "a shared block entered under a process of its own, a kept block taken off a function that went, a block of rewritten code that asked sooner\n");
        return 1;
    }
    // The watched pass must have seen both: slices that changed memory, with the word
    // named, and slices that left it as it was.
    std::printf("    watched: %llu cases and %llu with a stand-in, in %llu slices (%llu left out for a slice too long to watch); the watch said "
                "changed %llu times, naming a word %llu times, and unchanged %llu times\n", (unsigned long long)g_watched,
        (unsigned long long)g_watched_standin, (unsigned long long)g_watched_slices, (unsigned long long)g_watch_long,
        (unsigned long long)g_watch_changed, (unsigned long long)g_watch_named, (unsigned long long)g_watch_unchanged);
    if (count >= 5000 && (!g_watch_changed || !g_watch_named || !g_watch_unchanged || !g_watched_standin || g_watched * 3 < g_run)) {
        std::printf("FAILED: the watched pass saw no slice that changed memory, none that left it, or too few cases\n");
        return 1;
    }
    // A generator that makes programs the first pass throws out tests nothing,
    // and neither does a kind of which hardly a case is compared.
    for (int k = 0; k < KIND_COUNT; k++) {
        if (g_made[k] >= 40 && g_compared[k] * 4 < g_made[k]) {
            std::printf("FAILED: of %llu \"%s\" cases only %llu were compared\n", (unsigned long long)g_made[k], KIND_NAMES[k],
                (unsigned long long)g_compared[k]);
            return 1;
        }
    }
    // An undefined instruction seen only with the recompiler on can be the
    // interpreter's doing (see check()), one case in tens of thousands. More
    // than that is compiled code going where it should not.
    if (g_undefined_one_sided * 1000 > count + 1000) {
        std::printf("FAILED: %llu cases met an undefined instruction only with the recompiler on\n", (unsigned long long)g_undefined_one_sided);
        return 1;
    }
    return 0;
}
