// ============================================================================
//  ISOLATION, PROVED AGAINST THE REAL dchat DATABASE.
//
//  Run:  npm run test:isolation
//
//  NOT part of npm run test:server, deliberately, and for the same reason as
//  the grant test: test:server touches no database and runs anywhere, while
//  this one needs a real local MySQL with handover 001 to 011 applied and a
//  .env pointing at the dchat_app account. It is a command somebody chooses
//  to run, never one that fires on its own.
//
//  WHY IT EXISTS WHEN isolation.test.js ALREADY PASSES. That file runs the
//  routes against a fake connection pool, which is the only way to decide
//  "may THIS admin see THAT team" without a dadmin employee to be. What a
//  fake cannot prove is the half that lives in the schema:
//
//    - that the joins and the four NULL conditions behind "which teams" are
//      the ones MySQL actually applies, not the ones a hand-written fake
//      agreed to apply
//    - that a team grant really does imply its client, read out of the real
//      admin_scope table through the real generated scope_key
//    - that the CHECK constraints and unique keys refuse the rows the code
//      is written never to send - the wall behind the code, which is the
//      only wall still standing if a future query gets it wrong
//
//  So: the decisions are tested in isolation.test.js, the data is tested
//  here, and neither is a substitute for the other.
//
//  WHAT IT WRITES, AND WHAT IT LEAVES BEHIND. It writes TEST rows into the
//  dchat database only, every one of them carrying the TAG below, and it
//  deletes them again - before it starts as well as after it finishes, so a
//  run that was interrupted cleans up after itself on the next go. Nothing it
//  writes can collide with real data: the clients are named TESTISO, the
//  addresses are at .invalid domains that cannot exist, and the employee ids
//  are not real employee ids.
//
//  IT NEVER TOUCHES dadmin OR depr. Not a read it needs, not a write it is
//  allowed. The admin_scope rows name made-up employee ids on purpose, which
//  the schema permits because that column has no foreign key into dadmin -
//  so no real person's access is changed for even a moment by this file.
// ============================================================================

require("dotenv").config();

const test = require("node:test");
const assert = require("node:assert/strict");

const getDBConnection = require("../../../config/db");
const gate = require("../gate");
const { teamIdsFor } = require("../../../src/backend_routes/utils/teams");
const conv = require("../../../src/backend_routes/utils/conversations");

// Every row this file creates carries it, and cleanup deletes by it.
const TAG = "TESTISO";

const DOMAIN_A = "testiso-alpha.invalid";
const DOMAIN_B = "testiso-beta.invalid";

const pool = () => getDBConnection(process.env.DB_NAME);
const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        pool().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// The ids this run created, so every assertion names a row it made rather
// than whatever happened to be first in the table.
const made = {};

// ── Cleanup ──────────────────────────────────────────────────────────────
// Child rows first, parents last, because every one of these tables has a
// real foreign key and MySQL will refuse the other order. Scoped to the TAG
// throughout: a client this file did not create is never matched, so there is
// no path from here to somebody's real data.
async function wipe() {
    const mine = `SELECT client_id FROM client WHERE short_code LIKE '${TAG}%'`;

    // Phase 2 tables first, deepest child to shallowest, because every one
    // of these has a real foreign key and MySQL refuses any other order.
    const myTeams = `SELECT team_id FROM team WHERE client_id IN (${mine})`;
    const myConvs = `SELECT conversation_id FROM conversation WHERE team_id IN (${myTeams})`;
    const myMsgs = `SELECT message_id FROM message WHERE conversation_id IN (${myConvs})`;

    for (const table of ["message_mention", "message_reaction", "message_pin",
                         "message_saved", "message_receipt", "message_attachment"]) {
        await q(`DELETE FROM ${table} WHERE message_id IN (${myMsgs})`);
    }
    // Replies before their parents: the table points at itself.
    await q(`DELETE FROM message
              WHERE conversation_id IN (${myConvs}) AND parent_message_id IS NOT NULL`);
    await q(`DELETE FROM message WHERE conversation_id IN (${myConvs})`);
    await q(`DELETE FROM draft WHERE conversation_id IN (${myConvs})`);
    await q(`DELETE FROM conversation_member WHERE conversation_id IN (${myConvs})`);
    await q(`DELETE FROM conversation WHERE team_id IN (${myTeams})`);

    await q(`DELETE FROM team_member
              WHERE team_id IN (SELECT team_id FROM team WHERE client_id IN (${mine}))`);
    await q(`DELETE FROM client_invite
              WHERE team_id IN (SELECT team_id FROM team WHERE client_id IN (${mine}))`);
    await q(`DELETE FROM admin_scope WHERE emp_id LIKE '${TAG}%'`);
    await q(`DELETE FROM admin_scope
              WHERE team_id IN (SELECT team_id FROM team WHERE client_id IN (${mine}))`);
    await q(`DELETE FROM admin_scope WHERE client_id IN (${mine})`);
    await q(`DELETE FROM blocked_email WHERE client_id IN (${mine})`);
    await q(`DELETE FROM client_user_otp
              WHERE client_user_id IN (SELECT client_user_id FROM client_user WHERE client_id IN (${mine}))`);
    await q(`DELETE FROM client_domain WHERE client_id IN (${mine})`);
    await q(`DELETE FROM team WHERE client_id IN (${mine})`);
    await q(`DELETE FROM client_user WHERE client_id IN (${mine})`);
    await q(`DELETE FROM setting WHERE client_id IN (${mine})`);
    // setup_history is deliberately NOT deleted here. It is append only: a
    // trigger in handover 007 refuses DELETE outright, so a line that tried
    // would abort the whole cleanup the first time a row existed. This file
    // seeds by direct INSERT and never goes through the setup routes, so it
    // writes no history rows to begin with. If a future test here does call
    // a route, its history rows stay, which is what append only means.
    await q(`DELETE FROM client WHERE short_code LIKE '${TAG}%'`);
}

async function seed() {
    // ── Two clients, as far apart as two clients get ──────────────────
    const a = await q(
        `INSERT INTO client (name, short_code, status, created_by) VALUES (?, ?, 'active', ?)`,
        [`${TAG} Alpha`, `${TAG}A`, `${TAG}_ADMIN`]
    );
    const b = await q(
        `INSERT INTO client (name, short_code, status, created_by) VALUES (?, ?, 'active', ?)`,
        [`${TAG} Beta`, `${TAG}B`, `${TAG}_ADMIN`]
    );
    made.clientA = a.insertId;
    made.clientB = b.insertId;

    await q(`INSERT INTO client_domain (client_id, domain, is_primary, created_by) VALUES (?, ?, 1, ?)`,
        [made.clientA, DOMAIN_A, `${TAG}_ADMIN`]);
    await q(`INSERT INTO client_domain (client_id, domain, is_primary, created_by) VALUES (?, ?, 1, ?)`,
        [made.clientB, DOMAIN_B, `${TAG}_ADMIN`]);

    // ── Teams: one live and one archived inside Alpha, one in Beta ────
    const t1 = await q(`INSERT INTO team (client_id, name, status, created_by) VALUES (?, ?, 'active', ?)`,
        [made.clientA, `${TAG} Alpha Live`, `${TAG}_ADMIN`]);
    const t2 = await q(`INSERT INTO team (client_id, name, status, created_by) VALUES (?, ?, 'archived', ?)`,
        [made.clientA, `${TAG} Alpha Archived`, `${TAG}_ADMIN`]);
    const t3 = await q(`INSERT INTO team (client_id, name, status, created_by) VALUES (?, ?, 'active', ?)`,
        [made.clientB, `${TAG} Beta Live`, `${TAG}_ADMIN`]);
    made.teamLive = t1.insertId;
    made.teamArchived = t2.insertId;
    made.teamOther = t3.insertId;

    // A deleted team, to prove deleted_time is read and not just written.
    const t4 = await q(
        `INSERT INTO team (client_id, name, status, created_by, deleted_time)
         VALUES (?, ?, 'active', ?, NOW(3))`,
        [made.clientA, `${TAG} Alpha Deleted`, `${TAG}_ADMIN`]
    );
    made.teamDeleted = t4.insertId;

    // ── One person per client ─────────────────────────────────────────
    const u1 = await q(
        `INSERT INTO client_user (client_id, email, first_name, last_name, status, created_by)
         VALUES (?, ?, ?, '', 'active', ?)`,
        [made.clientA, `alpha@${DOMAIN_A}`, `${TAG} Alpha Person`, `${TAG}_ADMIN`]
    );
    const u2 = await q(
        `INSERT INTO client_user (client_id, email, first_name, last_name, status, created_by)
         VALUES (?, ?, ?, '', 'active', ?)`,
        [made.clientB, `beta@${DOMAIN_B}`, `${TAG} Beta Person`, `${TAG}_ADMIN`]
    );
    made.userA = u1.insertId;
    made.userB = u2.insertId;

    // ── Memberships ───────────────────────────────────────────────────
    // The Alpha person is in the live team, the archived one and the deleted
    // one. Only the first may ever come back.
    for (const team of [made.teamLive, made.teamArchived, made.teamDeleted]) {
        await q(
            `INSERT INTO team_member (team_id, member_type, client_user_id, added_by)
             VALUES (?, 'client_user', ?, ?)`,
            [team, made.userA, `${TAG}_ADMIN`]
        );
    }
    await q(
        `INSERT INTO team_member (team_id, member_type, client_user_id, added_by)
         VALUES (?, 'client_user', ?, ?)`,
        [made.teamOther, made.userB, `${TAG}_ADMIN`]
    );

    // An employee in the live team, and one whose membership was removed.
    await q(
        `INSERT INTO team_member (team_id, member_type, emp_id, added_by)
         VALUES (?, 'employee', ?, ?)`,
        [made.teamLive, `${TAG}_EMP1`, `${TAG}_ADMIN`]
    );
    await q(
        `INSERT INTO team_member (team_id, member_type, emp_id, added_by, removed_by, removed_time)
         VALUES (?, 'employee', ?, ?, ?, NOW(3))`,
        [made.teamLive, `${TAG}_EMP2`, `${TAG}_ADMIN`, `${TAG}_ADMIN`]
    );

    // ── Sub Admin grants ──────────────────────────────────────────────
    //  SUB1: the whole of Alpha.  SUB2: one Beta team and nothing else.
    //  SUB3: no row at all, which must mean nothing rather than everything.
    await q(`INSERT INTO admin_scope (emp_id, client_id, created_by) VALUES (?, ?, ?)`,
        [`${TAG}_SUB1`, made.clientA, `${TAG}_ADMIN`]);
    await q(`INSERT INTO admin_scope (emp_id, team_id, created_by) VALUES (?, ?, ?)`,
        [`${TAG}_SUB2`, made.teamOther, `${TAG}_ADMIN`]);
    // A grant that was taken away. removed_time has to be read, or revoking
    // a Sub Admin's scope would do nothing.
    await q(
        `INSERT INTO admin_scope (emp_id, client_id, created_by, removed_by, removed_time)
         VALUES (?, ?, ?, ?, NOW(3))`,
        [`${TAG}_SUB4`, made.clientB, `${TAG}_ADMIN`, `${TAG}_ADMIN`]
    );
}

// ── Phase 2: rooms and messages inside those teams ───────────────────────
//  Seeded in the SAME two clients, so every message written here is either
//  Alpha's or Beta's and the two must never meet.
async function seedConversations() {
    const channel = async (team, name, isPrivate) => {
        const r = await q(
            `INSERT INTO conversation (team_id, kind, name, is_private, created_by)
             VALUES (?, 'channel', ?, ?, ?)`,
            [team, name, isPrivate ? 1 : 0, `${TAG}_ADMIN`]
        );
        return Number(r.insertId);
    };

    made.convAlphaOpen = await channel(made.teamLive, `${TAG} alpha open`, false);
    made.convAlphaShut = await channel(made.teamLive, `${TAG} alpha private`, true);
    made.convBetaOpen = await channel(made.teamOther, `${TAG} beta open`, false);

    // A DM between the Alpha employee and the Alpha client, written with the
    // sorted key the application builds, so the unique key is exercised
    // exactly as production would exercise it.
    const dmKey = [`e:${TAG}_EMP1`, `c:${made.userA}`].sort().join("|");
    made.dmKey = dmKey;
    const dm = await q(
        `INSERT INTO conversation (team_id, kind, is_private, dm_key, created_by)
         VALUES (?, 'dm', 1, ?, ?)`,
        [made.teamLive, dmKey, `${TAG}_ADMIN`]
    );
    made.convAlphaDm = Number(dm.insertId);

    const member = (conversation, key, role = "member") => {
        const employee = key.startsWith("e:");
        return q(
            `INSERT INTO conversation_member
                  (conversation_id, member_type, emp_id, client_user_id, role, added_by)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
                conversation,
                employee ? "employee" : "client_user",
                employee ? key.slice(2) : null,
                employee ? null : Number(key.slice(2)),
                role, `${TAG}_ADMIN`,
            ]
        );
    };

    await member(made.convAlphaOpen, `c:${made.userA}`);
    await member(made.convAlphaOpen, `e:${TAG}_EMP1`, "owner");
    // Deliberately NOT the Alpha client: a private channel they were never
    // put in is one of the four ways in that must be shut.
    await member(made.convAlphaShut, `e:${TAG}_EMP1`, "owner");
    await member(made.convAlphaDm, `c:${made.userA}`);
    await member(made.convAlphaDm, `e:${TAG}_EMP1`);
    await member(made.convBetaOpen, `c:${made.userB}`);
    await member(made.convBetaOpen, `e:${TAG}_EMP2`, "owner");

    // One message in each, so a scoped read has something to wrongly return.
    const say = async (conversation, key, text, nonce = null) => {
        const employee = key.startsWith("e:");
        const r = await q(
            `INSERT INTO message
                  (conversation_id, sender_type, sender_emp_id, sender_client_user_id,
                   kind, body_html, body_text, client_nonce)
             VALUES (?, ?, ?, ?, 'text', ?, ?, ?)`,
            [
                conversation,
                employee ? "employee" : "client_user",
                employee ? key.slice(2) : null,
                employee ? null : Number(key.slice(2)),
                `<p>${text}</p>`, text, nonce,
            ]
        );
        return Number(r.insertId);
    };

    // The words are deliberately dull and deliberately distinct, so a test
    // can prove the WRONG one did not come back.
    made.msgAlphaOpen = await say(made.convAlphaOpen, `e:${TAG}_EMP1`, `${TAG} alphaword`);
    made.msgAlphaShut = await say(made.convAlphaShut, `e:${TAG}_EMP1`, `${TAG} shutword`);
    made.msgAlphaDm = await say(made.convAlphaDm, `e:${TAG}_EMP1`, `${TAG} dmword`);
    made.msgBetaOpen = await say(made.convBetaOpen, `e:${TAG}_EMP2`, `${TAG} betaword`, "testiso-nonce-1");
}

const ADMIN = { tier: "admin", emp_id: `${TAG}_ADMIN` };
const sub = (n) => ({ tier: "subadmin", emp_id: `${TAG}_SUB${n}` });

test.before(async () => {
    assert.ok(
        process.env.DB_HOST && process.env.DB_USER && process.env.DB_NAME,
        "no database settings found. Copy .env.example to .env and fill in DB_HOST, DB_USER, DB_PASSWORD and DB_NAME first."
    );
    // Root would pass every check below by bypassing the grants, so the
    // answers would be about root rather than about dChat.
    assert.notEqual(
        String(process.env.DB_USER).trim().toLowerCase(),
        "root",
        "DB_USER is root. Run this as dchat_app, the account the app itself uses, or it proves nothing about the app."
    );
    assert.equal(
        String(process.env.DB_NAME).trim(), "dchat",
        "DB_NAME is not dchat. This file writes TEST rows, and it writes them to dChat's own database or nowhere."
    );

    await wipe();          // in case an earlier run was interrupted
    await seed();
    await seedConversations();
});

test.after(async () => {
    await wipe();
    // Prove the cleanup, rather than trusting it. A test that leaves rows
    // behind in somebody's database is a test they stop running.
    const left = await q(`SELECT COUNT(*) AS n FROM client WHERE short_code LIKE '${TAG}%'`);
    assert.equal(Number(left[0].n), 0, "this test left rows behind in the dchat database");
    await new Promise((r) => pool().end(() => r()));
});

// ── Member isolation, against the real joins ─────────────────────────────

test("a client user's team list holds their own team and nothing else", async () => {
    const alpha = await teamIdsFor({ kind: "client", id: made.userA });
    const beta = await teamIdsFor({ kind: "client", id: made.userB });

    assert.deepEqual(alpha, [made.teamLive]);
    assert.deepEqual(beta, [made.teamOther]);
    assert.ok(!alpha.includes(made.teamOther), "a client user reached another client's team");
    assert.ok(!beta.includes(made.teamLive), "a client user reached another client's team");
});

test("archived and deleted teams are gone from the list, not merely labelled", async () => {
    // The rows exist. Three live memberships, one live team.
    const rows = await q(
        `SELECT team_id FROM team_member
          WHERE client_user_id = ? AND removed_time IS NULL`,
        [made.userA]
    );
    assert.equal(rows.length, 3, "the fixture no longer covers archived and deleted");
    assert.deepEqual(await teamIdsFor({ kind: "client", id: made.userA }), [made.teamLive]);
});

test("a removed membership gives nothing back", async () => {
    assert.deepEqual(await teamIdsFor({ kind: "employee", id: `${TAG}_EMP1` }), [made.teamLive]);
    assert.deepEqual(await teamIdsFor({ kind: "employee", id: `${TAG}_EMP2` }), []);
});

test("somebody with no membership gets an empty list, never everything", async () => {
    assert.deepEqual(await teamIdsFor({ kind: "employee", id: `${TAG}_NOBODY` }), []);
    assert.deepEqual(await teamIdsFor({ kind: "client", id: 0 }), []);
});

// ── Sub Admin scope, read out of the real admin_scope table ──────────────

test("an Admin needs no rows and reaches everything", async () => {
    const scope = await gate.scopeFor(ADMIN);
    assert.equal(scope.all, true);
    assert.equal(gate.canUseClient(scope, made.clientA), true);
    assert.equal(gate.canUseClient(scope, made.clientB), true);
    assert.equal(gate.clientFilter(scope), null, "an Admin's client list should not be filtered");
});

test("a client grant reaches that client's teams and no other client", async () => {
    const scope = await gate.scopeFor(sub(1));
    assert.equal(scope.all, false);
    assert.equal(gate.canUseClient(scope, made.clientA), true);
    assert.equal(gate.canUseClient(scope, made.clientB), false, "a Sub Admin reached another client");
    assert.equal(gate.canUseTeam(scope, made.teamLive, made.clientA), true);
    assert.equal(gate.canUseTeam(scope, made.teamArchived, made.clientA), true);
    assert.equal(gate.canUseTeam(scope, made.teamOther, made.clientB), false,
        "a Sub Admin reached a team inside another client");
});

test("a team grant implies its client for reading, and only that one team", async () => {
    const scope = await gate.scopeFor(sub(2));
    // The implication is the part that comes out of the database: the team
    // row is read to find which client it sits in.
    assert.equal(gate.canUseClient(scope, made.clientB), true,
        "a team grant did not imply its client, so every screen would say unknown");
    assert.equal(gate.canUseTeam(scope, made.teamOther, made.clientB), true);
    assert.equal(gate.canUseTeam(scope, made.teamLive, made.clientA), false,
        "one team's grant reached a team it was not given");
    assert.equal(gate.canUseClient(scope, made.clientA), false);
});

test("a Sub Admin with no rows administers nothing, not everything", async () => {
    const scope = await gate.scopeFor(sub(3));
    assert.equal(scope.all, false);
    assert.equal(scope.clients.size, 0);
    assert.equal(scope.teams.size, 0);
    assert.equal(gate.canUseClient(scope, made.clientA), false);
    assert.equal(gate.canUseClient(scope, made.clientB), false);
    // An empty filter must still filter. An empty IN () list that came back
    // as "no filter" would hand them every client in the database.
    const only = gate.clientFilter(scope);
    assert.notEqual(only, null, "a Sub Admin with no scope was given an unfiltered client list");
    // And the filter it does give back has to match nothing.
    const rows = await q(
        `SELECT client_id FROM client WHERE deleted_time IS NULL AND client_id IN (?)`,
        [only]
    );
    assert.equal(rows.length, 0, "the empty scope filter matched real clients");
});

test("a scope that was taken away counts for nothing", async () => {
    const scope = await gate.scopeFor(sub(4));
    assert.equal(gate.canUseClient(scope, made.clientB), false,
        "removed_time is not being read, so revoking a Sub Admin's scope does nothing");
});

test("the real client list query returns only the clients in scope", async () => {
    // The same shape the route uses, run against the real table, so the
    // filter is proved where it actually runs rather than in a fake.
    const scope = await gate.scopeFor(sub(1));
    const only = gate.clientFilter(scope);
    const rows = await q(
        `SELECT client_id, name FROM client
          WHERE deleted_time IS NULL AND client_id IN (?) AND short_code LIKE ?
          ORDER BY name`,
        [only, `${TAG}%`]
    );
    assert.deepEqual(rows.map((r) => Number(r.client_id)), [made.clientA]);
});

// ── The wall behind the code ─────────────────────────────────────────────
//  These are the ones only a real database can answer. Every query in dChat
//  is written to respect them; these prove that MySQL refuses anyway if one
//  ever is not.

test("a client user cannot be in the same team twice", async () => {
    await assert.rejects(
        () => q(
            `INSERT INTO team_member (team_id, member_type, client_user_id, added_by)
             VALUES (?, 'client_user', ?, ?)`,
            [made.teamLive, made.userA, `${TAG}_ADMIN`]
        ),
        (e) => e.code === "ER_DUP_ENTRY",
        "a second membership row was accepted for the same person in the same team"
    );
});

test("a membership row naming both an employee and a client user is refused", async () => {
    await assert.rejects(
        () => q(
            `INSERT INTO team_member (team_id, member_type, emp_id, client_user_id, added_by)
             VALUES (?, 'employee', ?, ?, ?)`,
            [made.teamLive, `${TAG}_EMP9`, made.userA, `${TAG}_ADMIN`]
        ),
        "a row claiming to be two members at once was accepted"
    );
});

test("a scope row naming both a client and a team is refused", async () => {
    await assert.rejects(
        () => q(
            `INSERT INTO admin_scope (emp_id, client_id, team_id, created_by)
             VALUES (?, ?, ?, ?)`,
            [`${TAG}_SUB9`, made.clientA, made.teamLive, `${TAG}_ADMIN`]
        ),
        "a grant of a client and a team at once was accepted"
    );
});

test("a membership cannot name a team that does not exist", async () => {
    await assert.rejects(
        () => q(
            `INSERT INTO team_member (team_id, member_type, emp_id, added_by)
             VALUES (?, 'employee', ?, ?)`,
            [2147483647, `${TAG}_EMP9`, `${TAG}_ADMIN`]
        ),
        "a member was added to a team id nothing points at"
    );
});

// ── Phase 2: the same wall, around messages ──────────────────────────────
//  Proved against the real joins rather than a fake, because the question
//  "does MySQL actually apply the two conditions" is one only MySQL answers.

const alphaClient = () => ({ kind: "client", client_user_id: made.userA, client_id: made.clientA });
const betaClient = () => ({ kind: "client", client_user_id: made.userB, client_id: made.clientB });

test("a client's conversation list is their own team's rooms only", async () => {
    const teams = await teamIdsFor({ kind: "client", id: made.userA });
    const ids = (await conv.listConversations(alphaClient(), teams))
        .map((r) => Number(r.conversation_id)).sort((a, b) => a - b);

    const expected = [made.convAlphaOpen, made.convAlphaDm].sort((a, b) => a - b);
    assert.deepEqual(ids, expected);
    assert.ok(!ids.includes(made.convAlphaShut), "a client saw a private channel they are not in");
    assert.ok(!ids.includes(made.convBetaOpen), "a client saw another client's channel");
});

test("a conversation in another team cannot be opened, public or not", async () => {
    const alphaTeams = await teamIdsFor({ kind: "client", id: made.userA });
    const betaTeams = await teamIdsFor({ kind: "client", id: made.userB });

    assert.equal(await conv.loadConversation(made.convBetaOpen, alphaClient(), alphaTeams), null);
    assert.equal(await conv.loadConversation(made.convAlphaOpen, betaClient(), betaTeams), null);
    assert.equal(await conv.loadConversation(made.convAlphaDm, betaClient(), betaTeams), null);
    // And the private channel inside their OWN team is shut too.
    assert.equal(await conv.loadConversation(made.convAlphaShut, alphaClient(), alphaTeams), null);
});

test("a full text search is useless without the conversation filter, and safe with it", async () => {
    // This is the query shape search will use. The FULLTEXT match alone finds
    // both clients' words; it is the conversation list ANDed onto it that
    // makes the answer correct, which is exactly why search is never allowed
    // to run without it.
    const everything = await q(
        `SELECT m.message_id FROM message m
          WHERE MATCH(m.body_text) AGAINST (? IN BOOLEAN MODE)`,
        [`${TAG}*`]
    );
    assert.ok(everything.length >= 4, "the FULLTEXT index is not matching the seeded words");

    const alphaTeams = await teamIdsFor({ kind: "client", id: made.userA });
    const mine = (await conv.listConversations(alphaClient(), alphaTeams))
        .map((r) => Number(r.conversation_id));

    const scoped = await q(
        `SELECT m.message_id, m.body_text FROM message m
          WHERE m.conversation_id IN (?)
            AND m.deleted_time IS NULL
            AND MATCH(m.body_text) AGAINST (? IN BOOLEAN MODE)`,
        [mine, `${TAG}*`]
    );

    const found = scoped.map((r) => String(r.body_text));
    assert.ok(found.some((t) => t.includes("alphaword")), "the search missed their own message");
    assert.ok(!found.some((t) => t.includes("betaword")), "a search reached another client's message");
    assert.ok(!found.some((t) => t.includes("shutword")), "a search reached a private channel");
});

test("the unread count never counts a person's own messages", async () => {
    const teams = await teamIdsFor({ kind: "employee", id: `${TAG}_EMP1` });
    const rows = await conv.listConversations({ kind: "employee", emp_id: `${TAG}_EMP1` }, teams);
    const open = rows.find((r) => Number(r.conversation_id) === made.convAlphaOpen);
    assert.ok(open, "the sender cannot see their own channel");
    assert.equal(Number(open.unread), 0, "somebody was made unread to themselves by speaking");
});

// ── The wall behind the message code ─────────────────────────────────────

test("a message cannot claim to be from an employee and a client at once", async () => {
    await assert.rejects(
        () => q(
            `INSERT INTO message
                  (conversation_id, sender_type, sender_emp_id, sender_client_user_id, body_text)
             VALUES (?, 'employee', ?, ?, 'x')`,
            [made.convAlphaOpen, `${TAG}_EMP1`, made.userA]
        ),
        "a message with two senders was accepted"
    );
});

test("a system message cannot carry a sender", async () => {
    await assert.rejects(
        () => q(
            `INSERT INTO message
                  (conversation_id, sender_type, sender_emp_id, body_text)
             VALUES (?, 'system', ?, 'x')`,
            [made.convAlphaOpen, `${TAG}_EMP1`]
        ),
        "a system message was allowed to name a person as its sender"
    );
});

test("the same send cannot land twice", async () => {
    // The retry guard, at the database rather than in the code: same
    // conversation, same sender, same nonce.
    await assert.rejects(
        () => q(
            `INSERT INTO message
                  (conversation_id, sender_type, sender_emp_id, body_text, client_nonce)
             VALUES (?, 'employee', ?, 'again', 'testiso-nonce-1')`,
            [made.convBetaOpen, `${TAG}_EMP2`]
        ),
        (e) => e.code === "ER_DUP_ENTRY",
        "a retry of the same send was accepted as a second message"
    );
});

test("two people cannot end up with two private chats in one team", async () => {
    await assert.rejects(
        () => q(
            `INSERT INTO conversation (team_id, kind, is_private, dm_key, created_by)
             VALUES (?, 'dm', 1, ?, ?)`,
            [made.teamLive, made.dmKey, `${TAG}_ADMIN`]
        ),
        (e) => e.code === "ER_DUP_ENTRY",
        "a second DM was created for the same pair in the same team"
    );
});

test("a channel must be named and a private chat must not be", async () => {
    await assert.rejects(
        () => q(
            `INSERT INTO conversation (team_id, kind, created_by) VALUES (?, 'channel', ?)`,
            [made.teamLive, `${TAG}_ADMIN`]
        ),
        "an unnamed channel was accepted"
    );
    await assert.rejects(
        () => q(
            `INSERT INTO conversation (team_id, kind, is_private, dm_key, name, created_by)
             VALUES (?, 'dm', 1, 'e:X|e:Y', 'a name', ?)`,
            [made.teamLive, `${TAG}_ADMIN`]
        ),
        "a named private chat was accepted"
    );
});

test("a group chat cannot be public", async () => {
    await assert.rejects(
        () => q(
            `INSERT INTO conversation (team_id, kind, is_private, created_by)
             VALUES (?, 'group', 0, ?)`,
            [made.teamLive, `${TAG}_ADMIN`]
        ),
        "a public group chat was accepted"
    );
});

test("a message cannot name a conversation nothing points at", async () => {
    await assert.rejects(
        () => q(
            `INSERT INTO message (conversation_id, sender_type, sender_emp_id, body_text)
             VALUES (?, 'employee', ?, 'x')`,
            [4294967295, `${TAG}_EMP1`]   // far past any real id, and exact in JS
        ),
        "a message was written into a conversation id nothing points at"
    );
});

test("one person cannot react twice with the same emoji", async () => {
    await q(
        `INSERT INTO message_reaction (message_id, member_type, emp_id, emoji)
         VALUES (?, 'employee', ?, '\u2705')`,
        [made.msgAlphaOpen, `${TAG}_EMP1`]
    );
    await assert.rejects(
        () => q(
            `INSERT INTO message_reaction (message_id, member_type, emp_id, emoji)
             VALUES (?, 'employee', ?, '\u2705')`,
            [made.msgAlphaOpen, `${TAG}_EMP1`]
        ),
        (e) => e.code === "ER_DUP_ENTRY",
        "the same reaction was accepted twice from the same person"
    );
});

test("one message cannot be pinned twice", async () => {
    await q(
        `INSERT INTO message_pin (message_id, conversation_id, pinned_by)
         VALUES (?, ?, ?)`,
        [made.msgAlphaOpen, made.convAlphaOpen, `${TAG}_ADMIN`]
    );
    await assert.rejects(
        () => q(
            `INSERT INTO message_pin (message_id, conversation_id, pinned_by)
             VALUES (?, ?, ?)`,
            [made.msgAlphaOpen, made.convAlphaOpen, `${TAG}_ADMIN`]
        ),
        (e) => e.code === "ER_DUP_ENTRY",
        "a second pin row was accepted for one message"
    );
});

test("a room draft and a thread draft are two drafts, and each is one", async () => {
    await q(
        `INSERT INTO draft (conversation_id, member_type, emp_id, body_text)
         VALUES (?, 'employee', ?, 'unsent')`,
        [made.convAlphaOpen, `${TAG}_EMP1`]
    );
    await q(
        `INSERT INTO draft (conversation_id, member_type, emp_id, parent_message_id, body_text)
         VALUES (?, 'employee', ?, ?, 'unsent reply')`,
        [made.convAlphaOpen, `${TAG}_EMP1`, made.msgAlphaOpen]
    );
    // Two rows, because a draft in a thread is not the same draft as the one
    // in the room. A third of either kind is refused.
    await assert.rejects(
        () => q(
            `INSERT INTO draft (conversation_id, member_type, emp_id, body_text)
             VALUES (?, 'employee', ?, 'second room draft')`,
            [made.convAlphaOpen, `${TAG}_EMP1`]
        ),
        (e) => e.code === "ER_DUP_ENTRY",
        "a second draft was accepted for the same person in the same room"
    );
});

test("dchat_app still cannot write to dEpr, whatever this file just proved", async () => {
    // Belt and braces next to the grant test: isolation is only worth
    // anything while the read-only side stays read only.
    await assert.rejects(
        () => q(`UPDATE depr.clients SET name = name WHERE 1 = 0`),
        (e) => /ACCESS_DENIED|TABLEACCESS|DBACCESS/i.test(String(e.code)),
        "the dchat account can write to dEpr"
    );
});
