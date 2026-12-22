// ============================================================================
//  The Apps launcher.
//
//  THE ONE RULE: a person is never sent a tile they cannot open. The list is
//  built on the server, filtered on the server, and the browser draws what it
//  is handed without working anything out. A tile that reached a browser by
//  mistake is a link to an app somebody has no account on, which is a dead
//  end and looks like a broken app rather than a closed door.
//
//  TWO SOURCES, DELIBERATELY APART.
//
//    WHO MAY OPEN IT comes from dAdmin, live, through server/auth/dadmin.js.
//    That is Access Center's app grid, the same switches every other dApp
//    is gated by, read fresh every time. dChat stores no copy of it.
//
//    WHAT IT LOOKS LIKE AND WHERE IT GOES comes from dchat.launcher_app,
//    seeded by handover 020. Labels, two-letter badges, colours and
//    addresses. None of it grants anything: a row here is a signpost.
//
//  They are joined in memory rather than in SQL because they live in two
//  databases, and because dChat's grant on `dadmin` is read only and narrow
//  on purpose. Both lists are tiny, a handful of rows each.
//
//  CLIENTS. A client user has no Access Center row, so there is nothing to
//  check: the audience column decides it alone. Today the only client tile,
//  dEpr, is seeded switched OFF, because dEpr has no session a dChat client
//  could carry into it. So a client gets no tiles, and therefore no Apps
//  icon at all. That is a data decision, not a rule in this file: when the
//  row is switched on, clients get the tile with nothing here changing.
// ============================================================================

const getDBConnection = require("../../../config/db");
const dadmin = require("../../../server/auth/dadmin");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// url <> '' is a belt as well as braces. handover 020 holds a row for dSpr
// with no address, because dAdmin has no address for it, and a tile with
// nowhere to go must never be drawn whatever anybody sets `active` to.
const SHOWN = `
    SELECT app_key, label, badge, colour, url
      FROM launcher_app
     WHERE audience = ? AND active = 1 AND url <> ''
     ORDER BY sort_order, label
`;

function shape(row, grant) {
    return {
        app: row.app_key,
        label: row.label,
        badge: row.badge,
        colour: row.colour,
        url: row.url,
        // Reported, never used to hide the tile. An app being down for an
        // hour is still that person's app, and "down for maintenance" on
        // the tile is a better answer than the tile quietly disappearing
        // and somebody wondering what they did to lose it.
        maintenance: Boolean(grant && grant.maintenance),
    };
}

// The join, kept apart from the two reads so it can be tested without a
// database. THIS IS THE PART THAT MATTERS: a row with no matching grant is
// dropped, never softened into a disabled tile, because a tile that is
// drawn is a tile somebody will click.
//
// `granted` is null for a client user, who has no Access Center row at all.
// The audience column has already decided that case in SQL; there is
// nothing left to check here, and an empty grant list must not be mistaken
// for "nothing granted" and empty the result.
function pickTiles(rows, granted) {
    if (!Array.isArray(rows) || !rows.length) return [];

    if (granted === null || granted === undefined) {
        return rows.map((r) => shape(r, null));
    }

    const byApp = new Map((granted || []).map((g) => [g.app, g]));
    return rows
        .filter((r) => byApp.has(r.app_key))
        .map((r) => shape(r, byApp.get(r.app_key)));
}

// `actor` is the signed-in person as the session built them, never anything
// from a request body.
async function tilesFor(actor) {
    if (!actor || !actor.kind) return [];

    const audience = actor.kind === "client" ? "client" : "dolluz";
    const rows = await q(SHOWN, [audience]);
    if (!rows.length) return [];

    // A client has no grid to check against. An employee always does, even
    // if it comes back empty, which correctly means no tiles.
    const granted = audience === "client"
        ? null
        : await dadmin.appTilesFor(actor.emp_id);

    return pickTiles(rows, granted);
}

module.exports = { tilesFor, pickTiles, SHOWN };
