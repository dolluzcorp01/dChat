// ============================================================================
//  SEND LATER. A message written now and posted at a time its sender picked.
//
//  Mounted at /api/v1/scheduled, behind verifyJWT, so every route already
//  knows who is calling and which workspaces they were in when the request
//  arrived.
//
//  DIRECT MESSAGES ONLY. Sir's instruction: the Send button carries a
//  dropdown in a DM and a group's Send has none. A held message is a private
//  arrangement between two people, and holding one for a room of nine would
//  mean nine people wondering why nothing had been said all morning.
//
//  A HELD MESSAGE IS NOT A MESSAGE. It lives in `scheduled_message` and not
//  in `message`: it has no id in the conversation's sequence, it is in
//  nobody's unread count, and it cannot be searched, exported or replied to.
//  Only the person who wrote it can see that it exists. See handover 029 for
//  why it is not a flag on a message row.
//
//  THE MOMENT IS A NUMBER, epoch milliseconds, exactly like a task's ETA and
//  for the same reason: the pool runs at +05:30 and a DATETIME read back
//  through it is a wall clock with no zone attached. `send_zone` records the
//  zone its sender was sitting in, so the screen can say which clock the
//  time was chosen on.
//
//  THE FENCE. Every route loads the conversation through
//  utils/conversations, which is the same wall the chat itself uses: a DM
//  survives only while the two still share a live workspace. A person who
//  has been taken out of a team cannot schedule into it, cannot read what
//  they scheduled, and cannot have what they scheduled sent - the sweeper
//  checks again at the moment of sending, because months can pass between
//  the writing and the sending.
//
//  WHAT A HELD MESSAGE CANNOT CARRY: files. Words only, which is what 029
//  stores. A file held for three days by a row that might be cancelled is a
//  different problem from this one.
// ============================================================================

const express = require("express");
const { rateLimit } = require("express-rate-limit");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const conv = require("./utils/conversations");
const msg = require("./utils/messages");
const { namerFor } = require("./utils/people");
const personPref = require("./utils/person_pref");
// THE CLOCK IS NUDGED, not waited for. The sweeper sleeps until the next
// held message is due; something held, moved or taken back just now
// changes when that is, so it is told. It does nothing when no sweeper is
// running, which is the case in every test.
const later = require("../../server/scheduled/sweeper");

const router = express.Router();

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// The same shape of limiter the composer's own Send has. Scheduling is a
// write and a person who can do it a thousand times a minute is a person
// filling a table.
const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { message: "That is a lot of scheduling at once. Wait a moment." },
});

router.use(verifyJWT);

// 2001 and 2100, the same two walls a task's ETA has, and the same reason:
// a moment in seconds rather than milliseconds is some time in 1970 and
// would send at the next sweep.
const MS_FLOOR = 1000000000000;
const MS_CEILING = 4102444800000;

// Far enough ahead to be worth holding. Under a minute is Send now with
// extra steps, and the sweeper runs every half minute, so a message held
// for ten seconds would arrive at a time nobody chose.
const LEAD_MS = 60 * 1000;

const handle = (fn) => (req, res) => {
    Promise.resolve(fn(req, res)).catch((e) => {
        // NEVER THE WORDS. A held message is message text and goes nowhere
        // near a log line, so only the shape of the failure is recorded.
        console.error("scheduled message failed:", e.message);
        if (!res.headersSent) {
            res.status(503).json({ message: "Could not do that. Try again shortly." });
        }
    });
};

// ── The room, and the person on the other side of it ─────────────────────
// Loaded through the wall, then refused unless it is a DM this person may
// post in. Returns null having answered, so a route reads as one line.
async function dmFor(req, res) {
    const conversation = await conv.loadConversation(
        req.body?.conversation_id ?? req.query?.conversation_id,
        req.actor,
        req.teams
    );
    if (!conversation) {
        res.status(404).json({ message: "That conversation was not found." });
        return null;
    }
    if (conversation.kind !== "dm") {
        res.status(400).json({
            message: "Send later is for a direct message. A group's Send has no dropdown.",
        });
        return null;
    }
    if (!conv.can(conversation, req.actor).post) {
        res.status(403).json({
            message: conversation.archived_time
                ? "This conversation is archived."
                : "You cannot post here.",
        });
        return null;
    }
    return conversation;
}

// What the screen draws for one held message. The words come back to their
// own sender and to nobody else, which is the whole point of the table.
const shape = (row) => ({
    scheduled_message_id: Number(row.scheduled_message_id),
    conversation_id: Number(row.conversation_id),
    body: row.body_text,
    send_at_ms: Number(row.send_at_ms),
    // The zone the sender picked it in, so the screen can say so even when
    // they are reading it from somewhere else later.
    send_zone: row.send_zone,
    state: row.state,
    failed_reason: row.failed_reason || "",
    created_ms: row.created_time ? new Date(row.created_time).getTime() : null,
    edited: Boolean(row.edited_time),
});

// ── GET / ────────────────────────────────────────────────────────────────
// My held messages in one DM, and who the other person is.
//
// WHY THE OTHER PERSON COMES BACK HERE. The composer shows "That's 7:30 PM
// for Dana" under the time picker, which needs that person's name and the
// device zone their own dChat last connected from. There is no hint when
// dChat has never heard from them: a wrong guess about when somebody will
// be disturbed is worse than no hint at all. See utils/when.js hintFor.
//
// A FAILED ONE IS STILL SHOWN. Its moment came and it could not go, and the
// sender is the only person who can be told that. It stays until they clear
// it, because a message that silently never arrived is the worst outcome
// this feature has.
router.get("/", handle(async (req, res) => {
    const conversation = await dmFor(req, res);
    if (!conversation) return undefined;

    const me = conv.memberKeyOf(req.actor);
    const rows = await q(
        `SELECT * FROM scheduled_message
          WHERE conversation_id = ?
            AND sender_key = ?
            AND state IN ('pending','failed')
          ORDER BY send_at_ms ASC, scheduled_message_id ASC`,
        [conversation.conversation_id, me]
    );

    // The other side of a DM. There is exactly one, which is what a DM is.
    const members = await conv.memberKeysOf(conversation.conversation_id);
    const theirKey = (members.map((m) => m.member_key).find((k) => k !== me)) || null;
    let them = null;
    if (theirKey) {
        const nameOf = await namerFor([theirKey]);
        const zones = await personPref.zonesFor([theirKey]);
        them = {
            key: theirKey,
            name: nameOf(theirKey),
            // "" when dChat has never heard from them, and the screen draws
            // no hint at all rather than guessing.
            zone: zones[theirKey] || "",
        };
    }

    return res.json({ held: rows.map(shape), them });
}));

// ── POST / ───────────────────────────────────────────────────────────────
// Hold a message. No default time: sir asked for a picker with nothing in
// it, because a default is a time somebody did not choose.
router.post("/", writeLimiter, handle(async (req, res) => {
    const conversation = await dmFor(req, res);
    if (!conversation) return undefined;

    const text = msg.plainText(req.body?.body ?? "");
    if (!text) return res.status(400).json({ message: "Type something first." });
    const limit = await msg.maxBody();
    if (text.length > limit) {
        return res.status(400).json({
            message: `That message is ${text.length} characters and the limit is ${limit}. Send it in two.`,
        });
    }

    const when = Number(req.body?.send_at_ms);
    if (!Number.isInteger(when) || when < MS_FLOOR || when > MS_CEILING) {
        return res.status(400).json({ message: "Pick a date and a time to send it." });
    }
    if (when < Date.now() + LEAD_MS) {
        return res.status(400).json({
            message: "Pick a time at least a minute from now, or send it now instead.",
        });
    }
    const zone = String(req.body?.send_zone || "").trim().slice(0, 64);
    if (!zone) {
        return res.status(400).json({ message: "Could not read your time zone. Reload and try again." });
    }

    const me = conv.splitMemberKey(conv.memberKeyOf(req.actor));
    const made = await q(
        `INSERT INTO scheduled_message
              (conversation_id, sender_type, sender_emp_id, sender_client_user_id,
               body_text, send_at_ms, send_zone)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
            conversation.conversation_id,
            me.member_type === "employee" ? "employee" : "client_user",
            me.emp_id, me.client_user_id, text, when, zone,
        ]
    );

    // The id and the room. NEVER the words and never the time: when
    // somebody is sending a message to somebody is a fact about them.
    console.log(`scheduled message ${Number(made.insertId)} held in conversation ${conversation.conversation_id}`);

    const [row] = await q(
        `SELECT * FROM scheduled_message WHERE scheduled_message_id = ?`,
        [made.insertId]
    );
    later.wake();
    return res.status(201).json({ held: shape(row) });
}));

// ── Mine, and still waiting ──────────────────────────────────────────────
// Everything below changes one held message, and every one of them is only
// ever the sender's own. A held message somebody else could edit would be a
// message put into their mouth.
async function mineAndPending(req, res) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        res.status(404).json({ message: "That message was not found." });
        return null;
    }
    const rows = await q(
        `SELECT * FROM scheduled_message WHERE scheduled_message_id = ? LIMIT 1`,
        [id]
    );
    const row = rows[0];
    // A 404 AND NOT A 403 when it is not theirs: a 403 would confirm that a
    // held message with that id exists, which is itself something about
    // somebody else's day.
    if (!row || row.sender_key !== conv.memberKeyOf(req.actor)) {
        res.status(404).json({ message: "That message was not found." });
        return null;
    }
    if (row.state !== "pending") {
        res.status(409).json({
            message: row.state === "sent"
                ? "That message has already gone."
                : "That message is no longer waiting to be sent.",
        });
        return null;
    }
    // The room, through the wall, as it stands NOW: a person taken out of
    // the team cannot edit what they left behind either.
    req.body = { ...(req.body || {}), conversation_id: row.conversation_id };
    const conversation = await dmFor(req, res);
    if (!conversation) return null;
    return row;
}

// ── PATCH /:id ───────────────────────────────────────────────────────────
// Change the words, the time, or both, before it goes. CLAUDE.md: anything a
// person can create they can edit.
router.patch("/:id", writeLimiter, handle(async (req, res) => {
    const row = await mineAndPending(req, res);
    if (!row) return undefined;

    let text = row.body_text;
    if (req.body?.body !== undefined) {
        text = msg.plainText(req.body.body ?? "");
        if (!text) return res.status(400).json({ message: "Type something first." });
        const limit = await msg.maxBody();
        if (text.length > limit) {
            return res.status(400).json({
                message: `That message is ${text.length} characters and the limit is ${limit}. Send it in two.`,
            });
        }
    }

    let when = Number(row.send_at_ms);
    let zone = row.send_zone;
    if (req.body?.send_at_ms !== undefined) {
        when = Number(req.body.send_at_ms);
        if (!Number.isInteger(when) || when < MS_FLOOR || when > MS_CEILING) {
            return res.status(400).json({ message: "Pick a date and a time to send it." });
        }
        if (when < Date.now() + LEAD_MS) {
            return res.status(400).json({
                message: "Pick a time at least a minute from now, or send it now instead.",
            });
        }
        zone = String(req.body?.send_zone || row.send_zone || "").trim().slice(0, 64);
        if (!zone) {
            return res.status(400).json({ message: "Could not read your time zone. Reload and try again." });
        }
    }

    // THE STATE IS REPEATED IN THE WHERE. The row was read a moment ago and
    // the sweeper may have taken it in between: a message already on its way
    // must not be rewritten behind it.
    const saved = await q(
        `UPDATE scheduled_message
            SET body_text = ?, send_at_ms = ?, send_zone = ?, edited_time = NOW(3)
          WHERE scheduled_message_id = ? AND state = 'pending'`,
        [text, when, zone, row.scheduled_message_id]
    );
    if (!saved.affectedRows) {
        return res.status(409).json({ message: "That message has already gone. Reload the chat." });
    }

    const [fresh] = await q(
        `SELECT * FROM scheduled_message WHERE scheduled_message_id = ?`,
        [row.scheduled_message_id]
    );
    later.wake();
    return res.json({ held: shape(fresh) });
}));

// ── DELETE /:id ──────────────────────────────────────────────────────────
// Take it back. Soft, because a held message that was cancelled is a thing
// that happened, and because the state check on the row is what stops the
// sweeper and the sender both acting on it.
router.delete("/:id", writeLimiter, handle(async (req, res) => {
    const row = await mineAndPending(req, res);
    if (!row) return undefined;

    const stopped = await q(
        `UPDATE scheduled_message
            SET state = 'cancelled', cancelled_time = NOW(3)
          WHERE scheduled_message_id = ? AND state = 'pending'`,
        [row.scheduled_message_id]
    );
    if (!stopped.affectedRows) {
        return res.status(409).json({ message: "That message has already gone. Reload the chat." });
    }
    return res.json({ cancelled: true });
}));

// ── DELETE /:id/failed ───────────────────────────────────────────────────
// Clear a failed one off the screen. It never arrived and its sender has now
// seen why; keeping it in front of them for ever is not telling them twice,
// it is nagging.
router.delete("/:id/failed", writeLimiter, handle(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
        return res.status(404).json({ message: "That message was not found." });
    }
    const gone = await q(
        `DELETE FROM scheduled_message
          WHERE scheduled_message_id = ? AND sender_key = ? AND state = 'failed'`,
        [id, conv.memberKeyOf(req.actor)]
    );
    if (!gone.affectedRows) {
        return res.status(404).json({ message: "That message was not found." });
    }
    return res.json({ cleared: true });
}));

module.exports = router;
