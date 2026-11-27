// Xanadu Next: Cards on the title menu, then the left soft key (MENU) > Start
// Trading / Join Trading. Not a game for two: two players swap one Mystic
// Card each, the card each was looking at when it opened the menu.
//
// Cards needs a card, and a new game has none (the screen says "No Cards"):
// they lie in treasure boxes of the dungeons, and the game was not played
// that far. The game keeps them apart from its saves, in one file of 65 bytes: how many the
// player has of each of the 54 cards, a byte each at the card's number, and
// the low byte of their sum as the last one. `files` writes one for each
// page, made up here, so the trade starts from the title menu.
//
// The host listens on RFCOMM channel 21 ("Waiting for the trade to start").
// The joiner searches, asks each device's service discovery, and knocks:
// connects, says who it is, drops the link and listens itself. The host calls
// back at once on two channels, one for each direction, tells its name and
// hangs up: that is how the joiner's list "Select a host" gets its rows.
// Choosing the host does the same again on other channels, and this time the
// two stay connected: the host asks "Allow X to join trading?" with the
// joiner's name, and Yes swaps the two cards. Both screens say "Traded.",
// both card files are written again, and the connections stay until a player
// leaves that screen.
//
// While the joiner's list is up its game knocks again every seven seconds,
// so two connections come and go for half a second, with 58 bytes between
// them at most (16 on one, 42 on the other). The two that stay carry 110
// bytes when the host's question is up (52 one way, 58 the other) and 130
// after the swap: so 100 is the question and 125 the trade, on either page.
//
// A host chosen while such a knock is under way is a trade that fails: the
// joiner's game gives the knock up the moment the host has called back, the
// host's game is left with a caller that came and went without a word, and
// it listens no more, still saying "Waiting for the trade to start."; the
// joiner asks its service discovery in vain and says "Connection request
// failed.". So the host is chosen just after a knock has ended, which leaves
// seven seconds.
export default ({ event, hosting, connected, inquired, carried }) => {
  const FILE = 'C:/System/Apps/6R56/XN_DATA3.dat';
  const cards = (counts) => {
    const bytes = new Array(65).fill(0);
    for (const [card, count] of Object.entries(counts)) bytes[Number(card)] = count;
    bytes[64] = bytes.slice(0, 64).reduce((sum, count) => sum + count, 0) & 255;
    return bytes;
  };
  // The title menu is up 20 s after the game starts, and left alone for half
  // a minute it plays a story of 40 s, in which keys do little (OK goes to
  // its next line). Key 1 does nothing on the title menu and nothing while
  // the game starts, and the menu counts it: pressed every few seconds it
  // keeps the menu there, with the cursor on Start Game. `files` has started
  // both games again just before the host's script, so the host's part holds
  // both pages on the title menu until the slower of two machines has it,
  // and the joiner's page while the host goes on.
  const hold = { page: 'joiner', key: '1', hold: 100, wait: 500 };
  const boot = [];
  for (let i = 0; i < 14; i++) boot.push({ key: '1', hold: 100, wait: 1500 }, { ...hold, wait: 1500 });
  // Continue is skipped while there is no save, so one Down is Cards. The
  // menu goes round, so no key puts the cursor back: a press is held 100 ms,
  // which moved it once and only once on a loaded machine.
  const toMenu = [
    { key: 'down', hold: 100, wait: 1500 }, // Cards
    { key: 'ok', hold: 100, wait: 3000 }, // -> the first card
    { key: 'lsk', hold: 100, wait: 2000 }, // MENU: Delete / Start Trading / Join Trading
  ];
  const asked = (state) => carried(state) >= 100;
  const traded = (state) => carried(state) >= 125;
  // On the joiner: a knock has ended since `mark`. Its last words in one are
  // that it listens no more and its drop of the link (the host's may follow).
  // In the middle of one it drops the link too, but after a close, and
  // listens then for the host's call.
  let mark = -1;
  const last = (state) => (state.events || []).slice(-1)[0] || { ms: 0, op: '' };
  const lastSocket = (state) => (state.events || []).filter((e) => e.protocol !== 'link').slice(-1)[0] || { op: '' };
  const knocked = (state) => event('accept', 'rfcomm', 0)(state) && last(state).ms > mark
    && last(state).protocol === 'link' && lastSocket(state).op === 'unlisten' && !hosting(state) && !connected(state);
  // Not a test: notes the moment of a press, so that a second one waits for the next knock.
  const pressed = (state) => { mark = last(state).ms; return asked(state); };
  return {
    files: {
      host: { [FILE]: Buffer.from(cards({ 1: 1, 4: 2 })) },
      joiner: { [FILE]: Buffer.from(cards({ 5: 1, 9: 1 })) },
    },
    host: [
      ...boot,
      toMenu[0], hold, toMenu[1], hold, toMenu[2], hold,
      { key: 'down', hold: 100, wait: 1500 }, // Start Trading
      // OK on "Waiting for the trade to start" would begin a trade of one,
      // "Not enough people": pressed again only while nothing listens.
      { key: 'ok', hold: 100, wait: 5000, repeat: 2, until: hosting },
      hold,
    ],
    // (Replayed alone with /play, on a page whose title menu was left alone:
    // /supply for each page first, then the host's part, which keeps this page's menu.)
    join: [
      ...toMenu,
      { key: 'down', hold: 100, wait: 1500, repeat: 2 }, // Join Trading
      { key: 'ok', hold: 100, wait: 6000, repeat: 2, until: inquired }, // -> "Looking for XanaduNEXT trade participant."
      { wait: 300, repeat: 100, until: knocked }, // the host has called back: "Select a host: Ann"
      { wait: 700 },
      { key: 'ok', hold: 100, wait: 5000, until: pressed }, // the host -> "Connecting to host."
      // Only for a press that was lost: after the next knock, once more.
      { wait: 300, repeat: 100, until: (state) => asked(state) || knocked(state) },
      { wait: 700, until: asked },
      { key: 'ok', hold: 100, wait: 5000, until: asked },
    ],
    joined: event('accept', 'rfcomm', 0),
    start: [
      { wait: 2000, repeat: 10, until: asked }, // "Allow X to join trading?", cursor on Yes
      { wait: 2000 },
      { key: 'ok', hold: 100, wait: 6000, repeat: 2, until: traded }, // Yes -> "Now trading.." -> "Traded."
    ],
    playing: traded,
  };
};
