// ============================================================================
//  The setup trail.
//
//  Every change to dChat's setup leaves a row here naming the person who
//  made it. Not "dAdmin": the admin. That is the whole reason the shared key
//  is not accepted on its own.
//
//  APPEND ONLY, AND NOT ON TRUST. handover 007 installs two triggers on this
//  table that refuse every UPDATE and every DELETE, so the trail cannot be
//  tidied up later by anybody, including this code and including whoever
//  holds the database password. The grant tests prove the triggers are
//  really there by trying.
//
//  WHAT GOES IN A SUMMARY. A sentence a person can read on the Setup History
//  screen a month later: what changed, and to what. Names of clients, teams
//  and settings are fine, and so are email addresses of people being invited
//  or blocked, because that is the action being recorded. Message text, file
//  names and anything a client said are NOT setup and never appear here.
//
//  WRITING THE TRAIL IS PART OF THE CHANGE, NOT A COURTESY AFTERWARDS. If
//  the row cannot be written, the caller is told the change failed, even
//  when the change itself went in. An untracked change is worse than a
//  failed one, because the next person has no way to know it happened.
// ============================================================================

const getDBConnection = require("../../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// Matches the column widths in handover 007, so a long client name truncates
// here rather than being refused by MySQL half way through a change.
const MAX_ACTION = 80;
const MAX_ENTITY_TYPE = 40;
const MAX_ENTITY_ID = 64;
const MAX_SUMMARY = 500;

const clip = (v, max) => (v === null || v === undefined ? null : String(v).slice(0, max));

// The caller's address, for the trail only. Behind nginx the first entry of
// the forwarded header is the real client; Express gives it to us already
// resolved because server.js sets trust proxy to exactly one hop.
function ipOf(req) {
    const raw = (req && (req.ip || req.socket?.remoteAddress)) || "";
    return String(raw).slice(0, 45) || null;
}

// Record one setup change.
//
//   actor        the row from the setup gate; actor.emp_id is what is stored
//   action       short and stable, e.g. "Client created". The Setup History
//                screen groups and filters on this, so it is a vocabulary,
//                not free text.
//   entity_type  "client", "client_user", "team", "team_member", "invite",
//                "blocked_email", "setting", "domain"
//   entity_id    the id of the thing that changed, as a string
//   summary      the readable sentence
async function record(req, { actor, action, entity_type, entity_id = null, client_id = null, team_id = null, summary }) {
    if (!actor || !actor.emp_id) {
        throw new Error("the setup trail needs an actor; refusing to record a change anonymously");
    }
    if (!action || !entity_type || !summary) {
        throw new Error("the setup trail needs an action, an entity type and a summary");
    }

    await q(
        `INSERT INTO setup_history
            (actor_emp_id, action, entity_type, entity_id, client_id, team_id, summary, ip)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            clip(actor.emp_id, 20),
            clip(action, MAX_ACTION),
            clip(entity_type, MAX_ENTITY_TYPE),
            clip(entity_id, MAX_ENTITY_ID),
            client_id === null ? null : Number(client_id),
            team_id === null ? null : Number(team_id),
            clip(summary, MAX_SUMMARY),
            ipOf(req),
        ]
    );
}

module.exports = { record, ipOf };
