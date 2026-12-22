// ============================================================================
//  A SETTING CHANGED IN dAdmin REACHES AN OPEN dChat SCREEN.
//
//  Sir's round B fix 2: when an admin saves the Mailbox URL in dAdmin, open
//  dChat screens show or hide the Mailbox item without a reload.
//
//  WHY THIS NEEDS A WATCHER AT ALL. dAdmin is a different app in a
//  different process. The only thing the two share is the database, so
//  there is no event dAdmin can send. dChat watches the value instead and
//  tells every open browser when it moves.
//
//  WHY THE SETTING IS FAKED HERE. The thing under test is the watcher, not
//  the settings table, which is proved elsewhere. Writing a real setting
//  would mean changing live workspace configuration from a test, which
//  CLAUDE.md forbids in the plainest terms it uses: tests never touch real
//  data. So the reader is a function this file controls, and what is
//  measured is real: a real Socket.IO server, a real client over a real
//  socket, and the real watcher.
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

// A client user, so the test can prove the event is harmless to one.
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
        recheckSeconds: 1,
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

// Collect every settings event a socket receives, so a test can assert
// that NOTHING arrived as easily as that something did.
function collect(socket) {
    const seen = [];
    socket.on("session:settings", (payload) => seen.push(payload));
    return seen;
}

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("the first reading is a baseline, so a restart tells nobody anything", async () => {
    let value = "https://mail.zoho.com";
    const g = await startGateway({
        readMailbox: async () => value,
        settingsWatchMs: 20,
    });
    try {
        const socket = g.connect();
        await connected(socket);
        const seen = collect(socket);

        // Several turns of the watcher with nothing changing.
        await g.realtime.watchSettings();
        await g.realtime.watchSettings();
        await tick(150);

        assert.equal(seen.length, 0, "a steady setting must say nothing at all");
    } finally {
        await g.close();
    }
});

test("changing the address tells an open screen, once", async () => {
    let value = "https://mail.zoho.com";
    const g = await startGateway({
        readMailbox: async () => value,
        settingsWatchMs: 20,
    });
    try {
        const socket = g.connect();
        await connected(socket);
        const seen = collect(socket);

        // The baseline.
        await g.realtime.watchSettings();

        // An admin saves a different address in dAdmin.
        value = "https://mail.example.com";
        await g.realtime.watchSettings();
        await tick(150);

        assert.equal(seen.length, 1, "exactly one nudge for one change");
        assert.equal(seen[0].what, "mailbox");

        // And it does not keep saying it.
        await g.realtime.watchSettings();
        await tick(150);
        assert.equal(seen.length, 1, "a settled value must go quiet again");
    } finally {
        await g.close();
    }
});

test("CLEARING the address tells an open screen too, which is how the item disappears", async () => {
    let value = "https://mail.zoho.com";
    const g = await startGateway({
        readMailbox: async () => value,
        settingsWatchMs: 20,
    });
    try {
        const socket = g.connect();
        await connected(socket);
        const seen = collect(socket);

        await g.realtime.watchSettings();
        value = "";
        await g.realtime.watchSettings();
        await tick(150);

        assert.equal(seen.length, 1);
    } finally {
        await g.close();
    }
});

test("the nudge carries no address, so a client learns nothing from it", async () => {
    let value = "https://mail.zoho.com";
    const g = await startGateway({
        gate: letAClientIn,
        readMailbox: async () => value,
        settingsWatchMs: 20,
    });
    try {
        const socket = g.connect();
        await connected(socket);
        const seen = collect(socket);

        await g.realtime.watchSettings();
        value = "https://mail.secret-internal.example";
        await g.realtime.watchSettings();
        await tick(150);

        // A client's socket is in the same broadcast, which is fine
        // BECAUSE the event is only news. What would not be fine is the
        // address riding along, and this is the assertion that keeps it
        // from ever being added "to save a round trip".
        assert.equal(seen.length, 1);
        const body = JSON.stringify(seen[0]);
        assert.ok(!/secret-internal|http/.test(body), `the event carried an address: ${body}`);
        assert.deepEqual(Object.keys(seen[0]), ["what"]);
    } finally {
        await g.close();
    }
});

test("a setting that cannot be read changes nothing and says nothing", async () => {
    let broken = false;
    const g = await startGateway({
        readMailbox: async () => {
            if (broken) throw new Error("database is down");
            return "https://mail.zoho.com";
        },
        settingsWatchMs: 20,
    });
    try {
        const socket = g.connect();
        await connected(socket);
        const seen = collect(socket);

        await g.realtime.watchSettings();
        broken = true;
        await g.realtime.watchSettings();
        await tick(150);
        assert.equal(seen.length, 0, "a failed read is not a change");

        // And it recovers: the same value as before is still not a change.
        broken = false;
        await g.realtime.watchSettings();
        await tick(150);
        assert.equal(seen.length, 0);
    } finally {
        await g.close();
    }
});

test("stopping the gateway stops the watcher", async () => {
    const g = await startGateway({
        readMailbox: async () => "https://mail.zoho.com",
        settingsWatchMs: 20,
    });
    await g.close();
    // If the timer outlived stop(), node --test would hang here rather
    // than finish. The assertion is that this test returns at all.
    assert.ok(true);
});
