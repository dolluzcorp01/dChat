// ============================================================================
//  A TILE GRANTED IN ACCESS CENTER REACHES AN OPEN dChat SCREEN.
//
//  ROUND 3. Every other live change in rounds 1 to 3 comes from a route in
//  this process, so the route announces it. Access Center is not: it is a
//  dAdmin page, writing dAdmin's own database, and it never calls dChat.
//  There is nothing to hang an event on.
//
//  So this one is NOTICED rather than announced. The sweep is already
//  re-reading every connection every sweep for access; it reads the tile
//  list at the same time and tells a browser when its own list has moved.
//
//  WHY THE TILES ARE FAKED HERE. The thing under test is the noticing, not
//  the launcher, which has its own tests. A real grant would mean changing
//  a real person's access from a test, which CLAUDE.md forbids in the
//  plainest terms it uses. The reader is a function this file controls;
//  everything else is real - a real Socket.IO server, a real client over a
//  real socket, and the real sweep.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-signing-key-not-a-real-secret";
process.env.NODE_ENV = "test";

const { io: ioClient } = require("socket.io-client");
const gateway = require("../gateway");

const alwaysIn = () => ({
    principal: { kind: "employee", id: "EMP001", iat: Math.floor(Date.now() / 1000) },
});

const letEverybodyIn = async () => ({
    ok: true,
    actor: { kind: "employee", emp_id: "EMP001", name: "Test Person" },
    teams: [1],
});

const letAClientIn = async () => ({
    ok: true,
    actor: { kind: "client", client_user_id: 9, client_id: 3, name: "Test Client" },
    teams: [1],
});

async function startGateway(options = {}) {
    const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;

    const realtime = gateway.attach(server, {
        gate: letEverybodyIn,
        principalFromCookies: alwaysIn,
        // Long enough that only the forced sweeps in these tests run.
        recheckSeconds: 3600,
        eventCacheMs: 0,
        ...options,
    });

    const clients = [];
    const connect = () => {
        const socket = ioClient(`http://127.0.0.1:${port}`, {
            transports: ["polling"],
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

    return { realtime, connect, close };
}

const connected = (socket, ms = 4000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("never connected")), ms);
    socket.on("connect", () => { clearTimeout(timer); resolve(); });
});

function collect(socket) {
    const seen = [];
    socket.on("session:apps", (payload) => seen.push(payload || {}));
    return seen;
}

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("the first sweep learns the list and tells nobody", async () => {
    const g = await startGateway({ readTiles: async () => [{ app: "dSlip" }] });
    try {
        const socket = g.connect();
        await connected(socket);
        const seen = collect(socket);

        await g.realtime.sweep();
        await g.realtime.sweep();
        await tick(100);

        // Nothing changed, so nothing is said. Without this, every browser
        // would be told its apps had moved a minute after signing in.
        assert.equal(seen.length, 0);
    } finally {
        await g.close();
    }
});

test("a tile granted reaches the open tab", async () => {
    let tiles = [{ app: "dSlip" }];
    const g = await startGateway({ readTiles: async () => tiles });
    try {
        const socket = g.connect();
        await connected(socket);
        const seen = collect(socket);

        await g.realtime.sweep();          // baseline
        tiles = [{ app: "dSlip" }, { app: "dEpr" }];
        await g.realtime.sweep();
        await tick(100);

        assert.equal(seen.length, 1);
        // THE NEWS AND NOT THE ANSWER. A payload with the tiles in it would
        // be the gateway deciding what somebody may open, and that belongs
        // to the launcher alone.
        assert.deepEqual(Object.keys(seen[0]), ["reason"]);
        assert.ok(!JSON.stringify(seen[0]).includes("dEpr"));
    } finally {
        await g.close();
    }
});

test("a tile taken away reaches it the same way", async () => {
    let tiles = [{ app: "dSlip" }, { app: "dEpr" }];
    const g = await startGateway({ readTiles: async () => tiles });
    try {
        const socket = g.connect();
        await connected(socket);
        const seen = collect(socket);

        await g.realtime.sweep();
        tiles = [];
        await g.realtime.sweep();
        await tick(100);

        assert.equal(seen.length, 1);
    } finally {
        await g.close();
    }
});

test("an app going into maintenance counts as a change", async () => {
    let tiles = [{ app: "dSlip", maintenance: false }];
    const g = await startGateway({ readTiles: async () => tiles });
    try {
        const socket = g.connect();
        await connected(socket);
        const seen = collect(socket);

        await g.realtime.sweep();
        tiles = [{ app: "dSlip", maintenance: true }];
        await g.realtime.sweep();
        await tick(100);

        // The tile stays, with "down for maintenance" on it, which is a
        // better answer than the tile quietly disappearing.
        assert.equal(seen.length, 1);
    } finally {
        await g.close();
    }
});

test("nothing is said when nothing moves, however many sweeps", async () => {
    const g = await startGateway({ readTiles: async () => [{ app: "dSlip" }] });
    try {
        const socket = g.connect();
        await connected(socket);
        const seen = collect(socket);

        for (let i = 0; i < 5; i += 1) await g.realtime.sweep();
        await tick(100);

        assert.equal(seen.length, 0);
    } finally {
        await g.close();
    }
});

test("a client user is never asked, because there is nothing to ask", async () => {
    let asked = 0;
    const g = await startGateway({
        gate: letAClientIn,
        readTiles: async () => { asked += 1; return []; },
    });
    try {
        const socket = g.connect();
        await connected(socket);
        const seen = collect(socket);

        await g.realtime.sweep();
        await g.realtime.sweep();
        await tick(100);

        assert.equal(asked, 0, "a client has no Access Center row to read");
        assert.equal(seen.length, 0);
    } finally {
        await g.close();
    }
});

test("three tabs are one read, not three", async () => {
    let asked = 0;
    const g = await startGateway({
        readTiles: async () => { asked += 1; return [{ app: "dSlip" }]; },
    });
    try {
        for (let i = 0; i < 3; i += 1) {
            const socket = g.connect();
            await connected(socket);
        }

        await g.realtime.sweep();
        assert.equal(asked, 1, "the answer is not cached for the length of a sweep");
    } finally {
        await g.close();
    }
});

test("a read that fails changes nothing and does not stop the sweep", async () => {
    let broken = true;
    const g = await startGateway({
        readTiles: async () => {
            if (broken) throw new Error("directory down");
            return [{ app: "dSlip" }];
        },
    });
    try {
        const socket = g.connect();
        await connected(socket);
        const seen = collect(socket);

        await g.realtime.sweep();      // throws inside, swallowed
        broken = false;
        await g.realtime.sweep();      // baseline, learned late
        await g.realtime.sweep();      // and still nothing to say
        await tick(100);

        assert.equal(seen.length, 0);
        // The connection is still there: a rail item is not a reason to
        // cut somebody off.
        assert.equal(socket.connected, true);
    } finally {
        await g.close();
    }
});
