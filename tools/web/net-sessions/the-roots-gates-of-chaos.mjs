// The Roots: Gates of Chaos: Start > Create New Character > (the story, a
// class, a name) > Enter Game: New Game > Multiplayer on the host, Join
// Game on the joiner. A cooperative game for up to four: both start in the
// Town of Bark and each sees the other's character walk.
//
// The host listens on RFCOMM channel 21 ("AWAITING CLIENTS..."). The joiner
// searches ("LIST OF HOSTS"), asks the host's service discovery, connects,
// hangs up and listens itself ("Waiting for the game to start"); the host's
// list then has its name with a tick. Start connects back on two RFCOMM
// channels, one per direction, and both screens go to the story of the new
// game, which each player pages through alone, then to a list of
// waypoints, which 7 closes: the player stands at the waypoint in the town.
export default ({ event, hosting, connected, inquired, open, gamePort }) => {
  // 5 accepts on every screen up to the name: the logos, the main menu
  // (Start), the character list (Create New Character), the story, and
  // Choose Character (the Paladin; a press during its animation is lost). In
  // "Enter your character's name" 5 types a letter instead, until the name
  // is full (PLAYERJJJJ): so a long run of 5 ends there whatever the game
  // was showing, and one OK accepts the name (OK and 5 both accept the menus
  // after it). The left soft key is not used, as a press of it once went
  // through two screens. (Left alone, the main menu turns into a demo, which
  // a 5 ends.)
  const toEnterGame = (wait) => [
    { wait },
    { key: '5', hold: 120, wait: 1800, repeat: 24 },
    { wait: 2000 },
    { key: 'ok', hold: 120, wait: 3000 }, // the name -> Enter Game: New Game / Join Game
  ];
  const fromJoiner = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.rxBytes, 0);
  const toJoiner = (state) => open(state).filter(gamePort).reduce((sum, conn) => sum + conn.txBytes, 0);
  // The new game's story, a page per 5 and each player's own, then the
  // waypoints (Town of Bark, eight Unexplored), which 7 closes. In the town 5
  // is the action key (at the waypoint it may open the list again) and 7
  // attacks, so the extra presses do no harm. Then each walks: the other's
  // screen shows that paladin walk.
  const story = [
    { page: 'joiner', key: '5', hold: 120, wait: 200 },
    { key: '5', hold: 120, wait: 2000 },
  ];
  const walk = [
    { key: 'left', hold: 1200, wait: 300 },
    { page: 'joiner', key: 'right', hold: 1200, wait: 1500 },
  ];
  return {
    host: [
      ...toEnterGame(15000),
      { key: '5', hold: 120, wait: 3000 }, // New Game -> Game Mode: Single-Player / Multiplayer
      { key: 'down', hold: 120, wait: 1500 },
      { key: '5', hold: 120, wait: 5000, repeat: 2, until: hosting }, // Multiplayer -> "AWAITING CLIENTS..."
    ],
    join: [
      ...toEnterGame(3000),
      { key: 'down', hold: 120, wait: 1500 }, // Join Game
      { key: '5', hold: 120, wait: 10000, until: inquired }, // "LIST OF HOSTS", the host's name
      { wait: 3000 },
      { key: '5', hold: 120, wait: 6000, repeat: 3, until: event('listen', 'rfcomm', 0) }, // "Waiting for the game to start"
    ],
    joined: event('accept', 'rfcomm', 0),
    // The host's list ticks the joiner by itself; 5 there would untick it,
    // and only the left soft key is Start.
    start: [
      { wait: 3000 },
      // The joiner's knock is closed at once; while it is open, `connected`
      // would hold and the press below be left out.
      { wait: 1000, repeat: 10, until: (state) => !connected(state) },
      { key: 'lsk', hold: 120, wait: 8000, repeat: 3, until: connected },
    ],
    play: [
      ...Array(22).fill(story).flat(),
      { page: 'joiner', key: '7', hold: 120, wait: 200 },
      { key: '7', hold: 120, wait: 2000, repeat: 2 },
      { page: 'joiner', key: '7', hold: 120, wait: 3000 },
      ...walk, ...walk, ...walk,
    ],
    // Up to Start the two exchange a few dozen bytes. When both have come
    // into the town the host has sent about 4700 bytes on its channel and
    // the joiner about 800 on its own; walking adds about 40 and 15 bytes a
    // second, standing still nothing to speak of, so a rate cannot tell the
    // town from the story.
    playing: (state) => toJoiner(state) >= 3000 && fromJoiner(state) >= 600,
  };
};
