// ============================================================================
//  THE OTHER SIDE OF THE PRIVATE CHAT REVIEW: the two people answering.
//
//  Mounted at /api/v1/reviews, behind verifyJWT, and it is NOT an admin
//  router. The people who have to answer are a client and an employee,
//  neither of them an admin, and the Command centre's router answers 404
//  to both. This is their half.
//
//  WHAT SOMEBODY MAY DO HERE: see the requests waiting on them, and allow
//  or decline one. Nothing else. They cannot see the reason, they cannot
//  see another chat's request, and they cannot answer for the other
//  person.
//
//  THE WALL: a request is only visible to a member of the conversation it
//  is about. Checked in SQL on every route, against the member key of
//  whoever is asking, exactly as every other read in this app is.
// ============================================================================

const express = require("express");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const conv = require("./utils/conversations");
const { namerFor } = require("./utils/people");
const audit = require("./utils/audit");
const bus = require("../../server/realtime/bus");

const router = express.Router();
router.use(verifyJWT);

const db = () => getDBConnection(process.env.DB_NAME);
const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

const MAX_NOTE = 200;

// The consent table arrives with sql/handover/019, which Shoban runs by
// hand. Until then these routes answer "nothing to show" rather than
// failing: nobody can have been asked anything yet, so an empty answer is
// the true one, and a red bar on every page load would be a lie.
const notYet = (e) => e && (e.code === "ER_NO_SUCH_TABLE" || e.code === "ER_BAD_FIELD_ERROR");

const handle = (fn) => (req, res) => {
    Promise.resolve(fn(req, res)).catch((e) => {
        if (notYet(e)) {
            if (!res.headersSent) res.json({ reviews: [] });
            return;
        }
        // The shape, never the reason text and never a message.
        console.error("review route failed:", e.code || e.message);
        if (!res.headersSent) {
            res.status(503).json({ message: "That could not be done just now. Try again shortly." });
        }
    });
};

// One request, if this person is in the chat it is about. Returns null
// otherwise, and every caller turns that into a 404: whether a review was
// asked for on somebody else's chat is not this person's business.
async function mine(req, requestId) {
    const me = conv.memberKeyOf(req.actor);
    const rows = await q(
        `SELECT r.request_id, r.conversation_id, r.escalation_id, r.requested_by,
                r.status, r.created_time,
                e.urgency, e.status AS escalation_status, e.deleted_time AS escalation_gone,
                c.team_id, t.client_id
           FROM dm_review_request r
           JOIN escalation e ON e.escalation_id = r.escalation_id
           JOIN conversation c ON c.conversation_id = r.conversation_id
           JOIN team t ON t.team_id = c.team_id
          WHERE r.request_id = ?
            AND EXISTS (SELECT 1 FROM conversation_member cm
                         WHERE cm.conversation_id = r.conversation_id
                           AND cm.member_key = ?
                           AND cm.removed_time IS NULL)
          LIMIT 1`,
        [Number(requestId), me]
    );
    return rows[0] || null;
}

// What a person is shown about a request on their own chat. The reason is
// NOT in it, which is the promise the frozen screen makes them, and the
// other person's answer IS: they are deciding together.
async function forThem(rows, me) {
    if (!rows.length) return [];

    const ids = rows.map((r) => Number(r.request_id));
    const answers = await q(
        `SELECT request_id, member_key, answer FROM dm_review_answer
          WHERE request_id IN (?)`,
        [ids]
    );
    // Every session, not only the live ones: an answer may be changed
    // until the chat has been opened, and not after. A person whose
    // messages have already been read cannot un-read them, and a button
    // that pretends otherwise is worse than no button.
    const seen = await q(
        `SELECT request_id, session_id, expires_time, ended_time
           FROM dm_review_session WHERE request_id IN (?)`,
        [ids]
    );
    const openBy = new Map();
    const everOpened = new Set();
    for (const row of seen) {
        everOpened.add(Number(row.request_id));
        const live = !row.ended_time
            && (!row.expires_time || new Date(row.expires_time) > new Date());
        if (live) openBy.set(Number(row.request_id), row);
    }

    const keys = new Set(rows.map((r) => `e:${r.requested_by}`));
    for (const a of answers) keys.add(a.member_key);
    const names = await namerFor([...keys]);

    return rows.map((r) => {
        const id = Number(r.request_id);
        const theirs = answers.filter((a) => Number(a.request_id) === id);
        const own = theirs.find((a) => a.member_key === me);
        const other = theirs.filter((a) => a.member_key !== me);
        const live = openBy.get(id);

        return {
            request_id: id,
            conversation_id: Number(r.conversation_id),
            reference: audit.REF(r.escalation_id),
            asked_by: names(`e:${r.requested_by}`),
            asked_time: r.created_time,
            urgent: r.urgency === "urgent",
            my_answer: own ? own.answer : null,
            // Named, because "somebody else allowed it" is not something
            // to tell a person about their own messages.
            others: other.map((a) => ({ name: names(a.member_key), answer: a.answer })),
            // Open right now, so the chat can say so while it is being read.
            open_now: Boolean(live),
            open_until: live ? live.expires_time : null,
            // A resolved escalation cannot be read for, so the banner and
            // the toast drop away by themselves rather than asking
            // somebody to answer a question that no longer has an answer.
            settled: r.escalation_status === "resolved" || Boolean(r.escalation_gone),
            // Whether "Change my mind" means anything on this one.
            can_change: !everOpened.has(id)
                && r.escalation_status !== "resolved" && !r.escalation_gone,
        };
    });
}

// ── GET / ────────────────────────────────────────────────────────────────
// Everything live about this person's own chats: what they have been asked
// and what is being read right now. One call, because the banner and the
// toast both need the same answer.
router.get("/", handle(async (req, res) => {
    const me = conv.memberKeyOf(req.actor);
    const rows = await q(
        `SELECT r.request_id, r.conversation_id, r.escalation_id, r.requested_by,
                r.status, r.created_time, e.urgency, e.status AS escalation_status,
                e.deleted_time AS escalation_gone
           FROM dm_review_request r
           JOIN escalation e ON e.escalation_id = r.escalation_id
           JOIN conversation_member cm
             ON cm.conversation_id = r.conversation_id
            AND cm.member_key = ?
            AND cm.removed_time IS NULL
          WHERE r.created_time > DATE_SUB(NOW(), INTERVAL 30 DAY)
          ORDER BY r.request_id DESC
          LIMIT 50`,
        [me]
    );
    res.json({ reviews: await forThem(rows, me) });
}));

// ── POST /:id/answer ─────────────────────────────────────────────────────
// Allow or decline. A person may change their own answer while nothing has
// been opened yet: somebody who allowed it by reflex and thought better of
// it should be able to say so, and the row keeps both answers because the
// table refuses a delete.
router.post("/:id/answer", handle(async (req, res) => {
    const answer = req.body?.answer === "allow" ? "allow"
        : req.body?.answer === "decline" ? "decline" : null;
    if (!answer) return res.status(400).json({ message: "Answer Allow or Decline." });

    const note = typeof req.body?.note === "string"
        ? req.body.note.trim().slice(0, MAX_NOTE) || null
        : null;

    const row = await mine(req, req.params.id);
    if (!row) return res.status(404).json({ message: "Not found." });

    if (row.escalation_status === "resolved" || row.escalation_gone) {
        return res.status(400).json({
            message: `That escalation was ${row.escalation_gone ? "withdrawn" : "resolved"}, `
                + "so nobody can read the chat for it any more.",
        });
    }

    // Once it has been opened, answering changes nothing that has not
    // already happened. Said plainly rather than accepted silently.
    const opened = await q(
        `SELECT session_id FROM dm_review_session WHERE request_id = ? LIMIT 1`,
        [row.request_id]
    );
    if (opened.length) {
        return res.status(409).json({
            message: "This chat has already been opened for review. Your answer cannot change that.",
        });
    }

    const me = conv.memberKeyOf(req.actor);
    await q(
        `INSERT INTO dm_review_answer (request_id, member_key, answer, note)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE answer = VALUES(answer), note = VALUES(note),
                                 answered_time = NOW(3)`,
        [row.request_id, me, answer, note]
    );

    // Where that leaves the request, worked out the same way the admin's
    // panel works it out: from the answers, not from a status column.
    const members = await conv.memberKeysOf(row.conversation_id);
    const all = await q(
        `SELECT member_key, answer FROM dm_review_answer WHERE request_id = ?`,
        [row.request_id]
    );
    const byKey = new Map(all.map((a) => [a.member_key, a.answer]));
    const declined = members.filter((m) => byKey.get(m.member_key) === "decline");
    const allowed = members.filter((m) => byKey.get(m.member_key) === "allow");
    const waiting = members.filter((m) => !byKey.has(m.member_key));

    let status = "pending";
    if (declined.length) status = "denied";
    else if (allowed.length === members.length) status = "approved";

    await q(
        `UPDATE dm_review_request
            SET status = ?, answered_by = ?, answered_time = NOW(3)
          WHERE request_id = ? AND status IN ('pending','approved','denied')`,
        [status, me, row.request_id]
    );

    await audit.write(req, {
        action: "dm_review_answered",
        entity_type: "conversation",
        entity_id: row.conversation_id,
        client_id: row.client_id,
        team_id: row.team_id,
        detail: {
            request_id: Number(row.request_id),
            escalation_id: Number(row.escalation_id),
            answer,
            still_waiting_on: waiting.length,
            // The person's own words about their own messages. Capped,
            // and it is the only free text on this route.
            note,
        },
    });

    // Both people and the admin see it move, with no reload.
    const names = await namerFor([...members.map((m) => m.member_key), `e:${row.requested_by}`]);
    const payload = {
        request_id: Number(row.request_id),
        conversation_id: Number(row.conversation_id),
        reference: audit.REF(row.escalation_id),
        answer,
        by: names(me),
        state: status === "denied" ? "declined" : status === "approved" ? "allowed" : "waiting",
        waiting_on: waiting.map((m) => names(m.member_key)),
    };
    bus.toMembers(members.map((m) => m.member_key), "dm_review:answered", payload);
    bus.toMembers([`e:${row.requested_by}`], "dm_review:answered", payload);

    res.json({ ok: true, answer, state: payload.state, waiting_on: payload.waiting_on });
}));

module.exports = router;
