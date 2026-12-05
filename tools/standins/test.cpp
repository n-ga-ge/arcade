// The test of the emulator's stand-ins (eka2l1/src/emu/cpu/include/cpu/dyncom/standin.h):
// host code that does the work of a guest routine. Each routine is run on the
// interpreter twice from the same state, once as the guest's own code and once
// with its stand-in, on inputs made up at random, and everything a caller could
// see is compared: the sixteen registers, the flags, the Thumb state, memory,
// and the number of instructions the stand-in says it stood in for. Inputs a
// stand-in must leave to the routine are tried too: it has to say it declined.
//
// The guest's code is not in the repository. test.py hands it over as files:
// the firmware (testdata/NGAGE.ROM), the emulator's own screen driver
// (eka2l1/src/patch/scdv/group/scdv_v81a.dll, relocated to where it is told)
// the start of the N-Gage 2.0 phone's firmware (the ROM image of the device
// archive testdata/devices/rm-409.zip), and the code of the N-Gage 2.0
// runtime's ngibackbuffer.dll as it is in a running game's memory (test.py
// says how to get it).
//
//   standin_test [--rom FILE] [--scdv FILE] [--phone FILE] [--backbuffer FILE] [--only TEXT] [--cases N] [--seed N] [--verbose]
#include <cpu/12l1r/exclusive_monitor.h>
#include <cpu/dyncom/arm_dyncom.h>
#include <cpu/dyncom/standin.h>

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <functional>
#include <random>
#include <string>
#include <vector>

using namespace eka2l1;
namespace standin = eka2l1::arm::standin;

namespace {
    constexpr std::uint32_t PAGE_BITS = 12;
    constexpr std::uint32_t PAGE = 1U << PAGE_BITS;

    constexpr std::uint32_t RAM_BASE = 0x00400000;
    constexpr std::uint32_t RAM_SIZE = 0x00040000;
    constexpr std::uint32_t ROM_BASE = 0x50000000;
    constexpr std::uint32_t SCDV_BASE = 0x51900000;
    constexpr std::uint32_t PHONE_BASE = 0x80000000;
    constexpr std::uint32_t BACKBUFFER_BASE = 0x70000000;
    // Where a case puts a copy of a loop that is found by its code, with an
    // `svc` behind it to end the run: below the stack, above the return points.
    constexpr std::uint32_t LOOP_COPY = RAM_BASE + 0x400;

    // Where things are in the RAM: the two return points (an ARM and a Thumb
    // `svc`, which ends a run), the stack, and room for a case's own data.
    constexpr std::uint32_t RETURN_ARM = RAM_BASE + 0x100;
    constexpr std::uint32_t RETURN_THUMB = RAM_BASE + 0x200;
    constexpr std::uint32_t STACK_TOP = RAM_BASE + 0x8000;
    constexpr std::uint32_t DEAD_STACK = 0x400;
    constexpr std::uint32_t DATA = RAM_BASE + 0x10000;
    constexpr std::uint32_t DATA_SIZE = RAM_SIZE - 0x10000;

    struct region {
        std::uint32_t base = 0;
        std::vector<std::uint8_t> bytes;
        prot access = prot_read_write_exec;

        bool has(const std::uint32_t addr, const std::uint32_t length) const {
            return (addr >= base) && (static_cast<std::uint64_t>(addr) - base + length <= bytes.size());
        }
    };

    region ram, rom, scdv, phone, backbuffer;
    arm::dyncom_core *core = nullptr;
    bool stopped_by_call = false;

    region *region_of(const std::uint32_t addr, const std::uint32_t length) {
        for (region *candidate : { &ram, &rom, &scdv, &phone, &backbuffer }) {
            if (candidate->has(addr, length)) {
                return candidate;
            }
        }
        return nullptr;
    }

    /// What the emulator's memory manager does on an access the page cache missed.
    template <typename T>
    bool guest_read(const std::uint32_t addr, T *out) {
        region *where = region_of(addr, sizeof(T));
        if (!where) {
            return false;
        }
        std::memcpy(out, &where->bytes[addr - where->base], sizeof(T));
        const std::uint32_t page = addr & ~(PAGE - 1);
        core->set_tlb_page(page, &where->bytes[page - where->base], where->access);
        return true;
    }

    template <typename T>
    bool guest_write(const std::uint32_t addr, T *in) {
        region *where = region_of(addr, sizeof(T));
        if (!where || !(where->access & prot_write)) {
            return false;
        }
        std::memcpy(&where->bytes[addr - where->base], in, sizeof(T));
        const std::uint32_t page = addr & ~(PAGE - 1);
        core->set_tlb_page(page, &where->bytes[page - where->base], where->access);
        return true;
    }

    bool load(region &into, const std::string &path, const std::uint32_t base, const prot access) {
        std::ifstream file(path, std::ios::binary);
        if (!file) {
            return false;
        }
        into.bytes.assign(std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>());
        into.bytes.resize((into.bytes.size() + PAGE - 1) & ~static_cast<std::size_t>(PAGE - 1));
        into.base = base;
        into.access = access;
        return !into.bytes.empty();
    }

    template <typename T>
    void poke(const std::uint32_t addr, const T value) {
        std::memcpy(&ram.bytes[addr - RAM_BASE], &value, sizeof(T));
    }

    // --- one case --------------------------------------------------------------------------------------------------

    struct machine {
        std::uint32_t reg[16] = {};
        std::uint32_t flags = 0; // N, Z, C, V in bits 31 to 28
        bool thumb = false;
    };

    struct test_case {
        machine start;

        /// Pages that are in the interpreter's page cache when the routine
        /// starts, as if the guest had just used them. A stand-in has to ask
        /// for the others the way the interpreter does, which is tested by
        /// leaving some out.
        std::vector<std::uint32_t> touched;
    };

    using rng = std::mt19937;

    std::uint32_t any(rng &random) {
        return static_cast<std::uint32_t>(random());
    }

    std::uint32_t below(rng &random, const std::uint32_t limit) {
        return static_cast<std::uint32_t>(random() % limit);
    }

    /// A number of the kinds arithmetic goes wrong on.
    std::uint32_t tricky(rng &random) {
        switch (below(random, 10)) {
        case 0:
            return below(random, 20);
        case 1:
            return 0U - below(random, 20);
        case 2:
            return 1U << below(random, 32);
        case 3:
            return (1U << below(random, 32)) - 1;
        case 4:
            return 0x80000000U + below(random, 3) - 1;
        case 5:
            return below(random, 70000);
        case 6:
            return any(random) >> below(random, 32);
        default:
            return any(random);
        }
    }

    void touch(test_case &what, const std::uint32_t addr, const std::uint32_t length) {
        for (std::uint32_t page = addr & ~(PAGE - 1); page < addr + length; page += PAGE) {
            what.touched.push_back(page);
        }
    }

    /// The state every case starts from: registers of no meaning, a return
    /// address in ARM or in Thumb code, the stack.
    test_case blank(rng &random, const std::uint32_t entry, const bool thumb) {
        test_case made;
        for (std::uint32_t &value : made.start.reg) {
            value = any(random);
        }
        made.start.reg[13] = STACK_TOP - 4 * below(random, 64);
        made.start.reg[14] = (random() & 1) ? (RETURN_THUMB | 1) : RETURN_ARM;
        made.start.reg[15] = entry;
        made.start.flags = any(random) & 0xF0000000U;
        made.start.thumb = thumb;
        touch(made, made.start.reg[13] - DEAD_STACK, DEAD_STACK + 0x100);
        touch(made, RETURN_ARM, 0x200);
        return made;
    }

    struct result {
        machine end;
        std::uint32_t instructions = 0;
        std::vector<std::uint8_t> memory;
        bool returned = false;
    };

    /// `budget` 0 runs until the routine has returned; another number runs
    /// that many instructions and stops.
    result run(const test_case &what, const std::vector<std::uint8_t> &memory, const bool with_standins, const std::uint32_t budget = 0) {
        ram.bytes = memory;
        standin::set_enabled(with_standins);

        core->flush_tlb();
        for (const std::uint32_t page : what.touched) {
            std::uint8_t byte = 0;
            guest_read(page, &byte);
        }

        for (int n = 0; n < 16; n++) {
            core->set_reg(n, what.start.reg[n]);
        }
        core->set_cpsr(0x10 | what.start.flags | (what.start.thumb ? 0x20 : 0));

        result got;
        stopped_by_call = false;

        if (budget) {
            core->run(budget);
            got.instructions = core->get_num_instruction_executed();
        } else {
            // A routine that loops for ever would be a bug of the case, not of a stand-in.
            for (int slice = 0; (slice < 64) && !stopped_by_call; slice++) {
                core->run(100000);
                got.instructions += core->get_num_instruction_executed();
            }
        }

        got.returned = stopped_by_call;
        for (int n = 0; n < 16; n++) {
            got.end.reg[n] = core->get_reg(n);
        }
        got.end.flags = core->get_cpsr() & 0xF0000000U;
        got.end.thumb = (core->get_cpsr() & 0x20) != 0;
        got.memory.swap(ram.bytes);
        return got;
    }

    std::string difference(const test_case &what, const result &guest, const result &host) {
        char text[256];

        if (guest.returned != host.returned) {
            return "one of the two did not come back";
        }

        for (int n = 0; n < 16; n++) {
            if (guest.end.reg[n] != host.end.reg[n]) {
                std::snprintf(text, sizeof(text), "r%d is %08x, the routine leaves %08x", n, host.end.reg[n], guest.end.reg[n]);
                return text;
            }
        }

        if ((guest.end.flags != host.end.flags) || (guest.end.thumb != host.end.thumb)) {
            std::snprintf(text, sizeof(text), "the flags are %x%s, the routine leaves %x%s", host.end.flags >> 28,
                host.end.thumb ? " thumb" : "", guest.end.flags >> 28, guest.end.thumb ? " thumb" : "");
            return text;
        }

        // Memory, but for the stack below the stack pointer the routine was
        // entered with: what it saves there is dead when it returns.
        const std::uint32_t dead_end = what.start.reg[13] - RAM_BASE;
        const std::uint32_t dead_start = dead_end - DEAD_STACK;
        if (!std::memcmp(guest.memory.data(), host.memory.data(), dead_start)
            && !std::memcmp(guest.memory.data() + dead_end, host.memory.data() + dead_end, RAM_SIZE - dead_end)) {
            return {};
        }

        for (std::uint32_t at = 0; at < RAM_SIZE; at++) {
            if ((guest.memory[at] != host.memory[at]) && ((at < dead_start) || (at >= dead_end))) {
                std::snprintf(text, sizeof(text), "the byte at %08x is %02x, the routine leaves %02x", RAM_BASE + at, host.memory[at],
                    guest.memory[at]);
                return text;
            }
        }

        return {};
    }

    // --- the routines' cases ---------------------------------------------------------------------------------------

    struct subject {
        const char *name; // of the stand-in, as its table has it
        std::uint32_t entry;
        region *code;
        std::function<test_case(rng &, std::uint32_t entry, std::vector<std::uint8_t> &memory)> make;

        /// Changes a case into one the stand-in must decline, when the routine
        /// has inputs that are tested no other way: those on which the routine
        /// leaves through code this harness cannot run to its end (the
        /// firmware's exception for a division by zero), where a stand-in that
        /// went on regardless would divide by zero itself.
        std::function<void(test_case &, std::vector<std::uint8_t> &memory)> refuse = {};
    };

    test_case division_case(rng &random, const std::uint32_t entry, std::vector<std::uint8_t> &) {
        test_case made = blank(random, entry, false);
        made.start.reg[0] = tricky(random);
        made.start.reg[1] = tricky(random);

        // No division by zero here: the firmware raises an exception for it,
        // which leaves through system calls this harness does not have. That
        // the stand-in declines it is tested by division_by_zero().
        if (made.start.reg[1] == 0) {
            made.start.reg[1] = 3;
        }
        return made;
    }

    void division_by_zero(test_case &made, std::vector<std::uint8_t> &) {
        made.start.reg[1] = 0;
    }

    /// The ARM runtime's division takes a different way for every size of
    /// quotient (under 2, 16, 256, 2^14, 2^20, 2^26 and above) and for
    /// operands of either sign: half the cases pick the quotient's size and
    /// the signs and make the operands from them, so that every way is taken
    /// often; the rest are any two words.
    test_case runtime_division_case(rng &random, const std::uint32_t entry, std::vector<std::uint8_t> &memory) {
        test_case made = division_case(random, entry, memory);
        if (below(random, 2)) {
            return made;
        }

        const std::uint32_t quotient_bits = below(random, 33);
        std::uint32_t quotient = quotient_bits ? (any(random) >> (32 - quotient_bits)) : 0;
        std::uint32_t divisor = 1 + (any(random) >> (quotient_bits ? std::min<std::uint32_t>(31, quotient_bits + below(random, 3)) : below(random, 32)));
        std::uint64_t dividend = static_cast<std::uint64_t>(quotient) * divisor + below(random, divisor);
        const bool negative_dividend = below(random, 3) == 0;
        const bool negative_divisor = below(random, 3) == 0;
        const std::uint64_t most = (negative_dividend || negative_divisor) ? 0x80000000ULL : 0xFFFFFFFFULL;
        if (dividend > most) {
            dividend = most;
        }
        if (divisor > 0x80000000U) {
            divisor = 0x80000000U;
        }

        made.start.reg[0] = negative_dividend ? (0 - static_cast<std::uint32_t>(dividend)) : static_cast<std::uint32_t>(dividend);
        made.start.reg[1] = negative_divisor ? (0 - divisor) : divisor;
        return made;
    }

    /// Where a routine that is found by its code is in the code that was
    /// given: the first place that starts with its first word and has its
    /// first stretch's hash. 0 when it is not there.
    std::uint32_t located(const region &code, const char *name) {
        for (std::size_t n = 0; n < standin::count(); n++) {
            const standin::routine &routine = standin::routine_at(n);
            if (std::string(routine.name) != name) {
                continue;
            }
            const std::uint32_t length = routine.code[0].length;
            for (std::size_t at = 0; at + length <= code.bytes.size(); at += 4) {
                std::uint32_t first = 0;
                std::memcpy(&first, &code.bytes[at], 4);
                if ((first == routine.first_word) && (standin::hash_bytes(&code.bytes[at], length) == routine.code[0].hash)) {
                    return code.base + static_cast<std::uint32_t>(at);
                }
            }
        }
        return 0;
    }

    /// The back buffer's loop over a line, copied to LOOP_COPY with an `svc`
    /// behind it: r0 the words of 16-bit pixels, r1 the pixels (an even
    /// number), r2 where the 32-bit pixels go. Lines of every length up to
    /// 600 pixels, anywhere in the data, so that they cross pages; one case
    /// in ten has words that are not at a multiple of four, or the two lines
    /// over each other, which the stand-in leaves to the loop. (A count that
    /// is odd or zero is not made: the loop would go round two thousand
    /// million times before it came back.)
    test_case line_copy_case(rng &random, const std::uint32_t entry, std::vector<std::uint8_t> &memory) {
        static const std::uint32_t at = located(backbuffer, "ngibackbuffer: a line of 16-bit pixels to 32 bits");
        test_case made = blank(random, entry, false);
        if (at) {
            std::memcpy(&memory[entry - RAM_BASE], &backbuffer.bytes[at - backbuffer.base], 80);
        }
        const std::uint32_t svc = 0xEF000000U;
        std::memcpy(&memory[entry + 80 - RAM_BASE], &svc, 4);
        touch(made, entry, 0x100);

        const std::uint32_t pixels = 2 * (1 + below(random, 300));
        const std::uint32_t half = DATA_SIZE / 2;
        std::uint32_t source = DATA + 4 * below(random, (half - 2 * pixels) / 4);
        std::uint32_t target = DATA + half + 4 * below(random, (half - 4 * pixels) / 4);
        for (std::uint32_t n = 0; n < pixels / 2; n++) {
            const std::uint32_t word = any(random);
            std::memcpy(&memory[source + 4 * n - RAM_BASE], &word, 4);
        }

        const std::uint32_t odd = below(random, 20);
        if (odd == 0) {
            source += 1 + below(random, 3);
        } else if (odd == 1) {
            target = source + 4 * below(random, pixels / 2);
        }
        if (below(random, 3)) {
            touch(made, source, 2 * pixels);
        }
        if (below(random, 3)) {
            touch(made, target, 4 * pixels);
        }

        made.start.reg[0] = source;
        made.start.reg[1] = pixels;
        made.start.reg[2] = target;
        return made;
    }

    constexpr std::uint32_t MASKS[] = { 1, 3, 0xF, 0xFF, 0xFFF, 0xFFFF, 0xFFFFFF, 0xFFFFFFFF };

    /// A TBitmapUtil: +4 the word the position is in, +8 and +0xc the first
    /// and the end of the bitmap's words, +0x10 bits a pixel, +0x18 the bit
    /// position in the word, +0x1c the mask of a pixel, +0x20 words a line.
    test_case bitmap_util_case(rng &random, const std::uint32_t entry, std::vector<std::uint8_t> &memory, const bool set_pixel) {
        test_case made = blank(random, entry, true);
        const std::uint32_t object = DATA + 4 * below(random, 0x400);
        const std::uint32_t words = DATA + 0x2000;
        const std::uint32_t word_count = 0x400;
        const bool wild = below(random, 8) == 0;

        const auto field = [&](const std::uint32_t offset, const std::uint32_t value) {
            std::memcpy(&memory[object + offset - RAM_BASE], &value, 4);
        };

        for (std::uint32_t at = 0; at < word_count * 4; at += 4) {
            const std::uint32_t value = any(random);
            std::memcpy(&memory[words + at - RAM_BASE], &value, 4);
        }

        const std::uint32_t bits = 1U << below(random, 6);
        field(0x04, words + 4 * below(random, word_count));
        field(0x08, words);
        field(0x0C, words + 4 * (word_count - below(random, 3)));
        field(0x10, wild ? tricky(random) : bits);
        field(0x18, wild ? tricky(random) : (bits * below(random, 32 / bits)));
        field(0x1C, wild ? any(random) : MASKS[below(random, 8)]);
        field(0x20, below(random, 64));

        // Now and then the position is at the very end of the bitmap, or the
        // word it names is the object itself.
        if (below(random, 6) == 0) {
            field(0x04, words + 4 * (word_count - 1 - below(random, 2)));
            field(0x18, 32 - bits);
        }
        if (set_pixel && (below(random, 40) == 0)) {
            field(0x04, object + 4 * below(random, 9));
        }

        made.start.reg[0] = object;
        made.start.reg[1] = tricky(random);
        touch(made, object, 0x24);

        // Now and then the pixels are in no page of the page cache.
        if (below(random, 5) != 0) {
            touch(made, words, word_count * 4);
        }
        return made;
    }

    /// The font store's glyph cache: +4 its table of entries, +8 how many,
    /// +0xc a clock. An entry: +0 the character, +0x20 the font, +0x24 when it
    /// was last found.
    test_case glyph_case(rng &random, const std::uint32_t entry, std::vector<std::uint8_t> &memory) {
        test_case made = blank(random, entry, true);
        const std::uint32_t cache = DATA + 4 * below(random, 16);
        const std::uint32_t table = DATA + 0x1000;
        // Entries of 0x28 bytes from an address that puts some across two pages.
        const std::uint32_t entries_at = DATA + 0x4000 - 4 * below(random, 10);
        // Where the index goes: now and then a slot of the table itself, which
        // the routine then reads back as an entry. The stand-in declines that.
        const std::uint32_t result_at = (below(random, 30) == 0) ? (table + 4 * below(random, 8)) : (DATA + 0x800 + 4 * below(random, 8));

        const auto word = [&](const std::uint32_t addr, const std::uint32_t value) {
            std::memcpy(&memory[addr - RAM_BASE], &value, 4);
        };

        const std::uint32_t fonts[3] = { any(random), any(random), any(random) };
        std::uint32_t count = 1 + below(random, (below(random, 4) == 0) ? 300 : 24);
        const std::uint32_t fill = below(random, 101);
        std::vector<std::uint32_t> present;

        for (std::uint32_t n = 0; n < count; n++) {
            const std::uint32_t glyph = entries_at + 0x28 * n;
            if (below(random, 100) < fill) {
                word(table + 4 * n, glyph);
                word(glyph, below(random, 400));
                word(glyph + 0x20, fonts[below(random, 3)]);
                word(glyph + 0x24, (below(random, 10) == 0) ? tricky(random) : below(random, 5000));
                present.push_back(glyph);
            } else {
                word(table + 4 * n, 0);
            }
        }

        // The numbers of entries no cache has: none above all, where the
        // routine divides by zero and the stand-in has to decline.
        if (below(random, 60) == 0) {
            count = (random() & 1) ? 0 : (0U - below(random, 5));
        }

        word(cache + 4, table);
        word(cache + 8, count);
        word(cache + 12, tricky(random));
        if (result_at >= DATA + 0x800 && result_at < table) {
            word(result_at, any(random));
        }

        made.start.reg[0] = cache;
        made.start.reg[1] = fonts[below(random, 3)];
        made.start.reg[2] = (below(random, 3) == 0) ? tricky(random) : below(random, 400);
        made.start.reg[3] = result_at;

        // More often than chance would have it, a character that is there.
        if (!present.empty() && (random() & 1)) {
            const std::uint32_t glyph = present[below(random, static_cast<std::uint32_t>(present.size()))];
            std::memcpy(&made.start.reg[2], &memory[glyph - RAM_BASE], 4);
            std::memcpy(&made.start.reg[1], &memory[glyph + 0x20 - RAM_BASE], 4);
        }

        touch(made, cache, 16);
        touch(made, result_at, 4);
        if (below(random, 5) != 0) {
            touch(made, table, 4 * 300);
        }
        if (below(random, 5) != 0) {
            touch(made, entries_at, 0x28 * 300);
        }

        // A table of no entries makes the routine divide by zero, which leaves
        // through the firmware's exception code; keep the case to what this
        // harness can run to its end. empty_glyph_table() tests the decline.
        if (count == 0) {
            word(cache + 8, 1);
        }
        return made;
    }

    void empty_glyph_table(test_case &made, std::vector<std::uint8_t> &memory) {
        const std::uint32_t none = 0;
        std::memcpy(&memory[made.start.reg[0] + 8 - RAM_BASE], &none, 4);
    }

    // The screen driver's library: where its code has the loop over a line's
    // pixels and the table of virtual functions of the 12-bit devices.
    constexpr std::uint32_t SCDV_LINE_LOOP = 0x2550;
    constexpr std::uint32_t SCDV_VTABLE_12 = 0x671C;
    constexpr std::uint32_t SCDV_VTABLE_OTHER = 0x6894;
    // Plain drawing most of the time, and the modes that combine with what is there.
    constexpr std::uint32_t DRAW_MODES[] = { 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 32, 1, 2, 4, 8, 24 };

    test_case scdv_line_case(rng &random, const std::uint32_t entry, std::vector<std::uint8_t> &memory) {
        test_case made = blank(random, entry, false);
        const std::uint32_t object = DATA + 4 * below(random, 16);
        const std::uint32_t source = DATA + 0x1000 + below(random, 64);
        std::uint32_t target = DATA + 0x3000 + 2 * below(random, 64);
        const std::uint32_t pixels = 1 + below(random, (below(random, 4) == 0) ? 2500 : 200);

        for (std::uint32_t at = 0x1000; at < 0x6000; at++) {
            memory[DATA + at - RAM_BASE] = static_cast<std::uint8_t>(random());
        }

        // A source that overlaps where it goes, before or behind.
        if (below(random, 6) == 0) {
            target = (source & ~1U) + 2 * below(random, 8) - 8;
        }

        const auto word = [&](const std::uint32_t addr, const std::uint32_t value) {
            std::memcpy(&memory[addr - RAM_BASE], &value, 4);
        };

        // Rarely a device of another depth, which the stand-in must leave alone.
        word(object, SCDV_BASE + ((below(random, 30) == 0) ? SCDV_VTABLE_OTHER : SCDV_VTABLE_12));
        word(object + 0x38, 2);

        // The loop's registers where the function has them when it gets there,
        // and the frame its last instructions take the caller's registers from.
        const std::uint32_t start = below(random, 300);
        made.start.reg[4] = start;
        made.start.reg[8] = start;
        made.start.reg[5] = object;
        made.start.reg[6] = source;
        made.start.reg[7] = target;
        made.start.reg[9] = DRAW_MODES[below(random, 16)];
        made.start.reg[10] = pixels;

        const std::uint32_t frame = made.start.reg[13];
        for (int n = 0; n < 7; n++) {
            word(frame + 4 * n, any(random));
        }
        word(frame + 28, made.start.reg[14]);

        // The table of virtual functions is read for every pixel, so but for
        // the first line a device ever draws it is in the page cache.
        touch(made, object, 0x40);
        touch(made, frame, 0x40);
        if (below(random, 5) != 0) {
            touch(made, SCDV_BASE + SCDV_VTABLE_12, 0xC0);
            touch(made, SCDV_BASE + SCDV_VTABLE_OTHER, 0xC0);
        }
        if (below(random, 5) != 0) {
            touch(made, source, pixels * 2);
        }
        if (below(random, 5) != 0) {
            touch(made, target, pixels * 2);
        }
        return made;
    }

    int test(const subject &what, const std::uint32_t cases, const std::uint32_t seed, const bool verbose) {
        std::size_t index = standin::count();
        for (std::size_t n = 0; n < standin::count(); n++) {
            if (std::string(standin::routine_at(n).name) == what.name) {
                index = n;
            }
        }

        if (index == standin::count()) {
            std::printf("FAIL  %s: the emulator has no stand-in of that name\n", what.name);
            return 1;
        }

        if (what.code->bytes.empty()) {
            std::printf("skip  %s: its code was not given\n", what.name);
            return 0;
        }

        standin::counters &counted = standin::counters_at(index);
        const std::uint64_t calls_before = counted.calls.load();
        const std::uint64_t declined_before = counted.declined.load();
        rng random(seed);
        std::uint64_t guest_instructions = 0;
        std::uint64_t host_instructions = 0;
        std::uint32_t miscounted = 0;

        for (std::uint32_t n = 0; n < cases; n++) {
            std::vector<std::uint8_t> memory(RAM_SIZE, 0);
            const std::uint32_t arm_return = 0xEF000000U;
            const std::uint16_t thumb_return = 0xDF00;
            std::memcpy(&memory[RETURN_ARM - RAM_BASE], &arm_return, 4);
            std::memcpy(&memory[RETURN_THUMB - RAM_BASE], &thumb_return, 2);

            const test_case made = what.make(random, what.entry, memory);
            const std::uint64_t calls = counted.calls.load();
            const result guest = run(made, memory, false);
            const result host = run(made, memory, true);
            const bool stood_in = counted.calls.load() != calls;
            std::string wrong = difference(made, guest, host);

            if (wrong.empty() && !guest.returned) {
                wrong = "the routine did not come back in this harness: the case is no good";
            }

            // Both runs count the `svc` the routine returns to.
            if (wrong.empty() && stood_in) {
                guest_instructions += guest.instructions - 1;
                host_instructions += host.instructions - 1;
                if (guest.instructions != host.instructions) {
                    miscounted++;
                    if (verbose) {
                        std::printf("      case %u: %u instructions, the stand-in says %u\n", n, guest.instructions - 1,
                            host.instructions - 1);
                    }
                }
            }

            if (!wrong.empty()) {
                std::printf("FAIL  %s, case %u of seed %u: %s\n      entered with", what.name, n, seed, wrong.c_str());
                for (int r = 0; r < 15; r++) {
                    std::printf(" r%d=%08x", r, made.start.reg[r]);
                }
                std::printf(" flags=%x\n", made.start.flags >> 28);
                return 1;
            }
        }

        const std::uint64_t calls = counted.calls.load() - calls_before;
        const std::uint64_t declined = counted.declined.load() - declined_before;

        if (counted.found.load() == 0) {
            std::printf("FAIL  %s: the code at %08x is not what the stand-in is for\n", what.name, what.entry);
            return 1;
        }

        // A test in which the stand-in hardly ever ran proves nothing.
        if (calls < cases / 2) {
            std::printf("FAIL  %s: the stand-in ran in %llu of %u cases only\n", what.name, static_cast<unsigned long long>(calls), cases);
            return 1;
        }

        if (miscounted) {
            std::printf("FAIL  %s: the count of instructions is off in %u of %u cases (%llu counted, %llu said; --verbose names them)\n",
                what.name, miscounted, cases, static_cast<unsigned long long>(guest_instructions),
                static_cast<unsigned long long>(host_instructions));
            return 1;
        }

        // The inputs the stand-in must leave to the routine. Three instructions
        // of the routine are enough to see that it was entered with nothing
        // changed; the stand-in must say it declined, each time.
        std::uint32_t refused = 0;
        if (what.refuse) {
            for (; refused < 200; refused++) {
                std::vector<std::uint8_t> memory(RAM_SIZE, 0);
                test_case made = what.make(random, what.entry, memory);
                what.refuse(made, memory);

                const std::uint64_t calls_now = counted.calls.load();
                const std::uint64_t declined_now = counted.declined.load();
                const result guest = run(made, memory, false, 3);
                const result host = run(made, memory, true, 3);
                std::string wrong = difference(made, guest, host);

                if (wrong.empty() && ((counted.calls.load() != calls_now) || (counted.declined.load() != declined_now + 1))) {
                    wrong = "the stand-in did not decline";
                }

                if (!wrong.empty()) {
                    std::printf("FAIL  %s, a case it must leave to the routine (%u of seed %u): %s\n", what.name, refused, seed, wrong.c_str());
                    return 1;
                }
            }
        }

        std::printf("pass  %s: %u cases, the stand-in did %llu and left %llu to the guest's code; %llu instructions stood in for;"
                    " %u cases it must refuse\n",
            what.name, cases, static_cast<unsigned long long>(calls), static_cast<unsigned long long>(declined),
            static_cast<unsigned long long>(guest_instructions), refused);
        return 0;
    }
}

int main(int argc, char **argv) {
    std::string only;
    std::uint32_t cases = 20000;
    std::uint32_t seed = 1;
    bool verbose = false;

    for (int n = 1; n < argc; n++) {
        const std::string option = argv[n];
        const char *value = (n + 1 < argc) ? argv[n + 1] : "";

        if (option == "--rom") {
            if (!load(rom, value, ROM_BASE, prot_read_exec)) {
                std::printf("cannot read %s\n", value);
                return 2;
            }
            n++;
        } else if (option == "--scdv") {
            if (!load(scdv, value, SCDV_BASE, prot_read_exec)) {
                std::printf("cannot read %s\n", value);
                return 2;
            }
            n++;
        } else if (option == "--phone") {
            if (!load(phone, value, PHONE_BASE, prot_read_exec)) {
                std::printf("cannot read %s\n", value);
                return 2;
            }
            n++;
        } else if (option == "--backbuffer") {
            if (!load(backbuffer, value, BACKBUFFER_BASE, prot_read_exec)) {
                std::printf("cannot read %s\n", value);
                return 2;
            }
            n++;
        } else if (option == "--only") {
            only = value;
            n++;
        } else if (option == "--cases") {
            cases = static_cast<std::uint32_t>(std::strtoul(value, nullptr, 0));
            n++;
        } else if (option == "--seed") {
            seed = static_cast<std::uint32_t>(std::strtoul(value, nullptr, 0));
            n++;
        } else if (option == "--verbose") {
            verbose = true;
        } else {
            std::printf("usage: standin_test [--rom FILE] [--scdv FILE] [--phone FILE] [--backbuffer FILE] [--only TEXT] [--cases N] [--seed N] [--verbose]\n");
            return 2;
        }
    }

    ram.base = RAM_BASE;
    ram.bytes.assign(RAM_SIZE, 0);

    arm::r12l1::exclusive_monitor monitor(1);
    arm::dyncom_core the_core(&monitor, PAGE_BITS);
    core = &the_core;
    the_core.read_8bit = [](std::uint32_t a, std::uint8_t *v) { return guest_read(a, v); };
    the_core.read_16bit = [](std::uint32_t a, std::uint16_t *v) { return guest_read(a, v); };
    the_core.read_32bit = [](std::uint32_t a, std::uint32_t *v) { return guest_read(a, v); };
    the_core.read_64bit = [](std::uint32_t a, std::uint64_t *v) { return guest_read(a, v); };
    the_core.read_code = [](std::uint32_t a, std::uint32_t *v) { return guest_read(a, v); };
    the_core.write_8bit = [](std::uint32_t a, std::uint8_t *v) { return guest_write(a, v); };
    the_core.write_16bit = [](std::uint32_t a, std::uint16_t *v) { return guest_write(a, v); };
    the_core.write_32bit = [](std::uint32_t a, std::uint32_t *v) { return guest_write(a, v); };
    the_core.write_64bit = [](std::uint32_t a, std::uint64_t *v) { return guest_write(a, v); };
    the_core.system_call_handler = [&](std::uint32_t) {
        stopped_by_call = true;
        the_core.stop();
    };
    the_core.exception_handler = [&](arm::exception_type, std::uint32_t) {
        // A fault ends the run where it is; the two runs must agree on that too.
        the_core.stop();
        return false;
    };

    const subject subjects[] = {
        { "euser: signed division", 0x503A2F6C, &rom, division_case, division_by_zero },
        { "euser: signed remainder", 0x503A2FB4, &rom, division_case, division_by_zero },
        { "euser: unsigned division", 0x503A2FDC, &rom, division_case, division_by_zero },
        { "euser: unsigned division with remainder", 0x503A2FEC, &rom, division_case, division_by_zero },
        // The Nokia 5320's three copies of it.
        { "arm runtime: signed division with remainder", 0x80191968, &phone, runtime_division_case, division_by_zero },
        { "arm runtime: signed division with remainder", 0x8009AD6C, &phone, runtime_division_case, division_by_zero },
        { "arm runtime: signed division with remainder", 0x8019705C, &phone, runtime_division_case, division_by_zero },
        // The unsigned entry behind two of the copies.
        { "arm runtime: unsigned division with remainder", 0x80191ADC, &phone, division_case, division_by_zero },
        { "arm runtime: unsigned division with remainder, another copy", 0x801971C0, &phone, division_case, division_by_zero },
        { "arm runtime: unsigned division with remainder", 0x80191ADC, &phone, runtime_division_case, division_by_zero },
        { "ngibackbuffer: a line of 16-bit pixels to 32 bits", LOOP_COPY, &backbuffer, line_copy_case },
        { "fbscli: TBitmapUtil::SetPixel", 0x5055D2B0, &rom,
            [](rng &random, std::uint32_t entry, std::vector<std::uint8_t> &memory) { return bitmap_util_case(random, entry, memory, true); } },
        { "fbscli: TBitmapUtil::IncXPos", 0x5055D3BC, &rom,
            [](rng &random, std::uint32_t entry, std::vector<std::uint8_t> &memory) { return bitmap_util_case(random, entry, memory, false); } },
        { "fntstr: glyph cache search", 0x50554360, &rom, glyph_case, empty_glyph_table },
        { "scdv: a line of 12-bit pixels", SCDV_BASE + SCDV_LINE_LOOP, &scdv, scdv_line_case },
    };

    int failed = 0;
    std::size_t tested = 0;

    for (const subject &what : subjects) {
        if (only.empty() || (std::string(what.name).find(only) != std::string::npos)) {
            failed += test(what, cases, seed, verbose);
            tested++;
        }
    }

    // Every stand-in the emulator has must have its test here.
    if (only.empty()) {
        for (std::size_t n = 0; n < standin::count(); n++) {
            bool has_test = false;
            for (const subject &what : subjects) {
                has_test = has_test || (std::string(what.name) == standin::routine_at(n).name);
            }
            if (!has_test) {
                std::printf("FAIL  %s: a stand-in without a test\n", standin::routine_at(n).name);
                failed++;
            }
        }
    }

    if (!tested) {
        std::printf("no stand-in is called anything with \"%s\"\n", only.c_str());
        return 2;
    }

    return failed ? 1 : 0;
}
