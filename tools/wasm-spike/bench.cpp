// Interpreter speed spike: run an ARMv4T guest workload on EKA2L1's dyncom interpreter
// and report guest MIPS. Built unchanged for native (g++) and WASM (em++).
#include <cpu/dyncom/arm_dyncom.h>
#if EKA2L1_DYNCOM_WASMJIT
#include <cpu/dyncom/wasmjit/wasmjit.h>
#endif
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>
#include "guest_arm.h"
#include "guest_thumb.h"

using namespace eka2l1;

static constexpr std::uint32_t BASE = 0x00400000, SIZE = 0x00400000, PAGE_BITS = 12;
static std::vector<std::uint8_t> ram;
static arm::dyncom_core *core_ptr;

template <typename T>
static bool rd(std::uint32_t addr, T *out) {
    if (addr < BASE || addr - BASE + sizeof(T) > SIZE) return false;
    std::memcpy(out, &ram[addr - BASE], sizeof(T));
    const std::uint32_t page = addr & ~((1u << PAGE_BITS) - 1);
    core_ptr->set_tlb_page(page, &ram[page - BASE], prot_read_write_exec);   // refill like the real MMU
    return true;
}
template <typename T>
static bool wr(std::uint32_t addr, T *in) {
    if (addr < BASE || addr - BASE + sizeof(T) > SIZE) return false;
    std::memcpy(&ram[addr - BASE], in, sizeof(T));
    const std::uint32_t page = addr & ~((1u << PAGE_BITS) - 1);
    core_ptr->set_tlb_page(page, &ram[page - BASE], prot_read_write_exec);
    return true;
}

static double run(const char *name, const unsigned char *bin, unsigned len, std::uint32_t entry, bool thumb, double seconds, std::uint32_t slice) {
    ram.assign(SIZE, 0);
    std::memcpy(ram.data(), bin, len);
    arm::dyncom_core core(nullptr, PAGE_BITS);
    core_ptr = &core;
    core.read_8bit = [](std::uint32_t a, std::uint8_t *v) { return rd(a, v); };
    core.read_16bit = [](std::uint32_t a, std::uint16_t *v) { return rd(a, v); };
    core.read_32bit = [](std::uint32_t a, std::uint32_t *v) { return rd(a, v); };
    core.read_64bit = [](std::uint32_t a, std::uint64_t *v) { return rd(a, v); };
    core.read_code = [](std::uint32_t a, std::uint32_t *v) { return rd(a, v); };
    core.write_8bit = [](std::uint32_t a, std::uint8_t *v) { return wr(a, v); };
    core.write_16bit = [](std::uint32_t a, std::uint16_t *v) { return wr(a, v); };
    core.write_32bit = [](std::uint32_t a, std::uint32_t *v) { return wr(a, v); };
    core.write_64bit = [](std::uint32_t a, std::uint64_t *v) { return wr(a, v); };
    core.system_call_handler = [](std::uint32_t) {};
    core.exception_handler = [&](arm::exception_type t, std::uint32_t d) {
        std::printf("guest exception %d data=%08x pc=%08x\n", (int)t, d, core.get_pc());
        for (int i = 0; i < 16; i++) std::printf("r%d=%08x ", i, core.get_reg(i));
        std::printf("cpsr=%08x\n", core.get_cpsr());
        std::exit(1);
        return false;
    };
    core.set_cpsr(0x10 | (thumb ? 0x20 : 0));
    core.set_sp(BASE + SIZE - 16);
    core.set_pc(entry);

    using clock = std::chrono::steady_clock;
    const auto t0 = clock::now();
    std::uint64_t insts = 0;
    double el = 0;
    do {
        for (int i = 0; i < 200; i++) {
            core.run(slice);
            insts += core.get_num_instruction_executed();
        }
        el = std::chrono::duration<double>(clock::now() - t0).count();
    } while (el < seconds);
    std::uint32_t frames;
    std::memcpy(&frames, &ram[0x00500000 - BASE], 4);
    std::printf("%-6s %8.1f MIPS  %7.1f guest frames/s  (%.2fs, %llu insts, %u frames)\n", name, insts / el / 1e6,
        frames / el, el, (unsigned long long)insts, frames);
    return insts / el / 1e6;
}

#if EKA2L1_DYNCOM_WASMJIT
static void report_recompiler() {
    const arm::wasmjit::counters c = arm::wasmjit::totals();
    std::printf("       recompiler: %llu regions in %llu modules (%llu guest instructions, %llu module bytes) in %.1f ms, longest %.2f ms; "
                "%llu refused, %llu failed, %llu deferred; %llu entries, %llu steps between functions, %llu instructions in compiled code\n",
        (unsigned long long)c.regions, (unsigned long long)c.modules, (unsigned long long)c.region_insts, (unsigned long long)c.module_bytes,
        c.compile_us / 1000.0, c.compile_us_max / 1000.0, (unsigned long long)c.refused, (unsigned long long)c.failed,
        (unsigned long long)c.deferred, (unsigned long long)c.calls, (unsigned long long)c.chained, (unsigned long long)c.insts);
    if (arm::wasmjit::tune().count_exits) {
        // compiler.h has the slots' names: 313 to 317 are what compiled code did, the others what left it.
        // The counts add up over the runs (the Thumb line includes the ARM run's).
        const std::uint32_t *n = arm::wasmjit::exit_counts();
        std::printf("       counted:");
        for (std::size_t i = 0; i < arm::wasmjit::EXIT_SLOTS; i++) {
            if (n[i]) std::printf(" %zu: %u", i, n[i]);
        }
        std::printf("\n");
    }
}
#endif

// bench [seconds] [instructions per slice] [recompiler: 0 or 1] [what to switch off] [name=value ...]
int main(int raw_argc, char **raw_argv) {
    // An argument with "=" in it sets a switch by name, wherever it stands; the others go by position.
    std::vector<char *> positional{ raw_argv[0] };
    std::vector<std::string> named;
    for (int i = 1; i < raw_argc; i++) {
        if (std::strchr(raw_argv[i], '=')) named.emplace_back(raw_argv[i]);
        else positional.push_back(raw_argv[i]);
    }
    const int argc = static_cast<int>(positional.size());
    char **argv = positional.data();
    const double secs = argc > 1 ? std::atof(argv[1]) : 5.0;
    const std::uint32_t slice = argc > 2 ? std::strtoul(argv[2], nullptr, 0) : 20000;
    const bool recompile = argc > 3 && std::atoi(argv[3]) != 0;
#if EKA2L1_DYNCOM_WASMJIT
    arm::wasmjit::set_enabled(recompile);
    // A fourth argument switches parts of the recompiler off, to measure what each gains:
    // 1 functions that go on in one another by tail calls, 2 the recompiler's own page table.
    if (argc > 4) {
        const int off = std::atoi(argv[4]);
        arm::wasmjit::tune().link = !(off & 1);
        arm::wasmjit::tune().page_table = !(off & 2);
        arm::wasmjit::tune().registers = (off & 16) ? 0 : (off & 32) ? 1 : (off & 256) ? 3 : 2; // 16: registers in locals and written through, 32: stored at the exit, 256: per region
        arm::wasmjit::tune().direct_state = !(off & 64); // 64: the state addressed through a local
        arm::wasmjit::tune().system_calls = !(off & 128); // 128: system calls go back to the interpreter
        arm::wasmjit::tune().count_exits = off & 4; // and 4 counts what compiled code does (slower)
    }
    // Arguments with "=" set a switch by the name PUT /v1/web/recompiler has for it: accessGroups=0,
    // alignedTest=0, branchHints=0, directSteps=0, groupSpan=64, groupLeast=2, copiedSpan=256, countExits=1, the later
    // rounds' standinReturns, shortStandins, writtenOut, shortShifts, selectConditions, selectLone,
    // groupCopies, lateStores and selfLoops (0 or 1), and names=1 (functions named after their guest address, for
    // node --print-wasm-code).
    for (const std::string &argument : named) {
        const std::size_t eq = argument.find('=');
        const std::string name = argument.substr(0, eq);
        const std::uint32_t value = std::strtoul(argument.c_str() + eq + 1, nullptr, 0);
        arm::wasmjit::settings &tune = arm::wasmjit::tune();
        if (name == "accessGroups") tune.access_groups = value;
        else if (name == "groupSpan") tune.group_span = value;
        else if (name == "groupLeast") tune.group_least = value;
        else if (name == "copiedSpan") tune.copied_span = value;
        else if (name == "alignedTest") tune.aligned_test = value;
        else if (name == "branchHints") tune.branch_hints = value;
        else if (name == "directSteps") tune.direct_steps = value;
        else if (name == "countExits") tune.count_exits = value;
        else if (name == "names") tune.names = value;
        else if (name == "threshold") tune.threshold = value;
        else if (name == "standinReturns") tune.standin_returns = value;
        else if (name == "shortStandins") tune.short_standins = value;
        else if (name == "writtenOut") tune.written_out = value;
        else if (name == "shortShifts") tune.short_shifts = value;
        else if (name == "selectConditions") tune.select_conditions = value;
        else if (name == "selectLone") tune.select_lone = value;
        else if (name == "groupCopies") tune.group_copies = value;
        else if (name == "lateStores") tune.late_stores = value;
        else if (name == "selfLoops") tune.self_loops = value;
        else {
            std::printf("no switch \"%s\"\n", name.c_str());
            return 2;
        }
    }
#else
    if (recompile) {
        std::printf("this build has no recompiler\n");
        return 2;
    }
#endif
    std::printf("%s\n", recompile ? "recompiler" : "interpreter");
    run("arm", guest_arm_bin, guest_arm_bin_len, guest_arm_entry, false, secs, slice);
#if EKA2L1_DYNCOM_WASMJIT
    if (recompile) report_recompiler();
#endif
    run("thumb", guest_thumb_bin, guest_thumb_bin_len, guest_thumb_entry, false, secs, slice);
#if EKA2L1_DYNCOM_WASMJIT
    if (recompile) report_recompiler();
#endif
    return 0;
}
