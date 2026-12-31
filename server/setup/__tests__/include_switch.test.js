// ============================================================================
//  "INCLUDE DOLLUZ LEADERSHIP" IS A SWITCH, SO IT HAS TO WORK BOTH WAYS.
//
//  THE BUG THIS FILE EXISTS FOR, 24 December 2026.
//
//  R5 shipped two correct things that cancelled each other out.
//
//    1. A removal sticks. The top-up that puts the always-in people into
//       every workspace used to clear removed_time, so taking one of them
//       out lasted until the next page load. R5 made the insert a no-op on
//       a row that already exists.
//
//    2. The switch. Off sets removed_time on those rows. On runs the
//       top-up again.
//
//  Off removed the row; on ran an insert that collided with that row and,
//  because of the first fix, did nothing. removed_time was never cleared.
//  The switch was one way only.
//
//  What it cost: sir was taken out of his workspaces, and because every
//  conversation in dChat is filed under a team - a one to one chat
//  included - his DM with Pavithran went with the workspace, along with the
//  Al-Futtaim rooms and the Team filter. He was left with the one workspace
//  the switch had never been flipped on.
//
//  So there are TWO things to keep true from here, and this file holds
//  both: the switch restores what it removed, and a staff to staff DM does
//  not depend on a workspace at all.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const { localFile } = require("./local_only");

// utils/conversations only touches the database inside its functions, so
// requiring it and calling the pure one is safe with no MySQL anywhere.
const conv = require("../../../src/backend_routes/utils/conversations");

// ── 1. The switch puts back what the switch took out ─────────────────────

test("the switch marks what it removes, so it knows what to put back", () => {
    const src = read("src/backend_routes/Setup_server.js");

    // Taking them out leaves a mark. Without it a switch removal and a
    // removal somebody meant are the same row.
    const drop = src.slice(src.indexOf("async function dropAutoAdded"));
    const dropBody = drop.slice(0, drop.indexOf("\n}"));
    assert.match(dropBody, /auto_removed = 1/,
        "dropAutoAdded no longer marks the rows it removes");
    assert.match(dropBody, /auto_added = 1/,
        "dropAutoAdded must only touch rows the top-up put there");
});

test("turning it back on clears the removal, and only on marked rows", () => {
    const src = read("src/backend_routes/Setup_server.js");

    const top = src.slice(src.indexOf("async function topUpAdmins"));
    const body = top.slice(0, top.indexOf("\n}\n"));

    // The restore itself.
    assert.match(body, /removed_time = NULL/,
        "turning the switch on still does not clear removed_time, which is the bug");
    // And it is fenced: only rows the switch itself removed.
    assert.match(body, /auto_removed = 1/,
        "the restore must be limited to rows the switch removed");
    // The insert stays a no-op on an existing row, which is R5's fix and
    // what makes a removal somebody meant stand.
    assert.match(body, /ON DUPLICATE KEY UPDATE team_member_id = team_member_id/,
        "R5's fix has been undone: the insert is clearing removals again");
});

test("only the switch restores. The routine top-up never does", () => {
    const src = read("src/backend_routes/Setup_server.js");
    const calls = [...src.matchAll(/topUpAdmins\(([^;]*?)\);/g)].map((m) => m[1]);

    // Three call sites: making a workspace, the switch, and the member
    // list. Only the switch may ask for a restore.
    assert.ok(calls.length >= 3, "a topUpAdmins call site has gone missing");
    const restoring = calls.filter((c) => /,\s*true\s*,\s*true\s*$/.test(c.trim()));
    assert.equal(restoring.length, 1,
        "exactly one call may restore, and it is the one behind the switch");

    // The member list top-up, which runs on every page load, must not.
    const listCall = calls.find((c) => /team\.include_always_in/.test(c));
    assert.ok(listCall, "the member list no longer tops up");
    assert.ok(!/true\s*,\s*true/.test(listCall),
        "opening a member list would undo a removal, which is the R5 bug returning");
});

test("the column the whole thing rests on is in a handover file", () => {
    const sql = read("sql/handover/026_dchat_team_member_auto_removed.sql");
    assert.match(sql, /ADD COLUMN `auto_removed`/);
    assert.match(sql, /TINYINT\(1\) NOT NULL DEFAULT 0/);
    // A handover file that quietly changed rows would be the same class of
    // surprise as the bug it is fixing.
    assert.ok(!/^\s*(UPDATE|DELETE)\s/im.test(sql),
        "026 writes rows. It must only add a column.");
});

test("the local repair saves the safe-update guard and puts it back", (t) => {
    // Gitignored on purpose, so a fresh clone skips this: see local_only.js.
    const sql = localFile(t, "sql/local/restore_include_switch_removals.sql");
    if (sql === null) return;
    assert.match(sql, /SET @zz_restore_safe = @@SQL_SAFE_UPDATES;/);
    assert.match(sql, /SET SQL_SAFE_UPDATES = 0;/);
    assert.match(sql, /SET SQL_SAFE_UPDATES = @zz_restore_safe;/);
    // Never a plain 1: somebody who had it off on purpose keeps it off.
    assert.ok(!/SET SQL_SAFE_UPDATES = 1;/.test(sql));
    // It restores. It never deletes.
    assert.ok(!/^\s*DELETE\s/im.test(sql), "the repair script deletes something");
    // And it leaves a hand removal alone.
    assert.match(sql, /auto_added\s*=\s*1/);
});

// ── 2. A staff to staff DM does not belong to a workspace ────────────────

// ── THE WORKSPACE WALL, AS SIR SETTLED IT ON 25 DECEMBER ─────────────────
//
//  THESE FIVE TESTS PINNED A DIFFERENT RULE A DAY AGO and it is worth
//  saying what changed rather than quietly editing them. The 24 December
//  fix let a staff to staff DM through the wall whatever happened to the
//  workspace it was filed under, and refused one with a client in it. Sir
//  replaced that with one rule for everybody: THE WORKSPACE DECIDES WHO
//  CAN TALK. Two people who share no live workspace lose its channels and
//  groups and their one to one chat is hidden for both. Two people who
//  still share another workspace keep the chat.
//
//  It is stricter than what it replaces, for staff, and exactly as strict
//  for a client. The special case for clients is gone because the rule no
//  longer needs one: a client off their only workspace shares nothing with
//  anybody, so every chat they had goes quiet, in both directions, without
//  a word about clients appearing in the SQL.
//
//  NOTHING IS DELETED and the chat comes back if they share a workspace
//  again, which is the sentence the whole design hangs on.

test("a room is asked about its own workspace, and a chat is asked about sharing one", () => {
    const scope = conv.teamScope([4, 9], "e:DZIND002");

    // A channel or a group IS a thing inside one workspace.
    assert.match(scope.sql, /c\.kind <> 'dm' AND c\.team_id IN \(\?\)/,
        "a room is no longer judged by the workspace it is in");
    // A one to one chat is asked the other question.
    assert.match(scope.sql, /c\.kind = 'dm'/);
    assert.match(scope.sql, /team_member mine/);
    assert.match(scope.sql, /team_member theirs/);

    // The team list, then the viewer twice: once for "everybody but me" in
    // the chat, once for "my own workspaces".
    assert.deepEqual(scope.params, [[4, 9], "e:DZIND002", "e:DZIND002"]);
});

test("where a chat is filed does not come into it", () => {
    // THIS IS THE 24 DECEMBER BUG, pinned. Sir's DM with Pavithran was
    // filed under one workspace and the Include leadership switch took him
    // out of that one. The two of them still shared others, and the chat
    // vanished anyway, because the query asked where the row was filed.
    const sql = conv.teamScope([4, 9], "e:DZIND002").sql;
    const dm = sql.slice(sql.indexOf("c.kind = 'dm'"));
    assert.ok(!/c\.team_id/.test(dm),
        "the one to one half still looks at the workspace the row is filed under");
});

test("with no workspaces at all, nothing comes through", () => {
    // Somebody in no workspace shares no workspace with anybody, so the
    // chat half is false for every row too. That is the rule rather than a
    // special case, and an empty IN () would be a syntax error either way.
    const scope = conv.teamScope([], "e:DZIND002");
    assert.ok(!/c\.team_id IN/.test(scope.sql),
        "an empty team list must not become IN (), which is a syntax error");
    assert.match(scope.sql, /c\.kind = 'dm'/);
    assert.deepEqual(scope.params, ["e:DZIND002", "e:DZIND002"]);
});

test("a shared workspace has to be a live one", () => {
    const sql = conv.teamScope([1], "e:DZIND002").sql;
    // Your own live membership of the chat.
    assert.match(sql, /cm\.conv_member_id IS NOT NULL/);
    // Both memberships of the shared workspace live.
    assert.match(sql, /mine\.removed_time IS NULL/);
    assert.match(sql, /theirs\.removed_time IS NULL/);
    // And the workspace itself neither deleted nor archived: a workspace
    // nobody should still be talking in cannot be the thing keeping a chat
    // alive.
    assert.match(sql, /shared\.deleted_time IS NULL/);
    assert.match(sql, /shared\.status = 'active'/);
});

test("the rule says nothing about clients, and is exactly as strict for one", () => {
    // The old door named clients outright, to stop an employee keeping a
    // chat with a client who had been taken off the workspace. The new
    // rule gets there without mentioning them: the test is whether the two
    // of them still share a workspace, and a client who has lost theirs
    // shares none with anybody.
    const sql = conv.teamScope([1], "c:41").sql;
    assert.ok(!/c:%/.test(sql), "the rule still has a special case for clients in it");
    assert.ok(!/LIKE/.test(sql), "the rule still sorts people by the shape of their key");
    // The chat is hidden for BOTH of them, because the question is about
    // the pair and not about either one of them.
    assert.match(sql, /member_key <> \?/);
});

test("the sidebar, the single chat and the unread badge all use the one rule", () => {
    const src = read("src/backend_routes/utils/conversations.js");
    // Three readers, one scope. A badge that counted a room the list did
    // not show would be worse than no badge.
    assert.equal((src.match(/const scope = teamScope\(teams, key\);/g) || []).length, 3,
        "a reader is applying the wall its own way");
    assert.equal((src.match(/function teamScope\(teams, viewerKey\)/g) || []).length, 1);
    // And none of them still hard-codes the old one. The phrase appears
    // exactly once, inside teamScope itself, where it belongs.
    assert.equal((src.match(/c\.team_id IN \(\?\)/g) || []).length, 1,
        "a query still filters by team on its own, outside teamScope");
});
