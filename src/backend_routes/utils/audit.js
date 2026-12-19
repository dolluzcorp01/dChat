// ============================================================================
//  THE AUDIT LOG. Every sensitive act in the app, written once, kept for
//  ever, and never changed.
//
//  dchat.audit_log is append only in the DATABASE: handover 007 puts
//  triggers on it that refuse UPDATE and DELETE outright. So this module
//  cannot correct a row it got wrong, which is deliberate and is why the
//  shape of what goes in is decided here rather than at each call site.
//
//  WHAT A ROW MAY CARRY: identifiers, counts, and words a person typed as a
//  REASON, which is the point of a reason.
//
//  WHAT A ROW MAY NEVER CARRY: message text, a file name, an escalation
//  title, a note, an OTP, a token, a password, or anything about a patient.
//  A reviewer who needs more than an identifier looks it up live, with
//  their own access, and that lookup is itself logged.
//
//  IT NEVER THROWS. An act that happened must not be undone because the
//  record of it could not be written, and an act that was refused must not
//  look like it succeeded. So a failure here is logged by shape and the
//  caller carries on. The alternative - rolling back an acknowledged
//  escalation because a log insert failed - is worse in every case.
// ============================================================================

const getDBConnection = require("../../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// The actions this app writes. A closed list, so the Action filter on the
// F2 audit screen can offer them and so a typo cannot create a category
// nobody ever filters by.
const ACTIONS = Object.freeze({
    dm_review_requested: "Escalation review requested",
    dm_review_opened: "Escalation review opened",
    dm_review_closed: "Escalation review closed",
    dm_review_answered: "Escalation review answered",
    chat_export: "Chat export",
    presence_export: "Presence report export",
    audit_export: "Audit log export",
    escalation_resolved: "Escalation resolved",
    message_deleted: "Message deleted",
});

// The caller's address, for the IP column the frozen screen draws. Behind
// Nginx in production, where express is set to trust the proxy, so req.ip
// is the real client rather than the load balancer.
const addressOf = (req) => String((req && req.ip) || "").slice(0, 45) || null;

// One row. Returns nothing: nobody waits on the audit log and nobody
// branches on whether it worked.
async function write(req, { action, entity_type, entity_id = null, client_id = null, team_id = null, detail = null }) {
    const actor = (req && req.actor) || null;
    const actorType = !actor ? "system" : (actor.kind === "client" ? "client_user" : "employee");
    const actorId = !actor
        ? null
        : (actor.kind === "client" ? `c:${actor.client_user_id}` : actor.emp_id);

    try {
        await q(
            `INSERT INTO audit_log
                  (actor_type, actor_id, action, entity_type, entity_id,
                   client_id, team_id, detail, ip, user_agent)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                actorType, actorId, action, entity_type,
                entity_id === null ? null : String(entity_id),
                client_id, team_id,
                detail ? JSON.stringify(detail) : null,
                addressOf(req),
                String((req && req.get && req.get("user-agent")) || "").slice(0, 255) || null,
            ]
        );
    } catch (e) {
        // The shape, never the content. A failed audit write that logged
        // what it was trying to record would put the thing in the console
        // that the table was careful not to hold.
        console.error(`audit row could not be written (${action}):`, e.message);
    }
}

module.exports = { write, ACTIONS, addressOf };
