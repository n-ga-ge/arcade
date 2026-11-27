// The Sims Bustin' Out: Bluetooth Auctions. The game has no multiplayer entry
// in its menus: the computer in the middle of the Public Library's ground
// floor offers Host Auction, Join Auction and Change Bluetooth Name. One
// player hosts ("Waiting to connect..."), the other searches ("Devices
// found.", the host by its Bluetooth name) and chooses it. Both then read
// "Paradise Island unlocked!" and "It's Auction Time!", and after the host's 5
// each sees its own Pockets. The first to press 5 on an object is the
// auctioneer: both screens show the object and its price, and after the
// auctioneer's 5 a clock of twelve seconds runs while the seller lowers the
// asking price (down) and the buyer raises the bid (up). Where the two meet
// the object is sold: it leaves the seller's pockets for the buyer's, and the
// money goes the other way. 7 leaves the auction on both.
//
// A new sim cannot get to the library: the road out of the farm is closed
// until the first tasks are done, and the library is across town. So each
// page is given a save (`files`): a new sim (the catalogue's script) that
// stands in front of the library's computer. It was made by writing the
// number of the library's area (0x26) and the spot (270, 310) into the
// running game's memory, saving there, and loading that save;
// docs/multiplayer.md has the addresses. The host's sim has an Anywhere End
// Table in its pockets and no money, the joiner's has 5,000 simoleons: a new
// sim has neither, and its Family Album "cannot be auctioned".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The save, as the game wrote it (2 KiB): a game's data, so it is kept in the
// private repository (n-ga.ge/private, tests/net/), which is checked out as
// private/ in the main checkout and fetched by the multiplayer workflow
// (tools/ci/fetch-net-saves.sh). It is read only when the test puts it on the
// pages, so the session loads, and is checked, without it.
const SAVE = 'tests/net/the-sims-bustin-out.sav';
function baseSave() {
  const roots = [process.env.ARCADE_MAIN, path.resolve(fileURLToPath(import.meta.url), '../../../..')].filter(Boolean);
  for (const root of roots) {
    const file = path.join(root, 'private', SAVE);
    if (fs.existsSync(file)) return fs.readFileSync(file);
  }
  throw new Error(`the save private/${SAVE} is not here: it comes from the private repository (clone it as private/, or run tools/ci/fetch-net-saves.sh with FORGE_TOKEN and FORGE_URL)`);
}
const PATH = 'C:/System/Apps/6RAK/THESIMS.SAV';
const END_TABLE = 0x4c;
const FAMILY_ALBUM = 0x95;

// That save with another name, purse and pockets. The file is the game's
// state from byte 0x10 on: the money at 0x1b (three bytes), the sim's name at
// 0x1e (eight characters), the pockets at 0x25d (a count, then eight slots of
// three bytes, an empty one 0xff), and at 0x806 the sixteen-bit word that
// makes the words from 0x10 add up to zero.
function save({ name, money, pockets }) {
  const file = Buffer.alloc(8192);
  baseSave().copy(file);
  file.writeUIntLE(money, 0x1b, 3);
  file.fill(0, 0x1e, 0x26);
  file.write(name.slice(0, 8), 0x1e, 'latin1');
  file[0x25d] = pockets.length;
  for (let slot = 0; slot < 8; slot++) file.writeUIntLE(slot < pockets.length ? pockets[slot] : 0xff, 0x25e + 3 * slot, 3);
  file.writeUInt16LE(0, 0x806);
  let sum = 0;
  for (let at = 0x10; at < 0x806; at += 2) sum += file.readUInt16LE(at);
  file.writeUInt16LE(-sum & 0xffff, 0x806);
  return file;
}

export default ({ event, hosting, inquired, carried }) => {
  // With its save in place each game starts again. The logos pass by
  // themselves and the title ("Press 5 to start") is up after 25 to 45 s
  // here; left alone for a minute it becomes a demo, a sim playing by itself.
  // So the script waits long enough for a machine at half speed and then
  // makes the title of whatever is showing: the right soft key does nothing
  // on the title, leaves the demo for the main menu, is Quit Game in the main
  // menu and No in the question that follows, which leads back to the title.
  // Three of them get there from anywhere; the fourth is for one that was
  // lost. From the title 5, Load-a-Sim (one down from Create-a-Sim), 5, and
  // the left soft key loads slot 1. The two pages take turns, so neither sits
  // on its title while the other loads.
  const both = (step) => [{ ...step, page: 'host' }, { ...step, page: 'joiner' }];
  const load = [
    { wait: 90000 },
    ...both({ key: 'rsk', hold: 300, wait: 2000 }),
    ...both({ key: 'rsk', hold: 300, wait: 2000 }),
    ...both({ key: 'rsk', hold: 300, wait: 2000 }),
    ...both({ key: 'rsk', hold: 300, wait: 2000 }),
    ...both({ key: '5', hold: 300, wait: 2500 }), // the title -> the main menu, cursor on Create-a-Sim
    ...both({ key: 'down', hold: 200, wait: 1200 }), // Load-a-Sim
    ...both({ key: '5', hold: 300, wait: 3000 }), // -> Load Game, slot 1
    ...both({ key: 'lsk', hold: 300, wait: 6000 }), // Load Game -> the library, the sim at the computer
  ];
  // What the game's connection carries (RFCOMM, the channel the host
  // advertises): nothing until the host leaves "It's Auction Time!", which
  // sends 24 bytes; an object put up for auction brings that to 84 from the
  // host and 48 from the joiner; while the clock runs each sends twelve bytes
  // five times a second, the asking price one way and the bid the other, 648
  // each in a sale that took ten seconds. So 700 bytes in all means the clock
  // ran with both in it. It does not say that the two prices met: the
  // screenshots do ("The Winner of the Auction is BO!", the host's 0 simoleons
  // become the price, the joiner's 5,000 less).
  const total = (bytes) => (state) => carried(state) >= bytes;
  return {
    files: () => ({
      host: { [PATH]: save({ name: 'ANN', money: 0, pockets: [END_TABLE] }) },
      joiner: { [PATH]: save({ name: 'BO', money: 5000, pockets: [FAMILY_ALBUM] }) },
    }),
    host: [
      ...load,
      // 5 at the computer opens its menu, cursor on Host Auction; 5 again
      // hosts. The third is for a press that was lost, and does nothing on
      // "Waiting to connect...".
      { key: '5', hold: 300, wait: 3000, repeat: 3, until: hosting },
    ],
    join: [
      { key: '5', hold: 300, wait: 2500 }, // the computer's menu
      { key: 'down', hold: 200, wait: 1000 }, // Join Auction
      { key: '5', hold: 300, wait: 10000, until: inquired }, // -> "Devices found." and the host's name after a few seconds
      { key: '5', hold: 300, wait: 6000, repeat: 3, until: event('connect', 'rfcomm', 0) }, // the host
    ],
    joined: event('accept', 'rfcomm', 0),
    // "Paradise Island unlocked!" for three seconds, then "It's Auction
    // Time!", where only the host's 5 goes on: both get their Pockets.
    start: [
      { wait: 5000 },
      { key: '5', hold: 300, wait: 4000, repeat: 2, until: total(24) },
    ],
    play: [
      // The End Table is the host's only object, under the cursor: 5 puts it
      // up ("Up for Auction this Anywhere End Table!" on both, the joiner
      // "Waiting for Auctioneer"), 5 again starts the clock.
      { key: '5', hold: 300, wait: 4000, repeat: 2, until: total(100) },
      { key: '5', hold: 300, wait: 300 },
      // The table starts at 89 simoleons. A held key moves a price by about
      // twelve simoleons a second on a page that keeps up and by eight on a
      // slow one (the joiner in Firefox through the relay), and the script
      // presses one key at a time: the buyer goes up for three seconds, then
      // the seller comes down until the two meet: at 35 simoleons here, with
      // seven seconds left. The seller's key is held to the end of the clock
      // for a slower machine; after the sale it does nothing.
      { key: 'up', hold: 3000, wait: 100, page: 'joiner' },
      { key: 'down', hold: 7500, wait: 100 },
      { wait: 3000 },
    ],
    playing: total(700),
  };
};
