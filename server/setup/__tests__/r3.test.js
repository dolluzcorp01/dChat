// ============================================================================
//  R3: AN ESCALATION LEARNS WHO IT IS FOR, AND A MESSAGE LEARNS HOW LONG
//  IT MAY BE.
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

// ── 1. Handover 022 ──────────────────────────────────────────────────────

const SQL = "sql/handover/022_dchat_escalation_scope.sql";

test("022 exists and is the next file in the run", () => {
    assert.ok(exists(SQL));
    const files = fs.readdirSync(path.join(ROOT, "sql/handover")).sort();
    const numbers = files
        .map((f) => Number(String(f).slice(0, 3)))
        .filter((n) => Number.isInteger(n));
    // No gaps. A missing number is a file somebody forgot to commit, and
    // the person running them by hand has no way to know.
    for (let i = 1; i < numbers.length; i += 1) {
        assert.equal(numbers[i], numbers[i - 1] + 1, `a gap before ${files[i]}`);
    }
});

test("022 protects every UPDATE with the safe-update dance", () => {
    const sql = read(SQL);
    const updates = (sql.match(/^\s*UPDATE\s/gim) || []).length;
    assert.ok(updates > 0, "there is an UPDATE to protect");

    // Saved into a variable and put BACK, not set to 1. Somebody who had
    // the guard off on purpose keeps it off.
    assert.ok(/SET\s+@zz_safe_022\s*=\s*@@SQL_SAFE_UPDATES/i.test(sql));
    assert.ok(/SET\s+SQL_SAFE_UPDATES\s*=\s*0/i.test(sql));
    assert.ok(/SET\s+SQL_SAFE_UPDATES\s*=\s*@zz_safe_022/i.test(sql));
    assert.ok(!/SET\s+SQL_SAFE_UPDATES\s*=\s*1\s*;/i.test(sql),
        "it must restore the old value, never hard-code 1");
});

test("022 refuses to run out of order, and leaves nothing behind", () => {
    const sql = read(SQL);
    assert.ok(/CREATE PROCEDURE `zz_handover_check_022`/.test(sql));
    assert.ok(/SIGNAL SQLSTATE '45000'/.test(sql));
    assert.ok(/CALL `zz_handover_check_022`\(\)/.test(sql));
    assert.ok(/DROP PROCEDURE `zz_handover_check_022`/.test(sql));

    // Every helper procedure it defines is dropped again.
    const made = [...sql.matchAll(/CREATE PROCEDURE `(zz_[a-z0-9_]+)`/gi)].map((m) => m[1]);
    for (const name of made) {
        assert.ok(new RegExp(`DROP PROCEDURE (IF EXISTS )?\`${name}\``).test(sql),
            `${name} is created and never dropped`);
    }
});

test("022 can be run twice", () => {
    const sql = read(SQL);
    assert.ok(/CREATE TABLE IF NOT EXISTS `escalation_resource`/.test(sql));
    // The column and the index are both added behind an existence check,
    // because ADD COLUMN IF NOT EXISTS needs a MySQL this suite does not
    // require.
    assert.ok(/information_schema\.COLUMNS/.test(sql));
    assert.ok(/information_schema\.STATISTICS/.test(sql));
    // The fill matches nothing on a second run.
    assert.ok(/WHERE `scope` IS NULL/.test(sql));
});

test("022 does not reach into the dadmin database", () => {
    // THE STATEMENTS, NOT THE PROSE. The file explains at length why
    // emp_id is deliberately not a foreign key into dadmin, and an
    // earlier version of this test failed on that explanation. Forbidding
    // a word teaches people to stop writing the comment; forbidding the
    // statement is the thing actually worth forbidding.
    const sql = read(SQL)
        .replace(/--[^\n]*/g, "")
        .replace(/\/\*[\s\S]*?\*\//g, "");

    assert.ok(!/\bdadmin\s*\./i.test(sql), "no statement may name the dadmin schema");
    assert.ok(!/USE\s+`?dadmin`?/i.test(sql));
    // emp_id is a plain column here, not a cross-schema key.
    assert.ok(!/REFERENCES\s+`?(dadmin|employee)`?/i.test(sql));
    // And the only schema it does use is dChat's own.
    assert.ok(/USE `dchat`/.test(sql));
});

// ── 2. The scope, on the server ──────────────────────────────────────────

const ESC = "src/backend_routes/Escalations_server.js";

test("the raise route refuses a request that does not say who it is for", () => {
    const src = read(ESC);
    assert.ok(/\["general", "team", "resource"\]\.includes\(scope\)/.test(src));
    // Not defaulted: a body with no scope is refused, not guessed at.
    assert.ok(!/scope\s*=\s*.*\|\|\s*"team"/.test(src.slice(src.indexOf("router.post(\"/\""))),
        "the raise route must not default the scope");
});

test("the picked people are checked against the team, not taken as given", () => {
    const src = read(ESC);
    const raise = src.slice(src.indexOf('router.post("/"'), src.indexOf('router.get("/people"'));
    // Every person this caller may chat with, from the server, rather
    // than a team named in the body: R3b stopped asking for a team on a
    // resource escalation, and peopleFor walks this request's own teams
    // when it is given none.
    assert.ok(/await peopleFor\(req\)/.test(raise),
        "the allowed list comes from the server, not from the body");
    assert.ok(/unknown\.length/.test(raise), "anything not on it is refused");
});

test("the people endpoint sends a name and an employee id and nothing else", () => {
    const src = read(ESC);
    const fn = src.slice(src.indexOf("async function peopleFor"), src.indexOf("// ── GET / "));

    // The columns are named one by one. Spreading a row would mean a new
    // field on the employee record silently appearing in a client's list.
    assert.ok(/emp_id: r\.emp_id,/.test(fn) && /name: names\(/.test(fn),
        "the columns are named one by one");
    assert.ok(!/email/i.test(fn), "an email address must never reach this list");
    assert.ok(!/\.\.\.r\b/.test(fn), "no spreading a row into the answer");

    // And the team is checked against the request.
    assert.ok(/req\.teams\.includes\(id\)/.test(fn));
});

test("the people endpoint is declared before the one that matches any id", () => {
    const src = read(ESC);
    assert.ok(src.indexOf('router.get("/people"') < src.indexOf('router.get("/:id"'),
        '"/people" would be read as an escalation called people');
});

test("the event log records a count of named people, never their names", () => {
    const src = read(ESC);
    const raise = src.slice(src.indexOf('router.post("/"'), src.indexOf('router.get("/people"'));
    const noteCall = raise.slice(raise.indexOf('await note(id, "raised"'));
    assert.ok(/people: picked\.length/.test(noteCall));
    assert.ok(!/picked\.join|picked\.map/.test(noteCall.slice(0, 300)),
        "escalation_event holds counts, never anything that reads as a person");
});

test("a client never learns which of a guessed set of employees exist", () => {
    const src = read(ESC);
    // The refusal says how many were wrong, not which.
    assert.ok(/of those people are not on that team/.test(src));
    assert.ok(!/not on that team: \$\{unknown/.test(src));
});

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

test("the raise form is behind a button again, and still abandonable", () => {
    const src = read("src/escalations/Escalations.js");
    // THIS TEST SAID THE OPPOSITE UNTIL 31 DECEMBER. R3 took the form out
    // from behind a button, on the grounds that opening the same form in
    // the same place was a click for nothing at the worst moment. That
    // was right about the click and wrong about the place: the form sat
    // in a 360px column of its own and took that width from the list
    // whether anybody was raising anything or not.
    //
    // Pavithran, 31 December, with the screen in front of him: a button
    // in the top right, like New task on Tickets, and the form opens as a
    // panel across the whole page rather than in a side column. The click
    // now buys the width back.
    assert.ok(/setRaising/.test(src), "the raise panel has no open and shut state");
    assert.ok(/<RaiseForm/.test(src));
    assert.match(src, /\{raising && \(\s*\n\s*<RaiseForm/,
        "the form is drawn whether or not somebody asked for it");
    assert.match(src, /Raise escalation\n\s*<\/button>/,
        "there is no Raise escalation button in the header");

    // Anything somebody can fill in they must be able to abandon, and now
    // there are three ways: Clear empties it, Close puts it away, Escape
    // does the same as Close.
    assert.ok(/function clearForm\(/.test(src));
    assert.ok(/Nothing to clear yet/.test(src));
    assert.match(src, /useEscapeToClose\(onClose\)/);
    assert.match(src, /What you have typed is thrown away/,
        "closing a form with something in it says nothing about what it costs");
});

test("the page says the team once and the leadership promise once", () => {
    const src = read("src/escalations/Escalations.js");
    // The row carries the team as a chip, so the sentence above it does
    // not repeat it.
    assert.ok(!/raised it in \$\{place\}/.test(src));
    // And the reassurance is made in one place on the page: under the
    // button that does it. It used to be in the summary at the top, in
    // the card, and under the form, which is noise rather than three
    // reassurances. Counting rendered text is the browser test's job;
    // what is pinned here is that the two that were dropped stay
    // dropped. The confirm card still says it, and must: that screen is
    // the last moment before it cannot be unsent.
    assert.ok(!/Dolluz leadership is told about every one/.test(src),
        "the page summary must not repeat it");
    assert.ok(!/Dolluz leadership is told\s*\n\s*about every single one/.test(src),
        "the card that used to sit in front of the form is gone");
});

test("the escalations page is allowed the whole width, and no other page is", () => {
    const css = read("src/escalations/Escalations.css");
    assert.ok(/\.dz-page\.dz-esc\s*\{[^}]*max-width:\s*none/.test(css),
        "the override must be scoped to this page");
    const shared = read("src/Placeholder.css");
    assert.ok(/max-width: 1100px/.test(shared),
        "every other page keeps the shared cap, so this stays a one page change");
});

test("the R3 leftovers have a local script, and it is not a handover step", () => {
    const fs = require("fs");
    const path = require("path");
    const file = path.join(ROOT, "sql", "local", "resolve_r3_smoke_escalations.sql");
    if (!fs.existsSync(file)) return;             // a fresh clone has no sql/local
    const sql = fs.readFileSync(file, "utf8");

    assert.ok(/LOCAL ONLY/.test(sql));
    assert.ok(!/^\d\d\d_/.test(path.basename(file)), "it must not look like a numbered step");
    // It resolves. It does not delete: an escalation is a record.
    assert.ok(/SET\s+`status`\s*=\s*'resolved'/.test(sql));
    assert.ok(!/DELETE FROM/.test(sql));
    // And it only ever touches this round's test rows. Comments are
    // stripped first: a file that explains itself should not fail a
    // check because it used the word it is explaining.
    const bare = sql.replace(/^\s*--.*$/gm, "");
    for (const where of bare.match(/WHERE[\s\S]*?;/g) || []) {
        assert.ok(/R3 smoke /.test(where), `a statement reaches past the test data: ${where}`);
    }
});
