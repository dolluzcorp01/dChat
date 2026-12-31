// ============================================================================
//  R5: WHO IS PUT INTO A WORKSPACE, AND WHO CAN GET OUT AGAIN.
//  R6: THE THREE WEB DETERRENTS.
//
//  These read the source and the handover file rather than a database. The
//  behaviour tests that need a server are in e2e/16-r5-r6.spec.js, and the
//  two browser pieces of R6 are in src/chat/watermark.test.js and
//  src/utils/useAwayBlur.test.js.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const exists = (p) => fs.existsSync(path.join(ROOT, p));

// ── R5.1 Handover 023 ────────────────────────────────────────────────────

const SQL = "sql/handover/023_dchat_team_include_me.sql";

test("023 exists and is the next file in the run", () => {
    assert.ok(exists(SQL), "handover 023 is missing");

    const numbers = fs.readdirSync(path.join(ROOT, "sql", "handover"))
        .filter((f) => /^\d\d\d_.*\.sql$/.test(f))
        .map((f) => Number(f.slice(0, 3)))
        .sort((a, b) => a - b);
    // NOT "the highest file". It was, when R5 shipped; R3b added 024 and
    // 025 on top of it. What matters here and goes on mattering is that 023
    // is there and that the run has no gap in it, which is the thing the
    // RUN SQL list is read off.
    assert.ok(numbers.includes(23), "023 should be in the run");
    for (let i = 1; i < numbers.length; i += 1) {
        assert.equal(numbers[i] - numbers[i - 1], 1, `a gap before ${numbers[i]}`);
    }
});

test("023 writes nothing: it adds a column and leaves every row alone", () => {
    const sql = read(SQL).replace(/^\s*--.*$/gm, "");
    assert.ok(!/\bUPDATE\b/i.test(sql), "023 must not update a single row");
    assert.ok(!/\bDELETE\b/i.test(sql), "023 must not delete a single row");
    assert.match(sql, /ADD COLUMN `include_always_in` TINYINT\(1\) NOT NULL DEFAULT 1/);
});

test("023 is safe to run twice and refuses to run out of order", () => {
    const sql = read(SQL);
    assert.match(sql, /information_schema\.COLUMNS/, "the column is added only when absent");
    assert.match(sql, /SIGNAL SQLSTATE '45000'/);
    assert.match(sql, /zz_handover_check_023/);
    // Every procedure it makes, it drops.
    const made = [...sql.matchAll(/CREATE PROCEDURE `(\w+)`/g)].map((m) => m[1]);
    for (const name of made) {
        assert.ok(sql.includes(`DROP PROCEDURE \`${name}\``), `${name} is left behind`);
    }
});

test("023 stays inside the dchat database", () => {
    const sql = read(SQL).replace(/^\s*--.*$/gm, "");
    assert.ok(!/dadmin\./i.test(sql));
    assert.ok(!/USE\s+`?dadmin/i.test(sql));
});

// ── R5.2 The top-up stops undoing a removal ──────────────────────────────

test("the top-up no longer clears a removal", () => {
    // THE BUG. ON DUPLICATE KEY UPDATE set removed_time = NULL, so taking
    // one of these people out of a workspace worked right up until
    // somebody opened the member list, and then they were back, with
    // nothing said and nothing logged.
    //
    // UPDATED 25 DECEMBER, AND THE CHANGE IS WORTH READING. This test used
    // to say the top-up may never clear a removal at all, full stop. That
    // was too strong, and being too strong is what broke sir's account:
    // the switch had no way left to put back what it had itself removed,
    // so Include leadership worked one way only and took his DM with it.
    //
    // The rule now has a shape rather than a flat no. The INSERT still
    // leaves an existing row exactly as it is, which is the whole of the
    // original fix. A removal is cleared in one place only: a separate,
    // fenced UPDATE that runs when the switch is turned on and touches
    // nothing but rows the switch itself marked.
    const src = read("src/backend_routes/Setup_server.js");
    const start = src.indexOf("async function topUpAdmins");
    const body = src.slice(start, src.indexOf("\nrouter.", start));

    assert.ok(body.includes("INSERT INTO team_member"), "the scan found the wrong function");

    // The insert is still a no-op on a row that is already there.
    assert.match(body, /ON DUPLICATE KEY UPDATE team_member_id = team_member_id/,
        "an existing row must be left exactly as it is");

    // Nothing clears a removal outside the restore branch.
    const insertAt = body.indexOf("INSERT INTO team_member");
    assert.ok(!/removed_time = NULL/.test(body.slice(insertAt)),
        "the insert is undoing a removal again");

    // And the restore branch is fenced to the switch's own marks, so a
    // removal somebody meant still stands.
    const restore = body.slice(0, insertAt);
    assert.match(restore, /if \(restore\)/);
    assert.match(restore, /auto_removed = 1/,
        "the restore is not limited to rows the switch removed");
});

test("the top-up asks the workspace first", () => {
    const src = read("src/backend_routes/Setup_server.js");
    const start = src.indexOf("async function topUpAdmins");
    const body = src.slice(start, src.indexOf("async function", start + 10));
    assert.match(body, /if \(!includeOn\(include\)\) return;/);

    // And the member list passes the workspace's own answer in, rather
    // than topping up whatever it is looking at.
    assert.match(src, /topUpAdmins\(team\.team_id, req\.setupActor\.emp_id, team\.include_always_in\)/);
});

test("a row from before the column reads as on", () => {
    // Every workspace behaved this way before 023, and a migration that
    // silently switched them all off would be a bug nobody saw until
    // leadership went missing from a team.
    const src = read("src/backend_routes/Setup_server.js");
    const line = /const includeOn = \(v\) => !\(Number\(v\) === 0 \|\| v === false\);/;
    assert.match(src, line);
});

// ── R5.3, widened by R3b: NOTHING made in dChat is topped up ─────────────
//
// R5 stopped groups being topped up and left channels alone. Sir's rule is
// that only dAdmin-made teams add leadership, so R3b removed autoAddKeys
// altogether. These two are the fence around that, and they are written as
// "no such thing exists" rather than "the call has the right argument",
// because an absence is what is being promised.

test("nothing made in dChat adds anybody automatically", () => {
    const src = read("src/backend_routes/Conversations_server.js");
    assert.ok(!/await autoAddKeys\(/.test(src),
        "a conversation created in dChat still tops itself up");
    assert.ok(!/async function autoAddKeys/.test(src),
        "autoAddKeys is still here, so somebody can call it again");
    // And the always-in list is not read in this file at all any more. The
    // one place it still applies is a dAdmin-made team, in Setup_server.js.
    assert.ok(!/alwaysInEmployees/.test(src),
        "Conversations_server still reads the always-in list");
    assert.match(read("src/backend_routes/Setup_server.js"), /alwaysInEmployees/,
        "a dAdmin-made team must still be able to include leadership");
});

test("somebody auto-added long ago can now be taken out of any room", () => {
    const src = read("src/backend_routes/Conversations_server.js");
    assert.ok(!/target\.auto_added && row\.kind === "channel"/.test(src),
        "a channel still holds an auto-added member in");
    assert.ok(!/mine\.auto_added && row\.kind === "channel"/.test(src),
        "a channel still refuses to let an auto-added member leave");
});

// ── R5.4 Alerts do not go through membership ─────────────────────────────

test("who hears about an escalation is read from the recipient list, never from the team", () => {
    // The point of R5 is that leaving a workspace is possible. The point
    // of THIS is that leaving one does not make somebody stop hearing
    // about its escalations, which would be a quiet and serious loss.
    //
    // R3b MOVED THE LIST AND KEPT THE RULE. It used to be the
    // escalation_always_notify setting read through alwaysInEmployees; it
    // is now dchat.escalation_recipient and the escalation's own recorded
    // audience. Neither one has ever been team membership, and this is the
    // test that says so whichever of them is current.
    const src = read("src/backend_routes/Escalations_server.js");
    const start = src.indexOf("async function audienceKeysOf");
    assert.ok(start > 0, "the scan found no audience function, so it proves nothing");
    const body = src.slice(start, src.indexOf("\n}", start));

    assert.match(body, /recipients\.alwaysIncludedIds\(\)/);
    assert.match(body, /FROM escalation_audience/);
    assert.ok(!/team_member|req\.teams|team_id/.test(body),
        "the alert audience must not be read from team membership");

    // And the list it reads is the one dAdmin writes, in dChat's own
    // database, with the flag handover 024 seeds.
    const util = read("src/backend_routes/utils/escalation_recipients.js");
    assert.match(util, /FROM escalation_recipient/);
    assert.match(util, /always_included/);
});

// ── R6 The three deterrents ──────────────────────────────────────────────

test("the watermark is the viewer's own name and id and nobody else's", () => {
    const src = read("src/chat/watermark.js");
    assert.match(src, /export function watermarkText\(viewer\)/);
    // One argument, the viewer, and the only fields it reads are that
    // viewer's own. There is nothing else in scope to leak.
    const fn = src.slice(src.indexOf("export function watermarkText"),
        src.indexOf("// The tile itself"));
    const fields = [...fn.matchAll(/viewer\.(\w+)/g)].map((m) => m[1]).sort();
    assert.deepEqual([...new Set(fields)], ["client_user_id", "emp_id", "kind", "name"]);
    assert.ok(!/sender|people|participants/i.test(fn));
    // And it is escaped, so a name with an ampersand does not silently
    // break the SVG and leave no watermark at all.
    assert.match(src, /replace\(\/&\/g, "&amp;"\)/);
});

test("the message list wears all three, and the composer wears none", () => {
    const list = read("src/chat/MessageList.js");
    assert.match(list, /className="dz-messages dz-shield"/);
    // 30 December: each of the three now stands aside for a box somebody
    // is typing in, so a draft keeps its cut, its paste and the browser's
    // spelling menu. Over the messages themselves nothing has changed.
    assert.match(list, /onCopy=\{\(e\) => \{ if \(!inABox\(e\)\) e\.preventDefault\(\); \}\}/);
    assert.match(list, /onContextMenu=\{\(e\) => \{ if \(!inABox\(e\)\) e\.preventDefault\(\); \}\}/);
    assert.match(list, /style=\{shield\}/);

    // Copy is blocked for everybody, staff and clients alike, which is
    // answer 5. It costs something real, so the box somebody is typing
    // in is deliberately left alone: a draft is still theirs to copy.
    const composer = read("src/chat/Composer.js");
    assert.ok(!/onCopy|user-select/.test(composer));
});

test("the away blur watches focus AND visibility", () => {
    // A tab can be visible and unfocused at once, which is exactly the
    // screen-share case. visibilitychange alone would miss it.
    const src = read("src/utils/useAwayBlur.js");
    assert.match(src, /addEventListener\("blur", apply\)/);
    assert.match(src, /addEventListener\("focus", apply\)/);
    assert.match(src, /addEventListener\("visibilitychange", apply\)/);
    assert.match(src, /classList\.remove\(AWAY_CLASS\)/, "unmounting must not leave it blurred");

    // Installed once for the whole app rather than per screen.
    assert.match(read("src/AppShell.js"), /useAwayBlur\(\);/);
});

test("the blur leaves the note saying why readable", () => {
    const css = read("src/chat/Chats.css");
    assert.match(css, /body\.dz-away \.dz-shield > \*:not\(\.dz-away-note\)/);
    assert.match(css, /body\.dz-away \.dz-away-note/);
    assert.match(css, /user-select: none/);
});

test("R6 adds no setting and no handover file", () => {
    // Answer 4: the three are always on. A switch for them would be a
    // way to turn the watermark off, which is the whole point of it.
    const settings = read("src/backend_routes/utils/settings.js");
    for (const key of ["watermark", "blur_on", "capture", "no_copy"]) {
        assert.ok(!settings.includes(key), `${key} should not be a setting`);
    }
    const files = fs.readdirSync(path.join(ROOT, "sql", "handover"));
    assert.ok(!files.some((f) => /capture|watermark/i.test(f)));
});
