// ============================================================================
//  The setup gate, and the order it refuses in.
//
//  WHAT THESE TESTS CAN AND CANNOT REACH. The pure decisions - does the key
//  match, may this caller touch this client - are tested directly, because
//  they are pure. The middleware is tested against a REAL express app with
//  the database pointed at a host that does not exist, which is what makes
//  the ordering testable: if a refusal arrives as 401 while the database is
//  unreachable, the refusal happened before dChat ever tried to read the
//  directory. A 503 instead would mean the gate had already gone to the
//  database on behalf of a caller it had not yet checked.
//
//  Nothing here writes to a database, on purpose. A test that created
//  clients would either need the grants the suite exists to enforce or would
//  leave rows behind in somebody's local copy.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

// Before anything requires config/db: a host that cannot resolve, so any
// query at all fails rather than touching a real database.
process.env.DB_HOST = "dchat-test-no-such-host.invalid";
process.env.DB_NAME = "dchat";
process.env.DB_USER = "dchat_app_test";
process.env.DB_PASSWORD = "not-a-real-password";
process.env.DCHAT_SETUP_KEY = "test-key-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const express = require("express");
const gate = require("../gate");

// ── A throwaway server with the gate on it ───────────────────────────────
async function withGate(fn) {
    const app = express();
    app.use(express.json());
    app.get("/probe", gate.requireSetupCaller, (req, res) =>
        res.json({ emp_id: req.setupActor.emp_id })
    );

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        return await fn(base);
    } finally {
        await new Promise((r) => server.close(r));
    }
}

const call = (base, headers) => fetch(`${base}/probe`, { headers }).then(async (r) => ({
    status: r.status,
    body: await r.json().catch(() => ({})),
}));

// ── The key ──────────────────────────────────────────────────────────────

test("the key has to match, exactly", () => {
    assert.equal(gate.keyMatches("test-key-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), true);
    assert.equal(gate.keyMatches("test-key-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab"), false);
    assert.equal(gate.keyMatches("test-key"), false, "a prefix is not a match");
    assert.equal(gate.keyMatches(""), false);
    assert.equal(gate.keyMatches(undefined), false);
    assert.equal(gate.keyMatches(null), false);
    assert.equal(gate.keyMatches(123), false, "a non-string is not a match");
});

test("a wrong key of a different length is refused, not a crash", () => {
    // timingSafeEqual throws when the two buffers differ in length. Both
    // sides are hashed first so they never do. A thrown error here would
    // become a 500, and a 500 that only happens for wrong-length keys tells
    // somebody the length of the right one.
    for (const guess of ["a", "a".repeat(5000), "x".repeat(39), "x".repeat(41)]) {
        assert.equal(gate.keyMatches(guess), false);
    }
});

test("with no key configured, nothing is allowed in", () => {
    const saved = process.env.DCHAT_SETUP_KEY;
    try {
        delete process.env.DCHAT_SETUP_KEY;
        assert.equal(gate.keyMatches("anything"), false);
        assert.equal(gate.keyMatches(""), false);
        process.env.DCHAT_SETUP_KEY = "";
        assert.equal(gate.keyMatches(""), false, "an empty key must not match an empty header");
    } finally {
        process.env.DCHAT_SETUP_KEY = saved;
    }
});

// ── The order of the checks ──────────────────────────────────────────────

test("the key is checked BEFORE the directory is read", async () => {
    // The database is unreachable. A 401 therefore proves the gate answered
    // without going near it. If this ever returns 503, the gate has started
    // looking up employee ids for callers it has not authenticated, which
    // turns this endpoint into a way to ask whether an employee exists.
    const { status, body } = await withGate((base) =>
        call(base, { "x-admin-key": "wrong", "x-admin-emp-id": "DOL001" })
    );
    assert.equal(status, 401);
    assert.equal(body.message, gate.REFUSED);
});

test("a valid key with nobody behind it is refused", async () => {
    const results = await withGate(async (base) => [
        await call(base, { "x-admin-key": process.env.DCHAT_SETUP_KEY }),
        await call(base, { "x-admin-key": process.env.DCHAT_SETUP_KEY, "x-admin-emp-id": "" }),
        await call(base, { "x-admin-key": process.env.DCHAT_SETUP_KEY, "x-admin-emp-id": "   " }),
    ]);
    for (const r of results) {
        assert.equal(r.status, 401, "the key must never stand in for a person");
        assert.equal(r.body.message, gate.REFUSED);
    }
});

test("an employee id with no key is refused", async () => {
    const { status } = await withGate((base) => call(base, { "x-admin-emp-id": "DOL001" }));
    assert.equal(status, 401);
});

test("with both headers right, the gate goes to the real directory", async () => {
    // Which is unreachable here, so the honest answer is 503 "try again",
    // not 401 and not 200. This is the test that proves the middleware is
    // wired to the real dadmin lookup rather than waved through: a stub
    // would have answered 200.
    const { status, body } = await withGate((base) =>
        call(base, { "x-admin-key": process.env.DCHAT_SETUP_KEY, "x-admin-emp-id": "DOL001" })
    );
    assert.equal(status, 503);
    assert.match(body.message, /cannot reach its directory/i);
    assert.notEqual(body.message, gate.REFUSED, "an outage is not a refusal");
});

test("every refusal says the same sentence", () => {
    // Wrong key, unknown employee and not-an-admin must be indistinguishable
    // from outside. The status codes differ (401 against 403) because one is
    // "you are not dAdmin" and the other is "you are, but this person may
    // not"; the message never does.
    const source = fs.readFileSync(path.join(__dirname, "..", "gate.js"), "utf8");
    const bodies = [...source.matchAll(/res\.status\((401|403)\)\.json\(([^)]*)\)/g)].map((m) => m[2]);
    assert.ok(bodies.length >= 3, "expected the three refusal answers");
    for (const b of bodies) {
        assert.match(b, /REFUSED/, `a refusal answered with its own wording: ${b}`);
    }
});

// ── What a Sub Admin may touch ───────────────────────────────────────────

test("an Admin may touch anything", () => {
    const scope = { all: true, clients: null, teams: null };
    assert.equal(gate.canUseClient(scope, 1), true);
    assert.equal(gate.canUseClient(scope, 9999), true);
    assert.equal(gate.canUseTeam(scope, 7, 3), true);
    assert.equal(gate.clientFilter(scope), null, "no restriction for an Admin");
});

test("a Sub Admin may touch only what is listed for them", () => {
    const scope = { all: false, clients: new Set([2, 5]), teams: new Set([11]) };

    assert.equal(gate.canUseClient(scope, 2), true);
    assert.equal(gate.canUseClient(scope, 5), true);
    assert.equal(gate.canUseClient(scope, 3), false);
    assert.equal(gate.canUseClient(scope, "2"), true, "an id off a URL arrives as a string");
    assert.equal(gate.canUseClient(scope, undefined), false);
    assert.equal(gate.canUseClient(scope, null), false);
    assert.equal(gate.canUseClient(scope, NaN), false);
    assert.equal(gate.canUseClient(scope, "2; DROP TABLE client"), false);

    assert.equal(gate.canUseTeam(scope, 11, 99), true, "a team grant stands on its own");
    assert.equal(gate.canUseTeam(scope, 12, 2), true, "so does the client the team sits in");
    assert.equal(gate.canUseTeam(scope, 12, 99), false);
});

test("a Sub Admin with nothing granted sees nothing, not everything", () => {
    // The bug this exists to stop: an empty list of clients turning into no
    // WHERE clause at all, which is the exact opposite of what it means.
    const empty = { all: false, clients: new Set(), teams: new Set() };
    const filter = gate.clientFilter(empty);

    assert.notEqual(filter, null, "an empty scope must never mean no restriction");
    assert.deepEqual(filter, [-1], "a list that cannot match any real client");
    assert.equal(gate.canUseClient(empty, 1), false);
    assert.equal(gate.canUseTeam(empty, 1, 1), false);
});

test("the scope filter lists exactly the granted clients", () => {
    const scope = { all: false, clients: new Set([4, 9]), teams: new Set() };
    assert.deepEqual([...gate.clientFilter(scope)].sort((a, b) => a - b), [4, 9]);
});

// ── Nothing leaks the key ────────────────────────────────────────────────

test("no log line in the gate carries the key", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "gate.js"), "utf8");
    const logs = [...source.matchAll(/console\.\w+\(([^;]*)\);/g)].map((m) => m[1]);
    assert.ok(logs.length > 0);
    for (const line of logs) {
        assert.ok(
            !/presented|DCHAT_SETUP_KEY|expected/.test(line),
            `a log line names the key: ${line}`
        );
    }
});
