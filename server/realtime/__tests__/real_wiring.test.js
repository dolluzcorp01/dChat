// ============================================================================
//  Is the REAL gate actually plugged into the socket gateway?
//
//  THE HOLE THIS CLOSES. Every test in cutoff.test.js hands attach() its own
//  gate, because that is the only way to drive a revoke on a clock. Which
//  means all of them would still pass if the production default were wired
//  to the wrong function, or to nothing at all. The tests would be green and
//  an open socket would never be checked against anything.
//
//  So this file calls attach() with NO gate override and proves the default
//  really does reach server/auth/session.js, and through it the real dAdmin
//  module and the real connection pool.
//
//  HOW, WITHOUT TOUCHING THE DATABASE. The database is pointed at a hostname
//  that cannot resolve, before anything is required. A handshake then has to
//  travel the whole real path to fail, and the message it fails with is one
//  only the real gate produces. Nothing is queried, nothing is written, and
//  the local MySQL is never contacted.
//
//  It also proves the behaviour that matters most when the database is
//  having a bad minute: the gate refuses to ANSWER rather than deciding the
//  person is not allowed. Failing closed is not the same as throwing
//  everybody out of the building.
// ============================================================================

// Both set before the first require. dChat's modules read these as they load.
process.env.DB_HOST = "dchat-test-no-such-host.invalid";
process.env.DB_USER = process.env.DB_USER && process.env.DB_USER.toLowerCase() !== "root"
    ? process.env.DB_USER
    : "dchat_app_test";
process.env.DB_NAME = process.env.DB_NAME || "dchat";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-signing-key-not-a-real-secret";
process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const { io: ioClient } = require("socket.io-client");
const gateway = require("../gateway");

const UNREACHABLE = "dChat cannot reach its directory right now. Try again shortly.";

test("attach() with no overrides runs a handshake through the real gate", async () => {
    const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    // ONLY the cookie reader is replaced, and only so the test does not have
    // to mint a token. The gate is the real one: not passed, not stubbed.
    const realtime = gateway.attach(server, {
        principalFromCookies: () => ({
            principal: { kind: "employee", id: "EMP_NOBODY", iat: Math.floor(Date.now() / 1000) },
        }),
        recheckSeconds: 3600,
    });

    const socket = ioClient(`http://127.0.0.1:${port}`, {
        transports: ["polling"],
        reconnection: false,
    });

    try {
        const err = await new Promise((resolve, reject) => {
            const timer = setTimeout(
                () => reject(new Error("the handshake neither connected nor failed within 15s")),
                15000
            );
            socket.once("connect_error", (e) => { clearTimeout(timer); resolve(e); });
            socket.once("connect", () => { clearTimeout(timer); reject(new Error("the handshake was ALLOWED with no reachable directory")); });
        });

        // This exact sentence is written in one place: the gate's cannotCheck.
        // Reaching it means the handshake went through server/auth/session.js,
        // which went through server/auth/dadmin.js, which asked config/db.js
        // for a pool. The whole production path, with only the cookie faked.
        assert.equal(
            err.message,
            UNREACHABLE,
            `expected the real gate's unreachable message, got: ${err.message}`
        );
        assert.equal(socket.connected, false);
    } finally {
        socket.close();
        await realtime.stop();
        await new Promise((resolve) => server.close(resolve));
    }
});

test("a database that cannot be reached is not treated as a verdict", async () => {
    // The same failure, read the other way round. An unreachable directory
    // must never produce "your access has been switched off" or "your
    // session was ended by an administrator", because both of those would
    // send somebody to their admin over a network blip, and the browser
    // throws the session away on them.
    const sessionGate = require("../../auth/session");

    const decision = await sessionGate.gate({
        kind: "employee",
        id: "EMP_NOBODY",
        iat: Math.floor(Date.now() / 1000),
    });

    assert.equal(decision.ok, false);
    assert.equal(decision.reason, "unreachable");
    assert.equal(decision.status, 503);
    assert.equal(decision.clear, false, "a blip must not clear the cookies");
    assert.notEqual(decision.message, sessionGate.ACCESS_OFF);
    assert.notEqual(decision.message, sessionGate.ENDED_BY_ADMIN);
});

test("the gateway's own defaults name the real gate and the real cookie reader", () => {
    // Belt and braces for the two tests above: if someone later replaces the
    // default with a local function that happens to produce the same
    // message, this still fails.
    const source = require("node:fs").readFileSync(
        require("node:path").join(__dirname, "..", "gateway.js"),
        "utf8"
    );
    assert.match(source, /options\.gate\s*\|\|\s*sessionGate\.gate/);
    assert.match(source, /options\.principalFromCookies\s*\|\|[\s\S]{0,160}Login_server"\)\.principalFromCookies/);
});
