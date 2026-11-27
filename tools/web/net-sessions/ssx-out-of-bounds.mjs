// SSX Out of Bounds: Multiplayer > Host / Join. A race for up to four, here
// for two.
//
// Host changes the phone's Bluetooth name (the game's mark before the name,
// after a warning that says so) and listens on RFCOMM 21 ("Waiting for
// players to join SSX game"). Join runs two inquiries, asks the host's service
// discovery, lists the host ("Search Complete"), and choosing it connects to
// channel 21 and drops the link again: the host asks "Bo wants to join.
// Accept?". Then the joiner listens on 21 and 22, and the host's Connect
// connects back to both, one channel for each direction. From then on the
// host sends about 550 bytes a second and the joiner about 300, the same in
// the rider and track choices as in the race: the test cannot tell the two
// apart by traffic, the screenshots show the race (the riders, the places
// 1/2 and 2/2, the clocks).
export default ({ event, hosting, inquired, connected, flowing }) => {
  // About 15 s after the first frame the game asks for a profile name, and
  // left alone there for half a minute it plays a demo race, then the name
  // again, and so on. Down ends the demo and does nothing on the name; 2
  // types a letter (the second press another or the next letter), the left
  // soft key accepts the name, and 5 takes the favourite rider offered. The
  // main menu has its cursor on Conquer the Mountain; Multiplayer is three
  // down. (7 is no use here: it types on the name and quits the main menu.)
  const menu = (wait) => [
    { wait },
    { key: 'down', hold: 100, wait: 3000, repeat: 2 },
    { key: '2', hold: 100, wait: 1500, repeat: 2 }, // "A"
    { key: 'lsk', hold: 100, wait: 3000 }, // -> Favourite Rider
    { key: '5', hold: 100, wait: 3000 }, // -> Main Menu
    { key: 'down', hold: 100, wait: 1000, repeat: 3 }, // Multiplayer
    { key: '5', hold: 100, wait: 3000 }, // -> Host, Join, Bluetooth Connection, Device Name
  ];
  return {
    host: [
      ...menu(25000),
      { key: '5', hold: 100, wait: 3000 }, // Host -> "your Bluetooth name will temporarily change"
      { key: '5', hold: 100, wait: 4000, repeat: 2, until: hosting }, // Accept -> "Waiting for players to join SSX game"
    ],
    join: [
      ...menu(5000),
      { key: 'down', hold: 100, wait: 1500 }, // Join
      { key: '5', hold: 100, wait: 3000 }, // -> the same warning
      { key: '5', hold: 100, wait: 12000, until: inquired }, // Accept -> "Search Complete", the host's name
      { key: '5', hold: 100, wait: 6000, repeat: 2, until: event('connect', 'rfcomm', 0) }, // -> "Connecting . Ann"
    ],
    joined: event('accept', 'rfcomm', 0),
    // "Bo wants to join. Accept?" on the host: Yes; then Connect, below the
    // joiner's name, connects back. Both are 5.
    start: [
      { wait: 3000 },
      { key: '5', hold: 100, wait: 3000 }, // Yes
      { key: '5', hold: 100, wait: 6000, repeat: 2, until: connected }, // Connect -> "Select Rider" on the host, "Opponent Choosing" on the joiner
    ],
    // Each picks a rider in turn (the host Zoe, then Continue on Setup Rider;
    // the joiner the next one, whom the host's screen shows meanwhile), the
    // host the peak and the track (Peak 1, Snow Jam), then two pages of key
    // help that the host's 5 turns for both, and the race begins. Each then
    // steers: the host left, the joiner right.
    play: [
      { wait: 2000 },
      { key: '5', hold: 100, wait: 2500 }, // Zoe -> Setup Rider
      { key: '5', hold: 100, wait: 3500 }, // Continue -> "Opponent Choosing"
      { page: 'joiner', key: 'right', hold: 100, wait: 1500 }, // Moby
      { page: 'joiner', key: '5', hold: 100, wait: 2500 },
      { page: 'joiner', key: '5', hold: 100, wait: 3500 }, // Continue -> "Select Peak" on both
      { key: '5', hold: 100, wait: 3000 }, // Peak 1 -> Select Track
      { key: '5', hold: 100, wait: 8000 }, // Snow Jam -> loading, then "Snow Jam - Race, Multiplayer"
      { key: '5', hold: 100, wait: 3000, repeat: 2 }, // the key help, Continue -> the race
      { wait: 4000 },
      { key: 'left', hold: 1500, wait: 300 },
      { page: 'joiner', key: 'right', hold: 1500, wait: 300 },
    ],
    // 550 bytes a second from the host and 300 from the joiner here, in the
    // choices as in the race.
    playing: flowing(100),
  };
};
