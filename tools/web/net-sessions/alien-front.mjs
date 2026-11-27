// Alien Front: Game Select > Multiplayer > Host Game / Join Game. A match for
// two in a city, a tank (the host, human) against a spider walker (the
// joiner, alien), to five kills.
//
// The Host Game screen listens on RFCOMM channel 15 as soon as it opens, but
// only a host that has chosen Start ("CONNECTING" under it) keeps a caller: a
// joiner that calls before that is accepted, hung up on two seconds later and
// reads "CONNECTION FAILED". The joiner looks for devices when its Join Game
// screen opens and again with every Select on Game Server, shows the host's
// name there, and its Start connects straight to channel 15: no service
// discovery, no connection back. The one connection carries the match in both
// directions.
export default ({ event, hosting, connected, carried, flowing }) => {
  // The title ("Press any key to begin") is up half a minute after the first
  // frame with two emulators on a busy machine, and stays. Any key leaves it
  // for Game Select, a cross of four entries with the cursor on Campaign:
  // Left goes to Options and Multiplayer and then stays there, so a few Lefts
  // end on Multiplayer from the title and from the menu alike.
  const menu = (wait) => [
    { wait },
    { key: 'left', hold: 120, wait: 2500, repeat: 6 },
    { key: 'lsk', hold: 120, wait: 4000 }, // Multiplayer -> Host Game / Join Game
  ];
  return {
    // The Host Game screen: the map and the kills (two rows under Game), the
    // side and the tank (two under Server), Client, Start. The cursor is on
    // the map and goes round, so one Up is Start.
    host: [
      ...menu(30000),
      { key: 'lsk', hold: 120, wait: 5000, repeat: 2, until: hosting }, // Host Game
      { key: 'up', hold: 120, wait: 2000 }, // Start
      { key: 'lsk', hold: 120, wait: 4000 }, // "CONNECTING"
    ],
    // The joiner's game has been on its title for as long as the host's
    // script took. (Replayed alone on a page just loaded, with /play: wait
    // for the title first.)
    join: [
      ...menu(5000),
      { key: 'down', hold: 120, wait: 2000 }, // Join Game
      // Join Game searches as its screen opens, and Select on Game Server
      // searches again: two, so that a host the first search missed is found.
      { key: 'lsk', hold: 120, wait: 8000, repeat: 2 }, // -> Game Server (the host's name under it), Start
      { key: 'down', hold: 120, wait: 2000 }, // Start
      // A call that the host hangs up on is over after two seconds, and Start
      // may be chosen again: so again while no connection has stayed open.
      { key: 'lsk', hold: 120, wait: 6000, repeat: 3, until: connected },
    ],
    // The host has accepted every caller, also the ones it hung up on: the
    // joiner is in when a connection is open that has carried what only the
    // match's loading sends (a call that fails carries nothing).
    joined: (state) => event('accept', 'rfcomm', 0)(state) && connected(state) && carried(state) >= 1000,
    // The match begins by itself, the city loads for a few seconds. Each
    // drives forward and turns: the other's radar (top right) shows it as a
    // red dot that moves.
    play: [
      { wait: 12000 },
      { key: 'up', hold: 2500, wait: 500 },
      { key: 'right', hold: 600, wait: 500 },
    ],
    playJoiner: [
      { key: 'up', hold: 2500, wait: 500 },
      { key: 'left', hold: 600, wait: 500 },
    ],
    // In the match each side sends about 590 bytes a second, moving or not
    // (two emulators at full speed); nothing is connected in the menus, and
    // the Game Stats screen after a match has no connection either. A machine
    // at a third of the speed still reaches this.
    playing: flowing(150),
  };
};
