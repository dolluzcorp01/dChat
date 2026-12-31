// ============================================================================
//  R3b: WHO AN ESCALATION GOES TO.
//  BIG 2: WHO RUNS A GROUP CHAT.
//  BIG 3: WHAT YOU CAN DO TO A MESSAGE.
//  Plus the add-ons: the watermark, the away note, the chat write that went.
//
//  These read the source, the handover files and the CSS rather than a
//  database. The behaviour tests that need a server are in
//  e2e/17-r3b.spec.js, and the browser pieces are in
//  src/chat/watermark.test.js and src/utils/useAwayBlur.test.js.
//
//  A SOURCE-READING TEST PROVES A PROMISE WAS KEPT, NOT THAT CODE WORKS.
//  Each one below guards a rule that is easy to undo by accident and hard to
//  notice: an audience read from the team again, a chat write put back, an
//  Edit button offered on a message the server will refuse. Every one says
//  which rule it is standing on.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const exists = (p) => fs.existsSync(path.join(ROOT, p));

// Comments stripped, so a rule is never "kept" by a line that talks about it.
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
const sqlCode = (p) => read(p).replace(/^\s*--.*$/gm, " ");

const ESC = "src/backend_routes/Escalations_server.js";
const CONV = "src/backend_routes/Conversations_server.js";
const SQL_024 = "sql/handover/024_dchat_escalation_recipients.sql";
const SQL_025 = "sql/handover/025_dadmin_reporting_manager_grant.sql";

// ── The handover files ───────────────────────────────────────────────────

test("024 and 025 are there, and the run still has no gap in it", () => {
    assert.ok(exists(SQL_024), "handover 024 is missing");
    assert.ok(exists(SQL_025), "handover 025 is missing");

    const numbers = fs.readdirSync(path.join(ROOT, "sql", "handover"))
        .filter((f) => /^\d\d\d_.*\.sql$/.test(f))
        .map((f) => Number(f.slice(0, 3)))
        .sort((a, b) => a - b);
    for (let i = 1; i < numbers.length; i += 1) {
        assert.equal(numbers[i] - numbers[i - 1], 1, `a gap before ${numbers[i]}`);
    }
    // The highest number moves with every round, so what is checked here is
    // the thing that actually matters - no gap - plus that the two this
    // suite is about are still in the run. Pinning the top to one number
    // means every later round comes back to edit a test about R3b.
    assert.ok(numbers[numbers.length - 1] >= 26,
        "026 must still be in the run: it is the one that makes the "
        + "Include leadership switch work both ways");
});

test("024 makes the two tables and the flag, and backfills nothing", () => {
    const sql = sqlCode(SQL_024);

    assert.match(sql, /CREATE TABLE IF NOT EXISTS `escalation_recipient`/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS `escalation_audience`/);
    assert.match(sql, /ADD COLUMN `audience_set` TINYINT\(1\) NOT NULL DEFAULT 0/);

    // THE ONE THING THAT MUST NOT HAPPEN: an UPDATE over `escalation`. Every
    // row that exists was raised under the old rules and keeps the
    // visibility it was raised under; writing a guessed audience for one
    // would put somebody's name on an escalation they were never told about.
    assert.ok(!/UPDATE\s+`?escalation`?/i.test(sql),
        "024 backfills escalations, and it must not");

    // The seed is the one person, and a second run must not undo a change an
    // admin made on purpose.
    assert.match(sql, /INSERT INTO `escalation_recipient`[\s\S]*'DZIND002', 1/);
    assert.match(sql, /ON DUPLICATE KEY UPDATE `added_time` = `added_time`/);
});

test("024 retires both settings, with the safe-update dance around the delete", () => {
    const sql = sqlCode(SQL_024);
    assert.match(sql, /DELETE FROM `setting`/);
    assert.match(sql, /'escalation_alerts_to'/);
    assert.match(sql, /'escalation_always_notify'/);

    // Saved, set to 0, and put back to WHAT IT FOUND. Not to 1: somebody who
    // had it off on purpose keeps it off.
    assert.match(sql, /SET @zz_safe_024 = @@SQL_SAFE_UPDATES/);
    assert.match(sql, /SET SQL_SAFE_UPDATES = 0/);
    assert.match(sql, /SET SQL_SAFE_UPDATES = @zz_safe_024/);
    assert.ok(!/SET SQL_SAFE_UPDATES = 1/.test(sql),
        "024 turns the guard ON for somebody who had it off");
});

test("024 and 025 are safe to run twice and refuse to run out of order", () => {
    for (const file of [SQL_024, SQL_025]) {
        const sql = read(file);
        assert.match(sql, /SIGNAL SQLSTATE '45000'/, `${file} has no order check`);
        assert.match(sql, /information_schema/, `${file} does not look before it writes`);
        const made = [...sql.matchAll(/CREATE PROCEDURE `(\w+)`/g)].map((m) => m[1]);
        assert.ok(made.length, `${file} makes no checking procedure`);
        for (const name of made) {
            assert.ok(sql.includes(`DROP PROCEDURE \`${name}\``), `${name} is left behind`);
        }
    }
});

test("024 stays in dchat and 025 only grants, it never writes", () => {
    const sql24 = sqlCode(SQL_024);
    assert.ok(!/USE\s+`?dadmin/i.test(sql24), "024 reaches into dadmin");

    const sql25 = sqlCode(SQL_025);
    assert.match(sql25, /GRANT SELECT \(\s*`reporting_manager`\s*\) ON `dadmin`\.`employee`/);
    for (const forbidden of ["CREATE TABLE", "ALTER TABLE", "INSERT INTO", "UPDATE ", "DELETE "]) {
        assert.ok(!new RegExp(forbidden, "i").test(sql25),
            `025 contains ${forbidden.trim()} and it must only grant`);
    }
});

// ── BIG 1: the audience ──────────────────────────────────────────────────

test("an employee sees an escalation because they are on it, not because of their team", () => {
    // Comments stripped: the comment beside this branch explains what
    // escalation_resource is for, and a test must not be satisfied by prose.
    const src = code(ESC);
    const start = src.indexOf('if (actor.kind === "employee") {');
    assert.ok(start > 0, "the scan found no employee branch, so it proves nothing");
    const branch = src.slice(start, src.indexOf("\n    }", start));

    // The three clauses, and the reason each is there.
    assert.match(branch, /e\.audience_set = 0 AND e\.team_id IN/,
        "a row raised before R3b must keep the visibility it was raised under");
    assert.match(branch, /e\.raised_by_key = \?/,
        "the raiser must always see their own");
    assert.match(branch, /FROM escalation_audience ea/,
        "the audience is what decides who sees it");

    // AND NOT THE RESOURCES. escalation_resource says who it is about and
    // grants nothing: sir's answer 2.
    assert.ok(!/escalation_resource/.test(branch),
        "the people a resource escalation names can see it, and they must not");
});

test("the picked resources are taken back off the audience, out loud", () => {
    const src = read(ESC);
    const start = src.indexOf("async function planAudience");
    assert.ok(start > 0);
    const body = src.slice(start, src.indexOf("\n}", start));

    assert.match(body, /for \(const id of resources\) out\.delete\(`e:\$\{id\}`\)/,
        "nothing removes the named resources from the audience");
    // A general escalation has no chosen recipients at all.
    assert.match(body, /if \(scope !== "general"\)/);
    assert.match(body, /alwaysIncludedIds\(\)/);
    assert.match(body, /dadmin\.managersOf\(resources\)/);
});

test("acknowledging and resolving are no longer admin only, and the rest still are", () => {
    const src = read(ESC);
    const pairs = [...src.matchAll(/router\.post\("(\/:id\/[a-z]+)", (requireAdmin|requireActor)/g)]
        .map((m) => [m[1], m[2]]);
    const by = Object.fromEntries(pairs);

    // Sir's answer 5.
    assert.equal(by["/:id/acknowledge"], "requireActor");
    assert.equal(by["/:id/resolve"], "requireActor");
    // Not asked for, so not widened.
    assert.equal(by["/:id/owner"], "requireAdmin");
    assert.equal(by["/:id/reopen"], "requireAdmin");
    assert.equal(by["/:id/notes"], "requireAdmin");
});

test("the raiser is told about their own escalation and cannot close it", () => {
    const src = read(ESC);
    const start = src.indexOf("async function audienceKeysOf");
    const body = src.slice(start, src.indexOf("\n}", start));

    // They are on the audience, so they see it and get every update; they
    // are taken off the list the gate reads, so they cannot acknowledge and
    // resolve it themselves. An escalation somebody can raise and close on
    // their own is a form, not an escalation.
    assert.match(body, /if \(forActing && r\.reason === "raiser"\) continue/);

    // And the gate asks for that list, not the other one.
    assert.match(src, /audienceKeysOf\(row, \{ forActing: true \}\)/);
    // While the notifier asks for everybody, raiser included.
    assert.match(src, /const keys = await audienceKeysOf\(escalation\);/);
});

test("a client never acts on an escalation, whatever list they are on", () => {
    const src = read(ESC);
    const start = src.indexOf("function mayAct(");
    assert.ok(start > 0);
    const body = src.slice(start, src.indexOf("\n}", start));

    assert.match(body, /actor\.kind !== "employee"/,
        "mayAct does not check the kind, so a client raiser could resolve their own");
    // And a row from before R3b stays admin only: it never had an audience.
    assert.match(body, /audience_set\) !== 1/);
});

test("an escalation no longer writes a line into anybody's chat", () => {
    const src = code(ESC);
    assert.ok(!/INSERT\s+INTO\s+message/i.test(src),
        "the escalation route writes into the message table again");
    assert.ok(!/renderBody/.test(src),
        "the escalation route renders message HTML again, which only a chat write needs");
});

test("escalation events go to the audience and not to the whole team", () => {
    const src = code(ESC);
    assert.ok(!/bus\.toTeam/.test(src),
        "an escalation event is still broadcast to the whole team");
    assert.match(src, /bus\.toMembers\(keys, kinds\.person, payload\)/);
});

test("the recipient list is one company-wide list, soft deleted, with no address in it", () => {
    const util = "src/backend_routes/utils/escalation_recipients.js";
    assert.ok(exists(util));
    const src = code(util);

    assert.match(src, /removed_time IS NULL/);
    assert.match(src, /SET removed_time = NOW\(3\)/, "removing somebody must be a soft delete");
    // No client and no team anywhere in it: one list, not one per workspace.
    assert.ok(!/client_id|team_id/.test(src), "the recipient list is scoped to a client or a team");
    // And nothing reads an email out of it.
    assert.ok(!/email/i.test(src), "the recipient list handles an email address");
});

// ── BIG 2: the group ─────────────────────────────────────────────────────

test("any member adds, only the admin removes and renames", () => {
    const src = read("src/backend_routes/utils/conversations.js");
    const start = src.indexOf('case "group":');
    assert.ok(start > 0);
    const group = src.slice(start, src.indexOf('case "dm":', start));

    assert.match(group, /addMembers: member && !archived/, "a member cannot add anybody");
    assert.match(group, /manageMembers: owner && !archived/, "removing is not the admin's alone");
    assert.match(group, /rename: owner && !archived/, "renaming is not the admin's alone");
    assert.match(group, /leave: member/);

    // And the add route reads the new right, not the old one.
    assert.match(read(CONV), /conv\.can\(row, req\.actor\)\.addMembers/);
});

test("the admin leaving hands the group to the oldest member", () => {
    const src = read(CONV);
    const start = src.indexOf('router.post("/:id/leave"');
    assert.ok(start > 0);
    const route = src.slice(start, src.indexOf("router.patch", start));

    assert.match(route, /handedTo = others\[0\]\.member_key/);
    assert.match(route, /SET role = 'owner'/);
    // It used to refuse instead, which was a dead end: there is no screen
    // that makes somebody else an owner.
    assert.ok(!/Make somebody else an owner before you leave/.test(route),
        "the admin is still refused permission to leave");

    // "Oldest" is only true if the member list is ordered, and it is read
    // from memberKeysOf.
    assert.match(read("src/backend_routes/utils/conversations.js"),
        /ORDER BY added_time, conv_member_id/,
        "the member list has no order, so 'the oldest member' is a guess");
});

test("every change to a group writes a line in the group", () => {
    const src = read(CONV);
    assert.match(src, /async function systemLine\(/);
    for (const line of [
        /\$\{me\} added \$\{listOf\(added\)\}/,
        /removed \$\{pair\.get\(key\)\}/,
        /renamed this to \$\{after\.name\}/,
        /\$\{who\.get\(me\)\} left/,
        /is now the group admin/,
    ]) {
        assert.match(src, line, `a group change with no line in the room: ${line}`);
    }

    // A system line holds names and what happened. Never an id, never an
    // address: everybody in the room reads it, clients included.
    const start = src.indexOf("async function systemLine");
    const body = src.slice(start, src.indexOf("\n}", start));
    assert.ok(!/emp_id|email/.test(body));
});

// ── BIG 3: the message actions ───────────────────────────────────────────

test("the hover bar is opened by the bubble, not by the row", () => {
    const src = read("src/chat/MessageList.js");

    // The handlers moved onto .dz-message-main, which wraps the bubble and
    // the bar and nothing else.
    const start = src.indexOf('className="dz-message-main"');
    assert.ok(start > 0, "there is no .dz-message-main, so the bar is still on the row");
    const main = src.slice(start, start + 1400);
    // The dwell version, not the instant one: the bar waits about a
    // second so sweeping down a conversation does not flash a bar on
    // every message it passes.
    assert.match(main, /onMouseEnter=\{\(\) => showToolsAfterDwell\(message\.message_id\)\}/);
    assert.match(main, /onMouseLeave=\{hideToolsSoon\}/);

    // And the CSS no longer shows the bar on the row's own hover, which was
    // the other half of the same bug.
    const css = read("src/chat/Chats.css");
    assert.ok(!/\.dz-message:hover \.dz-message-tools/.test(css),
        "hovering anywhere on the row still pops the bar");
    assert.match(css, /\.dz-message\.is-tools-open \.dz-message-tools/);
});

test("the bar hangs in the gap above the bubble, not over the message before it", () => {
    const css = read("src/chat/Chats.css");
    const start = css.indexOf(".dz-message-tools {");
    const rule = css.slice(start, css.indexOf("}", start));
    const top = /top:\s*-(\d+)px/.exec(rule);
    assert.ok(top, "the bar has no offset, so it sits inside the bubble");

    // Whatever it hangs by, the gap above every message must be at least
    // that much, or the bar reaches the message before it and covers its
    // time and its "Seen by" line.
    const gap = /\.dz-message \{\s*margin-top:\s*(\d+)px/.exec(css);
    assert.ok(gap, "there is no gap above a message for the bar to hang in");
    assert.ok(Number(gap[1]) >= Number(top[1]),
        `the bar hangs ${top[1]}px above a bubble with only ${gap[1]}px of room`);
});

test("the three-dot button does something, and a right click does the same thing", () => {
    const src = read("src/chat/MessageList.js");

    // It used to be a span with an icon in it and nothing behind it.
    assert.ok(!/<span className="dz-icon-button dz-icon-button--sm is-static" aria-hidden="true">\s*<FiMoreHorizontal/.test(src),
        "the three-dot is still a decoration");
    assert.match(src, /openMenuAt\(message\.message_id, e\)/);

    // Both doors, the same menu.
    const opens = [...src.matchAll(/openMenuAt\(message\.message_id, e\)/g)];
    assert.ok(opens.length >= 2, "only one of the three-dot and the right click opens the menu");
    // 30 December: the handler now steps aside first when the click is
    // inside a box somebody is typing in, so the browser can offer its
    // spelling suggestions there. Over a message it still cancels the
    // browser's menu and opens ours, which is what this line checks.
    assert.match(src, /onContextMenu=\{\(e\) => \{[\s\S]{0,260}?e\.preventDefault\(\);/);

    // AND NO COPY IN IT. Copying is blocked over the messages for everybody,
    // and the app's own menu must not be the one place that is lifted.
    const start = src.indexOf('className="dz-msg-menu"');
    const menu = src.slice(start, src.indexOf("</div>", src.indexOf("dz-msg-menu-info")));
    assert.ok(!/Copy/i.test(menu), "the message menu offers Copy");
});

test("Edit is hidden once the window has passed, in all three places", () => {
    const src = read("src/chat/MessageList.js");
    assert.match(src, /const canEditNow = useCallback/);
    // The hover bar and the menu both read it.
    const guards = [...src.matchAll(/mine && canPost && canEditNow\(message\)/g)];
    assert.equal(guards.length, 2, "one of the bar and the menu offers Edit regardless of age");

    // And the keyboard's way in, which is the third.
    assert.match(read("src/chat/Chats.js"), /function editLast\(\)[\s\S]*stillOpen\(m\)/);

    // The screen can only know this if the server tells it.
    assert.match(read("src/backend_routes/Login_server.js"), /messageEditWindowHours/);
    assert.match(read("src/session.js"), /messageEditWindowHours/);
    // And a change to the setting nudges open browsers, like the length did.
    assert.match(read("server/realtime/gateway.js"), /"message_edit_window_hours"/);
});

// ── The add-ons ──────────────────────────────────────────────────────────

test("a watermark tile is sized to the text, so the id is never cut off", () => {
    const src = read("src/chat/watermark.js");
    // The old tile was a fixed 340 wide and held two lines, the second
    // placed at 52% of that width, which ran past the tile's own viewport.
    assert.ok(!/size = 340/.test(src), "the tile is still a fixed size");
    assert.match(src, /text\.length \* WIDTH_PER_CHAR/);
    const texts = [...src.matchAll(/<text /g)];
    assert.equal(texts.length, 1, "a tile holds more than one line again");
});

test("the away note is a card, so the blur behind it does not show through", () => {
    const css = read("src/chat/Chats.css");
    const start = css.lastIndexOf(".dz-away-note {");
    const rule = css.slice(start, css.indexOf("}", start));
    assert.match(rule, /background: var\(--dz-surface\)/);
    assert.match(rule, /background-image: none/);

    // And it is still outside the blur itself, which was always true.
    assert.match(css, /body\.dz-away \.dz-shield > \*:not\(\.dz-away-note\)/);
});

test("nothing made inside dChat adds anybody, channels included", () => {
    const src = code(CONV);
    assert.ok(!/autoAddKeys/.test(src));
    assert.ok(!/alwaysInEmployees/.test(src));
});

test("the dAdmin example account file is still empty, and now has a dadmin entry", () => {
    const raw = read("e2e/accounts.example.json");
    const parsed = JSON.parse(raw);
    assert.ok(parsed.dadmin, "there is no dadmin entry to fill in");
    // CLAUDE.md: an example file is committed, so it holds empty values.
    for (const [key, value] of Object.entries(parsed.dadmin)) {
        assert.equal(value, "", `accounts.example.json ships a value for dadmin.${key}`);
    }
    for (const who of ["staff", "client"]) {
        for (const [key, value] of Object.entries(parsed[who])) {
            assert.equal(value, "", `accounts.example.json ships a value for ${who}.${key}`);
        }
    }
    assert.match(raw, /MUST STAY EMPTY/);
});
