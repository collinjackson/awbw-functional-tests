import { v4 as uuidv4 } from 'uuid';

// A Md.Tank with no ammo left can still use its machine gun, but the game page won't let it fire on
// another Md.Tank. js/damage_inc.json lists what each machine gun can hit (ATTACK2), and the
// Md.Tank (id 3) is missing from its own list. The other 7 units whose machine guns hit ground
// vehicles all have a 1 there, Infantry included. The server accepts the shot.
//
// On test_maps/TestMapMdTankNoAmmo_01 (5x5, all Road but the HQs and a Port), Orange Star's
// Md.Tank stands between a Carrier on Blue Moon's Port, a Tank and a Md.Tank.
const MD_TANK = { x: 2, y: 2 };
const INFANTRY = { x: 4, y: 2 };
const CARRIER = { x: 2, y: 1 };
const ENEMY_MD_TANK = { x: 3, y: 2 };
const ENEMY_TANK = { x: 2, y: 3 };
const MAP_FILE = 'test_maps/TestMapMdTankNoAmmo_01_2026-12-26.txt';
const UNITS = [
  { country: 'os', unit: 'Md.Tank', ...MD_TANK },
  { country: 'os', unit: 'Infantry', ...INFANTRY },
  { country: 'bm', unit: 'Carrier', ...CARRIER },
  { country: 'bm', unit: 'Md.Tank', ...ENEMY_MD_TANK },
  { country: 'bm', unit: 'Tank', ...ENEMY_TANK },
];
const ANDY = 1;

type Tile = { x: number; y: number };
type PageWindow = Window & {
  eval: (code: string) => unknown;
  sentFire?: string;
  replies?: string[];
};
const evalIn = (code: string) => cy.window().then((w) => (w as PageWindow).eval(code));

const unitId = ({ x, y }: Tile) => cy.unitAt(x, y).invoke('attr', 'data-unit-id');
const fieldAt = (at: Tile, field: string) =>
  unitId(at).then((id) => evalIn(`unitsInfo[${id}].${field}`).then(Number));

// Names of the units the page offers as targets when this unit attacks without moving
// (none if its menu has no Fire)
const targetsOf = ({ x, y }: Tile) => {
  cy.reloadGame();
  cy.unitAt(x, y).dblclick();
  return cy.menuOptions().then((options) => {
    if (!options.includes('Fire')) return cy.wrap([] as string[]);
    cy.chooseAction('Fire');
    return cy.get('.dmg-square[data-attack-uid]').then(($squares) =>
      cy.window().then((w) => {
        const units = (w as PageWindow).eval('unitsInfo') as Record<string, { units_name: string }>;
        const ids = [...new Set($squares.toArray().map((s) => s.dataset.attackUid!))];
        return ids.map((id) => units[id].units_name).sort();
      })
    );
  });
};

describe('md-tank-no-ammo-tests', () => {
  let data: Record<string, string> & { TestURL: string };
  let accountData: { StandardAccount: string; StandardAccountPass: string };
  before(function () {
    cy.fixture('personal-automation-account.json').then((fdata) => (accountData = fdata));
    cy.fixture('setup-data').then((fdata) => (data = fdata));
  });

  beforeEach(function () {
    cy.visit(data.TestURL);
    cy.loginFrontend(accountData.StandardAccount, accountData.StandardAccountPass);
  });

  let startedGame: string | undefined;
  afterEach(function () {
    if (startedGame) {
      cy.resignGame(data.TestURL, startedGame, accountData.StandardAccountPass);
    }
    startedGame = undefined;
  });

  // Runs once per account: the map's id is kept in setup-data.json
  it('makes the test map', function () {
    if (data.MdTankNoAmmoMapId) {
      this.skip();
    }
    cy.uploadTestMap(data.TestURL, MAP_FILE, 'MdTankNoAmmo_01').then((id) => {
      expect(id, 'map id').to.match(/^\d+$/);
      cy.wait(3000);
      cy.placeUnitsInEditor(data.TestURL, id, UNITS);
      data.MdTankNoAmmoMapId = id;
      cy.writeFile('cypress/fixtures/setup-data.json', JSON.stringify(data, null, 2) + '\n');
    });
  });

  it('A Md.Tank out of ammo can fire its machine gun on a Md.Tank', function () {
    const uuid = uuidv4();
    cy.createGameWithFunds(
      data.TestURL,
      uuid,
      `maps_id=${data.MdTankNoAmmoMapId}`,
      1000,
      100000
    ).then((gameID: string) => {
      cy.joinAgainAsAnotherCountry(data.TestURL, gameID);
      cy.setCOForAllPlayers(data.TestURL, gameID, ANDY);
      cy.startGame(data.TestURL, gameID);
      cy.then(() => (startedGame = gameID));
      cy.contains(uuid).should('be.visible');
      cy.enterGame(data.TestURL, uuid);
      UNITS.forEach((u) => cy.unitNameAt(u.x, u.y).should('equal', u.unit));

      targetsOf(MD_TANK).then((t) => {
        expect(t).to.deep.equal(['Carrier', 'Md.Tank', 'Tank']);
      });

      // Use up the ammo on the Carrier, which can't fire back and is repaired on its Port.
      // Keep the message the page sends for the shot.
      let fireMessage = '';
      const drain = (daysLeft: number) => {
        cy.reloadGame();
        fieldAt(MD_TANK, 'units_ammo').then((ammo) => {
          if (ammo === 0) return;
          expect(daysLeft, 'days left to use up the ammo').to.be.greaterThan(0);
          cy.window().then((w) => {
            const socket = (w as PageWindow).eval('webSocket') as WebSocket;
            const send = socket.send.bind(socket);
            socket.send = (m) => {
              if (String(m).includes('"Fire"')) fireMessage = String(m);
              send(m);
            };
          });
          cy.attackInPlace(MD_TANK.x, MD_TANK.y, CARRIER.x, CARRIER.y);
          cy.endTurn();
          cy.endTurn();
          drain(daysLeft - 1);
        });
      };
      drain(8);

      // An Infantry's machine gun can hit the same Md.Tank
      targetsOf(INFANTRY).then((t) => {
        expect(t).to.deep.equal(['Md.Tank']);
      });

      let offered: string[] = [];
      targetsOf(MD_TANK).then((t) => {
        offered = t;
      });

      // The server's own damage calculator, asked the way the page asks it
      cy.reloadGame();
      unitId(MD_TANK).then((att) =>
        unitId(ENEMY_MD_TANK).then((def) => {
          evalIn(
            `calculateDamage(unitsInfo[${att}], unitsInfo[${def}], ${MD_TANK.x} + ${MD_TANK.y} * maxX)` +
              '.then((r) => [r.data.minInfo.percent, r.data.maxInfo.percent])'
          ).then((range) => {
            expect(range, 'damage: base 1, plus 0 to 9 luck').to.deep.equal([1, 10]);
          });

          // The same message as a shot at the Carrier, aimed at the Md.Tank
          cy.window().then((w) => {
            const page = w as PageWindow;
            const socket = page.eval('webSocket') as WebSocket;
            page.replies = [];
            socket.addEventListener('message', (e) => page.replies!.push(String(e.data)));
            const message = JSON.parse(fireMessage);
            message.defender.unitID = page.eval(`unitsInfo[${def}].units_id`);
            socket.send(JSON.stringify(message));
          });
        })
      );
      cy.window({ timeout: 15000 }).should((w) => {
        expect((w as PageWindow).replies!.join(' ')).to.match(/"action":\s*"Fire"/);
      });
      cy.window().then((w) => {
        const reply = (w as PageWindow).replies!.find((r) => /"action":\s*"Fire"/.test(r))!;
        expect(reply, 'server accepts the shot').not.to.match(/"err":\s*true/);
      });
      cy.reloadGame();
      fieldAt(ENEMY_MD_TANK, 'units_ammo').then((ammo) => {
        expect(ammo, 'the enemy Md.Tank fired back').to.equal(7);
      });

      // What the page should have offered; it leaves out the Md.Tank
      cy.then(() => {
        expect(offered, 'targets the page offers with no ammo').to.deep.equal(['Md.Tank', 'Tank']);
      });
    });
  });
});
