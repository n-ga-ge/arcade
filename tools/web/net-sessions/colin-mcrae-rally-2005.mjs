// Colin McRae Rally 2005: the main menu's MULTIPLAYER tab > a driver >
// Host a Game / Join a Game. A single stage for two, Finland stage 1: each
// drives its own car, and the bar at the top of the screen shows the other's
// progress as a red marker (the other car is not drawn on the road).
//
// The game does not rename the phone. The host listens on RFCOMM channel 21
// ("Waiting for players to join"); the joiner searches, lists the host by
// its name, asks its service discovery for the channel and connects: one
// connection, no connection back. The joiner then waits in a room (car,
// transmission, Ready) while the host chooses the mode and the stage; Start
// is lit once the joiner is Ready, and takes both to the service area.
export default ({ event, hosting, connected, inquired, flowing }) => {
  // The main menu is a row of tabs that goes round (... CREDITS, QUIT,
  // DRIVERS, RALLY, MULTIPLAYER, N-GAGE ARENA ...), on RALLY after the
  // logos. Left alone it runs a demo rally; the right soft key ends the demo
  // for the main menu on RALLY, goes back a menu, and does nothing on the
  // main menu: a few of them end there from anywhere a test starts.
  // Driver Select opens on Play As Guest; the guest's tag is three letters,
  // one per key (2 = a), different on the two pages.
  const menu = (wait, tag) => [
    { wait },
    { key: 'rsk', hold: 100, wait: 2500, repeat: 4 },
    { key: 'right', hold: 100, wait: 2000 }, // MULTIPLAYER
    { key: 'ok', hold: 100, wait: 3000 }, // -> Driver Select
    { key: 'ok', hold: 100, wait: 3000 }, // Play As Guest -> Tag Entry
    ...tag.map((key) => ({ key, hold: 100, wait: 1200 })),
    { key: 'lsk', hold: 100, wait: 3000 }, // Continue -> Host a Game / Join a Game / Cancel
  ];
  // In the stage each side sends about 870 bytes a second; the room and the
  // service area send nothing (2.9 KiB in all up to the stage).
  const racing = flowing(250);
  return {
    host: [
      ...menu(20000, ['2', '3', '4']), // "adg"
      { key: 'ok', hold: 100, wait: 4000, repeat: 2, until: hosting }, // Host a Game
    ],
    // The joiner's game has been on its main menu or in its demo for as long
    // as the host's script took. (Replayed alone on a page just loaded, with
    // /play: wait for the main menu first.)
    join: [
      ...menu(3000, ['5', '6', '7']), // "jmp"
      { key: 'down', hold: 100, wait: 1500 }, // Join a Game
      { key: 'ok', hold: 100, wait: 8000, until: inquired }, // "Select a Host:" and the host's name
      { key: 'ok', hold: 100, wait: 5000, repeat: 2, until: connected }, // -> the room, "Waiting for game to start."
    ],
    joined: event('accept', 'rfcomm', 0),
    // Mode Select (Rally, Single Stage, Cancel), then the stage (Country,
    // Stage, Weather, OK, Back) and the host's room. The joiner's room: car,
    // transmission, Ready (No), Cancel; Left on Ready is Yes, and the host's
    // Start lights up.
    start: [
      { wait: 3000 },
      { key: 'down', hold: 100, wait: 1500 }, // Single Stage
      { key: 'ok', hold: 100, wait: 3000 },
      { key: 'down', hold: 100, wait: 1200, repeat: 3 }, // OK: Finland, stage 1
      { key: 'ok', hold: 100, wait: 4000 },
      { key: 'down', hold: 100, wait: 1200, repeat: 2, page: 'joiner' }, // Ready
      { key: 'left', hold: 100, wait: 2500, page: 'joiner' }, // Yes
      { key: 'down', hold: 100, wait: 1200, repeat: 2 }, // Start
      { key: 'ok', hold: 100, wait: 5000 }, // both: the service area
    ],
    // The service area is a row of tabs too, on INFORMATION: three Rights are
    // RACE, and OK loads the stage on each page. Then the host drives off
    // first and the joiner after it.
    play: [
      { key: 'right', hold: 100, wait: 1200, repeat: 3 },
      { key: 'right', hold: 100, wait: 1200, repeat: 3, page: 'joiner' },
      { key: 'ok', hold: 100, wait: 500 },
      { key: 'ok', hold: 100, wait: 15000, page: 'joiner' }, // "Loading rally", the stage and its countdown
      { key: '5', hold: 4000, wait: 300 }, // accelerate
    ],
    playJoiner: [{ key: '5', hold: 3000, wait: 300 }],
    playing: racing,
  };
};
