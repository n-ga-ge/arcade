// Block Breaker Deluxe (N-Gage 2.0): Multiplayer > Quick Match > Create /
// Join. One board, the host's pad at the bottom of the host's screen and the
// joiner's at the bottom of the joiner's (each sees the board from their own
// side), and a score each in the panel on the right.
//
// The game plays over L2CAP through the N-Gage runtime's Bluetooth library,
// as ONE does: the host binds 1, 3, 5, ... and gets 5, listens there and
// registers a service record; the joiner's search finds the phone, asks its
// service discovery for the port and lists the host by its name ("Players
// found"). Choosing it opens two connections to the port, one per direction,
// and both pages show the board.
//
// After the Gameloft logo the game asks "Do you want to enable sound?" (Yes
// is marked), then shows its title ("Press A to start"), then the main menu
// with the cursor on New Game. A key pressed while the game still loads is
// lost; an OK too many on the main menu would start a story game, so the
// opening waits are long rather than the presses repeated. The question and
// the title do not wait for ever either: a page that comes to them a minute
// late finds the menu, and its OKs start a story game. So both pages go
// through them together, in the host's part, each press on the host and then
// on the joiner.
export default ({ hosting, connected, inquired, flowing }) => {
  const press = (key, wait, more = {}) => ({ key, hold: 100, wait, ...more });
  // The host's press, then the joiner's, `wait` after both.
  const both = (key, wait, more = {}) => [press(key, 300, more), press(key, wait, { ...more, page: 'joiner' })];

  return {
    host: [
      { wait: 25000 }, // the logo; the sound question is there some 7 s after the first frame here
      ...both('ok', 6000), // Yes: sound -> the title
      ...both('ok', 5000), // -> the main menu, the cursor on New Game
      ...both('down', 800, { repeat: 2 }), // Multiplayer
      ...both('ok', 4000), // -> Quick Match / Versus / Time
      ...both('ok', 4000), // Quick Match -> Create / Join
      // Create -> "Waiting for players to join game..."
      press('ok', 6000, { repeat: 2, until: hosting }),
    ],
    join: [
      press('down', 1000), // Join
      // The search, then "Players found" with the host's name, marked.
      press('ok', 15000, { until: inquired }),
      // Choosing it connects; both pages then show the board.
      press('ok', 8000, { repeat: 2, until: connected }),
    ],
    joined: (state) => (state.events || []).some((e) => e.op === 'accept' && e.result === 0 && e.port !== 1),
    // "Press A to start" on each side: each launches a ball and moves their pad.
    play: [
      { wait: 4000 },
      press('ok', 1500, { page: 'joiner' }),
      press('ok', 1500),
      { key: 'left', hold: 700, wait: 300, page: 'joiner' },
      { key: 'right', hold: 700, wait: 2000 },
      press('ok', 400, { page: 'joiner' }),
      press('ok', 400),
      { key: 'right', hold: 700, wait: 300, page: 'joiner' },
      { key: 'left', hold: 700, wait: 2000 },
    ],
    // Each side's pad, ball and bricks reach the other some ten times a
    // second while a ball is in play: about 200 bytes a second each way here.
    playing: flowing(50),
  };
};
