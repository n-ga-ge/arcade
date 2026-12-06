// The rule by which a guest thread that waits on the clock in a loop is
// rested (the fork's src/emu/common/include/common/webdiag/spin.h), held
// against made-up guests on a made-up host. No emulator and no browser:
// spinrule.sh builds this file with the host's compiler and runs it.
//
// A guest here is a program of the shape games have: work for a while (other
// system calls, a lot of code), then read a clock in a loop until the frame's
// time is up. The host is a fine clock this file moves by hand, a page clock
// made from it (whole milliseconds, stepping somewhere inside the fine
// clock's millisecond), and a sleep that takes as long as the test says.
//
// The processor is made up too: it says what its registers hold at a reading
// and whether a turn of the loop stored something new into memory, and it
// watches its stores when the rule asks (a watched reading takes twenty
// times as long, as an interpreter that looks at every store does).
//
// What is held for every guest: with the switch on it must see each step of
// its clock as soon as it would with the switch off (within two readings,
// watched ones counted), and draw as many frames. Then, per guest, whether
// it rests at all: a loop that only waits must, a loop that does anything
// else must not, however much it looks like a wait from outside.
#define EKA2L1_SPIN_TEST 1
#include <common/webdiag/spin.h>

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <string>

using namespace eka2l1::webdiag;

namespace {
    constexpr std::uint64_t BASE_US = 63900000000123456ULL; // The guest's time of day when the page's clock reads 0.
    constexpr std::uint64_t TICK_US = 15625;
    constexpr std::uint64_t NTICK_US = 1000;
    constexpr std::uint64_t FAST_US = 30;

    struct guest {
        const char *name = "";
        spin_clock clock = spin_clock_time;
        bool eka1 = false; ///< The time of day moves with the tick.
        double frame_ms = 33.0; ///< A frame's time; the loop waits until it is up.
        double work_ms = 8.13; ///< What the guest does before it waits (0: it only waits).
        double pause_ms = 0.0; ///< Time between two waits spent in a proper wait of the kernel.
        double reading_ms = 0.00053; ///< What one reading costs the host.
        std::uint64_t per_reading = 60; ///< Guest instructions for one.
        std::uint32_t slice = 400; ///< Readings in a time slice that nothing cuts short.
        std::uint32_t places = 1; ///< The loop reads the clock in this many places in turn.
        std::uint32_t alike = 1; ///< ... each of them this many times with the same registers and another stack below them.
        bool counts = false; ///< A register changes at every reading.
        bool floats = false; ///< A floating-point register does.
        bool stores = false; ///< Each turn stores something new into memory (a counter, wherever it is kept).
        bool calls = false; ///< Another system call is made between two readings.
        bool alone = true; ///< No other guest thread is ready.
        // A loop through the active scheduler: an active object that
        // completes its own request, so that the scheduler finds one to
        // take at every round.
        std::uint32_t rounds = 0; ///< Rounds for each reading of the clock.
        bool clockless = false; ///< ... or the loop reads no clock at all, and goes on until a key comes (every frame_ms here).
        bool piles = false; ///< It completes more requests than it takes: they pile up in the kernel.
        bool side = false; ///< At every turn it asks for the seconds since the user last did something,
        bool side_resets = false; ///< ... after setting them back to none.
        // The thread's time is up at any instruction, not only at a reading.
        std::uint64_t rest_of_slice = 0; ///< After the processor was stopped at a reading, the thread's time is up this many instructions later: a slice without a reading.
        std::uint32_t short_slices = 0; ///< ... or before every reading this many slices of that length end without one: the loop's work, cut up.
        std::uint64_t counts_from_idle = 0; ///< From this many idle seconds on a register changes at every reading: the loop has begun to work.
        bool never_tried = false; ///< The loop is so plainly more than a wait that no proof may even be begun.
        // The frame's work may read the same clock now and then, at another
        // place, counting as it goes.
        std::uint32_t work_readings = 0; ///< Readings of the clock in a frame's work (work_ms is spread over them).
        std::uint64_t work_per_reading = 0; ///< ... and the work's instructions between two of them.
        bool work_rounds = false; ///< ... with a round through the active scheduler before each.
    };

    /// How much longer a reading takes while the processor watches its stores.
    constexpr double WATCHED_TIMES = 20.0;

    struct host {
        double phase_ms = 0.37; ///< Where in the fine clock's millisecond the page's clock steps.
        double page_grain_ms = 1.0; ///< The page clock's step.
        double fine_grain_ms = 0.0; ///< The fine clock's, when it is coarse too.
        bool jitter = false; ///< Each step of the page's clock comes at a moment of its own within its millisecond.
        double overrun_ms = 0.0; ///< How much longer than asked a sleep takes.
        double touch_in_ms = -1.0; ///< After this long in a sleep another thread uses the kernel.
        std::uint32_t touch_every = 0; ///< ... and after every so many readings, whatever the guest does.
    };

    struct outcome {
        std::uint64_t frames = 0;
        std::uint64_t steps = 0; ///< Changes of the clock's answer seen from the loop.
        std::uint64_t late_steps = 0; ///< ... seen more than a fifth of a millisecond after they happened.
        double latest_ms = 0.0; ///< The longest a step went unseen.
        double rested_ms = 0.0;
        std::uint64_t rests = 0;
        std::uint64_t readings = 0;
        spin_state state;
        // The made-up processor.
        bool watching = false;
        bool stored = false; ///< A turn stored something new since the watch began or was asked about anew.
        std::uint64_t watched_from = 0; ///< The reading that was.
        // The made-up kernel: when the user last did something, on the
        // page's clock, and the seconds since that the guest was last told.
        std::uint64_t idle_from_us = 0;
        std::uint64_t idle_seconds = 0;
        std::uint64_t rests_at_work = 0; ///< Rests taken after the idle seconds had set the loop to work.
    };

    double &now_ms = spin_state::test_now_ms;

    /// Where in its step the page's clock moves on when it jitters: a
    /// number made from the step's own, between 0 and 1.
    double jitter_of(const std::uint64_t step) {
        std::uint64_t x = (step + 1) * 0x9E3779B97F4A7C15ULL;
        x ^= x >> 29;
        x *= 0xBF58476D1CE4E5B9ULL;
        x ^= x >> 32;
        return static_cast<double>(x & 0xFFFFF) / static_cast<double>(0x100000);
    }

    /// The page's clock counts steps of its grain: the step it is at now,
    /// and the fine time at which it came to step `n`.
    std::uint64_t page_step(const host &h) {
        if (h.jitter) {
            const std::uint64_t k = static_cast<std::uint64_t>(std::floor(now_ms / h.page_grain_ms));
            return (now_ms >= (static_cast<double>(k) + jitter_of(k)) * h.page_grain_ms) ? (k + 1) : k;
        }
        return static_cast<std::uint64_t>(std::floor((now_ms + h.phase_ms) / h.page_grain_ms));
    }

    double page_step_since_ms(const host &h, const std::uint64_t n) {
        if (h.jitter) {
            return n ? ((static_cast<double>(n - 1) + jitter_of(n - 1)) * h.page_grain_ms) : 0.0;
        }
        return static_cast<double>(n) * h.page_grain_ms - h.phase_ms;
    }

    std::uint64_t us_of(const host &h, const std::uint64_t step) {
        return static_cast<std::uint64_t>(static_cast<double>(step) * h.page_grain_ms * 1000.0 + 0.5);
    }

    /// The page's clock in microseconds.
    std::uint64_t page_us(const host &h) {
        return us_of(h, page_step(h));
    }

    std::uint64_t answer_of(const guest &g, const std::uint64_t us) {
        switch (g.clock) {
        case spin_clock_time:
            return g.eka1 ? ((BASE_US + us) / TICK_US) : (BASE_US + us);
        case spin_clock_tick:
            return us / TICK_US;
        case spin_clock_ntick:
            return us / NTICK_US;
        default:
            return us / FAST_US;
        }
    }

    /// The fine time at which the clock's answer stopped being `last`, which
    /// it was at the reading before this one.
    double answer_left_ms(const guest &g, const host &h, const std::uint64_t last) {
        std::uint64_t step = page_step(h);
        while (step && (answer_of(g, us_of(h, step - 1)) != last)) {
            step--;
        }
        return page_step_since_ms(h, step);
    }

    /// A reading of the clock in the frame's work: at another place than the
    /// wait's, with a count in a register and new values in memory every
    /// time. No proof of it may succeed. True when the processor was
    /// stopped, which ends the time slice.
    bool work_reading(const guest &g, const host &h, outcome &out, const std::uint64_t count) {
        spin_state &s = out.state;
        now_ms += g.reading_ms * (out.watching ? WATCHED_TIMES : 1.0);
        const std::uint64_t us = page_us(h);
        static int reader;
        if (g.work_rounds) {
            // The round's calls (quiet only in a loop that reads no clock),
            // and the wait for a request, which finds one.
            if (!s.round_loop()) {
                s.other_call();
            }
            if (s.reading(
                    spin_clock_none, &reader, 0, 0, us, [&out] { return out.watching; }, [](const bool, std::uint32_t *) { return true; },
                    [count](spin_context &state) {
                        state = spin_context{};
                        state.registers[4] = 0x3100;
                        state.registers[5] = static_cast<std::uint32_t>(count);
                        state.kernel = { 1, 0x5000 };
                    })
                == spin_step_prove) {
                s.proof_asked();
                return true;
            }
        }
        const spin_step step = s.reading(
            g.clock, &reader, answer_of(g, us), (g.clock == spin_clock_time) ? 1 : (g.clock == spin_clock_ntick) ? NTICK_US : (g.clock == spin_clock_fast) ? FAST_US : TICK_US, us,
            [&out] { return out.watching; },
            [](const bool, std::uint32_t *) { return true; },
            [count](spin_context &state) {
                state = spin_context{};
                state.registers[4] = 0x3000;
                state.registers[5] = static_cast<std::uint32_t>(count);
                state.kernel = { 0, 0x5000 };
            });
        if (step == spin_step_prove) {
            s.proof_asked();
            return true;
        }
        return out.watching && !s.wants_watch();
    }

    /// One reading as the kernel makes it (spin_reading in svc.cpp,
    /// kernel_system::prove_spinning_thread and rest_spinning_thread). True
    /// when the processor was stopped, which ends the time slice.
    bool read_clock(const guest &g, const host &h, outcome &out, const std::uint64_t counter, std::uint64_t &answer) {
        spin_state &s = out.state;
        now_ms += g.reading_ms * (out.watching ? WATCHED_TIMES : 1.0);
        const std::uint64_t us = page_us(h);

        // Where in its turn the loop is: `rounds` rounds through the
        // scheduler, then the reading of its clock when it has one.
        const std::uint64_t in_turn = g.rounds + (g.clockless ? 0 : 1);
        const std::uint64_t position = counter % in_turn;
        const bool round = position < g.rounds;
        const spin_clock which = round ? spin_clock_none : g.clock;
        bool stopped = false;

        // The calls of a round, and those of the idle seconds, are quiet
        // only in a loop that reads no clock (spin_quiet in libmanager.cpp):
        // in a loop on a clock they are calls like any other.
        const bool quiet_round = s.round_loop();

        // The seconds since the user last did something, asked for once a
        // turn (clear_inactivity_time and get_inactivity_time in svc.cpp).
        if (g.side && (position == 0)) {
            if (!quiet_round) {
                s.other_call();
            }
            if (g.side_resets) {
                out.idle_from_us = us;
            }
            const std::uint64_t seconds = (us - out.idle_from_us) / 1000000;
            if (seconds != out.idle_seconds) {
                // When the answer changed, on the fine clock, and how long
                // the guest went without being told.
                const double unseen = now_ms - (static_cast<double>(out.idle_from_us + seconds * 1000000) / 1000.0 - h.phase_ms);
                out.steps++;
                out.latest_ms = (unseen > out.latest_ms) ? unseen : out.latest_ms;
                out.late_steps += (unseen > 0.2) ? 1 : 0;
                out.idle_seconds = seconds;
            }
            stopped = s.side(spin_side_inactivity, seconds);
            s.rest_before(us + (1000000 - (us - out.idle_from_us) % 1000000));
        }

        if (round && !quiet_round) {
            s.other_call();
        }
        answer = round ? 0 : answer_of(g, us);
        std::uint64_t unit = 1;
        std::uint64_t period = 0;
        std::uint64_t at = us;
        switch (which) {
        case spin_clock_time:
            unit = g.eka1 ? TICK_US : 1;
            period = g.eka1 ? TICK_US : 0;
            at = BASE_US + us;
            break;
        case spin_clock_tick:
            unit = period = TICK_US;
            break;
        case spin_clock_ntick:
            unit = period = NTICK_US;
            break;
        case spin_clock_fast:
            unit = period = FAST_US;
            break;
        default:
            unit = 0;
            break;
        }

        // What the turn before this reading did to memory, as a processor
        // that watches its stores sees it.
        if (g.stores && out.watching) {
            out.stored = true;
        }

        static int reader;
        const std::uint64_t turn = static_cast<std::uint64_t>(g.places) * g.alike * in_turn;
        const spin_step step = s.reading(
            which, &reader, answer, unit, us,
            [&out] { return out.watching; },
            [&out, counter, turn](const bool again, std::uint32_t *) {
                // Memory is as it was when a whole turn has gone by and no
                // turn stored anything new.
                const bool was = out.stored || ((counter - out.watched_from) % turn != 0);
                if (again) {
                    out.stored = false;
                    out.watched_from = counter;
                }
                return was;
            },
            [&g, &out, counter, in_turn, position, round](spin_context &state) {
                const std::uint64_t reading = counter / in_turn;
                state = spin_context{};
                state.registers[4] = round ? (0x2000 + static_cast<std::uint32_t>(position)) : (0x1000 + static_cast<std::uint32_t>((reading / g.alike) % g.places));
                state.registers[5] = (g.counts || (g.counts_from_idle && (out.idle_seconds >= g.counts_from_idle))) ? static_cast<std::uint32_t>(counter) : 7;
                state.floating[16] = g.floats ? static_cast<std::uint32_t>(counter) : 0;
                // The requests completed and not taken yet (one at every
                // round, unless they pile up), and the newest trap frame.
                state.kernel = { (round ? 1u : 0u) + (g.piles ? static_cast<std::uint32_t>(reading) : 0u), 0x5000 };
            });

        if (step == spin_step_prove) {
            if (!g.alone) {
                s.not_alone();
            } else {
                s.proof_asked();
                stopped = true;
            }
        } else if (step == spin_step_rest) {
            if (!g.alone) {
                s.not_alone();
            } else if (round ? s.plan_idle(us) : s.plan(period ? (period - (at % period)) : 0)) {
                s.ask();
                stopped = true;
                out.rests_at_work += (g.counts_from_idle && (out.idle_seconds >= g.counts_from_idle)) ? 1 : 0;
            }
        }
        return stopped || (out.watching && !s.wants_watch());
    }

    /// Plays `g` on `h` for `seconds` with the switch `on`.
    void play(const guest &g, const host &h, const bool on, const double seconds, outcome &out) {
        spin_state &s = out.state;
        s.on.store(on);
        now_ms = 1000.0;
        spin_state::test_grain_ms = h.fine_grain_ms;
        spin_state::test_overrun_ms = h.overrun_ms;
        spin_state::test_touch_in_ms = h.touch_in_ms;

        // The user last did something at a moment of its own: the idle
        // seconds change between two ticks, not with one.
        out.idle_from_us = page_us(h) - 7000;
        double key_ms = now_ms + g.frame_ms; // when the next key comes, for a loop that reads no clock

        const double until = now_ms + seconds * 1000.0;
        const std::uint64_t frame_units = static_cast<std::uint64_t>(g.frame_ms * 1000.0) / ((g.clock == spin_clock_time && !g.eka1) ? 1 : (g.clock == spin_clock_ntick) ? NTICK_US : (g.clock == spin_clock_fast) ? FAST_US : TICK_US);
        std::uint64_t counter = 0;
        std::uint64_t work_count = 0;
        std::uint64_t in_slice = 0;
        std::uint64_t instructions = 0;
        std::uint64_t frame_from = answer_of(g, page_us(h));

        const auto end_slice = [&](const bool stopped = false) {
            s.slice_ran(instructions);
            // As system::loop does: the processor watches from its next run.
            out.watching = s.wants_watch();
            // A key that comes during a rest ends it: the thread that hands
            // the key in uses the kernel.
            if (g.clockless) {
                spin_state::test_touch_in_ms = (key_ms > now_ms) ? (key_ms - now_ms) : 0.0;
            }
            const double before = now_ms;
            const std::uint64_t rests_before = s.rests.load();
            s.rest();
            out.rested_ms += now_ms - before;
            out.rests += s.rests.load() - rests_before;
            instructions = 0;
            in_slice = 0;
            if (stopped && g.rest_of_slice && !g.short_slices) {
                // What was left of the thread's time when the processor was
                // stopped: run next, and over before the loop's next reading.
                s.slice_ran(g.rest_of_slice);
                out.watching = s.wants_watch();
                s.rest();
            }
        };

        while (now_ms < until) {
            // The frame's work: other calls and a lot of code, in the slice
            // the wait before ended in.
            if (g.work_readings) {
                s.other_call();
                for (std::uint32_t i = 0; i < g.work_readings; i++) {
                    now_ms += g.work_ms / g.work_readings;
                    instructions += g.work_per_reading;
                    const bool stopped = work_reading(g, h, out, work_count++);
                    if (stopped || (++in_slice >= g.slice)) {
                        end_slice(stopped);
                    }
                }
            } else if (g.work_ms > 0.0) {
                s.other_call();
                now_ms += g.work_ms;
                instructions += 500000;
            }
            if (g.pause_ms > 0.0) {
                s.other_call();
                end_slice();
                now_ms += g.pause_ms;
                frame_from = answer_of(g, page_us(h));
            }

            // The wait: the clock read until the frame's time is up.
            std::uint64_t last = ~0ULL;
            for (;;) {
                if (g.calls) {
                    s.other_call();
                }
                if (h.touch_every && (counter % h.touch_every == 0)) {
                    s.touch();
                }
                for (std::uint32_t i = 0; i < g.short_slices; i++) {
                    instructions += g.rest_of_slice;
                    end_slice();
                }
                std::uint64_t answer = 0;
                const bool rest = read_clock(g, h, out, counter, answer);
                counter++;
                instructions += g.per_reading;
                out.readings++;

                // A round through the scheduler tells the loop nothing of
                // its clock.
                const bool read = g.clockless || ((counter - 1) % (g.rounds + 1) == g.rounds);

                // A reading's answer is the guest's when the call comes back,
                // which is after a rest taken in it: the step counts as seen
                // then.
                const double left_ms = (read && (last != ~0ULL) && (answer != last)) ? answer_left_ms(g, h, last) : -1.0;
                if (read) {
                    last = answer;
                }

                if (rest || (++in_slice >= g.slice)) {
                    end_slice(rest);
                }
                if (left_ms >= 0.0) {
                    const double unseen = now_ms - left_ms;
                    out.steps++;
                    out.latest_ms = (unseen > out.latest_ms) ? unseen : out.latest_ms;
                    out.late_steps += (unseen > 0.2) ? 1 : 0;
                }
                if (g.clockless) {
                    // The loop goes on until the key is there, which it
                    // learns from the request the key completes.
                    if ((now_ms >= key_ms) || (now_ms >= until)) {
                        s.touch();
                        const double unseen = now_ms - key_ms;
                        if (now_ms >= key_ms) {
                            out.steps++;
                            out.latest_ms = (unseen > out.latest_ms) ? unseen : out.latest_ms;
                            out.late_steps += (unseen > 0.2) ? 1 : 0;
                        }
                        key_ms += g.frame_ms;
                        break;
                    }
                    continue;
                }
                if (read && ((answer - frame_from >= frame_units) || (now_ms >= until))) {
                    frame_from = answer;
                    break;
                }
            }
            out.frames++;
        }
    }

    int failures = 0;

    void expect(const bool held, const guest &g, const std::string &what, const outcome &off, const outcome &on) {
        if (held) {
            return;
        }
        failures++;
        std::printf("FAIL %s: %s\n", g.name, what.c_str());
        std::printf("     off: %llu frames, %llu steps, latest %.4f ms\n", static_cast<unsigned long long>(off.frames), static_cast<unsigned long long>(off.steps), off.latest_ms);
        std::printf("     on:  %llu frames, %llu steps, latest %.4f ms, %llu late, %llu rests in %.1f ms, %llu distrusts, guard %u us, %llu proofs, %llu proven\n",
            static_cast<unsigned long long>(on.frames), static_cast<unsigned long long>(on.steps), on.latest_ms, static_cast<unsigned long long>(on.late_steps),
            static_cast<unsigned long long>(on.rests), on.rested_ms, static_cast<unsigned long long>(on.state.distrusts.load()), on.state.guard_us.load(),
            static_cast<unsigned long long>(on.state.proofs.load()), static_cast<unsigned long long>(on.state.proven_count.load()));
    }

    /// A host that cannot be rested on: the steps seen late must be few
    /// for every time the host was distrusted, none later than `latest_ms`,
    /// and no frame lost.
    void check_late(const guest &g, const host &h, const std::uint64_t late_each, const double latest_ms) {
        outcome off, on;
        play(g, h, false, 60.0, off);
        play(g, h, true, 60.0, on);
        const std::uint64_t distrusts = on.state.distrusts.load();
        std::printf("%-58s %5llu / %5llu frames, %llu of %llu steps late, latest %.3f ms, %llu times distrusted, %llu rests\n", g.name, static_cast<unsigned long long>(off.frames),
            static_cast<unsigned long long>(on.frames), static_cast<unsigned long long>(on.late_steps), static_cast<unsigned long long>(on.steps), on.latest_ms,
            static_cast<unsigned long long>(distrusts), static_cast<unsigned long long>(on.rests));
        expect(off.late_steps == 0, g, "the test's own guest saw a step late with the switch off", off, on);
        expect((distrusts >= 3) && (distrusts <= 8), g, "distrusted too seldom or too often", off, on);
        expect(on.late_steps <= late_each * distrusts, g, "too many steps seen late for the times it was distrusted", off, on);
        expect(on.latest_ms <= latest_ms, g, "a step seen later than the host can make it", off, on);
        const std::uint64_t apart = (on.frames > off.frames) ? (on.frames - off.frames) : (off.frames - on.frames);
        expect(apart <= 1 + off.frames / 500, g, "the frames drawn differ", off, on);
    }

    enum rests_expected { MUST_REST, MUST_NOT_REST, MAY_REST };

    /// Plays the guest both ways and holds what must hold for every guest;
    /// `least_share` is the part of the time a guest that must rest rests.
    void check(const guest &g, const host &h, const rests_expected rests, const double least_share = 0.5, const double seconds = 6.0) {
        outcome off, on;
        play(g, h, false, seconds, off);
        play(g, h, true, seconds, on);

        const double share = on.rested_ms / (seconds * 1000.0);
        // A step is seen at the next reading of the clock, which in a loop
        // through the scheduler is a turn of several calls away.
        const double seen_within = 2.0 * g.reading_ms * (g.rounds + 1) + 1e-6;
        std::printf("%-58s %5llu / %5llu frames, steps seen within %.4f / %.4f ms, rested %4.1f%% in %llu rests, %llu of %llu proofs\n", g.name,
            static_cast<unsigned long long>(off.frames), static_cast<unsigned long long>(on.frames), off.latest_ms, on.latest_ms, share * 100.0,
            static_cast<unsigned long long>(on.rests), static_cast<unsigned long long>(on.state.proven_count.load()),
            static_cast<unsigned long long>(on.state.proofs.load()));

        expect(off.rests == 0, g, "rested with the switch off", off, on);
        expect(off.state.proofs.load() == 0, g, "a proof was begun with the switch off", off, on);
        expect(off.latest_ms <= seen_within, g, "the test's own guest saw a step late with the switch off", off, on);
        expect(!on.watching || on.state.wants_watch(), g, "the processor was left watching its stores", off, on);
        expect(on.rests_at_work == 0, g, "a loop was rested after the idle seconds had set it to work", off, on);
        expect(!g.never_tried || (on.state.proofs.load() == 0), g, "a proof was begun for a loop that works between its readings", off, on);
        if (h.overrun_ms == 0.0) {
            // A step that comes while a turn is watched is seen as late as
            // the watched readings are slow.
            expect(on.latest_ms <= seen_within * WATCHED_TIMES, g, "a step of the clock was seen later than without rests", off, on);
            expect(on.state.late.load() == 0, g, "a rest ended after its step on a host that sleeps exactly", off, on);
            expect(on.state.distrusts.load() == 0, g, "an exact host was distrusted", off, on);
        }
        const std::uint64_t apart = (on.frames > off.frames) ? (on.frames - off.frames) : (off.frames - on.frames);
        expect(apart <= 1 + off.frames / 500, g, "the frames drawn differ", off, on);

        if (rests == MUST_REST) {
            expect(share >= least_share, g, "a loop that only waits rested too little", off, on);
        } else if (rests == MUST_NOT_REST) {
            expect(on.rests == 0, g, "a loop that does more than wait was rested", off, on);
            expect(on.state.proven_count.load() == 0, g, "a loop that does more than wait was proven to wait", off, on);
            // What trying costs it: proofs are begun ever more seldom.
            expect(on.state.proofs.load() <= 12 + static_cast<std::uint64_t>(seconds), g, "too many proofs begun for a loop that fails them", off, on);
        }
    }
}

int main() {
    const host exact;

    // Loops that only wait, on each clock.
    {
        guest g;
        g.name = "a frame's wait on the time of day";
        check(g, exact, MUST_REST);

        g.name = "the same, read in two places in turn";
        g.places = 2;
        check(g, exact, MUST_REST);
        g.places = 1;

        g.name = "read twice a turn with the same registers";
        g.alike = 2;
        check(g, exact, MUST_REST);
        g.alike = 1;

        g.name = "on the time of day of the first N-Gage (ticks)";
        g.eka1 = true;
        check(g, exact, MUST_REST);
        g.eka1 = false;

        g.name = "on the tick count";
        g.clock = spin_clock_tick;
        check(g, exact, MUST_REST);

        g.name = "on the nanokernel's tick count";
        g.clock = spin_clock_ntick;
        check(g, exact, MUST_REST);

        g.name = "on the fast counter";
        g.clock = spin_clock_fast;
        check(g, exact, MUST_REST);

        g = guest{};
        g.name = "a thread that does nothing but read the time";
        g.work_ms = 0.0;
        g.frame_ms = 1e9;
        check(g, exact, MUST_REST, 0.8);

        g = guest{};
        g.name = "a loop of 900 instructions a reading";
        g.per_reading = 900;
        g.reading_ms = 0.0021;
        g.slice = 20;
        check(g, exact, MUST_REST);

        // The processor is stopped for a proof in the middle of the
        // thread's time, and what is left of that is often less than a turn
        // of such a loop: a slice without a reading, which says nothing.
        g = guest{};
        g.name = "a loop of 900 instructions whose time is up 300 on";
        g.per_reading = 900;
        g.reading_ms = 0.0021;
        g.slice = 20;
        g.rest_of_slice = 300;
        check(g, exact, MUST_REST);

        // A frame whose work reads the same clock every 2,500 instructions,
        // hundreds of times a millisecond, in short slices (Open C games
        // read the time that way: Metal Gear Solid Mobile 21 readings in 5
        // slices): its readings must not be taken for a loop. Proofs of
        // them fail as work, and after such a failure no loop is tried for
        // a while, the frame's wait included.
        g = guest{};
        g.name = "a frame whose work reads the clock every 2,500 instr.";
        g.work_readings = 400;
        g.work_per_reading = 2500;
        g.slice = 4;
        check(g, exact, MUST_REST);

        // The same at 300 instructions a reading, with a round through the
        // active scheduler before each (Metal Gear Solid Mobile's frame
        // does that between its readings of the time): the round makes the
        // work no loop, as any other call would.
        g = guest{};
        g.name = "a frame whose work reads the clock, a round between";
        g.work_readings = 400;
        g.work_per_reading = 300;
        g.work_rounds = true;
        g.slice = 4;
        check(g, exact, MUST_REST);

        g = guest{};
        g.name = "a page clock that steps at another moment";
        host h;
        h.phase_ms = 0.93;
        check(g, h, MUST_REST);

        g = guest{};
        g.name = "a wait of 5 ms in a frame of 33";
        g.work_ms = 28.13;
        check(g, exact, MUST_REST, 0.05);

        // A bytecode machine that reads the tick count at every sixteenth
        // branch and once for the bytecode's own question: seventeen
        // readings to a turn of the bytecode's waiting loop.
        g = guest{};
        g.name = "a bytecode machine whose bytecode waits (17 readings)";
        g.clock = spin_clock_tick;
        g.places = 17;
        check(g, exact, MUST_REST);
    }

    // Loops through the active scheduler: an active object that completes
    // its own request at every round.
    {
        guest g;
        g.name = "rounds through the scheduler, no clock, a key now and then";
        g.rounds = 1;
        g.clockless = true;
        g.work_ms = 0.0;
        g.frame_ms = 437.3;
        check(g, exact, MUST_REST, 0.9);

        g.name = "the same, three rounds to a turn";
        g.rounds = 3;
        check(g, exact, MUST_REST, 0.9);

        // Rounds in a loop that reads a clock are calls like any other:
        // a game's frame goes round its scheduler between two readings of
        // the time, and taking that for a loop cost Metal Gear Solid Mobile
        // its rests. Glimmerati's loop has this shape (and does not wait).
        g = guest{};
        g.name = "three rounds and the tick count in a turn";
        g.clock = spin_clock_tick;
        g.rounds = 3;
        g.per_reading = 200;
        g.reading_ms = 0.0016;
        g.slice = 40;
        g.never_tried = true;
        check(g, exact, MUST_NOT_REST);

        g.name = "the same, with the idle seconds set back and asked for";
        g.side = true;
        g.side_resets = true;
        check(g, exact, MUST_NOT_REST);

        // The idle seconds are an answer of the kernel that changes by
        // itself: in a loop that reads no clock a rest must end before it
        // does, and what was proven of the loop was proven for the answer
        // it had. In a loop on a clock asking for them is another call,
        // which ends the look at the loop (a rest up to the next tick would
        // be 15.6 ms of a late answer).
        g = guest{};
        g.name = "a loop on the tick count that watches the idle seconds";
        g.clock = spin_clock_tick;
        g.side = true;
        g.work_ms = 0.0;
        g.frame_ms = 2437.3;
        g.never_tried = true;
        check(g, exact, MUST_NOT_REST, 0.0, 12.0);

        g = guest{};
        g.name = "rounds that set to work when two idle seconds are up";
        g.rounds = 1;
        g.clockless = true;
        g.side = true;
        g.counts_from_idle = 2;
        g.work_ms = 0.0;
        g.frame_ms = 1e9;
        check(g, exact, MAY_REST, 0.0, 8.0);

        g = guest{};
        g.name = "rounds that watch the idle seconds go by, no clock";
        g.rounds = 1;
        g.clockless = true;
        g.side = true;
        g.work_ms = 0.0;
        g.frame_ms = 2437.3;
        check(g, exact, MUST_REST, 0.8, 12.0);

        g = guest{};
        g.name = "rounds whose completed requests pile up";
        g.rounds = 1;
        g.clockless = true;
        g.piles = true;
        g.work_ms = 0.0;
        g.frame_ms = 437.3;
        check(g, exact, MUST_NOT_REST);

        g.name = "three rounds and the tick count, requests piling up";
        g.clockless = false;
        g.clock = spin_clock_tick;
        g.rounds = 3;
        g.work_ms = 8.13;
        g.frame_ms = 33.0;
        check(g, exact, MUST_NOT_REST);

        g = guest{};
        g.name = "rounds that store something new each time";
        g.rounds = 1;
        g.clockless = true;
        g.stores = true;
        g.work_ms = 0.0;
        g.frame_ms = 437.3;
        check(g, exact, MUST_NOT_REST);

        g.name = "rounds that count in a register";
        g.stores = false;
        g.counts = true;
        check(g, exact, MUST_NOT_REST);

        g = guest{};
        g.name = "rounds while another thread is ready";
        g.rounds = 1;
        g.clockless = true;
        g.alone = false;
        g.work_ms = 0.0;
        g.frame_ms = 437.3;
        check(g, exact, MUST_NOT_REST);
    }

    // Loops that do more than wait, however they look from outside.
    {
        guest g;
        g.name = "a loop that counts in a register";
        g.counts = true;
        check(g, exact, MUST_NOT_REST);

        g = guest{};
        g.name = "a loop that counts in a floating-point register";
        g.floats = true;
        check(g, exact, MUST_NOT_REST);

        g = guest{};
        g.name = "a loop that counts in memory (stack, heap, anywhere)";
        g.stores = true;
        check(g, exact, MUST_NOT_REST);

        g = guest{};
        g.name = "a bytecode machine whose bytecode counts";
        g.clock = spin_clock_tick;
        g.places = 17;
        g.stores = true;
        check(g, exact, MUST_NOT_REST);

        g = guest{};
        g.name = "a bytecode loop of one branch that counts (1 reading)";
        g.clock = spin_clock_tick;
        g.stores = true;
        g.per_reading = 640;
        g.reading_ms = 0.0016;
        g.slice = 40;
        check(g, exact, MUST_NOT_REST);

        g = guest{};
        g.name = "a loop too long to come round (100 readings a turn)";
        g.places = 100;
        check(g, exact, MUST_NOT_REST);

        g = guest{};
        g.name = "a loop that works between its readings (3,000 instr.)";
        g.per_reading = 3000;
        g.reading_ms = 0.0053;
        g.slice = 20;
        g.never_tried = true;
        check(g, exact, MUST_NOT_REST);

        // The same work in slices too short to be told from the rest of a
        // thread's time one by one: together they are the loop's work.
        // (Rounds, which need no step of a clock seen before a proof.)
        g = guest{};
        g.name = "rounds that work 1,800 instr. in two short slices";
        g.rounds = 1;
        g.clockless = true;
        g.per_reading = 900;
        g.reading_ms = 0.0021;
        g.slice = 1;
        g.rest_of_slice = 900;
        g.short_slices = 2;
        g.never_tried = true;
        check(g, exact, MUST_NOT_REST);

        g = guest{};
        g.name = "a loop that makes another call at every turn";
        g.calls = true;
        check(g, exact, MUST_NOT_REST);

        g = guest{};
        g.name = "a wait while another thread is ready";
        g.alone = false;
        check(g, exact, MUST_NOT_REST);

        // What is measured is how many readings fit into a stretch, so no
        // reading may be taken away: the count is the loop's work.
        g = guest{};
        g.name = "two ticks of counting readings, once a second";
        g.clock = spin_clock_tick;
        g.counts = true;
        g.work_ms = 0.0;
        g.frame_ms = 31.25;
        g.pause_ms = 968.9;
        check(g, exact, MUST_NOT_REST, 0.0, 12.0);
    }

    // Hosts that are not exact.
    {
        guest g;
        g.name = "another thread uses the kernel 0.3 ms into every rest";
        host h;
        h.touch_in_ms = 0.3;
        check(g, h, MUST_REST, 0.2);

        g.name = "another thread uses the kernel every 300 readings";
        h = host{};
        h.touch_every = 300;
        check(g, h, MUST_REST, 0.2);

        g.name = "another thread uses the kernel at every other reading";
        h.touch_every = 2;
        check(g, h, MAY_REST);

        // A sleep that takes 1 ms longer than asked: steps are seen late,
        // by less than the overrun, and after a few of them nothing rests
        // for one second, then two, four ... thirty. With 3 ms the first
        // rest is the last for that long.
        g.name = "a host whose sleeps take 1 ms longer than asked";
        h = host{};
        h.overrun_ms = 1.0;
        check_late(g, h, 12, 1.0);

        g.name = "a host whose sleeps take 3 ms longer than asked";
        h.overrun_ms = 3.0;
        check_late(g, h, 1, 3.0);

        // A page clock whose steps come at a moment of their own each, as a
        // browser that blurs its clocks may make them: the next step cannot
        // be told from the last, a third of the rests end after it, and
        // that is found out as a late host is.
        g.name = "a page clock whose steps jitter";
        h = host{};
        h.jitter = true;
        check_late(g, h, 12, 1.0);

        // Clocks no browser has by default, which a privacy setting gives.
        g = guest{};
        g.name = "a page clock in steps of 100 ms, the fine one too";
        h = host{};
        h.page_grain_ms = 100.0;
        h.fine_grain_ms = 100.0;
        h.phase_ms = 0.0;
        g.frame_ms = 200.0;
        g.work_ms = 20.13;
        check(g, h, MAY_REST, 0.0, 12.0);

        g.name = "a page clock in steps of 100 ms under an exact fine one";
        h.fine_grain_ms = 0.0;
        check(g, h, MAY_REST, 0.0, 12.0);

        g = guest{};
        g.name = "a page clock in steps of a tenth of a millisecond";
        h = host{};
        h.page_grain_ms = 0.1;
        h.phase_ms = 0.0;
        check(g, h, MUST_NOT_REST);
    }

    if (failures) {
        std::printf("%d failed\n", failures);
        return 1;
    }
    std::printf("the rule holds\n");
    return 0;
}
