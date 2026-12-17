// ============================================================================
//  The one minute cut-off, timed.
//
//  CLAUDE.md: "Revoke, deactivate or Block must cut access within 1 minute,
//  including open sockets (re-check every 60 s and on every event)." This
//  file is the proof, and it is a TIMED proof: it watches the clock and
//  fails if the cut takes longer than it should.
//
//  WHY THE DIRECTORY IS FAKED HERE. Two reasons, both deliberate.
//
//  First, the thing under test is the gateway, not the directory. Whether
//  the real gate answers correctly about a real employee is proved against
//  a real MySQL by npm run test:grants and by the boundary tests. What is
//  unproven until this file exists is whether an ALREADY OPEN connection
//  notices a change, and how long it takes.
//
//  Second, dchat_app cannot write to dadmin.login_session_revoke - handover
//  005 grants it SELECT and nothing else, on purpose. A test that revoked a
//  real session would have to run as root, which would mean running the one
//  test that matters under an account that bypasses every grant the rest of
//  the suite exists to enforce.
//
//  So the gate is a switch this file can flip, and the sweep interval is one
//  second instead of sixty. What is measured is real: a real Socket.IO
//  server, a real client over a real socket, real rooms, real timing. The
//  interval is checked separately against the constant the server ships.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

// Set before anything is required: Login_server reads the signing key when
// it loads, and the principal tests below sign their own tokens with it.
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-signing-key-not-a-real-secret";
process.env.NODE_ENV = "test";

const { io: ioClient } = require("socket.io-client");
const jwt = require("jsonwebtoken");

const gateway = require("../gateway");

// ── A directory this file controls ───────────────────────────────────────
// Starts by letting everybody in. A test flips it and then watches how long
// the open connection takes to notice.
function makeDirectory() {
    const state = {
        ok: true,
        message: "Your session was ended by an administrator.",
        reason: "revoked",
        teams: [1, 2],
        calls: 0,
    };

    const gate = async () => {
        state.calls += 1;
        if (!state.ok) {
            return {
                ok: false,
                status: 401,
                message: state.message,
                reason: state.reason,
                clear: true,
            };
        }
        return {
            ok: true,
            actor: { kind: "employee", emp_id: "EMP001", name: "Test Person" },
            teams: state.teams.slice(),
        };
    };

    return { state, gate };
}

const alwaysSignedIn = () => ({
    principal: { kind: "employee", id: "EMP001", iat: Math.floor(Date.now() / 1000) },
});

// Start a gateway on a free port and hand back everything needed to drive it.
async function startGateway(options = {}) {
    const server = http.createServer((req, res) => {
        res.writeHead(404);
        res.end();
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    const directory = makeDirectory();

    const realtime = gateway.attach(server, {
        gate: directory.gate,
        principalFromCookies: alwaysSignedIn,
        recheckSeconds: 1,
        eventCacheMs: 0,
        ...options,
    });

    const clients = [];

    const connect = () => {
        const socket = ioClient(`http://127.0.0.1:${port}`, {
            transports: ["polling"],
            // Any cookie at all: the fake principal reader above does not
            // look at it, and the real one is tested separately below.
            extraHeaders: { cookie: "dChat_token=whatever" },
            reconnection: false,
        });
        clients.push(socket);
        return socket;
    };

    const close = async () => {
        for (const c of clients) c.close();
        await realtime.stop();
        await new Promise((resolve) => server.close(resolve));
    };

    return { port, directory, realtime, connect, close };
}

// Resolve when an event arrives, or reject after a deadline. Every wait in
// this file has a deadline, so a hang is a failure with a message rather
// than a test run that never finishes.
function waitFor(socket, event, ms) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error(`"${event}" did not arrive within ${ms}ms`)),
            ms
        );
        socket.once(event, (payload) => {
            clearTimeout(timer);
            resolve(payload);
        });
    });
}

// ── 1. The door ──────────────────────────────────────────────────────────

test("a socket cannot be opened by somebody the gate refuses", async () => {
    const h = await startGateway();
    try {
        h.directory.state.ok = false;
        h.directory.state.message = "Your dChat access has been switched off.";

        const socket = h.connect();
        const err = await waitFor(socket, "connect_error", 4000);

        assert.equal(err.message, "Your dChat access has been switched off.");
        assert.equal(socket.connected, false);
    } finally {
        await h.close();
    }
});

test("a connection that passes joins its own room and its team rooms", async () => {
    const h = await startGateway();
    try {
        const socket = h.connect();
        const ready = await waitFor(socket, "session:ready", 4000);
        assert.deepEqual(ready.teams, [1, 2]);

        // Asked of the server rather than assumed from the client.
        const rooms = h.realtime.io.sockets.adapter.rooms;
        assert.ok(rooms.has("user:e:EMP001"), "missing the person's own room");
        assert.ok(rooms.has("team:1"), "missing team:1");
        assert.ok(rooms.has("team:2"), "missing team:2");
    } finally {
        await h.close();
    }
});

// ── 2. The sweep, timed ──────────────────────────────────────────────────

test("THE PROMISE: a silent, open connection is cut within one sweep interval", async () => {
    // One second instead of sixty, and the connection is deliberately
    // SILENT: it sends nothing after connecting, so the per-event check can
    // never be what catches it. Only the sweep can.
    const h = await startGateway({ recheckSeconds: 1 });
    try {
        const socket = h.connect();
        await waitFor(socket, "session:ready", 4000);
        assert.equal(socket.connected, true);

        const revokedAt = Date.now();
        h.directory.state.ok = false;
        h.directory.state.message = "Your session was ended by an administrator.";

        const ended = await waitFor(socket, "session:ended", 5000);
        const took = Date.now() - revokedAt;

        assert.equal(ended.message, "Your session was ended by an administrator.");

        // Two intervals is the honest ceiling: a revoke landing just after a
        // sweep started waits for the one after it. At the shipped sixty
        // second interval that is the minute CLAUDE.md promises.
        assert.ok(
            took < 2 * 1000 + 1500,
            `the sweep took ${took}ms, which is more than two one-second intervals`
        );

        // And it really is disconnected, not merely told.
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(socket.connected, false);
    } finally {
        await h.close();
    }
});

test("the shipped cadence keeps the minute, with room for the sweep itself", () => {
    const { DEADLINE_MAX_SECONDS, intervalFor } = gateway;

    // The deadline CLAUDE.md sets.
    assert.equal(DEADLINE_MAX_SECONDS, 60);

    // The worst case for one connection is a revoke landing just after a
    // sweep has passed it: it waits a whole interval. So the interval alone
    // must be inside the deadline, with enough left over for the sweep to
    // actually run. Sweeping every sixty seconds would MISS a sixty second
    // deadline, every time, by however long the sweep took.
    const interval = intervalFor(DEADLINE_MAX_SECONDS);
    assert.ok(interval < DEADLINE_MAX_SECONDS, "the sweep interval is the whole deadline");
    assert.ok(
        DEADLINE_MAX_SECONDS - interval >= 10,
        `only ${DEADLINE_MAX_SECONDS - interval}s of headroom for the sweep itself`
    );

    // And it never collapses to nothing, whatever the setting says.
    assert.ok(intervalFor(1) >= 1);
    assert.ok(intervalFor(5) >= 1);
});

test("the setting cannot be used to switch the guarantee off", () => {
    // session_recheck_seconds comes out of the database and could be set to
    // anything by anyone with the Settings screen. A zero would mean no
    // sweep; a very large number would mean the same thing more slowly.
    const source = require("node:fs").readFileSync(
        require("node:path").join(__dirname, "..", "gateway.js"),
        "utf8"
    );
    assert.match(source, /DEADLINE_MIN_SECONDS\s*=\s*5\b/);
    assert.match(source, /DEADLINE_MAX_SECONDS\s*=\s*60\b/);
    assert.match(source, /Math\.min\(DEADLINE_MAX_SECONDS,\s*Math\.max\(DEADLINE_MIN_SECONDS/);
});

// ── 3. The per-event check ───────────────────────────────────────────────

test("an event from somebody who is no longer allowed is refused without waiting for a sweep", async () => {
    // An hour between sweeps, so if this passes it was the event check and
    // nothing else.
    const h = await startGateway({ recheckSeconds: 3600, eventCacheMs: 0 });
    try {
        const socket = h.connect();
        await waitFor(socket, "session:ready", 4000);

        h.directory.state.ok = false;

        const at = Date.now();
        socket.emit("session:whoami", () => {});
        const ended = await waitFor(socket, "session:ended", 4000);
        const took = Date.now() - at;

        assert.equal(ended.message, "Your session was ended by an administrator.");
        assert.ok(took < 1500, `the event check took ${took}ms, which is not immediate`);
    } finally {
        await h.close();
    }
});

test("an allowed event is answered, and the answer comes from the server", async () => {
    const h = await startGateway({ recheckSeconds: 3600 });
    try {
        const socket = h.connect();
        await waitFor(socket, "session:ready", 4000);

        const answer = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("no ack")), 4000);
            socket.emit("session:whoami", (a) => {
                clearTimeout(timer);
                resolve(a);
            });
        });

        assert.equal(answer.name, "Test Person");
        assert.equal(answer.kind, "employee");
        assert.deepEqual(answer.teams, [1, 2]);
    } finally {
        await h.close();
    }
});

// ── 4. Team removal ──────────────────────────────────────────────────────

test("removing somebody from a team stops the team's events, and does NOT sign them out", async () => {
    const h = await startGateway({ recheckSeconds: 1 });
    try {
        const socket = h.connect();
        await waitFor(socket, "session:ready", 4000);

        // In team 2 to begin with, and receiving.
        const first = waitFor(socket, "team:message", 3000);
        h.realtime.io.to("team:2").emit("team:message", { team: 2 });
        assert.deepEqual(await first, { team: 2 });

        // Taken off team 2.
        const removedAt = Date.now();
        h.directory.state.teams = [1];

        const changed = await waitFor(socket, "session:teams", 5000);
        const took = Date.now() - removedAt;
        assert.deepEqual(changed.teams, [1]);
        assert.ok(took < 2 * 1000 + 1500, `the team change took ${took}ms`);

        // The room is genuinely left, asked of the server.
        const rooms = h.realtime.io.sockets.adapter.rooms;
        assert.equal(rooms.has("team:2"), false, "still in team:2 after removal");
        assert.ok(rooms.has("team:1"), "should still be in team:1");

        // And an event sent to that team no longer arrives.
        let leaked = false;
        socket.on("team:message", () => { leaked = true; });
        h.realtime.io.to("team:2").emit("team:message", { team: 2 });
        await new Promise((r) => setTimeout(r, 400));
        assert.equal(leaked, false, "an event reached somebody removed from the team");

        // Being taken off a team is not being thrown out of dChat.
        assert.equal(socket.connected, true);
    } finally {
        await h.close();
    }
});

// ── 5. A directory that is briefly unreachable ───────────────────────────

test("a database blip does not sign anybody out", async () => {
    // Failing closed means refusing to ANSWER, not throwing everybody out of
    // the building. If a hiccup in MySQL disconnected every open socket, one
    // slow moment would become a suite-wide sign-out.
    const h = await startGateway({ recheckSeconds: 1 });
    try {
        const socket = h.connect();
        await waitFor(socket, "session:ready", 4000);

        h.directory.state.ok = false;
        h.directory.state.reason = "unreachable";
        h.directory.state.message = "dChat cannot reach its directory right now. Try again shortly.";

        // Three sweeps' worth.
        await new Promise((r) => setTimeout(r, 3200));
        assert.equal(socket.connected, true, "a blip disconnected an open session");

        // And when it comes back, the connection is still good.
        h.directory.state.ok = true;
        const answer = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("no ack")), 4000);
            socket.emit("session:whoami", (a) => { clearTimeout(timer); resolve(a); });
        });
        assert.equal(answer.name, "Test Person");
    } finally {
        await h.close();
    }
});

// ── 6. Reading the cookie ────────────────────────────────────────────────

test("cookies are read off a raw handshake header", () => {
    const { cookiesFrom } = gateway;
    assert.deepEqual(cookiesFrom("a=1; b=2"), { a: "1", b: "2" });
    assert.deepEqual(cookiesFrom(""), {});
    assert.deepEqual(cookiesFrom(undefined), {});
    assert.deepEqual(cookiesFrom("x=a=b"), { x: "a=b" }, "split on the first = only");
    assert.deepEqual(cookiesFrom("  spaced = v "), { spaced: "v" });
    // A nameless pair is nonsense and must not become a key.
    assert.deepEqual(cookiesFrom("=nope"), {});
});

test("a challenge token can never open a socket", () => {
    const { principalFromCookies } = require("../../../src/backend_routes/Login_server");
    const secret = process.env.JWT_SECRET;

    const real = jwt.sign({ emp_id: "EMP001" }, secret, { expiresIn: "7d" });
    const read = principalFromCookies({ dChat_token: real });
    assert.equal(read.error, undefined);
    assert.equal(read.principal.kind, "employee");
    assert.equal(read.principal.id, "EMP001");

    // The token the password step hands out. It proves one factor, and the
    // emailed code is the other. If this opened a socket, the code could be
    // skipped by connecting instead of finishing the sign-in.
    const challenge = jwt.sign(
        { emp_id: "EMP001", app: "dChat", stage: "otp" },
        secret,
        { expiresIn: "15m" }
    );
    assert.ok(principalFromCookies({ dChat_token: challenge }).error, "a challenge was accepted");

    // Signed with the wrong key.
    const forged = jwt.sign({ emp_id: "EMP001" }, "not-the-key");
    assert.ok(principalFromCookies({ dChat_token: forged }).error, "a forged token was accepted");

    // No cookie at all.
    assert.ok(principalFromCookies({}).error);

    // The shared portal cookie is accepted, which is what makes single
    // sign-on work.
    assert.equal(principalFromCookies({ dolluzcorp_token: real }).error, undefined);
});
