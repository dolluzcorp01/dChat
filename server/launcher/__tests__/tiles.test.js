// ============================================================================
//  The Apps launcher.
//
//  The thing worth testing here is not that a grid appears. It is that a
//  tile for an app somebody was never granted cannot reach their browser,
//  and that the two sources behind the list stay in their lanes: dAdmin
//  decides WHO, dchat.launcher_app decides WHAT IT LOOKS LIKE, and neither
//  can quietly do the other's job.
//
//  No database. The join is a pure function and the query is read as text,
//  which is how the rest of this suite checks a clause cannot go missing.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
const LAUNCHER = path.join(ROOT, "src", "backend_routes", "utils", "launcher.js");
const { pickTiles, SHOWN } = require(LAUNCHER);

const ROWS = [
    { app_key: "dAttendance", label: "dAttendance", badge: "dA", colour: "#2F6FD1", url: "https://a.test/" },
    { app_key: "dSlip", label: "dSlip", badge: "dS", colour: "#C4430A", url: "https://s.test/" },
    { app_key: "dBug", label: "dBug", badge: "dB", colour: "#B9327F", url: "https://b.test/" },
];

// ── Who gets what ────────────────────────────────────────────────────────

test("an employee gets the apps they were granted and nothing else", () => {
    const tiles = pickTiles(ROWS, [
        { app: "dSlip", mode: "visitors", maintenance: 0 },
    ]);

    assert.deepEqual(tiles.map((t) => t.app), ["dSlip"]);
});

test("an app that was granted but has no tile row is not invented", () => {
    // dTime is granted but handover 020 has no row for it, so there is no
    // address to open. Nothing is drawn rather than a tile going nowhere.
    const tiles = pickTiles(ROWS, [
        { app: "dTime", mode: "visitors", maintenance: 0 },
    ]);

    assert.deepEqual(tiles, []);
});

test("no grants means no tiles, not every tile", () => {
    assert.deepEqual(pickTiles(ROWS, []), []);
});

test("the order of the rows is kept, not the order of the grants", () => {
    // sort_order is set in handover 020 to match the frozen screen. The
    // grid must not be reshuffled by whatever order dAdmin answered in.
    const tiles = pickTiles(ROWS, [
        { app: "dBug", maintenance: 0 },
        { app: "dAttendance", maintenance: 0 },
    ]);

    assert.deepEqual(tiles.map((t) => t.app), ["dAttendance", "dBug"]);
});

test("a client is not checked against a grid they do not have", () => {
    // null, not an empty list. An empty list means "granted nothing", and
    // a client read that way would lose the one tile they are meant to see
    // the day it is switched on.
    const tiles = pickTiles(
        [{ app_key: "dEpr", label: "dEpr", badge: "dE", colour: "#0E1B2B", url: "https://e.test/" }],
        null
    );

    assert.deepEqual(tiles.map((t) => t.app), ["dEpr"]);
});

test("nothing to show is an empty list, never a half-built tile", () => {
    assert.deepEqual(pickTiles([], []), []);
    assert.deepEqual(pickTiles([], null), []);
    assert.deepEqual(pickTiles(null, null), []);
    assert.deepEqual(pickTiles(undefined, [{ app: "dSlip" }]), []);
});

// ── What a tile carries ──────────────────────────────────────────────────

test("a tile carries its own look and address, never a grant", () => {
    const [tile] = pickTiles(ROWS, [{ app: "dSlip", mode: "visitors", maintenance: 0 }]);

    assert.deepEqual(tile, {
        app: "dSlip",
        label: "dSlip",
        badge: "dS",
        colour: "#C4430A",
        url: "https://s.test/",
        maintenance: false,
    });

    // dAdmin's own words about the app are not passed on. "mode" is how the
    // suite's tile wall is governed and means nothing in this panel.
    assert.ok(!("mode" in tile));
});

test("an app in maintenance is still shown, and says so", () => {
    const [tile] = pickTiles(ROWS, [{ app: "dBug", maintenance: 1 }]);

    assert.equal(tile.app, "dBug");
    assert.equal(tile.maintenance, true, "it has to be reported");
    assert.equal(tile.url, "https://b.test/", "and still openable");
});

// ── The query ────────────────────────────────────────────────────────────

test("the query can never hand out a tile with nowhere to go", () => {
    assert.match(SHOWN, /url <> ''/,
        "a row with no address must be filtered in SQL, whatever `active` says");
});

test("the query filters on the audience and on active", () => {
    assert.match(SHOWN, /audience = \?/, "the audience is a parameter, not a string");
    assert.match(SHOWN, /active = 1/);
    assert.match(SHOWN, /ORDER BY sort_order/);
});

test("the launcher builds no SQL out of anything it was handed", () => {
    const code = fs.readFileSync(LAUNCHER, "utf8");
    const sqlish = code.match(/`[^`]*\b(SELECT|INSERT|UPDATE|DELETE)\b[^`]*`/gi) || [];

    for (const block of sqlish) {
        assert.ok(
            !/\$\{/.test(block),
            `the launcher interpolates into SQL: ${block.slice(0, 80)}`
        );
    }
});

// ── The handover file it depends on ──────────────────────────────────────

test("handover 020 seeds no active row without an address", () => {
    const sql = fs.readFileSync(
        path.join(ROOT, "sql", "handover", "020_dchat_launcher_app.sql"), "utf8"
    );

    // Every VALUES line is (key, label, badge, colour, url, audience, sort, active).
    const rows = sql.match(/^\s*\('d[A-Za-z]+',.*\)[,;]?\s*$/gm) || [];
    assert.ok(rows.length >= 8, `expected the eight seeded apps, found ${rows.length}`);

    for (const row of rows) {
        const empty = /,\s*''\s*,/.test(row);
        const active = /,\s*1\)[,;]?$/.test(row.trim());
        assert.ok(!(empty && active), `seeded active with no address: ${row.trim()}`);
    }
});

test("handover 020 keeps the two rows that are deliberately switched off", () => {
    const sql = fs.readFileSync(
        path.join(ROOT, "sql", "handover", "020_dchat_launcher_app.sql"), "utf8"
    );

    // dEpr is the client tile, held off until dEpr can take a dChat
    // client's sign-in. dSpr has no address in dAdmin at all.
    assert.match(sql, /\('dEpr',[^\n]*'client',\s*\d+,\s*0\)/,
        "dEpr must stay switched off, or clients get a tile to a sign-in they do not have");
    assert.match(sql, /\('dSpr',[^\n]*,\s*0\)/,
        "dSpr has no address in dAdmin and must stay switched off");
});
