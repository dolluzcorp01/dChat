// ============================================================================
//  The mail safety lock.
//
//  Two halves, tested apart because they live apart:
//
//   1. THE GATE, a pure function in the mailer. Given an address and an
//      environment, does a real email go out or is it held on disk? No
//      database, no SendGrid, no files.
//
//   2. THE BAN, in server.js. Production must refuse to start at all if
//      MAIL_ALLOWLIST is set, so the real server is started in a child
//      process with that variable present and nothing else, and its exit
//      code and its words are read back.
//
//  No real address appears anywhere in this file. The ones below are on
//  example.com, which exists for exactly this and can receive nothing.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..", "..", "..");
const { mailGate } = require(path.join(ROOT, "src", "backend_routes", "utils", "mailer"));

const DEV = { NODE_ENV: "development" };
const PROD = { NODE_ENV: "production" };

// ── 1. The gate ──────────────────────────────────────────────────────────

test("an empty allowlist in development sends nothing real", () => {
    for (const value of [undefined, "", "   ", ",,", " , "]) {
        const gate = mailGate("somebody@example.com", { ...DEV, MAIL_ALLOWLIST: value });
        assert.equal(gate.send, false, `an allowlist of ${JSON.stringify(value)} must send nothing`);
        assert.match(gate.why, /held: not on MAIL_ALLOWLIST/);
    }
});

test("no NODE_ENV at all is treated as development, not production", () => {
    // A shell that forgot to set it must get the SAFE answer. This is the
    // one that would matter most if it were wrong.
    const gate = mailGate("somebody@example.com", {});
    assert.equal(gate.send, false);
    assert.match(gate.why, /held: not on MAIL_ALLOWLIST/);
});

test("an address on the list is sent, one beside it is held", () => {
    const env = { ...DEV, MAIL_ALLOWLIST: "me@example.com, you@example.com" };

    assert.equal(mailGate("me@example.com", env).send, true);
    assert.equal(mailGate("you@example.com", env).send, true);

    const held = mailGate("someone.else@example.com", env);
    assert.equal(held.send, false);
    assert.equal(held.why, "held: not on MAIL_ALLOWLIST");
});

test("spacing and capitals do not decide who gets a real email", () => {
    const env = { ...DEV, MAIL_ALLOWLIST: "  Me@Example.COM ,you@example.com  " };
    assert.equal(mailGate("me@example.com", env).send, true);
    assert.equal(mailGate("  ME@EXAMPLE.com  ", env).send, true);
});

test("a near miss is a miss", () => {
    const env = { ...DEV, MAIL_ALLOWLIST: "me@example.com" };
    // No prefix match, no suffix match, no domain match. Only the whole
    // address, or it is held.
    for (const near of [
        "me@example.com.evil.test",
        "notme@example.com",
        "me@example.co",
        "anybody@example.com",
        "",
        "   ",
    ]) {
        assert.equal(mailGate(near, env).send, false, `${JSON.stringify(near)} must be held`);
    }
});

test("production is not filtered, whatever the list says", () => {
    // The ban below is what keeps a list off production. The gate itself
    // must never quietly drop a client's invite if one got there anyway.
    const env = { ...PROD, MAIL_ALLOWLIST: "me@example.com" };
    assert.equal(mailGate("a.real.client@example.com", env).send, true);
    assert.equal(mailGate("", env).send, true);
});

// ── 2. The ban ───────────────────────────────────────────────────────────

// server.js exits before it opens a database, a port or anything else, so
// this is cheap and touches nothing. The environment is deliberately bare:
// if the ban were checked AFTER the "missing from .env" list, the child
// would complain about DB_HOST instead and this test would catch it.
// The child runs from a scratch folder rather than from the project, so
// that dotenv finds no .env and the environment really is only what is
// handed in here. Started from the project it would quietly inherit the
// developer's own database, secrets and allowlist, and the test would be
// reading those instead of what it set.
function startServer(env) {
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "dchat-mail-lock-"));
    try {
        return spawnSync(process.execPath, [path.join(ROOT, "server.js")], {
            cwd: elsewhere,
            env: { PATH: process.env.PATH, ...env },
            encoding: "utf8",
            timeout: 30000,
        });
    } finally {
        fs.rmSync(elsewhere, { recursive: true, force: true });
    }
}

test("production refuses to start when MAIL_ALLOWLIST is set", () => {
    const run = startServer({ NODE_ENV: "production", MAIL_ALLOWLIST: "me@example.com" });
    const said = `${run.stdout || ""}${run.stderr || ""}`;

    assert.equal(run.status, 1, `expected exit 1, got ${run.status}. Said: ${said}`);
    assert.match(said, /MAIL_ALLOWLIST/);
    assert.match(said, /cannot start/i);
});

test("production with no MAIL_ALLOWLIST gets past the ban", () => {
    // It still will not start, because the bare environment has no database
    // and no secrets. What matters is that it stops for THAT reason and not
    // for the mail lock, which would mean the ban was firing on an empty
    // value.
    const run = startServer({ NODE_ENV: "production", MAIL_ALLOWLIST: "" });
    const said = `${run.stdout || ""}${run.stderr || ""}`;

    assert.equal(run.status, 1);
    assert.doesNotMatch(said, /MAIL_ALLOWLIST/);
    assert.match(said, /Missing from \.env/);
});
