# Made with AI

The code of this site was written by AI models, working as coding agents
under the direction of a person, who decided what to build and steered the
work. That covers the port of the emulator to the browser, the player, the
front page, the catalogue of games and their tests, the tools, and this
documentation.

The emulator itself, [EKA2L1](https://github.com/EKA2L1/EKA2L1), is the work
of its own developers over many years; the port changes it as little as
possible. The games are the original ones, unchanged. Nothing on the site uses
AI while you play: the emulator runs the game, and nothing is sent anywhere.

## Models used

All the work was done with [Claude Code](https://claude.com/claude-code),
Anthropic's coding agent, with these models:

- **Claude Fable 5.2** did most of the work until 26 November 2026,
  including the agents that worked in parallel on separate games and parts
  of the site.
- **Claude Opus 5.5** worked beside it from the start and has done all of
  the work since 27 November 2026, among it the online play of N-Gage 2.0
  games and the games added since.
- **Claude Sonnet 5.5** and **Claude Haiku 5.5** answered a handful of
  small requests.

No other AI models or services were used.

## Tokens and cost

From 2026-11-16 to 2026-12-02, in 155 conversations with the agents:

| Model | Requests | Input tokens | Cache writes | Cache reads | Output tokens | At API prices |
|---|---:|---:|---:|---:|---:|---:|
| Claude Fable 5.2 | 19,054 | 38,978 | 60,714,202 | 5,350,008,917 | 19,319,452 | $2,750 |
| Claude Opus 5.5 | 18,199 | 37,290 | 47,266,365 | 5,427,029,150 | 10,684,352 | $1,635 |
| Claude Sonnet 5.5 | 6 | 18 | 32,793 | 303,181 | 4,532 | $0 |
| Claude Haiku 5.5 | 9 | 18 | 138,663 | 101,187 | 16,589 | $0 |
| **Total** | 37,268 | 76,304 | 108,152,023 | 10,777,442,435 | 30,024,925 | $4,386 |

A request is one reply from the model, and an agent makes hundreds of
them in a task. Each request sends the conversation so far. Most of it
the model has seen before and reads back from a cache, at a small part
of the price (cache reads); what is new is written to that cache (cache
writes) or sent as plain input. Output tokens include the model's
reasoning, not only the code and text it wrote.

The last column is what these tokens cost at Anthropic's API prices of
November 2026. The work ran on a flat-rate Claude subscription, so
there was no bill per token: the figure says how much computing the
work took, not what was paid.

Counted by [a script](../../tools/ai/usage.py) from the transcripts the
agents keep of every conversation. It does not see the few small
requests the tools make without writing them down, such as the titles
of conversations. Figures as of 2026-12-02.
