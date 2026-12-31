// ============================================================================
//  ONE TEAM CHAT PER TEAM, AND NO CHANNELS ANYWHERE.
//
//  WHAT THIS REPLACED. There was a channels.test.js here, holding the rule
//  that every workspace was born with # general and # daily-updates and that
//  everybody in the workspace was in every one of its channels. Pavithran
//  built that, tested it and decided against it on 28 December: two rooms
//  nobody asked for, both empty, on every new workspace.
//
//  THE RULE NOW. A team has exactly ONE room. It carries the team's own
//  name, everybody in the team is in it, nobody else is, and nobody can
//  leave it or rename it from inside dChat. Renaming the team renames it,
//  archiving the team closes it, reopening the team opens it again.
//
//  READ, NOT RUN. Nothing here touches a database: these are about the
//  shape of the code, and the shape is what the rule is written against.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

// utils/team_chat only touches the database inside its functions, so
// requiring it and calling the pure ones is safe with no MySQL anywhere.
const teamChat = require("../../../src/backend_routes/utils/team_chat");

// ── 1. The room is the team ──────────────────────────────────────────────

test("a team chat is named after its team, and never left nameless", () => {
    assert.equal(teamChat.teamChatName("Team meeting"), "Team meeting");
    // Not lower cased and not hyphenated: this is a team's name as somebody
    // typed it in dAdmin, and it has to read the same in both places.
    assert.equal(teamChat.teamChatName("  Daily Standup  "), "Daily Standup");
    assert.equal(teamChat.teamChatName("x".repeat(200)).length, 120);
    // A nameless room in a chat list is a row nobody can tell apart.
    assert.equal(teamChat.teamChatName(""), "Team chat");
    assert.equal(teamChat.teamChatName(null), "Team chat");
});

test("it is a group, private, marked, and found by its marker", () => {
    const src = read("src/backend_routes/utils/team_chat.js");

    // A GROUP, not a channel: there is one of them and it is the team, so
    // it is a private room with a name and a member list.
    assert.match(src, /VALUES \(\?, 'group', \?, 1, 1, \?\)/);
    // Found by the marker, never by the name: a team renamed between two
    // calls is still the same room.
    const find = src.slice(src.indexOf("async function findTeamChat"));
    assert.match(find.slice(0, find.indexOf("\n}")), /is_team_chat = 1/);
    assert.ok(!/name = \?/.test(find.slice(0, find.indexOf("\n}"))),
        "the team's room is looked up by its name");
});

test("the room follows the team: renamed, closed, reopened", () => {
    const src = read("src/backend_routes/utils/team_chat.js");
    const fn = src.slice(src.indexOf("async function ensureTeamChat"));

    assert.match(fn, /SET name = \?/, "a renamed team leaves the chat on the old name");
    assert.match(fn, /SET archived_time = NOW\(3\)/, "an archived team leaves its chat open");
    assert.match(fn, /archived_time = NULL/, "a reopened team leaves its chat closed");
    // And the people are put back in step by the same call, so no caller
    // has to remember a second one.
    assert.match(fn, /syncRoomMembers/);
});

test("nothing is ever deleted: a removal is a timestamp", () => {
    const src = read("src/backend_routes/utils/team_chat.js");
    assert.ok(!/DELETE FROM/i.test(src), "a team chat helper deletes a row outright");
    assert.match(src, /removed_time = NOW\(3\)/);
});

// ── 2. The membership is kept true, not set once ─────────────────────────

test("the sync adds and removes, and covers the old channels too", () => {
    const src = read("src/backend_routes/utils/team_chat.js");
    const fn = src.slice(src.indexOf("async function syncRoomMembers"));

    // The removing half is the one carrying the privacy promise.
    assert.match(fn, /NOT EXISTS/);
    assert.match(fn, /ON DUPLICATE KEY UPDATE[\s\S]{0,80}removed_time = NULL/);
    // The channels that already exist are kept in step as well, or a room
    // people have history in would drift.
    assert.match(fn, /is_team_chat = 1 OR kind = 'channel'/);
});

test("every path that moves a team membership reaches the room", () => {
    const src = read("src/backend_routes/Setup_server.js");

    // Eight of them, and missing any one would let the team chat drift into
    // being a list of who was in the team last Tuesday.
    //
    //   topUpAdmins    the Include switch going on, and the routine top-up
    //   dropAutoAdded  the Include switch going off
    //   POST teams     the team is created, so the room is
    //   PATCH teams    renamed, archived or reopened
    //   POST members   somebody added by hand
    //   DELETE member  somebody removed by hand
    //   createInvite   an invite that named a team puts them in it
    //   POST users     a client user added straight into a team
    const calls = (src.match(/teamChat\.(syncRoomMembers|ensureTeamChat)\(/g) || []).length;
    assert.equal(calls, 8,
        "a path that changes a team or who is in it does not reach its room");

    for (const where of ["async function topUpAdmins", "async function dropAutoAdded"]) {
        const fn = src.slice(src.indexOf(where));
        assert.match(fn.slice(0, fn.indexOf("\n}")), /syncRoomMembers/,
            `${where} does not reach the team's room`);
    }
});

// ── 2b. The screen hears about it without a reload ───────────────────────

test("a membership change is told to the person at once", () => {
    const src = read("src/backend_routes/Setup_server.js");

    // dAdmin cannot reach a dChat browser, and the socket sweep takes up to
    // a minute. That is right for access being taken away and far too slow
    // for being given something: somebody added to a team sat looking at
    // "You are not in a team yet" until they reloaded.
    const fn = src.slice(src.indexOf("function tellTeamsMoved"));
    assert.match(fn.slice(0, fn.indexOf("\n}")), /bus\.toMembers/);
    assert.match(fn.slice(0, fn.indexOf("\n}")), /session:teams/);

    // Added, removed, and invited straight into a team.
    assert.ok((src.match(/tellTeamsMoved\(/g) || []).length >= 4,
        "a path that moves somebody's teams does not tell them");

    // BEST EFFORT. It carries no detail of what changed, so the browser
    // has to ask the server, which is the only thing allowed to decide
    // what that person may see.
    assert.match(fn.slice(0, fn.indexOf("\n}")), /catch \(e\)/);
});

test("the chat list re-reads itself when its teams move", () => {
    const src = read("src/chat/Chats.js");
    // The handler does two things now: the list, and whether this person
    // may invite, which moves with the same event and used to be asked
    // once and remembered for ever. See the check below this one.
    assert.match(src, /const onTeams = \(\) => \{[\s\S]{0,400}?loadList\(\);/);
    assert.match(src, /socket\.on\("session:teams", onTeams\)/);
    assert.match(src, /socket\.off\("session:teams", onTeams\)/,
        "the listener is never taken off again");
});

// ── "CAN INVITE" IS NEWS, NOT A FACT TO REMEMBER ─────────────────────────
//
//  Found by testing on 31 December. A client lead with the chat open saw
//  no "Invite people" item after an admin ticked the box in dAdmin, and
//  no amount of waiting changed it: the menu asked the server once per
//  team and kept the answer for the life of the page. Only F5 helped,
//  while every other change an admin makes shows in three or four
//  seconds. The server was already announcing it - Setup_server calls
//  tellTeamsMoved the moment the tick is saved - so the fix was to stop
//  remembering, not to announce anything new.
test("whether somebody may invite is asked again when their teams move", () => {
    const src = read("src/chat/Chats.js");

    // The answer is no longer kept for ever: nothing short-circuits the
    // ask on the grounds that this team has been asked about before.
    assert.ok(!/hasOwnProperty\.call\(mayInvite, openTeamId\)/.test(src),
        "the invite answer is cached again and will go stale");

    // The same event that re-reads the list throws the answer away.
    assert.match(src, /setInviteEpoch\(\(n\) => n \+ 1\)/);
    assert.match(src, /\}, \[viewer\.kind, openTeamId, inviteEpoch\]\);/,
        "the effect does not re-run when the answer is thrown away");

    // And the backup, for an event that never arrived.
    assert.match(src, /useRefetchOnFocus\(\(\) => \{[\s\S]{0,300}?setInviteEpoch/);
});

// ── 3. Nobody makes a room inside dChat, and nobody runs the team chat ───

test("the conversation create route offers two kinds and refuses the third", () => {
    const src = read("src/backend_routes/Conversations_server.js");

    assert.match(src, /kind === "channel"[\s\S]{0,200}dAdmin/);
    // Exactly the two tabs on F1 page 3.
    assert.match(src, /\["group", "dm"\]\.includes\(kind\)/);
    assert.ok(!/\["channel", "group", "dm"\]/.test(src),
        "a channel can still be created from inside dChat");
});

test("the team chat grants nothing in dChat, not even leaving", () => {
    const conv = require("../../../src/backend_routes/utils/conversations");
    const row = {
        kind: "group", is_team_chat: 1, is_private: 1,
        conv_member_id: 1, role: "owner", archived_time: null, team_status: "active",
    };
    const rights = conv.can(row, { kind: "employee", emp_id: "DZIND002" });

    assert.equal(rights.post, true);
    for (const what of ["rename", "archive", "manageMembers", "addMembers", "leave"]) {
        assert.equal(rights[what], false, `the team chat still grants ${what} inside dChat`);
    }
});

test("an archived team's chat is read-only, however it was archived", () => {
    const conv = require("../../../src/backend_routes/utils/conversations");
    const base = { kind: "group", is_team_chat: 1, is_private: 1, conv_member_id: 1 };

    // The room's own flag.
    assert.equal(conv.can({ ...base, archived_time: "2026-12-28" }, {}).post, false);
    // And the team's status, in case the room's flag has not caught up.
    assert.equal(conv.can({ ...base, team_status: "archived" }, {}).post, false);
    // Somebody who is not a member of it cannot post either.
    assert.equal(conv.can({ ...base, conv_member_id: null }, {}).post, false);
});

// ── 4. Channels are over ─────────────────────────────────────────────────

test("nothing anywhere creates a channel", () => {
    const setup = read("src/backend_routes/Setup_server.js");

    for (const gone of [
        'router.get("/teams/:id/channels"',
        'router.post("/teams/:id/channels"',
        'router.delete("/teams/:id/channels/:conversationId"',
        "mayCreateChannels",
        "createChannel",
        "STARTER_CHANNELS",
    ]) {
        assert.ok(!setup.includes(gone), `${gone} is still in the setup routes`);
    }

    // And the helper file that held them is gone rather than left unused.
    assert.ok(!fs.existsSync(path.join(ROOT, "src/backend_routes/utils/channels.js")),
        "utils/channels.js is still there to be called");
});

test("the team create route makes one room and ignores a starter list", () => {
    const src = read("src/backend_routes/Setup_server.js");
    const at = src.indexOf('router.post("/teams"');
    const body = src.slice(at, src.indexOf('router.patch("/teams/:id"', at));

    assert.match(body, /teamChat\.ensureTeamChat/);
    // An old browser tab still holding the removed form must not be able to
    // make rooms by naming them, so the body's list is read by nobody.
    const live = body.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.ok(!/starter_channels/.test(live),
        "a starter_channels list in the request body is still obeyed");
});

test("\"Who can create channels\" is retired on both sides", () => {
    const settings = require("../../../src/backend_routes/utils/settings");
    assert.equal(settings.DEFAULTS.channel_creators, undefined,
        "a setting that can only answer a question nobody can ask is still there");
    assert.ok(!read("src/backend_routes/utils/settings.js").includes('channel_creators: ['),
        "the setting still has a label");
});

// ── 5. Handover 036 ──────────────────────────────────────────────────────

test("036 adds the marker, holds one room per team, and backfills", () => {
    const sql = read("sql/handover/036_dchat_team_chat.sql");

    assert.match(sql, /is_team_chat/);
    assert.match(sql, /DEFAULT 0/, "every existing room would become a team chat");
    // One per team, held by the database rather than hoped for in the code.
    assert.match(sql, /GENERATED ALWAYS AS \(IF\(`is_team_chat` = 1, `team_id`, NULL\)\) STORED/);
    assert.match(sql, /UNIQUE KEY `uq_conversation_team_chat`/);

    // A room for every team that has none, and its people in it.
    assert.match(sql, /INSERT INTO `conversation`/);
    assert.match(sql, /INSERT INTO `conversation_member`/);
    assert.match(sql, /ON DUPLICATE KEY UPDATE `removed_time` = NULL/);

    // The one UPDATE is guarded, and the guard is put back.
    assert.equal((sql.match(/^UPDATE /gm) || []).length, 1, "more than one UPDATE to guard");
    assert.match(sql, /SET\s+@\w+\s*=\s*@@SQL_SAFE_UPDATES/);
    assert.match(sql, /SET SQL_SAFE_UPDATES = 0/);
    assert.match(sql, /SET SQL_SAFE_UPDATES = @\w+/);

    // Nothing is deleted and no existing channel is touched.
    assert.ok(!/DELETE FROM/i.test(sql), "the file deletes something");
    assert.ok(!/kind = 'channel'/.test(sql), "the file reaches into the old channels");
});
