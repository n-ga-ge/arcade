// Virtua Tennis: Exhibition > Multi > the master (serves as master player to
// gather client players) / a client. A singles match between the two in New
// York: the master is 1P at the far end, the client 2P at the near end, the
// same picture on both screens.
//
// The master listens on RFCOMM channel 15 ("(Connecting now!)"); its own
// screen calls the phone EKA2L1. The client searches by itself, lists every
// device found under its name in the room (ANN) and, when one is picked,
// connects straight to channel 15, without service discovery. That one
// connection carries everything from then on: about 790 bytes a second
// each way already on the screens before the match, and in the match about
// 3.3 KB a second from the master and 800 from the client.
export default ({ event, hosting, inquired }) => {
  // The title ("Press the 5 or 7 key to start") takes any key, and turns
  // into a demo match after about 35 s, which any key ends for the title.
  // The main menu (Arcade, Exhibition, World Tour, Options, Quit) goes
  // round, Up from Arcade to Quit, and Left does nothing there: so three
  // Lefts end on the main menu, on Arcade, from the demo, the title or the
  // menu. Exhibition opens a small Single / Multi choice.
  const menu = (wait) => [
    { wait },
    { key: 'left', hold: 100, wait: 3000, repeat: 3 },
    { key: 'down', hold: 100, wait: 1200 }, // Exhibition
    { key: '5', hold: 100, wait: 2000 }, // -> Single / Multi
    { key: 'down', hold: 100, wait: 1200 }, // Multi
    { key: '5', hold: 100, wait: 3000 }, // -> MULTIPLAY: master / client, on master
  ];
  return {
    host: [
      ...menu(20000),
      { key: '5', hold: 100, wait: 2500 }, // master -> 2P Singles / 2P Doubles
      { key: '5', hold: 100, wait: 2500 }, // 2P Singles -> Settings: game count 3, deuce, tie break
      { key: 'lsk', hold: 100, wait: 4000, repeat: 2, until: hosting }, // OK -> "(Connecting now!)"
    ],
    join: [
      ...menu(3000),
      { key: 'down', hold: 100, wait: 1200 }, // client
      { key: '5', hold: 100, wait: 10000, until: inquired }, // "Please choose a master player from the list.": ANN
      { key: '5', hold: 100, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) },
    ],
    joined: event('accept', 'rfcomm', 0),
    // "Please choose a position." on both; the master's 5 goes on, through
    // "Now Loading...", to Select Player on both.
    start: [{ wait: 3000 }, { key: '5', hold: 100, wait: 8000 }],
    play: [
      { key: '5', hold: 100, wait: 2500 }, // 1P: R.Anderson
      { page: 'joiner', key: 'right', hold: 100, wait: 1500 }, // 2P's portrait to the next player, on both screens
      { page: 'joiner', key: '5', hold: 100, wait: 10000 }, // "Now Loading...", Stage Selection
      { key: '5', hold: 100, wait: 15000 }, // New York: the match
      // The client serves first: 5 tosses, 5 serves; the master's player
      // moves right on both screens.
      { page: 'joiner', key: '5', hold: 100, wait: 800 },
      { page: 'joiner', key: '5', hold: 100, wait: 300 },
      { key: 'right', hold: 800, wait: 3000 },
    ],
    // The master's stream in the match, at a rate the screens before it do
    // not reach even at full speed, and the client's.
    playing: (state) => !!state.flow && state.flow.sent >= 1200 && state.flow.received >= 100,
  };
};
