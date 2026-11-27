// A profile's expressions run as a program in the emulator (the fork's
// src/emu/enhance/src/expr.cpp). This holds the program against the walk of
// the expression as it was written: every expression of every profile (one a
// line in the file given), and a few made up for what profiles use little,
// with random registers, variables and memory that has holes. Both must give
// the same value and the same fault, and the program must not read more.
//
// Built and run by tools/re/selftest.py when the fork is checked out and
// there is a compiler:
//
//   g++ -O2 -std=c++20 -I eka2l1/src/emu/enhance/include tools/re/exprcheck.cpp eka2l1/src/emu/enhance/src/expr.cpp -o check
//   ./check expressions.txt
#include <enhance/expr.h>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <random>
#include <string>
#include <vector>
using namespace eka2l1::enhance;
static std::vector<unsigned char> memory(1 << 16);
static unsigned reads = 0;
static bool rd(void *, std::uint32_t addr, void *out, std::uint32_t size) {
    reads++;
    if (addr >= 0x20000 || (addr & 0x1F000) == 0x7000) return false;   // holes
    for (std::uint32_t n = 0; n < size; n++) static_cast<unsigned char *>(out)[n] = memory[(addr + n) & 0xFFFF];
    return true;
}
int main(int argc, char **argv) {
    std::mt19937 rng(12345);
    for (auto &b : memory) b = static_cast<unsigned char>(rng());
    std::ifstream in(argv[1]);
    std::string line;
    name_table names;
    std::vector<expr> all;
    int programs = 0, bad = 0, compiled = 0, failed = 0;
    while (std::getline(in, line)) {
        if (line.empty()) continue;
        try { all.push_back(expr::compile(line, names)); compiled++; } catch (const std::exception &) { failed++; }
    }
    // some made-up ones for what profiles use little
    for (const char *extra : { "sel(r0 & 1, u32(r1) / (r2 & 3), s16(r3 + 2) % (r4 & 7))", "(r0 & 1) && u8(r1) || !(r2 & 2) && s8(r3)", "fx(r0, r1 & 7) + bits(r2) - sar(r3, r4) + min(r5, 3) + max(2, r6) + abs(0 - r7)",
             "(u32(r1 + 8) - 0.5) * (u32(r1 + 8) - 0.5) + sel(r0 & 1, (u32(r1 + 8) - 0.5), 7) / (u32(r1 + 8) - 0.5)", "1 / 0 + r0 % 0 + 5 / (r0 & 0)", "reg(r0 & 15) ^ ~r1 | r2 << 3 >> (r3 & 5)", "cpsr + i + p + pc + lr + sp",
             "-0.0 * r0 && 5", "r0 < 5 || r0 >= 9 && r1 <= 3 || r2 > 7 || r3 != 3 || r4 == 1", "3 - r0 - (4 - r1) * 2 / 3 % 5" })
        all.push_back(expr::compile(extra, names));
    std::vector<double> vars(names.names.size() + 4);
    for (auto &e : all) programs += e.has_program();
    for (int round = 0; round < 3000; round++) {
        eval_context a;
        for (int n = 0; n < 16; n++) a.regs[n] = (round % 3 == 0) ? rng() : (rng() & 0x1FFFF);
        a.cpsr = rng(); a.i = rng() & 3; a.p = rng() & 0x1FFFF;
        for (auto &v : vars) v = (round % 5 == 0) ? 0.0 : (round % 7 == 0 ? std::ldexp(double(int(rng())), -12) : double(rng() & 0xFFFF));
        a.vars = &vars; a.read = rd;
        eval_context b = a;
        for (auto &e : all) {
            a.fault = b.fault = false;
            reads = 0; const double x = e.eval_tree(a); const unsigned tree_reads = reads;
            reads = 0; const double y = e.eval(b); const unsigned program_reads = reads;
            const bool same = (std::memcmp(&x, &y, 8) == 0) || (std::isnan(x) && std::isnan(y));
            if (!same || a.fault != b.fault || program_reads > tree_reads) {
                if (bad++ < 10) std::printf("DIFFERS: %s\n  tree %.17g fault %d reads %u, program %.17g fault %d reads %u\n", e.text().c_str(), x, a.fault, tree_reads, y, b.fault, program_reads);
            }
        }
    }
    std::printf("%d expressions (%d of the profiles, %d not compiled), %d with a program, %d differences\n", int(all.size()), compiled, failed, programs, bad);
    return bad ? 1 : 0;
}
