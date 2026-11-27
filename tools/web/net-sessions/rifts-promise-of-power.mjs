// Rifts: Promise of Power: Bluetooth > Host Game / Join Game. A turn-based
// battle (Melee) between two players' parties, two characters each here.
//
// Host Game, a save slot and Melee with its settings: the host renames the
// phone (the game's mark before the name) and listens on RFCOMM 21 ("Waiting
// for players to join"). Join Game and a save slot run an inquiry and list
// the host ("Searching for hosts..."); choosing it asks the host's service
// discovery, connects to channel 21 and is hung up on, and the joiner then
// listens itself ("Waiting for connection..."). The host's list shows the
// joiner with a no-entry sign; Right ticks it and 5 connects back on 21 and
// 22, one direction each, which stay open through the battle.
//
// In the battle almost nothing is sent while a player thinks (the host 2 to 3
// bytes a second, the joiner none); a move is about 80 bytes from its player
// and 100 from the host, an End Turn some 20. So the battle is told by the
// joiner's bytes since it began, which only its own moves and turns send.
export default ({ event, hosting, inquired, connected, open, gamePort }) => {
  // The main menu (Start Game, Load Game, Options, Bluetooth, N-Gage Arena,
  // Quit) is up about 45 s after the first frame, and left alone for half a
  // minute it gives way to an intro ("The World has Changed"). Left ends the
  // intro and does nothing on the menu; Bluetooth is three down (Load Game,
  // greyed, is not skipped). 5 selects everywhere; OK does nothing here and 7
  // asks whether to quit.
  const menu = (wait) => [
    { wait },
    { key: 'left', hold: 100, wait: 2500, repeat: 2 },
    { key: 'down', hold: 100, wait: 1000, repeat: 3 }, // Bluetooth
    { key: '5', hold: 100, wait: 3000 }, // -> Host Game, Join Game, Load Game, Options
  ];
  const sent = (role) => (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn[role], 0);
  const fromJoiner = sent('rxBytes');
  // The joiner's bytes when the battle began: `mark` notes them and never
  // holds, so its step is always carried out.
  let before = null;
  const mark = (state) => { before = fromJoiner(state); return false; };
  // A battle: a character of the joiner moved (82 bytes here; with both
  // End Turns 160, and the End Turns alone 78).
  const battle = (state) => before !== null && fromJoiner(state) >= before + 80;
  // A character's turn: the menu (Move, Action, Guard, End Turn) with the
  // cursor on Move. After a move the cursor is on Move again; End Turn then
  // asks for the facing, which 5 takes as it is.
  const move = (page, way) => [
    { page, key: '5', hold: 100, wait: 1500 }, // Move: the squares it can reach
    { page, key: way, hold: 100, wait: 800, repeat: 3 },
    { page, key: '5', hold: 100, wait: 4000 }, // it walks there, on both screens
  ];
  const endTurn = (page) => [
    { page, key: 'down', hold: 100, wait: 700, repeat: 3 }, // End Turn
    { page, key: '5', hold: 100, wait: 2000 }, // -> the facing
    { page, key: '5', hold: 100, wait: 4000 }, // -> the next character's turn
  ];
  const characters = (page) => [
    { page, key: 'right', hold: 100, wait: 1000 }, // Garnet ticked
    { page, key: 'down', hold: 100, wait: 1000 },
    { page, key: 'right', hold: 100, wait: 1000 }, // Anirak ticked
    { page, key: '5', hold: 100, wait: 3000 },
  ];
  return {
    host: [
      ...menu(50000),
      { key: '5', hold: 100, wait: 3000 }, // Host Game -> Select Save Slot
      { key: '5', hold: 100, wait: 3000 }, // the first ("Empty") -> Choose Game Type
      { key: '5', hold: 100, wait: 3000 }, // Melee -> Settings (Type, Players 2, Characters 4, Teams 2, Rounds 10)
      { key: 'down', hold: 100, wait: 1000, repeat: 2 }, // Characters
      { key: 'left', hold: 100, wait: 1000, repeat: 2 }, // 2 (the type becomes Custom)
      { key: '5', hold: 100, wait: 4000, repeat: 2, until: hosting }, // -> "Waiting for players to join"
    ],
    // The joiner's game has run for as long as the host's script took and
    // shows its intro by now. (Replayed alone on a page just loaded, with
    // /play: wait for the menu first.)
    join: [
      ...menu(5000),
      { key: 'down', hold: 100, wait: 1000 }, // Join Game
      { key: '5', hold: 100, wait: 3000 }, // -> Select Save Slot
      { key: '5', hold: 100, wait: 12000, until: inquired }, // the first -> "Searching for hosts...", the host's name
      { key: '5', hold: 100, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // -> "Waiting for connection..."
    ],
    joined: event('accept', 'rfcomm', 0),
    // 5 alone answers "You have not selected enough players yet": Right ticks
    // the joiner first. 5 then connects back: "Select Characters" on both.
    start: [
      { wait: 3000 },
      { key: 'right', hold: 100, wait: 1500 },
      { key: '5', hold: 100, wait: 6000, repeat: 2, until: connected },
    ],
    // Both pick two characters (the joiner then reads "Please Wait"), the
    // host goes through Set Teams, Set Handicap and Choose a Sector (Awesome
    // Cave), and the battle begins with the joiner's characters. The joiner
    // moves one and ends both turns; then a character of the host has the
    // menu, and it moves: each move shows on the other screen.
    play: [
      ...characters('host'),
      ...characters('joiner'),
      { key: '5', hold: 100, wait: 3000, repeat: 2 }, // Set Teams, Set Handicap
      { key: '5', hold: 100, wait: 15000 }, // Awesome Cave -> the battle
      { wait: 100, until: mark },
      ...move('joiner', 'up'),
      ...endTurn('joiner'),
      ...endTurn('joiner'),
      ...move('host', 'left'),
    ],
    playing: battle,
  };
};
