// ============================================================================
//  SEND LATER, PROVED AGAINST THE REAL dchat DATABASE AND THE REAL 029 CHECK.
//
//  Run:  npm run test:sweeper
//
//  NOT part of npm run test:server, for the same reason as the grant test
//  and the isolation test: test:server touches no database and runs
//  anywhere, while this one needs a real local MySQL with the handovers
//  applied and a .env pointing at the dchat_app account.
//
//  WHY IT EXISTS. The sweeper had a bug that every source-reading test in
//  this repo was blind to, because the thing it broke was not in the code,
//  it was in the schema. It claimed a row by setting state = 'sent' and
//  filled in the message id a moment later; handover 029 has a CHECK that
//  says a sent row must name the message it became, so MySQL refused the
//  claim with "Check constraint 'ck_scheduled_state' is violated". Nothing
//  ever went out, and the sweep logged the same failure every thirty
//  seconds for ever. A fake pool would have accepted the claim happily.
//
//  So this file does three things no fake can do:
//
//    1. It proves the constraint IS there and still refuses the old claim.
//       If somebody drops the CHECK, this test says so.
//    2. It runs the REAL sweep over a REAL due row and reads back what the
//       database holds afterwards.
//    3. It sweeps twice and proves the message was posted once.
//
//  WHAT IT WRITES, AND WHAT IT LEAVES BEHIND. TEST rows in the dchat
//  database only, every one carrying the TAG below, deleted again before it
//  starts as well as after it finishes, so an interrupted run cleans up on
//  the next go. The client is named TESTSWEEP, the addresses are at a
//  .invalid domain that cannot exist, and the employee id is not a real
//  employee id. It never touches dadmin or depr. Anything it cannot remove
//  is printed rather than left quietly.
// ============================================================================

require("dotenv").config();

const test = require("node:test");
const assert = require("node:assert/strict");

const getDBConnection = require("../../../config/db");
const sweeper = require("../sweeper");

const TAG = "TESTSWEEP";
const DOMAIN = "testsweep.invalid";
const EMP = `${TAG}_EMP1`;

const pool = () => getDBConnection(process.env.DB_NAME);
const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        pool().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

const made = {};

// ── Cleanup ──────────────────────────────────────────────────────────────
// Child rows first, parents last: every one of these has a real foreign key
// and MySQL refuses any other order. Scoped to the TAG throughout, so a
// client this file did not create is never matched.
async function wipe() {
    // The ids are read first and passed in as a list, rather than left as
    // subqueries. MySQL refuses to update a table that a subquery in the
    // same statement reads from (error 1093), and `conversation` is both
    // the table whose last_message_id has to be let go of and the table
    // that says which conversations are ours.
    const ids = async (sql, params, column) =>
        (await q(sql, params)).map((r) => Number(r[column]));

    const clients = await ids(
        `SELECT client_id FROM client WHERE short_code LIKE ?`, [`${TAG}%`], "client_id");
    if (!clients.length) return;

    const teams = await ids(
        `SELECT team_id FROM team WHERE client_id IN (?)`, [clients], "team_id");
    const convs = teams.length
        ? await ids(`SELECT conversation_id FROM conversation WHERE team_id IN (?)`,
            [teams], "conversation_id")
        : [];
    const msgs = convs.length
        ? await ids(`SELECT message_id FROM message WHERE conversation_id IN (?)`,
            [convs], "message_id")
        : [];

    // Child rows first, parents last: every one of these has a real
    // foreign key and MySQL refuses any other order.
    if (convs.length) {
        await q(`DELETE FROM scheduled_message WHERE conversation_id IN (?)`, [convs]);
    }
    if (msgs.length) {
        for (const table of ["message_mention", "message_reaction", "message_pin",
                             "message_saved", "message_receipt", "message_attachment"]) {
            await q(`DELETE FROM ${table} WHERE message_id IN (?)`, [msgs]);
        }
    }
    if (convs.length) {
        // Let go of the last message before the messages go.
        await q(`UPDATE conversation SET last_message_id = NULL WHERE conversation_id IN (?)`,
            [convs]);
        await q(`DELETE FROM message
                  WHERE conversation_id IN (?) AND parent_message_id IS NOT NULL`, [convs]);
        await q(`DELETE FROM message WHERE conversation_id IN (?)`, [convs]);
        await q(`DELETE FROM draft WHERE conversation_id IN (?)`, [convs]);
        await q(`DELETE FROM conversation_member WHERE conversation_id IN (?)`, [convs]);
    }
    if (teams.length) {
        await q(`DELETE FROM conversation WHERE team_id IN (?)`, [teams]);
        await q(`DELETE FROM team_member WHERE team_id IN (?)`, [teams]);
    }
    await q(`DELETE FROM client_domain WHERE client_id IN (?)`, [clients]);
    await q(`DELETE FROM team WHERE client_id IN (?)`, [clients]);
    await q(`DELETE FROM client_user WHERE client_id IN (?)`, [clients]);
    await q(`DELETE FROM client WHERE client_id IN (?)`, [clients]);
}

async function seed() {
    const c = await q(
        `INSERT INTO client (name, short_code, status, created_by) VALUES (?, ?, 'active', ?)`,
        [`${TAG} Client`, TAG, `${TAG}_ADMIN`]
    );
    made.client = c.insertId;

    await q(`INSERT INTO client_domain (client_id, domain, is_primary, created_by) VALUES (?, ?, 1, ?)`,
        [made.client, DOMAIN, `${TAG}_ADMIN`]);

    const t = await q(`INSERT INTO team (client_id, name, status, created_by) VALUES (?, ?, 'active', ?)`,
        [made.client, `${TAG} Live`, `${TAG}_ADMIN`]);
    made.team = t.insertId;

    const u = await q(
        `INSERT INTO client_user (client_id, email, first_name, last_name, status, created_by)
         VALUES (?, ?, ?, '', 'active', ?)`,
        [made.client, `person@${DOMAIN}`, `${TAG} Person`, `${TAG}_ADMIN`]
    );
    made.user = u.insertId;

    await q(`INSERT INTO team_member (team_id, member_type, client_user_id, added_by)
             VALUES (?, 'client_user', ?, ?)`, [made.team, made.user, `${TAG}_ADMIN`]);
    await q(`INSERT INTO team_member (team_id, member_type, emp_id, added_by)
             VALUES (?, 'employee', ?, ?)`, [made.team, EMP, `${TAG}_ADMIN`]);

    const dmKey = [`e:${EMP}`, `c:${made.user}`].sort().join("|");
    const dm = await q(
        `INSERT INTO conversation (team_id, kind, is_private, dm_key, created_by)
         VALUES (?, 'dm', 1, ?, ?)`,
        [made.team, dmKey, `${TAG}_ADMIN`]
    );
    made.conversation = Number(dm.insertId);

    for (const key of [`e:${EMP}`, `c:${made.user}`]) {
        const employee = key.startsWith("e:");
        await q(
            `INSERT INTO conversation_member
                  (conversation_id, member_type, emp_id, client_user_id, role, added_by)
             VALUES (?, ?, ?, ?, 'member', ?)`,
            [
                made.conversation,
                employee ? "employee" : "client_user",
                employee ? key.slice(2) : null,
                employee ? null : Number(key.slice(2)),
                `${TAG}_ADMIN`,
            ]
        );
    }
}

// A held message from the employee, already due.
async function hold(words, dueMsAgo = 60000) {
    const r = await q(
        `INSERT INTO scheduled_message
              (conversation_id, sender_type, sender_emp_id, body_text, send_at_ms, send_zone)
         VALUES (?, 'employee', ?, ?, ?, 'Asia/Kolkata')`,
        [made.conversation, EMP, words, Date.now() - dueMsAgo]
    );
    return Number(r.insertId);
}

const rowOf = async (id) => {
    const rows = await q(
        `SELECT * FROM scheduled_message WHERE scheduled_message_id = ?`, [id]
    );
    return rows[0] || null;
};

test.before(async () => {
    await wipe();
    await seed();
});

test.after(async () => {
    try {
        await wipe();
        // Prove the cleanup, rather than trusting it. A test that leaves
        // rows behind in somebody's database is a test they stop running.
        const left = await q(
            `SELECT COUNT(*) AS n FROM client WHERE short_code LIKE '${TAG}%'`
        );
        assert.equal(Number(left[0].n), 0, "this test left rows behind in the dchat database");
    } catch (e) {
        console.error(`TESTSWEEP could not clean up after itself: ${e.message}`);
        console.error("Rows tagged TESTSWEEP are still in the dchat database.");
    }
    // THE POOL IS CLOSED, or node sits there with an open connection and
    // the run never ends.
    await new Promise((r) => pool().end(() => r()));
});

// ══ 1. THE CONSTRAINT IS REAL, AND IT IS WHAT BROKE THE SWEEPER ══════════

test("029's check still refuses the claim the sweeper used to make", async () => {
    const id = await hold("A held message nobody will read.");

    // Exactly what the old code did: move it to sent and fill in the
    // message id a moment later. If this stops throwing, the CHECK has been
    // dropped and the sweeper has lost the wall behind it.
    let threw = null;
    try {
        await q(
            `UPDATE scheduled_message
                SET state = 'sent', sent_time = NOW(3)
              WHERE scheduled_message_id = ?`,
            [id]
        );
    } catch (e) {
        threw = e;
    }

    assert.ok(threw, "a sent row with no message id was accepted: ck_scheduled_state is gone");
    assert.match(String(threw.message), /ck_scheduled_state/);

    // And it is still pending, untouched.
    const row = await rowOf(id);
    assert.equal(row.state, "pending");
    assert.equal(row.message_id, null);

    await q(`DELETE FROM scheduled_message WHERE scheduled_message_id = ?`, [id]);
});

// ══ 2. THE REAL SWEEP SENDS A DUE ROW ════════════════════════════════════

test("a due row goes out, and the row says what it became", async () => {
    const words = `${TAG} held words, sent by the real sweep.`;
    const id = await hold(words);

    const sent = await sweeper.sweep();
    assert.ok(sent >= 1, "the sweep sent nothing");

    const row = await rowOf(id);
    assert.equal(row.state, "sent");
    assert.ok(row.message_id, "a sent row with no message id would break the check");
    assert.ok(row.sent_time, "a sent row with no sent_time would break the check");

    // The message is really in the room, with the words that were held.
    const messages = await q(
        `SELECT conversation_id, sender_type, sender_emp_id, body_text
           FROM message WHERE message_id = ?`,
        [row.message_id]
    );
    assert.equal(messages.length, 1);
    assert.equal(Number(messages[0].conversation_id), made.conversation);
    assert.equal(messages[0].sender_emp_id, EMP);
    assert.equal(messages[0].body_text, words);

    // And the sidebar moved, which is the third of the three things a
    // message has to do.
    const rooms = await q(
        `SELECT last_message_id FROM conversation WHERE conversation_id = ?`,
        [made.conversation]
    );
    assert.equal(Number(rooms[0].last_message_id), Number(row.message_id));
});

// ══ 3. NEVER TWICE ═══════════════════════════════════════════════════════

test("sweeping again does not send the same message a second time", async () => {
    const words = `${TAG} this must arrive exactly once.`;
    const id = await hold(words);

    await sweeper.sweep();
    await sweeper.sweep();
    await sweeper.sweep();

    const copies = await q(
        `SELECT COUNT(*) AS n FROM message
          WHERE conversation_id = ? AND body_text = ?`,
        [made.conversation, words]
    );
    assert.equal(Number(copies[0].n), 1, "the held message was posted more than once");

    const row = await rowOf(id);
    assert.equal(row.state, "sent");
});

// ══ 4. NOT YET DUE IS LEFT ALONE ═════════════════════════════════════════

test("a row whose moment has not come is not touched", async () => {
    const id = await hold(`${TAG} not for an hour yet.`, -60 * 60 * 1000);

    await sweeper.sweep();

    const row = await rowOf(id);
    assert.equal(row.state, "pending");
    assert.equal(row.message_id, null);

    await q(`DELETE FROM scheduled_message WHERE scheduled_message_id = ?`, [id]);
});

// ══ 5. A ROOM THAT IS NO LONGER SHARED FAILS, WITH A REASON ══════════════

test("a sender who has left the team gets a failure they can read", async () => {
    const id = await hold(`${TAG} written before they left.`);

    // Take the employee out of the team, which is the case 029's `failed`
    // state exists for.
    await q(
        `UPDATE team_member SET removed_time = NOW(3), removed_by = ?
          WHERE team_id = ? AND member_type = 'employee' AND emp_id = ?`,
        [`${TAG}_ADMIN`, made.team, EMP]
    );

    await sweeper.sweep();

    const row = await rowOf(id);
    assert.equal(row.state, "failed");
    assert.equal(row.message_id, null, "a failed row must not claim a message");
    assert.ok(row.failed_reason, "a failed row with no reason tells the sender nothing");
    assert.equal(row.failed_reason, sweeper.NO_LONGER_SHARED);

    // IT DOES NOT TRY FOR EVER. A second sweep leaves it alone, because
    // nothing it picks up is still pending.
    await sweeper.sweep();
    const again = await rowOf(id);
    assert.equal(again.state, "failed");

    // Put them back, so the order of the tests in this file cannot matter.
    await q(
        `UPDATE team_member SET removed_time = NULL, removed_by = NULL
          WHERE team_id = ? AND member_type = 'employee' AND emp_id = ?`,
        [made.team, EMP]
    );
});

// ══ 6. A FAILURE IS NEVER A LOOP ═════════════════════════════════════════

test("a row that cannot be sent ends up failed, and stops being tried", async () => {
    const id = await hold(`${TAG} this one cannot be sent.`);

    // A sender the room does not know. What matters here is not which of
    // the two refusals it meets, it is that it meets one: the row must
    // come out of pending with a reason on it rather than be picked up
    // again every thirty seconds, which is what it did for an afternoon.
    await q(
        `UPDATE scheduled_message SET sender_emp_id = ?
          WHERE scheduled_message_id = ?`,
        [`${TAG}_NOBODY`, id]
    );

    await sweeper.sweep();

    const row = await rowOf(id);
    assert.equal(row.state, "failed",
        `it is still ${row.state}, so it will try again every thirty seconds`);
    assert.equal(row.message_id, null, "a failed row must not claim a message");
    assert.ok(row.failed_reason, "a failed row with no reason tells the sender nothing");

    // Nothing was posted into the room on its behalf.
    const copies = await q(
        `SELECT COUNT(*) AS n FROM message
          WHERE conversation_id = ? AND body_text LIKE ?`,
        [made.conversation, `%cannot be sent%`]
    );
    assert.equal(Number(copies[0].n), 0);

    // And a second pass leaves it alone.
    await sweeper.sweep();
    assert.equal((await rowOf(id)).state, "failed");
});
