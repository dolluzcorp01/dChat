// ============================================================================
//  THE REST OF PHASE 4, READ RATHER THAN TRUSTED.
//
//  Four features, built in one stretch, and what each one could get wrong:
//
//    PEOPLE AND MY PROFILE. A client must be told who is on their team and
//    nothing else about them - no employee id, no email, no role. The hour
//    a "do not disturb" lasts must be decided by the server, or a browser
//    could ask for a week of it.
//
//    THE CTRL K SEARCH. The four filters must NARROW the wall and never
//    widen it, and every value they carry must be bound as a parameter.
//
//    THE UNREAD EMAIL. It must say nothing - not the words, not the sender,
//    not the room - must respect a muted room, and must be sent once.
//
//    VOICE NOTES. The recording formats must stay out of the admin's file
//    types list, a recording must be judged by its own limits, a played
//    tick must reach only people who may read the note, and played must
//    never be written by merely seeing a message.
//
//  READ, NOT RUN. Nothing here touches a database or a microphone: these
//  are about the shape of the code, and the shape is what the privacy rules
//  are written against.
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

// A file with its // comment lines taken out. A sentence in a comment
// saying what is deliberately absent must not satisfy a test looking for
// the thing itself.
const code = (text) => text
    .split("\n")
    .filter((line) => !/^\s*(\/\/|--)/.test(line))
    .join("\n");

const PEOPLE = read("src/backend_routes/People_server.js");
const PREF = read("src/backend_routes/utils/person_pref.js");
const SEARCH = read("src/backend_routes/Search_server.js");
const UNREAD = read("server/scheduled/unread.js");
const MAILER = read("src/backend_routes/utils/mailer.js");
const INSPECT = read("server/files/inspect.js");
const ATTACH = read("src/backend_routes/Attachments_server.js");
const FILES = read("src/backend_routes/Files_server.js");
const MESSAGES = read("src/backend_routes/Messages_server.js");
const SQL_031 = read("sql/handover/031_dchat_unread_told.sql");
const SQL_032 = read("sql/handover/032_dchat_voice_note.sql");

// ══ PEOPLE, AND MY PROFILE ═══════════════════════════════════════════════

test("a client is sent a dot and a name, never an id, an email or a role", () => {
    // The three staff-only fields are inside one conditional spread, so
    // there is a single place that decides and not three.
    assert.match(PEOPLE, /toStaff\s*\?\s*\{/);
    const block = PEOPLE.slice(PEOPLE.indexOf("...(toStaff"));
    const spread = block.slice(0, block.indexOf("}\n"));
    for (const field of ["id:", "email:", "role:"]) {
        assert.ok(spread.includes(field), `${field} is not behind the staff check`);
    }
});

test("the people list is built from this person's own workspaces", () => {
    // req.teams, which verifyJWT fills from the database, and never a team
    // id from the query string.
    assert.match(PEOPLE, /req\.teams/);
    assert.ok(!/req\.query\.team/.test(code(PEOPLE)),
        "a team is being taken from the address bar");
});

test("the do-not-disturb hour is set by the server, not asked for", () => {
    // A browser says "do not disturb"; the server says for how long. The
    // only place the moment is worked out is here, from Date.now().
    assert.match(PEOPLE, /dnd_until_ms.*Date\.now\(\) \+ DND_MS/s);
    assert.ok(!/body\.dnd_until_ms/.test(code(PEOPLE)),
        "the browser is allowed to name the moment its quiet hour ends");
});

test("a status message is trimmed to its limit rather than refused", () => {
    assert.match(PREF, /status_message/);
    assert.match(PREF, /max:\s*80/);
});

test("the three notification switches default to on", () => {
    // Which is what the screen shows somebody who has never opened the
    // profile panel. A fallback of off would mean the screen said one thing
    // and the server did another.
    for (const key of ["notify_browser", "notify_unread_email", "notify_escalations"]) {
        const at = PREF.indexOf(key);
        assert.ok(at > 0, `${key} is not a known preference`);
        const block = PREF.slice(at, at + 200);
        assert.match(block, /fallback:\s*true/);
    }
});

test("a dot is never a report of how long somebody has been away", () => {
    // Three dots and no fourth. Offline draws nothing, deliberately: a grey
    // dot invites "last seen a while ago", which dChat does not know.
    const avatar = read("src/chat/Avatar.js");
    assert.match(avatar, /DOT_LABEL = \{ online: "Online", away: "Away", dnd: "Do not disturb" \}/);
    assert.ok(!/offline:/.test(avatar), "offline has been given a dot");
});

// ══ THE CTRL K SEARCH ════════════════════════════════════════════════════

test("the wall is built before the search runs, and the filters only narrow it", () => {
    // The conversation list first, the query restricted to those ids, and
    // every filter an extra AND on top. A filter that could replace the
    // wall would be a filter that leaks.
    assert.match(SEARCH, /conv\.listConversations\(req\.actor, req\.teams\)/);
    assert.match(SEARCH, /m\.conversation_id IN \(\?\)/);
    assert.match(SEARCH, /\$\{narrow\}/);
    assert.match(SEARCH, /`AND \$\{filters\.clauses\.join\(" AND "\)\}`/);
});

test("every filter value is bound, never pasted into the SQL", () => {
    const block = SEARCH.slice(SEARCH.indexOf("function filtersOf"));
    const body = block.slice(0, block.indexOf("\n}"));
    // Each clause is a fixed string this file wrote; each value goes into
    // params. There is no template literal carrying a query value.
    assert.ok(!/clauses\.push\(`[^`]*\$\{/.test(body),
        "a filter is building SQL out of something somebody typed");
    assert.match(body, /params\.push\(from\)/);
    assert.match(body, /params\.push\(Math\.min\(days, MAX_DAYS\)\)/);
});

test("the time window is a number of days, clamped, and read on the server", () => {
    assert.match(SEARCH, /DATE_SUB\(NOW\(\), INTERVAL \? DAY\)/);
    assert.match(SEARCH, /MAX_DAYS/);
});

test("nothing about a search is logged", () => {
    // Not the query, not the hits, not the counts. A search term in this
    // business can be a patient's name.
    const logs = code(SEARCH).match(/console\.(log|error)\([^)]*\)/g) || [];
    for (const line of logs) {
        assert.ok(!/raw|words|boolean|q\b/.test(line), `a log line carries the query: ${line}`);
    }
});

// ══ THE UNREAD EMAIL ═════════════════════════════════════════════════════

test("the unread email says nothing but that there is something to read", () => {
    const at = MAILER.indexOf("chat_unread: {");
    assert.ok(at > 0, "there is no unread template");
    const block = MAILER.slice(at, MAILER.indexOf("\n    },", at));
    const built = block.slice(block.indexOf("build:"));
    // The only thing it is handed is a first name and the app's address.
    assert.match(built, /build: \(\{ firstName, appUrl \}\)/);
    const forbidden = ["sender", "room", "conversation", "body", "count", "snippet"];
    for (const word of forbidden) {
        assert.ok(!built.includes(word), `the unread email carries the ${word}`);
    }
});

test("a muted room, a room set to no notifications, and a room somebody left are all quiet", () => {
    assert.match(UNREAD, /cm\.muted_until IS NULL OR cm\.muted_until < \?/);
    assert.match(UNREAD, /cm\.notify_pref <> 'none'/);
    assert.match(UNREAD, /cm\.removed_time IS NULL/);
});

test("only a direct message or a mention is emailed about", () => {
    // Not every unread message in every channel: the switch says "a mention
    // or DM" and a busy workspace would otherwise email somebody all day.
    assert.match(UNREAD, /c\.kind = 'dm'/);
    assert.match(UNREAD, /mn\.mention_key IN \(cm\.member_key, '@channel', '@here'\)/);
});

test("fifteen minutes is measured on the server, from when the message was sent", () => {
    assert.match(UNREAD, /QUIET_MINUTES = 15/);
    assert.match(UNREAD, /m\.created_time < DATE_SUB\(\?, INTERVAL \? MINUTE\)/);
});

test("the mark goes down before the email, and repeats its condition", () => {
    const block = UNREAD.slice(UNREAD.indexOf("for (const key of wanted)"));
    const mark = block.indexOf("UPDATE conversation_member");
    const mail = block.indexOf("sendTemplate");
    assert.ok(mark > 0 && mail > mark, "the email is sent before the mark goes down");
    assert.match(block, /IFNULL\(unread_told_message_id, 0\) < \?/);
});

test("an address is matched to a person by key, never by position", () => {
    // addressesFor reads two directories and leaves out anybody who has
    // been deactivated, so a list read by index would shift everybody after
    // them onto the wrong address.
    assert.match(UNREAD, /new Map\(\s*\(await notify\.addressesFor\(wanted\)\)\.map\(\(a\) => \[a\.key, a\]\)/s);
    assert.match(UNREAD, /addresses\.get\(key\)/);
});

test("the unread sweep logs a count and nothing else", () => {
    const logs = code(UNREAD).match(/console\.(log|error)\([^)]*\)/g) || [];
    for (const line of logs) {
        assert.ok(!/member_key|email|conversation_id|body/.test(line),
            `a log line carries who or where: ${line}`);
    }
});

// ══ VOICE NOTES ══════════════════════════════════════════════════════════

test("a recording format can never be reached from the admin's file types list", () => {
    // An admin who wrote "webm" in the allowed file types would otherwise
    // be allowing video uploads without meaning to.
    assert.match(INSPECT, /if \(name && !FORMATS\[name\]\.voice\) out\.add\(name\)/);
    const inspect = require("../../files/inspect");
    assert.deepStrictEqual([...inspect.allowedFrom("pdf, webm, m4a, ogg")], ["pdf"]);
});

test("all three browser recording formats are known, by their own bytes", () => {
    const inspect = require("../../files/inspect");
    assert.deepStrictEqual([...inspect.VOICE_KINDS].sort(), ["m4a", "ogg", "webm"]);
    // EBML, OggS and ftyp. A magic-byte check, like every other format.
    assert.match(INSPECT, /1a45dfa3/);
    assert.match(INSPECT, /4f676753/);
});

test("a recording is judged by the voice limits, not by the file setting", () => {
    // Five minutes and 10 MB, from sir's screen. The file setting is 25 MB
    // and the smaller one wins for a recording.
    assert.match(ATTACH, /VOICE_MAX_MS = 5 \* 60 \* 1000/);
    assert.match(ATTACH, /VOICE_MAX_BYTES = 10 \* 1024 \* 1024/);
    const block = ATTACH.slice(ATTACH.indexOf('byConversation.post("/voice"'));
    const route = block.slice(0, block.indexOf("\n});"));
    assert.match(route, /allowed: inspect\.VOICE_KINDS/);
    assert.match(route, /maxBytes: VOICE_MAX_BYTES/);
});

test("a claimed duration is capped rather than believed", () => {
    assert.match(ATTACH, /Math\.min\(asked, VOICE_MAX_MS\)/);
});

test("a recording goes through the same conversation door as everything else", () => {
    const block = ATTACH.slice(ATTACH.indexOf('byConversation.post("/voice"'));
    const route = block.slice(0, block.indexOf("\n});"));
    assert.match(route, /conv\.loadConversation\(req\.params\.id, req\.actor, req\.teams\)/);
    assert.match(route, /conv\.can\(conversation, req\.actor\)/);
    assert.match(route, /rights\.post/);
});

test("played is its own tick and is never written by reading a conversation", () => {
    assert.match(SQL_032, /CREATE TABLE IF NOT EXISTS `attachment_play`/);
    const messages = read("src/backend_routes/Messages_server.js");
    assert.ok(!/attachment_play/.test(code(messages).replace(/playedOn/g, "")),
        "the messages routes write a played tick");
    // The one route that writes one is the one a play calls.
    assert.match(ATTACH, /byId\.post\("\/:id\/played"/);
    assert.match(ATTACH, /INSERT IGNORE INTO attachment_play/);
});

test("listening to your own recording is not a played tick", () => {
    const block = ATTACH.slice(ATTACH.indexOf('byId.post("/:id/played"'));
    assert.match(block, /if \(row\.uploaded_by !== me\)/);
});

test("a played tick reaches only the people who may read the note", () => {
    const block = ATTACH.slice(ATTACH.indexOf('byId.post("/:id/played"'));
    assert.match(block, /msg\.audienceOf\(row\.conversation_id\)/);
    assert.match(block, /bus\.toMembers\(audience, "attachment:played"/);
});

test("an unreachable note answers not found, not not allowed", () => {
    const block = ATTACH.slice(ATTACH.indexOf('byId.post("/:id/played"'));
    assert.match(block, /if \(!found\) return res\.status\(404\)\.json\(\{ message: NOT_FOUND \}\)/);
});

test("a voice note is not listed on the Files page", () => {
    assert.match(FILES, /"a\.is_voice = 0"/);
});

test("no log line about a recording carries the room or the person", () => {
    const block = ATTACH.slice(ATTACH.indexOf('byConversation.post("/voice"'));
    const route = block.slice(0, block.indexOf("\n});"));
    const logs = code(route).match(/console\.(log|error)\([^)]*\)/g) || [];
    for (const line of logs) {
        assert.ok(!/conversation|me\b|original_name/.test(line),
            `a log line carries who or where: ${line}`);
    }
});

// ══ PINNED AND SAVED, SIR'S ANSWER OF 25 DECEMBER ════════════════════════

test("the saved list is scoped to the rooms this person may read today", () => {
    // THE ONE THING THIS ROUTE COULD GET WRONG. A message saved in a room
    // somebody has since left must not come back: the list is built from
    // the conversation list, exactly as search is, and not from what they
    // could read on the day they saved it.
    const block = MESSAGES.slice(MESSAGES.indexOf('byMessage.get("/saved"'));
    const route = block.slice(0, block.indexOf("\n});"));
    assert.match(route, /conv\.listConversations\(req\.actor, req\.teams\)/);
    assert.match(route, /m\.conversation_id IN \(\?\)/);
    // And it is private: the only person's key in the WHERE is their own.
    assert.match(route, /s\.member_key = \?/);
});

test("the saved route is declared before the /:id middleware, or it can never run", () => {
    // Express matches in the order things are declared. Declared after,
    // every request for it would arrive as a request for a message called
    // "saved" and answer "not found" for ever.
    const saved = MESSAGES.indexOf('byMessage.get("/saved"');
    const middleware = MESSAGES.indexOf('byMessage.use("/:id"');
    assert.ok(saved > 0 && middleware > 0, "one of the two is missing");
    assert.ok(saved < middleware, "the saved route is behind the /:id middleware");
});

test("the pinned strip is read through the same door the conversation is", () => {
    const block = MESSAGES.slice(MESSAGES.indexOf('byConversation.get("/pins"'));
    const route = block.slice(0, block.indexOf("\n});"));
    assert.match(route, /conv\.loadConversation\(req\.params\.id, req\.actor, req\.teams\)/);
    assert.match(route, /res\.status\(404\)/);
    // A pin taken down, and a message deleted, are both off the strip.
    assert.match(route, /p\.unpinned_time IS NULL/);
    assert.match(route, /m\.deleted_time IS NULL/);
});

test("a pin belongs to the room and a save belongs to one person", () => {
    // Which is why one is read per conversation and the other per person,
    // and why unsaving deletes its row while unpinning is soft.
    assert.match(MESSAGES, /byConversation\.get\("\/pins"/);
    assert.match(MESSAGES, /byMessage\.get\("\/saved"/);
    assert.match(MESSAGES, /DELETE FROM message_saved WHERE message_id = \? AND member_key = \?/);
    assert.match(MESSAGES, /SET unpinned_time = NOW\(3\), unpinned_by = \?/);
});

// ══ THE PHONE BOTTOM BAR, SIR'S ANSWER OF 25 DECEMBER ════════════════════

test("the phone bar is a named list, not the first four of the rail", () => {
    // It used to be a slice, so the rail's order decided the phone's:
    // moving Escalations down on 22 December silently pushed it off the
    // bottom bar and nobody noticed.
    const shell = read("src/AppShell.js");
    assert.match(shell, /PHONE_BAR = \["chats", "tickets", "escalations", "files"\]/);
    assert.ok(!/visible\.slice\(0, PHONE_TABS\)/.test(shell),
        "the phone bar is still a slice of the rail");
});

test("everything not in the bar is inside Me, and nothing is lost", () => {
    const shell = read("src/AppShell.js");
    // The overflow is the complement of the bar, so an entry can never be
    // in neither.
    assert.match(shell, /visible\.filter\(\(d\) => !PHONE_BAR\.includes\(d\.key\)\)/);
    assert.match(shell, /labelled && <span className="dz-rail-label">Me<\/span>/);
});

// ══ THE TWO HANDOVER FILES ═══════════════════════════════════════════════

test("031 and 032 are safe to run twice and touch no existing row", () => {
    for (const [name, sql] of [["031", SQL_031], ["032", SQL_032]]) {
        assert.ok(!/^\s*(UPDATE|DELETE)\s/im.test(code(sql)),
            `${name} writes to an existing row`);
        // Which is also why neither touches the safe update guard.
        assert.ok(!/SQL_SAFE_UPDATES/.test(code(sql)),
            `${name} turns the safe update guard off with nothing to guard`);
        assert.match(sql, /information_schema/);
    }
});

test("both files stop if they are run out of order", () => {
    assert.match(SQL_031, /zz_handover_check_031/);
    assert.match(SQL_031, /Run 012 first/);
    assert.match(SQL_032, /zz_handover_check_032/);
    assert.match(SQL_032, /Run 015 first/);
});

test("the played table's key matches the attachment it points at", () => {
    // Error 3780 is what a BIGINT UNSIGNED parent and an INT UNSIGNED child
    // get, and it is the one mistake handover 027 already made once.
    assert.match(SQL_032, /`attachment_id`\s+BIGINT UNSIGNED NOT NULL/);
    assert.match(SQL_032, /REFERENCES `message_attachment` \(`attachment_id`\)/);
    assert.match(SQL_032, /ON DELETE CASCADE/);
});

test("one row per person per note is enforced by the database", () => {
    assert.match(SQL_032, /UNIQUE KEY `uq_attachment_play` \(`attachment_id`, `member_key`\)/);
});

test("the transcript column is reserved and nothing writes to it", () => {
    assert.match(SQL_032, /`transcript` MEDIUMTEXT NULL/);
    const messages = read("src/backend_routes/Messages_server.js");
    assert.ok(!/transcript/.test(code(messages)), "something writes a transcript already");
});
