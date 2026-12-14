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

From 2026-11-16 to 2026-12-14, in 165 conversations with the agents:

| Model | Requests | Input tokens | Cache writes | Cache reads | Output tokens | At API prices |
|---|---:|---:|---:|---:|---:|---:|
| Claude Fable 5.2 | 22,106 | 45,132 | 72,640,510 | 6,872,139,568 | 23,165,473 | $3,393 |
| Claude Opus 5.5 | 20,920 | 42,820 | 59,309,554 | 6,233,274,241 | 12,420,181 | $1,920 |
| Claude Haiku 5.5 | 9 | 18 | 138,663 | 101,187 | 16,589 | $0 |
| Claude Sonnet 5.5 | 6 | 18 | 32,793 | 303,181 | 4,532 | $0 |
| **Total** | 43,041 | 87,988 | 132,121,520 | 13,105,818,177 | 35,606,775 | $5,313 |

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
agents keep of every conversation, on each of the computers the work
was done on. It does not see the few small requests the tools make
without writing them down, such as the titles of conversations.
Figures as of 2026-12-14.
