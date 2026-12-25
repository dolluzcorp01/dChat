// ============================================================================
//  A CHANNEL BELONGS TO THE WORKSPACE, 25 December 2026.
//
//  WHERE THE RULE CAME FROM. The screen audit on 25 December found channels
//  all over sir's PDFs - the chat list on F1 page 2, the Shared in column on
//  page 4, the search results on page 7, the workspace cards and the Create
//  workspace form on F2 page 6, the audit log on F2 page 7, "Who can create
//  channels" on F2 page 9 - and not one control anywhere that lets a person
//  make one. The New chat dialog on F1 page 3 has two tabs, Direct message
//  and Group.
//
//  Read together those say a channel is part of the WORKSPACE rather than
//  something a user runs. Sir settled it that way:
//
//    - Channels are created in dAdmin, with the workspace. The Create
//      workspace form ticks "# general" and "# daily-updates".
//    - A workspace card shows its channel count.
//    - Who may create one follows the "Who can create channels" setting.
//    - Every member of a workspace is in all of its channels, new members
//      included, and nobody can leave one.
//    - Nobody creates a channel inside dChat, ever.
//
//  WHAT THIS FILE GUARDS. The membership half mostly, because that is the
//  half with a privacy promise in it: out of the workspace is out of its
//  channels, in the same breath, in both directions.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

// utils/channels only touches the database inside its functions, so
// requiring it and calling the pure ones is safe with no MySQL anywhere.
const channels = require("../../../src/backend_routes/utils/channels");

// ── 1. The two the form ticks ────────────────────────────────────────────

test("the starter channels are the two on sir's Create workspace form", () => {
    assert.deepEqual([...channels.STARTER_CHANNELS], ["general", "daily-updates"]);
});

test("the hash is decoration and is never stored", () => {
    // It is how a channel is written on every screen and it is not part of
    // the name. Stored, it would turn up in search results, in exports, and
    // in the middle of "# # general" the first time somebody typed one.
    assert.equal(channels.cleanChannelName("# general"), "general");
    assert.equal(channels.cleanChannelName("###general"), "general");
});

test("two spellings of one channel are one channel", () => {
    // Which is what makes the name clash check mean anything: without this,
    // "Daily Updates" and "daily-updates" would be two rooms with one name
    // on the screen.
    assert.equal(channels.cleanChannelName("Daily Updates"), "daily-updates");
    assert.equal(channels.cleanChannelName("  DAILY   updates  "), "daily-updates");
    assert.equal(channels.cleanChannelName("daily-updates"), "daily-updates");
});

test("a name that is nothing but punctuation is no name at all", () => {
    for (const bad of ["", "   ", "#", "###", "---", null, undefined]) {
        assert.equal(channels.cleanChannelName(bad), null, `"${bad}" was accepted as a name`);
    }
});

test("a very long name is cut rather than refused", () => {
    const name = channels.cleanChannelName("x".repeat(200));
    assert.equal(name.length, 60);
});

// ── 2. Everybody in the workspace, and only them ─────────────────────────

test("the sync adds the workspace's people and removes everybody else", () => {
    const src = read("src/backend_routes/utils/channels.js");
    const fn = src.slice(src.indexOf("async function syncChannelMembers"));
    const body = fn.slice(0, fn.indexOf("\nasync function"));

    // Adding: every live member of the workspace, into every live channel.
    assert.match(body, /INSERT INTO conversation_member/);
    assert.match(body, /JOIN team_member tm/);
    assert.match(body, /tm\.removed_time IS NULL/);

    // Re-adding somebody who was removed clears the removal rather than
    // making a second row. The unique key is what makes that work.
    assert.match(body, /ON DUPLICATE KEY UPDATE/);

    // Removing: anybody in a channel who is no longer in the workspace.
    // THIS IS THE HALF WITH THE PRIVACY PROMISE IN IT.
    assert.match(body, /UPDATE conversation_member cm/);
    assert.match(body, /NOT EXISTS/);
    assert.match(body, /SELECT 1 FROM team_member tm/);
});

test("nothing is ever deleted, only marked removed", () => {
    const src = read("src/backend_routes/utils/channels.js");
    assert.ok(!/\bDELETE\s+FROM\b/i.test(src),
        "a channel helper deletes a row outright");
    assert.match(src, /removed_time = NOW\(3\)/);
    // And taking a channel away is archiving it, so the messages stay.
    const archive = src.slice(src.indexOf("async function archiveChannel"));
    assert.match(archive, /archived_time = NOW\(3\)/);
    assert.ok(!/deleted_time = NOW/.test(archive),
        "archiving a channel deletes it instead");
});

test("every path that moves a workspace membership reaches the channels", () => {
    const src = read("src/backend_routes/Setup_server.js");

    // Four of them, and missing any one would let a channel drift into
    // being a list of who was in the workspace last Tuesday.
    //
    //   topUpAdmins    the Include switch going on, and the routine top-up
    //   dropAutoAdded  the Include switch going off
    //   POST members   somebody added by hand
    //   DELETE member  somebody removed by hand
    const calls = (src.match(/channels\.syncChannelMembers\(/g) || []).length;
    assert.equal(calls, 4,
        "a path that changes who is in a workspace does not reach its channels");

    for (const where of ["async function topUpAdmins", "async function dropAutoAdded"]) {
        const fn = src.slice(src.indexOf(where));
        assert.match(fn.slice(0, fn.indexOf("\n}")), /syncChannelMembers/,
            `${where} does not reach the channels`);
    }
});

// ── 3. Nobody makes a channel inside dChat ───────────────────────────────

test("the conversation create route offers two kinds and refuses the third", () => {
    const src = read("src/backend_routes/Conversations_server.js");

    // The refusal comes first and says where a channel comes from.
    assert.match(src, /kind === "channel"[\s\S]{0,200}dAdmin/);
    // And the list of what is left holds exactly the two tabs on F1 page 3.
    assert.match(src, /\["group", "dm"\]\.includes\(kind\)/);
    assert.ok(!/\["channel", "group", "dm"\]/.test(src),
        "a channel can still be created from inside dChat");
});

test("a channel grants nothing in dChat, not even leaving", () => {
    const conv = require("../../../src/backend_routes/utils/conversations");
    const row = { kind: "channel", is_private: 0, conv_member_id: 1, role: "owner", archived_time: null };
    const rights = conv.can(row, { kind: "employee", emp_id: "DZIND002" });

    assert.equal(rights.post, true);
    for (const what of ["rename", "archive", "manageMembers", "addMembers", "leave"]) {
        assert.equal(rights[what], false, `a channel still grants ${what} inside dChat`);
    }
});

// ── 4. Who may make one ──────────────────────────────────────────────────

test("\"Who can create channels\" exists, has a safe default and is read", () => {
    const settings = require("../../../src/backend_routes/utils/settings");
    assert.equal(settings.DEFAULTS.channel_creators, "admins",
        "the default no longer matches the words on F2 page 9");

    const src = read("src/backend_routes/Setup_server.js");
    // Read, not merely stored. A setting drawn on a screen and ignored is
    // worse than one that is not there.
    assert.match(src, /getSetting\("channel_creators"\)/);
    // A Super admin always may, whatever it says.
    assert.match(src, /if \(req\.setupScope\.all\) return true;/);
});

test("the three channel routes all ask the same question first", () => {
    const src = read("src/backend_routes/Setup_server.js");
    for (const route of [
        'router.post("/teams/:id/channels"',
        'router.delete("/teams/:id/channels/:conversationId"',
    ]) {
        const at = src.indexOf(route);
        assert.ok(at > 0, `${route} is missing`);
        assert.match(src.slice(at, at + 900), /mayCreateChannels\(req\)/,
            `${route} does not check who may create a channel`);
    }
});

// ── 5. A new workspace is born with its channels ─────────────────────────

test("creating a workspace makes its starter channels, and a clash does not stop it", () => {
    const src = read("src/backend_routes/Setup_server.js");
    const at = src.indexOf('router.post("/teams"');
    const body = src.slice(at, src.indexOf('router.patch("/teams/:id"', at));

    assert.match(body, /starter_channels/,
        "the create route ignores which starter channels were ticked");
    assert.match(body, /channels\.STARTER_CHANNELS/,
        "a request that says nothing about channels gets neither of them");
    assert.match(body, /channels\.createChannel/);
    // A workspace half created because of the name of a room would be a
    // far worse outcome than a workspace with one room instead of two.
    assert.match(body, /console\.warn/,
        "a starter channel that could not be made passes silently");
});
