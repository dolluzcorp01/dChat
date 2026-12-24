// ============================================================================
//  HOW LONG A MESSAGE MAY BE.
//
//  These read the source and the handover file rather than a database.
//  The behaviour tests that need a server are in e2e/15-r3.spec.js.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const exists = (p) => fs.existsSync(path.join(ROOT, p));

const settings = require("../../../src/backend_routes/utils/settings");

// ── 3. How long a message may be ─────────────────────────────────────────

test("the limit is one setting, with the range Shoban set", () => {
    assert.equal(settings.DEFAULTS.message_max_chars, "8000");
    assert.equal(settings.MESSAGE_MIN_CHARS, 500);
    assert.equal(settings.MESSAGE_MAX_CHARS, 10000);
});

test("an empty box falls back to the shipped length, not to the floor", () => {
    // The same trap as the session lengths: Number("") is 0, which would
    // clamp to 500 and quietly shorten every message in the app.
    assert.equal(settings.clampChars("", 8000), 8000);
    assert.equal(settings.clampChars(null, 8000), 8000);
    assert.equal(settings.clampChars("   ", 8000), 8000);
    assert.equal(settings.clampChars("not a number", 8000), 8000);
});

test("a number outside the range is pulled back, never refused", () => {
    assert.equal(settings.clampChars("1", 8000), 500);
    assert.equal(settings.clampChars("999999", 8000), 10000);
    assert.equal(settings.clampChars("4000", 8000), 4000);
    assert.equal(settings.clampChars("4000.4", 8000), 4000);
});

test("the server reads the setting rather than its own copy", () => {
    const src = read("src/backend_routes/Messages_server.js");
    const checks = (src.match(/await msg\.maxBody\(\)/g) || []).length;
    assert.equal(checks, 2, "the send route and the edit route");
    assert.ok(!/msg\.MAX_BODY/.test(src), "no route may use the shipped number directly");
});

test("the composer reads the same setting and no longer carries its own", () => {
    const src = read("src/chat/Composer.js");
    assert.ok(/session\.messageMaxChars/.test(src));
    // The old hard-coded copy is gone. What is left is the value used
    // before /me has answered, and it is named so nobody mistakes it.
    assert.ok(!/const MAX_BODY = \d/.test(src));
    assert.ok(/LIMIT_BEFORE_WE_KNOW/.test(src));
});

test("a long paste is kept whole so the warning can say its real size", () => {
    const src = read("src/chat/Composer.js");
    // The box used to slice to the limit plus one, which made the warning
    // say "8001" however much had been pasted.
    assert.ok(!/slice\(0, *maxChars/.test(src));
    assert.ok(!/MAX_BODY \+ 1/.test(src));
    assert.ok(/text\.length - maxChars/.test(src), "it says how much to take out");
});

test("both sides are sent the same number", () => {
    const src = read("src/backend_routes/Login_server.js");
    const sends = (src.match(/messageMaxChars: await settings\.messageMaxChars\(\)/g) || []).length;
    assert.equal(sends, 2, "the staff answer and the client answer");
});

// ── The R3 fix round ─────────────────────────────────────────────────────

test("an open chat box is told when the limit itself changes", () => {
    // THE BUG. The limit was changed in dAdmin while a chat was open.
    // The box went on counting against the old number and let a message
    // through that the server then refused. A box that disagrees with the
    // server about what it will accept is worse than no box at all.
    const src = read("server/realtime/gateway.js");
    assert.ok(/"message_max_chars"/.test(src), "the watcher must include the limit");
    assert.ok(/session:settings/.test(src), "and nudge the browsers when it moves");

    // The browser answers the nudge by asking the server again, so the
    // new number comes down the same road as the first one.
    const client = read("src/session.js");
    assert.ok(/onSettings: \(\) => \{ load\(\); \}/.test(client));
});

test("the counter stays out of the way until the last tenth", () => {
    const src = read("src/chat/Composer.js");
    const m = /const COUNTER_WITHIN = ([\d.]+);/.exec(src);
    assert.ok(m, "the threshold must be one named number, not a literal in the markup");
    assert.equal(Number(m[1]), 0.1, "the last tenth of whatever the limit is");
    // And it follows the setting rather than carrying a second number.
    assert.ok(/maxChars \* \(1 - COUNTER_WITHIN\)/.test(src));
});
