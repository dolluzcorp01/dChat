// ============================================================================
//  SEND LATER, READ RATHER THAN TRUSTED.
//
//  WHAT THESE PROVE, and the order matters because the last one is the one
//  that could do real harm:
//
//    1. A held message is not a message. It is in a table of its own, not in
//       `message`, so no conversation query has to remember to exclude it.
//    2. Direct messages only, which is sir's instruction.
//    3. Only its own sender can see it, edit it or cancel it.
//    4. No default time, a floor on how soon, and a moment stored as a
//       number so two countries read the same instant.
//    5. THE WORKSPACE RULE IS CHECKED AGAIN AT THE MOMENT OF SENDING. This
//       is the one that matters: months can pass between the writing and
//       the sending, and a message written in January must not arrive in
//       March for somebody the sender is no longer allowed to talk to.
//    6. The message and the row move together, in one transaction, so a
//       process that dies mid-pass sends nothing and leaves nothing stuck.
//
//  READ, NOT RUN, for the parts that are about shape, and run for the parts
//  that are about behaviour. Nothing here touches a real database.
//
//  THE REAL SWEEP, AGAINST THE REAL TABLE AND ITS REAL CHECK, is in
//  server/scheduled/__tests__/sweeper.dbtest.js: npm run test:sweeper.
//  Everything in this file passed on 28 December while the sweeper was
//  dead, because what it broke was a CHECK in handover 029 and a file that
//  reads source cannot see a CHECK.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
// LINE ENDINGS ARE NOT PART OF THE CODE. Git hands this repo out with
// CRLF on Windows and LF elsewhere, and an edit can leave a file with both.
// Every test here reads source as text and looks for shapes in it, so a
// stray carriage return would fail a test about a rule nobody had broken.
const read = (relative) =>
    fs.readFileSync(path.join(ROOT, ...relative.split("/")), "utf8").replace(/\r\n/g, "\n");

const ROUTES = read("src/backend_routes/Scheduled_server.js");
const SWEEPER = read("server/scheduled/sweeper.js");
const SCHEMA = read("sql/handover/029_dchat_scheduled_message.sql");
const POSTER = read("src/backend_routes/utils/post_message.js");

// ══ A HELD MESSAGE IS NOT A MESSAGE ══════════════════════════════════════

test("a held message lives in its own table and never in `message`", () => {
    // A flag on a message row would mean every reader of every conversation
    // query had to remember to exclude it, and the first one that forgot
    // would show somebody a message that had not been sent yet.
    assert.match(SCHEMA, /CREATE TABLE IF NOT EXISTS `scheduled_message`/);
    assert.ok(!/INSERT INTO `?message`?/.test(ROUTES),
        "a route writes straight into the message table");
    // The only thing that turns one into a message is the sweeper, through
    // the one helper that also moves the sidebar and the socket.
    assert.match(SWEEPER, /poster\.post\(/);
});

test("the three things that make a message a message are done in one place", () => {
    // The row, the conversation's last_message_id, and the socket event. A
    // caller that did the first and forgot the other two would leave a
    // message in the database and nowhere else.
    assert.match(POSTER, /INSERT INTO message/);
    assert.match(POSTER, /SET last_message_id = \?, last_message_time = NOW\(3\)/);
    assert.match(POSTER, /"message:new"/);
});

// ══ DIRECT MESSAGES ONLY ═════════════════════════════════════════════════

test("Send later is refused anywhere but a direct message", () => {
    // Sir: a group's Send has no dropdown. The server says so too, because
    // a screen is not a fence.
    assert.match(ROUTES, /conversation\.kind !== "dm"/);
    assert.match(ROUTES, /A group's Send has no dropdown/);
    // And every route goes through the same loader, so none of them can
    // forget.
    const routes = ROUTES.match(/router\.(get|post|patch|delete)\(/g) || [];
    assert.ok(routes.length >= 5, `only found ${routes.length} routes`);
    const checks = ROUTES.match(/dmFor\(req, res\)/g) || [];
    assert.ok(checks.length >= 4, "a route does not load the room through dmFor");
});

test("the room is loaded through the same wall the chat uses", () => {
    // A DM survives only while the two still share a live workspace, and
    // loadConversation is where that is decided for everybody.
    assert.match(ROUTES, /conv\.loadConversation\(/);
    assert.match(ROUTES, /conv\.can\(conversation, req\.actor\)\.post/);
});

// ══ ONLY ITS SENDER ══════════════════════════════════════════════════════

test("only the sender sees a held message, and a stranger gets a 404", () => {
    // A 403 would confirm that a held message with that id exists, which is
    // itself something about somebody else's day.
    assert.match(ROUTES, /sender_key = \?/);
    const fn = ROUTES.slice(ROUTES.indexOf("async function mineAndPending"));
    assert.match(fn.slice(0, 1400), /row\.sender_key !== conv\.memberKeyOf\(req\.actor\)/);
    assert.match(fn.slice(0, 1400), /A 404 AND NOT A 403/);
});

test("a person can edit and cancel what they held", () => {
    // CLAUDE.md: anything a person can create they can edit, remove or
    // cancel. A held message they could not take back would be a message
    // put into their own mouth by their own earlier self.
    assert.match(ROUTES, /router\.patch\("\/:id"/);
    assert.match(ROUTES, /router\.delete\("\/:id"/);
    // And both repeat the state in the WHERE, so a message already on its
    // way cannot be rewritten behind the sweeper.
    const writes = ROUTES.match(/UPDATE scheduled_message[\s\S]*?`/g) || [];
    for (const one of writes) {
        assert.match(one, /AND state = 'pending'/,
            `a write does not repeat the state it expects: ${one.slice(0, 60)}`);
    }
});

// ══ THE MOMENT ═══════════════════════════════════════════════════════════

test("the moment is epoch milliseconds, with the sender's zone beside it", () => {
    // The pool runs at +05:30 and a DATETIME read back through it is a wall
    // clock with no zone on it. Two people in two countries must not be
    // shown different instants for the same held message.
    assert.match(SCHEMA, /`send_at_ms`\s+BIGINT NOT NULL/);
    assert.match(SCHEMA, /`send_zone`\s+VARCHAR\(64\) NOT NULL/);
    assert.match(SCHEMA, /CONSTRAINT `ck_scheduled_when` CHECK \(`send_at_ms` > 1000000000000\)/);
});

test("there is no default time, and nothing may be held for ten seconds", () => {
    // A default is a time somebody did not choose. And the sweeper runs
    // every half minute, so a message held for ten seconds would arrive at
    // a time nobody picked.
    assert.match(ROUTES, /LEAD_MS/);
    assert.match(ROUTES, /at least a minute from now/);
    const page = read("src/chat/SendLater.js");
    assert.match(page, /NO DEFAULT TIME/);
    // The picker opens empty, every time, with no leftovers from the last.
    assert.match(page, /setDate\(""\)/);
    assert.match(page, /setTime\(""\)/);
});

test("NO HINT AT ALL when dChat has never heard from that person", () => {
    // Not a guess, not India, not the sender's own zone: nothing. A wrong
    // hint about when somebody will be disturbed is worse than no hint,
    // because a sender reads it and believes it.
    const page = read("src/chat/SendLater.js");
    assert.match(page, /them\.zone \? hintFor\(/);
    const when = read("src/utils/when.js");
    assert.match(when, /if \(!d \|\| !zone \|\| !name\) return ""/);
    // The zone is the one that person's own dChat last connected from.
    assert.match(ROUTES, /personPref\.zonesFor\(\[theirKey\]\)/);
    assert.match(ROUTES, /zone: zones\[theirKey\] \|\| ""/);
});

// ══ THE SWEEPER, WHICH IS WHERE THE HARM WOULD BE ════════════════════════

test("THE WORKSPACE RULE IS CHECKED AGAIN AT THE MOMENT OF SENDING", () => {
    // The one that matters. Months can pass between the writing and the
    // sending, and in that time the sender can be taken out of the team,
    // the client can be archived, the other person can be removed, and the
    // conversation itself can be deleted.
    assert.match(SWEEPER, /async function stillAllowed/);
    const fn = SWEEPER.slice(SWEEPER.indexOf("async function stillAllowed"));
    // Both of them, in the same live workspace, right now.
    assert.match(fn.slice(0, 2500), /t\.status = 'active'/);
    assert.match(fn.slice(0, 2500), /mine\.removed_time IS NULL/);
    assert.match(fn.slice(0, 2500), /theirs\.removed_time IS NULL/);
    // An archived room takes nothing new, and a deleted one does not exist.
    assert.match(fn.slice(0, 2500), /archived_time/);
    assert.match(fn.slice(0, 2500), /c\.deleted_time IS NULL/);
});

test("a message that must not go is marked failed, and its sender is told why", () => {
    // A message that silently never arrived is the worst thing this feature
    // can do, so the failure sits on the screen with its reason until the
    // sender clears it.
    assert.match(SWEEPER, /no longer share a workspace/);
    assert.match(SWEEPER, /state = 'failed', failed_reason = \?/);
    const page = read("src/chat/SendLater.js");
    assert.match(page, /failed_reason/);
    assert.match(page, /is-failed/);
});

test("NOTHING IS EVER SET TO SENT WITHOUT THE MESSAGE IT BECAME", () => {
    // THIS IS THE BUG OF 28 DECEMBER, in one assertion. The sweeper used
    // to claim a row by setting state = 'sent' and fill the message id in
    // a moment later. Handover 029 has a CHECK that a sent row names the
    // message it became, so MySQL refused the claim every thirty seconds
    // and not one held message ever went out.
    const sent = SWEEPER.match(/SET state = 'sent'[^`]*/g) || [];
    assert.equal(sent.length, 1, "there is more than one way to mark a row sent");
    assert.match(sent[0], /message_id = \?/, "a row is marked sent with no message id");
    assert.match(sent[0], /sent_time = NOW\(3\)/);
    // And only ever from pending, so two sweepers cannot both take a row.
    assert.match(SWEEPER, /WHERE scheduled_message_id = \? AND state = 'pending'/);
});

test("the message and the row are one transaction, or neither happened", () => {
    const fn = SWEEPER.slice(SWEEPER.indexOf("async function sendOne"));
    const body = fn.slice(0, fn.indexOf("\n}"));

    assert.match(body, /START TRANSACTION/);
    assert.match(body, /FOR UPDATE/, "the row is not locked while it is being sent");
    assert.match(body, /COMMIT/);
    assert.match(body, /ROLLBACK/);
    // The insert goes through the transaction's own connection, not the
    // pool, or it would not be part of the transaction at all.
    assert.match(body, /exec: run/);
    // And the connection always goes back, whatever happened.
    assert.match(body, /finally \{\s*\n\s*conn\.release\(\);/);
});

test("the socket is told after the commit, never before it", () => {
    const fn = SWEEPER.slice(SWEEPER.indexOf("async function sendOne"));
    const body = fn.slice(0, fn.indexOf("\n}"));
    const commit = body.indexOf('"COMMIT"');
    const told = body.indexOf("poster.announce");
    assert.ok(commit > -1 && told > commit,
        "a message is announced that a rollback could still undo");

    // The poster keeps quiet when it is writing inside somebody else's
    // transaction, and says so.
    const poster = read("src/backend_routes/utils/post_message.js");
    assert.match(poster, /if \(exec\) return messageId;/);
});

test("a row that could not be posted becomes failed, not pending again", () => {
    // Pending would try again on the next pass and nothing about the half
    // minute in between would have changed, so it would fail every thirty
    // seconds for ever, which is exactly what the sender watched it do.
    const fn = SWEEPER.slice(SWEEPER.indexOf("NOTHING WAS WRITTEN"));
    assert.match(fn.slice(0, 900), /markFailed/);
    assert.match(SWEEPER, /SET state = 'failed', failed_reason = \?, sent_time = NULL\s*\n\s*WHERE scheduled_message_id = \? AND state = 'pending'/);

    // A row that cannot even be CHECKED is given a while and then told
    // about too, rather than asked again for ever.
    assert.match(SWEEPER, /GIVE_UP_AFTER_MS/);
    assert.match(SWEEPER, /CANNOT_CHECK/);
});

// ══ WHAT NEVER LEAVES THE BUILDING ═══════════════════════════════════════

test("neither the words nor the time ever reaches a log line", () => {
    // A held message is message text. When somebody is sending a message to
    // somebody is a fact about them.
    for (const [name, source] of [["the routes", ROUTES], ["the sweeper", SWEEPER]]) {
        const logs = source.match(/console\.(log|warn|error)\([^\n]*/g) || [];
        for (const line of logs) {
            assert.ok(!/body|body_text|text\b/.test(line), `${name} logs the words: ${line}`);
            assert.ok(!/send_at_ms|send_zone/.test(line), `${name} logs the time: ${line}`);
        }
    }
});

test("nobody is emailed about a held message", () => {
    // It arrives as an ordinary message and the ordinary message notice is
    // what tells anybody anything. A second mail saying "the thing you
    // scheduled went out" would be telling the sender what they already
    // know.
    assert.ok(!/sendTemplate|mailer/.test(ROUTES), "a route sends mail");
    assert.ok(!/sendTemplate|mailer/.test(SWEEPER), "the sweeper sends mail");
});

// ══ THE FILE ITSELF ══════════════════════════════════════════════════════

test("029 is safe to run twice and touches no existing row", () => {
    assert.match(SCHEMA, /CREATE TABLE IF NOT EXISTS/);
    assert.ok(!/^\s*(UPDATE|DELETE)\s/im.test(SCHEMA.replace(/^\s*--.*$/gm, " ")),
        "029 writes to a row");
    // And therefore never touches the safe-update guard: turning a guard off
    // around statements that do not need it is how a session ends up
    // unguarded.
    assert.ok(!/SET SQL_SAFE_UPDATES/.test(SCHEMA.replace(/^\s*--.*$/gm, " ")),
        "029 touches SQL_SAFE_UPDATES for no reason");
    // The foreign key types are copied from 012, not guessed: a mismatch is
    // error 3780 and the whole CREATE fails, which is how 027 went wrong.
    assert.match(SCHEMA, /`conversation_id`\s+BIGINT UNSIGNED NOT NULL/);
    assert.match(SCHEMA, /`message_id`\s+BIGINT UNSIGNED NULL/);
});

test("030 adds a nullable column whose type matches ticket_id exactly", () => {
    const card = read("sql/handover/030_dchat_message_ticket_card.sql");
    assert.match(card, /ADD COLUMN `ticket_id` INT UNSIGNED NULL/);
    const ticket = read("sql/handover/027_dchat_ticket.sql");
    assert.match(ticket, /`ticket_id`\s+INT UNSIGNED NOT NULL AUTO_INCREMENT/);
    assert.ok(!/^\s*(UPDATE|DELETE)\s/im.test(card.replace(/^\s*--.*$/gm, " ")),
        "030 writes to a row");
    // Twice is safe: every ALTER is behind its own existence check.
    assert.match(card, /IF NOT EXISTS \(\s*SELECT 1 FROM information_schema\.COLUMNS/);
});

// ══ THE THREE THINGS FOUND BY USING IT, 28 DECEMBER EVENING ═════════════

test("it wakes at the moment, rather than every thirty seconds regardless", () => {
    // A message set for 6:48:00 arrived at 6:48:24, because a timer
    // happened to tick then. The person chose the minute; a drumbeat that
    // ignores it is the feature not working.
    assert.match(SWEEPER, /async function nextDueAt\(\)/);
    assert.match(SWEEPER, /SELECT MIN\(send_at_ms\) AS at FROM scheduled_message WHERE state = 'pending'/);
    assert.match(SWEEPER, /Math\.min\(heartbeatMs, Math\.max\(SOONEST_MS, at - Date\.now\(\)\)\)/);

    // The heartbeat is a ceiling on the sleep, not the schedule itself.
    const server = read("server.js");
    assert.match(server, /later\.start\(\{/);
    assert.ok(!/setInterval\(sweep, 30 \* 1000\)/.test(server),
        "the thirty second drumbeat is still there");

    // And something held just now re-plans at once rather than waiting for
    // the next beat.
    const routes = read("src/backend_routes/Scheduled_server.js");
    assert.equal((routes.match(/later\.wake\(\);/g) || []).length, 2,
        "holding one and moving one should both nudge the clock");
});

test("the sender's own strip is told the moment it goes, or fails", () => {
    // It went on offering Edit and Cancel on a message that had already
    // arrived in the room, until the page was reloaded.
    assert.match(SWEEPER, /tell\(row, "scheduled:sent"/);
    assert.match(SWEEPER, /tell\(row, "scheduled:failed"/);
    // ONLY the sender. Nobody else knows the row exists.
    assert.match(SWEEPER, /bus\.toMembers\(\[row\.sender_key\], event/);
    // And the payload is ids and a sentence this file wrote, never words
    // anybody typed.
    const fn = SWEEPER.slice(SWEEPER.indexOf("function tell("));
    assert.ok(!/body_text/.test(fn.slice(0, 600)), "the message text is on the wire");

    const page = read("src/chat/SendLater.js");
    assert.match(page, /socket\.on\("scheduled:sent", gone\)/);
    assert.match(page, /socket\.on\("scheduled:failed", gone\)/);
    assert.match(page, /socket\.off\("scheduled:sent", gone\)/);
    assert.match(page, /socket\.off\("scheduled:failed", gone\)/);
});

test("a voice note is sent once, not from inside a state update", () => {
    // One recording arrived as TWO identical players. The send was made
    // from inside a setLevels updater, and React calls an updater twice in
    // development on purpose, to catch exactly this.
    const rec = read("src/chat/VoiceRecorder.js");
    assert.match(rec, /send\(new Blob\(parts, \{ type \}\), type, ms, levelsRef\.current\.join\(""\)\)/);
    assert.ok(!/setLevels\(\(was\) => \{[\s\S]*?send\(/.test(rec),
        "the upload still happens inside a state updater, so it runs twice");
    // The bars are kept in a ref as well as in state, which is what lets
    // the stop handler read them without an updater.
    assert.match(rec, /const levelsRef = useRef\(\[\]\);/);
    assert.match(rec, /levelsRef\.current = \[\.\.\.levelsRef\.current, digit\];/);
});

// ── THE SMOKE STEPS FOR THIS ROUND ───────────────────────────────────────
//
//   1. Hold a message for two minutes from now in a direct message. Wait.
//      It arrives in the room, in both browsers, without a reload, and the
//      held list shows it gone.
//   2. The backend terminal prints a count and no constraint error. It
//      never prints the words, who they were for, or the time.
//   3. Message 1, held for 6:11 PM on 28 December and stuck since, goes out
//      on the first sweep after the restart.
//   4. Hold one, then have an admin take you out of that team before its
//      moment. It does not arrive. The held list shows it in red with
//      "You and they no longer share a workspace, so this was not sent."
//      and a Clear button that removes it.
//   5. That failed row is not tried again: the terminal says nothing more
//      about it on the next sweeps.
//   6. Hold one and cancel it before its moment. Nothing arrives.
//   7. Set one for a minute away and watch the clock. It arrives ON the
//      minute, not twenty seconds after it.
//   8. The moment it arrives, the strip above the box loses that row by
//      itself. No reload, and no Edit or Cancel on a message that has
//      already gone.
//   9. Record a voice note and send it. ONE player appears, in both
//      browsers. Record three in a row: three players, not six.
//  10. Run npm run test:sweeper. It proves the real sweep against the real
//      029 check, including that a message is posted exactly once when the
//      sweep runs three times.

test("the smoke steps for this round are written down", () => {
    const self = read("server/setup/__tests__/send_later.test.js");
    const steps = self.slice(self.indexOf("THE SMOKE STEPS"));
    for (const n of ["1.", "2.", "3.", "4.", "5.", "6.", "7.", "8.", "9.", "10."]) {
        assert.ok(steps.includes(n), `step ${n} is written`);
    }
});

test("the real sweep has a test of its own, and a way to run it", () => {
    const pkg = JSON.parse(read("package.json"));
    assert.equal(
        pkg.scripts["test:sweeper"],
        "node --test server/scheduled/__tests__/sweeper.dbtest.js"
    );

    const db = read("server/scheduled/__tests__/sweeper.dbtest.js");
    // It must use the real pool, not a fake, or it proves nothing.
    assert.match(db, /require\("\.\.\/\.\.\/\.\.\/config\/db"\)/);
    assert.match(db, /require\("\.\.\/sweeper"\)/);
    // And it must prove the CHECK is still there.
    assert.match(db, /ck_scheduled_state/);
    // Test rows only, cleaned up at both ends.
    assert.match(db, /const TAG = "TESTSWEEP"/);
    assert.match(db, /test\.before/);
    assert.match(db, /test\.after/);
    assert.ok(!/\.dbtest\.js/.test(JSON.stringify(pkg.scripts["test:server"])),
        "the database test runs as part of test:server");
});
