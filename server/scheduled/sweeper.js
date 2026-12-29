// ============================================================================
//  THE THING THAT WATCHES THE CLOCK FOR SEND LATER.
//
//  A message written on Monday and held until Friday is not a message until
//  Friday, and on Friday something has to post it. Nothing on a screen can
//  do that: the sender may be asleep, signed out or on a different machine.
//  So this runs on the server, every half minute, and posts what is due.
//
//  THE WORKSPACE RULE IS CHECKED AGAIN, AT THE MOMENT OF SENDING, and this
//  is the part that matters most. Months can pass between the writing and
//  the sending. In that time the sender can be taken out of the team, the
//  client can be archived, the other person can be removed or deactivated,
//  and the conversation itself can be deleted. A message written in January
//  must not arrive in March for somebody the sender is no longer allowed to
//  talk to. When that has happened the message DOES NOT GO and the sender is
//  told why, which is the whole reason `failed` is a state.
//
//  THE MESSAGE AND THE ROW MOVE TOGETHER, IN ONE TRANSACTION, and that is
//  the heart of this file. It used to claim the row first by setting it to
//  'sent' and fill in the message id afterwards, and that cannot be done:
//  handover 029 has a CHECK that a sent row names the message it became, so
//  the claim was refused by MySQL every thirty seconds and nothing ever
//  went out. See the note above sendOne().
//
//  So the row is locked, the message is written, and the row is marked sent
//  with its message id and its time all in the same transaction. Either
//  both happened or neither did. A crash in the middle rolls both back, so
//  nothing is sent twice and no row is left stuck half way.
//
//  NOTHING IT LOGS IS THE MESSAGE. Not the words, not who it was for, not
//  the time it was set for. An id and a count, and that is all.
// ============================================================================

const getDBConnection = require("../../config/db");
const bus = require("../realtime/bus");
const conv = require("../../src/backend_routes/utils/conversations");
const poster = require("../../src/backend_routes/utils/post_message");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// ── One connection, held for one row ─────────────────────────────────────
//
// A transaction has to be one connection from BEGIN to COMMIT. The pool
// hands them out one at a time and takes them back in `finally`, whatever
// happened, because a connection that is never released is a server that
// stops answering after a few dozen held messages.
function takeConnection() {
    return new Promise((resolve, reject) =>
        db().getConnection((e, c) => (e ? reject(e) : resolve(c)))
    );
}

const on = (conn) => (sql, params = []) =>
    new Promise((resolve, reject) =>
        conn.query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// How many are taken in one pass. A held message is a rare thing and a
// hundred of them due in the same half minute would mean something unusual;
// the rest wait for the next pass rather than holding the loop open.
const BATCH = 50;

// The sentence the sender reads when their message did not go. It names the
// reason and not the person, and it is the only thing that ever explains a
// failure to them.
const NO_LONGER_SHARED =
    "You and they no longer share a workspace, so this was not sent.";
const GONE =
    "That conversation is no longer there, so this was not sent.";

// ── Do the two of them still share a live workspace? ─────────────────────
//
// Asked of the conversation itself, through the same wall the chat uses: a
// DM survives only while both people are still in a live team together.
// Written out here rather than borrowed from loadConversation because there
// is no request and no actor at three in the morning - only two keys.
async function stillAllowed(row) {
    const rooms = await q(
        `SELECT c.conversation_id, c.kind, c.archived_time
           FROM conversation c
           JOIN team t ON t.team_id = c.team_id
            AND t.deleted_time IS NULL
            AND t.status = 'active'
          WHERE c.conversation_id = ?
            AND c.deleted_time IS NULL
          LIMIT 1`,
        [row.conversation_id]
    );
    if (!rooms.length) return GONE;
    // AN ARCHIVED ROOM TAKES NOTHING NEW. The composer refuses one and so
    // does this: a held message is a message, just a late one.
    if (rooms[0].archived_time) return GONE;

    const members = await conv.memberKeysOf(row.conversation_id);
    const keys = members.map((m) => m.member_key);
    if (!keys.includes(row.sender_key)) return NO_LONGER_SHARED;
    const theirs = keys.find((k) => k !== row.sender_key);
    if (!theirs) return NO_LONGER_SHARED;

    // Both of them, in the same live workspace, right now. Not the workspace
    // the message was written in: that one may have been archived since.
    const shared = await q(
        `SELECT 1
           FROM team_member mine
           JOIN team_member theirs
             ON theirs.team_id = mine.team_id
            AND theirs.member_key = ?
            AND theirs.removed_time IS NULL
           JOIN team t
             ON t.team_id = mine.team_id
            AND t.deleted_time IS NULL
            AND t.status = 'active'
          WHERE mine.member_key = ?
            AND mine.removed_time IS NULL
          LIMIT 1`,
        [theirs, row.sender_key]
    );
    return shared.length ? "" : NO_LONGER_SHARED;
}

// ── One row, all of it or none of it ─────────────────────────────────────
//
// WHAT WENT WRONG BEFORE, in plain words. The row was claimed by setting it
// to 'sent' with no message id yet, and the message was posted afterwards.
// Handover 029 says a sent row must name the message it became, so MySQL
// refused the claim with "Check constraint 'ck_scheduled_state' is
// violated", the error came back out of the whole sweep, and every row due
// stayed pending. It then tried again thirty seconds later, for ever.
//
// The claim is still real, it is just a lock now rather than a state: the
// row is selected FOR UPDATE, which no second sweeper can hold at the same
// time, and the state only ever moves straight from 'pending' to 'sent'
// with its message id and time in the same statement, which is what the
// check asks for.
//
// Returns the new message id, or throws. The caller decides what a throw
// means for the row.
async function sendOne(row) {
    const conn = await takeConnection();
    const run = on(conn);
    let messageId = null;
    try {
        await run("START TRANSACTION");

        // Still pending, and nobody else is holding it. A second sweeper
        // waits here and then finds the row already sent, so it does
        // nothing: the same message cannot go out twice.
        const mine = await run(
            `SELECT scheduled_message_id FROM scheduled_message
              WHERE scheduled_message_id = ? AND state = 'pending'
              FOR UPDATE`,
            [row.scheduled_message_id]
        );
        if (!mine.length) {
            await run("ROLLBACK");
            return null;
        }

        messageId = await poster.post({
            conversationId: Number(row.conversation_id),
            senderKey: row.sender_key,
            kind: "text",
            text: row.body_text,
            // Written on this connection, so the message and the row below
            // are one thing. The socket is told after the commit.
            exec: run,
        });

        // ONE STATEMENT, AND IT SATISFIES THE CHECK: sent, with the message
        // it became and the moment it went.
        const done = await run(
            `UPDATE scheduled_message
                SET state = 'sent', message_id = ?, sent_time = NOW(3)
              WHERE scheduled_message_id = ? AND state = 'pending'`,
            [messageId, row.scheduled_message_id]
        );
        if (!done.affectedRows) {
            // Cannot happen under the lock, and if it ever does the message
            // is thrown away rather than left in the room with no row
            // pointing at it.
            await run("ROLLBACK");
            return null;
        }

        await run("COMMIT");
    } catch (e) {
        try { await run("ROLLBACK"); } catch (e2) { /* already gone */ }
        throw e;
    } finally {
        conn.release();
    }

    // Committed, so the message is certainly real and every screen already
    // open can be told about it.
    await poster.announce(Number(row.conversation_id), messageId);
    // AND THE SENDER'S OWN HELD LIST, which is the strip above the box
    // with Edit and Cancel on it. Without this the strip went on offering
    // to edit a message that had already gone out, until the page was
    // reloaded. Only the sender gets it: nobody else knows the row exists.
    tell(row, "scheduled:sent", { message_id: Number(messageId) });
    return messageId;
}

// A row whose moment passed this long ago and that still cannot be checked
// has been trying for long enough. It is marked failed rather than asked
// again every thirty seconds until the end of time.
const GIVE_UP_AFTER_MS = 10 * 60 * 1000;

const CANNOT_CHECK =
    "dChat could not check this before sending it. Send it again.";
const DID_NOT_POST =
    "dChat could not send this. Send it again.";

// ── The sender's own strip ───────────────────────────────────────────────
//
// The held list lives above the composer and only its own sender can see
// it, so only its own sender is told. Nothing in the payload is the
// message: an id, and the reason when there is one, which is a sentence
// this file wrote and not anything anybody typed.
function tell(row, event, extra = {}) {
    try {
        bus.toMembers([row.sender_key], event, {
            scheduled_message_id: Number(row.scheduled_message_id),
            conversation_id: Number(row.conversation_id),
            ...extra,
        });
    } catch (e) {
        // A socket that is not attached is not a reason to lose a message
        // that has already gone out.
        console.error(`send later ${row.scheduled_message_id}: no socket for ${event}`);
    }
}

async function markFailed(id, reason) {
    // state only ever moves from pending, so a row somebody cancelled in
    // the meantime is left alone. message_id stays NULL, which is what the
    // check asks of a failed row.
    await q(
        `UPDATE scheduled_message
            SET state = 'failed', failed_reason = ?, sent_time = NULL
          WHERE scheduled_message_id = ? AND state = 'pending'`,
        [reason, id]
    );
}

// ── One pass ─────────────────────────────────────────────────────────────
// Returns how many went out, so the caller can log a count and a test can
// read the number rather than infer it.
async function sweep(now = Date.now()) {
    const due = await q(
        `SELECT * FROM scheduled_message
          WHERE state = 'pending'
            AND send_at_ms <= ?
          ORDER BY send_at_ms
          LIMIT ${BATCH}`,
        [now]
    );
    if (!due.length) return 0;

    let sent = 0;
    for (const row of due) {
        // CHECKED BEFORE IT IS SENT, because a message that must not go
        // should be marked failed rather than posted and regretted. The
        // sender sees a reason either way.
        let refusal = "";
        try {
            refusal = await stillAllowed(row);
        } catch (e) {
            console.error(`send later ${row.scheduled_message_id}: could not check the room:`, e.message);
            // A database that is down for a moment deserves another go. A
            // database that is down for ten minutes is not going to be
            // fixed by a thirty-first attempt, and the sender is better
            // told than left waiting.
            if (now - Number(row.send_at_ms) > GIVE_UP_AFTER_MS) {
                try {
                    await markFailed(row.scheduled_message_id, CANNOT_CHECK);
                } catch (e2) {
                    console.error(`send later ${row.scheduled_message_id}: could not mark it failed:`, e2.message);
                }
            }
            continue;
        }

        if (refusal) {
            await markFailed(row.scheduled_message_id, refusal);
            tell(row, "scheduled:failed", { failed_reason: refusal });
            console.log(`send later ${row.scheduled_message_id}: not sent, the room is no longer shared`);
            continue;
        }

        try {
            const messageId = await sendOne(row);
            if (messageId) sent += 1;
        } catch (e) {
            // NOTHING WAS WRITTEN: the transaction rolled back, so there is
            // no message in the room and the row is still pending. It is
            // marked failed rather than left to try again, because nothing
            // about the next half minute would be different and the sender
            // would never find out. Failed is visible to them, with a
            // sentence, and they can send it again themselves.
            try {
                await markFailed(row.scheduled_message_id, DID_NOT_POST);
                tell(row, "scheduled:failed", { failed_reason: DID_NOT_POST });
            } catch (e2) {
                console.error(`send later ${row.scheduled_message_id}: could not mark it failed:`, e2.message);
            }
            console.error(`send later ${row.scheduled_message_id}: did not post:`, e.message);
        }
    }

    return sent;
}

// ── The clock ────────────────────────────────────────────────────────────
//
// IT WAKES AT THE MOMENT, NOT ON A DRUMBEAT. It used to run every thirty
// seconds whatever was due, so a message set for 6:48:00 went out at some
// point up to half a minute later, and the person who chose the minute
// watched it arrive late. Now each pass asks when the next held message is
// due and sleeps until then.
//
// THE HEARTBEAT IS THE LONGEST IT WILL EVER SLEEP. Something scheduled
// while it is asleep, on this server or another one, is picked up at the
// next beat and then timed exactly. wake() makes even that immediate for
// anything scheduled through this process.
const HEARTBEAT_MS = 30 * 1000;
// A floor, so a clock that is a shade behind cannot spin the loop.
const SOONEST_MS = 250;

async function nextDueAt() {
    const rows = await q(
        `SELECT MIN(send_at_ms) AS at FROM scheduled_message WHERE state = 'pending'`
    );
    const at = rows.length ? rows[0].at : null;
    return at === null || at === undefined ? null : Number(at);
}

// The running loop's wake, set by start(). The routes call wake() without
// needing to hold on to anything, and it does nothing at all when no loop
// is running, which is the case in every test.
let started = null;
const wake = () => { if (started) started(); };

function start({ onSent, onTrouble, heartbeatMs = HEARTBEAT_MS } = {}) {
    let timer = null;
    let stopped = false;

    const plan = async () => {
        if (stopped) return;
        let wait = heartbeatMs;
        try {
            const at = await nextDueAt();
            if (at !== null) wait = Math.min(heartbeatMs, Math.max(SOONEST_MS, at - Date.now()));
        } catch (e) {
            if (onTrouble) onTrouble(e);
        }
        if (stopped) return;
        timer = setTimeout(tick, wait);
        if (typeof timer.unref === "function") timer.unref();
    };

    const tick = async () => {
        if (stopped) return;
        try {
            const n = await sweep();
            if (n && onSent) onSent(n);
        } catch (e) {
            if (onTrouble) onTrouble(e);
        }
        plan();
    };

    // SOMETHING WAS JUST HELD, OR MOVED, OR TAKEN BACK. Re-plan now rather
    // than at the next beat, so a message held for forty seconds' time is
    // waited for exactly rather than caught by the heartbeat.
    const wake = () => {
        if (stopped) return;
        if (timer) clearTimeout(timer);
        plan();
    };

    plan();
    started = wake;

    return () => {
        stopped = true;
        started = null;
        if (timer) clearTimeout(timer);
    };
}

module.exports = {
    sweep, sendOne, start, wake, nextDueAt, BATCH, HEARTBEAT_MS,
    NO_LONGER_SHARED, GONE, CANNOT_CHECK, DID_NOT_POST, GIVE_UP_AFTER_MS,
};
