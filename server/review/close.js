// ============================================================================
//  AN ESCALATION THAT IS OVER TAKES ITS REVIEWS WITH IT.
//
//  Reading somebody's private chat is allowed for ONE reason: an open
//  escalation. The moment that escalation is resolved or withdrawn, the
//  reason is gone, and anything still hanging off it has to go too:
//
//    a request still waiting for an answer, so the two people stop being
//    asked a question that no longer has a point;
//
//    a reading that is open right now, so it closes rather than running
//    on until its timer happens to catch it.
//
//  Both ends are told, both bands disappear, the admin's row says why, and
//  the closing goes into the audit log as its own line. Nothing here
//  deletes a row: the record of what was asked and what was read stays.
//
//  WHY A FILE OF ITS OWN. The escalation routes call it and so could
//  anything else that ends an escalation later. It does not live in the
//  admin router, because then every escalation route would have to require
//  the whole Command centre to say "this is over".
// ============================================================================

const getDBConnection = require("../../config/db");
const bus = require("../realtime/bus");

const db = () => getDBConnection(process.env.DB_NAME);
const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// `why` is the escalation's new status, in the word a person would use:
// "resolved" or "withdrawn".
//
// Returns how many requests it closed. Never throws at the caller: an
// escalation must still resolve if this cannot be tidied, and the next
// read works the state out from the escalation anyway.
async function closeReviewsFor(escalationId, why, req) {
    const id = Number(escalationId);
    if (!Number.isInteger(id) || id <= 0) return 0;

    try {
        const live = await q(
            `SELECT r.request_id, r.conversation_id, r.requested_by, r.status,
                    s.session_id,
                    TIMESTAMPDIFF(MINUTE, s.opened_time, NOW(3)) AS minutes_open,
                    c.team_id, t.client_id
               FROM dm_review_request r
               JOIN conversation c ON c.conversation_id = r.conversation_id
               JOIN team t ON t.team_id = c.team_id
               LEFT JOIN dm_review_session s
                      ON s.request_id = r.request_id AND s.ended_time IS NULL
              WHERE r.escalation_id = ?`,
            [id]
        );
        if (!live.length) return 0;

        // Required here, not at the top: these reach the database config,
        // and this module is loaded while the routes are still being built.
        const audit = require("../../src/backend_routes/utils/audit");
        const conv = require("../../src/backend_routes/utils/conversations");

        let closed = 0;
        for (const row of live) {
            // A reading in progress ends now. "closed" is the word the
            // column holds; WHY it closed is in the audit row.
            if (row.session_id) {
                await q(
                    `UPDATE dm_review_session
                        SET ended_time = NOW(3), ended_reason = 'closed'
                      WHERE session_id = ? AND ended_time IS NULL`,
                    [row.session_id]
                );
            }

            await audit.write(req || null, {
                action: "dm_review_closed",
                entity_type: "conversation",
                entity_id: row.conversation_id,
                client_id: row.client_id,
                team_id: row.team_id,
                detail: {
                    request_id: Number(row.request_id),
                    session_id: row.session_id ? Number(row.session_id) : null,
                    escalation_id: id,
                    by: "escalation",
                    escalation_status: why,
                    minutes_open: row.session_id ? Number(row.minutes_open) || 0 : 0,
                },
            });
            closed += 1;

            try {
                const members = await conv.memberKeysOf(row.conversation_id);
                const to = [
                    ...members.map((m) => m.member_key),
                    `e:${row.requested_by}`,
                ];
                bus.toMembers(to, "dm_review:closed", {
                    request_id: Number(row.request_id),
                    session_id: row.session_id ? Number(row.session_id) : null,
                    conversation_id: Number(row.conversation_id),
                    reference: audit.REF(id),
                    state: "closed",
                    by: "escalation",
                    escalation_status: why,
                });
            } catch (e) {
                console.error("could not tell a chat its review ended:", e.message);
            }
        }
        return closed;
    } catch (e) {
        // The escalation is resolved either way, and a request on a
        // resolved escalation cannot be opened: every read checks that
        // first. This is tidying, not the lock.
        console.error("reviews of a closed escalation could not be tidied:", e.code || e.message);
        return 0;
    }
}

module.exports = { closeReviewsFor };
