// ============================================================================
//  A REVIEW THAT NOBODY CLOSED CLOSES ITSELF.
//
//  Opening a private chat for review puts somebody else's messages on an
//  admin's screen. If that admin shuts their laptop instead of pressing
//  Close, the session row stays open for ever, the two people's banner
//  says their chat is being read for ever, and the audit log never records
//  an end.
//
//  So every session carries the moment it expires, written when it opens
//  from the Settings value, and this sweeper walks the ones that are past
//  it: it ends them, writes the audit row saying the clock did it rather
//  than a person, and tells everybody so the banner goes and the panel
//  shuts.
//
//  IT IS NOT THE ONLY GUARD. The expiry is also checked wherever a session
//  is read, so a sweeper that has not run yet cannot be the difference
//  between open and closed. This exists so the RECORD is right and the two
//  people's screens are right, not to be the lock.
// ============================================================================

const getDBConnection = require("../../config/db");
const bus = require("../realtime/bus");

const db = () => getDBConnection(process.env.DB_NAME);
const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// Until 019 has been run by hand the consent table and the expiry column
// do not exist yet. That is a handover file waiting on Shoban, not a
// fault, so it is said once and then left alone rather than every 30
// seconds for ever.
let toldAboutMissing = false;
function notYet(e) {
    const missing = e && (e.code === "ER_NO_SUCH_TABLE" || e.code === "ER_BAD_FIELD_ERROR");
    if (!missing) return false;
    if (!toldAboutMissing) {
        toldAboutMissing = true;
        console.log("review expiry is waiting for sql/handover/019 to be run.");
    }
    return true;
}

// Returns how many it closed, so the console line can say so.
async function sweep() {
    const due = await q(
        `SELECT s.session_id, s.request_id, s.opened_by, s.opened_time,
                r.conversation_id, r.escalation_id,
                c.team_id, t.client_id,
                TIMESTAMPDIFF(MINUTE, s.opened_time, NOW(3)) AS minutes_open
           FROM dm_review_session s
           JOIN dm_review_request r ON r.request_id = s.request_id
           JOIN conversation c ON c.conversation_id = r.conversation_id
           JOIN team t ON t.team_id = c.team_id
          WHERE s.ended_time IS NULL
            AND s.expires_time IS NOT NULL
            AND s.expires_time <= NOW(3)
          LIMIT 100`
    );
    if (!due.length) return 0;

    // Required here rather than at the top: these pull in the database
    // config, and this module is loaded while the server is still being
    // put together.
    const audit = require("../../src/backend_routes/utils/audit");
    const conv = require("../../src/backend_routes/utils/conversations");

    let closed = 0;
    for (const s of due) {
        const done = await q(
            `UPDATE dm_review_session
                SET ended_time = NOW(3), ended_reason = 'expired'
              WHERE session_id = ? AND ended_time IS NULL`,
            [s.session_id]
        );
        if (!Number(done.affectedRows)) continue;
        closed += 1;

        // No req, so the writer records it as the system, which is what it
        // was: nobody pressed anything.
        await audit.write(null, {
            action: "dm_review_closed",
            entity_type: "conversation",
            entity_id: s.conversation_id,
            client_id: s.client_id,
            team_id: s.team_id,
            detail: {
                request_id: Number(s.request_id),
                session_id: Number(s.session_id),
                by: "timer",
                minutes_open: Number(s.minutes_open) || 0,
            },
        });

        try {
            const members = await conv.memberKeysOf(s.conversation_id);
            const to = [...members.map((m) => m.member_key), `e:${s.opened_by}`];
            bus.toMembers(to, "dm_review:closed", {
                request_id: Number(s.request_id),
                session_id: Number(s.session_id),
                conversation_id: Number(s.conversation_id),
                reference: audit.REF(s.escalation_id),
                state: "closed",
                by: "timer",
            });
        } catch (e) {
            // The session is closed either way. A banner that lingers
            // until the next page load is not a reason to leave the row
            // open.
            console.error("review expiry could not tell the chat:", e.message);
        }
    }
    return closed;
}

// What the server actually calls every half minute. Swallows the one
// error that is not an error.
async function tick() {
    try {
        return await sweep();
    } catch (e) {
        if (notYet(e)) return 0;
        throw e;
    }
}

module.exports = { sweep, tick };
