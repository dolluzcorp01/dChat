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
    // HISTORY, NOT A FEATURE. The private chat review was removed in phase
    // 5 and nothing writes these five any more. Their rows are KEPT, by
    // decision: a record of somebody reading somebody else's messages is
    // exactly the kind you do not delete because the feature retired. The
    // words stay with them, because an old row that reads as a raw action
    // name is a row nobody can audit. Do not tidy these away.
    dm_review_requested: "Private chat review asked for",
    dm_review_answered: "Private chat review answered",
    dm_review_opened: "Private chat review opened",
    dm_review_closed: "Private chat review closed",
    dm_review_overridden: "Private chat review overridden",
    chat_export: "Chat export",
    presence_export: "Presence report export",
    audit_export: "Audit log export",

    // The escalation trail. An escalation is the reason this app exists
    // and until now not one of its steps reached the audit log, so the one
    // thing a reviewer most needs to follow was the one thing not written
    // down. The TITLE never appears here, and neither does a note: both
    // are typed by a person and are treated exactly like message text.
    escalation_raised: "Escalation raised",
    escalation_acknowledged: "Escalation acknowledged",
    escalation_owner_set: "Escalation owner changed",
    escalation_note_added: "Escalation note added",
    escalation_resolved: "Escalation resolved",
    escalation_reopened: "Escalation reopened",
    escalation_withdrawn: "Escalation withdrawn",

    message_deleted: "Message deleted by an admin",
});

// Whatever the driver gave us, as an object. Never throws: bad JSON in an
// old row means that row has no words, not that the page fails.
function parseDetail(detail) {
    if (!detail) return {};
    if (typeof detail === "object") return detail;
    try {
        const parsed = JSON.parse(String(detail));
        return parsed && typeof parsed === "object" ? parsed : {};
    } catch (e) {
        return {};
    }
}

// The caller's address, for the IP column the frozen screen draws. Behind
// Nginx in production, where express is set to trust the proxy, so req.ip
// is the real client rather than the load balancer.
// ONE MACHINE, ONE ADDRESS. Node reports the same laptop as "::1" over
// IPv6 and as "::ffff:127.0.0.1" when the same connection comes in mapped,
// so a single person reading one page produced two different looking
// addresses in the log and looked like two. Both are written, and shown,
// as the plain IPv4 address they mean.
function plainAddress(value) {
    const text = String(value || "").trim();
    if (!text) return null;
    if (text === "::1" || text === "0:0:0:0:0:0:0:1") return "127.0.0.1";
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(text);
    if (mapped) return mapped[1];
    return text.slice(0, 45);
}

const addressOf = (req) => plainAddress(req && req.ip);

// One row. Returns nothing: nobody waits on the audit log and nobody
// branches on whether it worked.
async function write(req, { action, entity_type, entity_id = null, client_id = null, team_id = null, detail = null }) {
    const actor = (req && req.actor) || null;
    const actorType = !actor ? "system" : (actor.kind === "client" ? "client_user" : "employee");
    // A MEMBER KEY, both kinds. This used to store a bare employee id for
    // staff and a "c:" key for a client, while the other writer in this
    // app stored a key for both. The Who column on the audit screen then
    // showed "DZIND148" on some rows and "Pavithran V V" on others,
    // because the name lookup only understands keys. One format, written
    // in one place; the reader also repairs the rows written before this.
    const actorId = !actor
        ? null
        : (actor.kind === "client" ? `c:${actor.client_user_id}` : `e:${actor.emp_id}`);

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

// ── A row in words ───────────────────────────────────────────────────────
//
// The Detail column used to print the stored JSON: {"to":"2026-12-21",
// "from":"2026-12-15","rows":2}. That is the shape the row is saved in and
// it is not a sentence. One function turns a row into English, used by the
// screen AND by the Excel export, so the two can never say different
// things about the same row.
//
// NOTHING IS INVENTED HERE. Every word comes from the action and from the
// identifiers and counts already in the row. A key with no value is left
// out rather than printed as "null", which is what "reason: null" was.

const DATE = (value) => {
    if (!value) return null;
    const text = String(value).slice(0, 10);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : text;
};

const COUNT = (n, one, many) => {
    const k = Number(n);
    if (!Number.isFinite(k)) return null;
    return `${k} ${k === 1 ? one : many}`;
};

const RANGE = (d) => {
    const from = DATE(d.from);
    const to = DATE(d.to);
    if (from && to) return `${from} to ${to}`;
    if (from) return `from ${from}`;
    if (to) return `up to ${to}`;
    return null;
};

// "ESC-008". Kept here so the audit log and the escalation screen spell a
// reference the same way.
const REF = (id) => (Number(id) > 0 ? `ESC-${String(Number(id)).padStart(3, "0")}` : null);

// ── WHICH CLIENTS ARE NOT REAL ───────────────────────────────────────────
//
// The smoke suite works in a test client with a team of its own, and it
// runs before every report, so on a development machine it writes far more
// audit rows than any person does. An admin opening the audit log to look
// at something that happened is reading a page mostly filled with a robot
// signing in and out.
//
// So the screen hides them by default and offers a switch to see them. The
// rows are NEVER deleted and the filter is NEVER applied on a sub admin's
// behalf without being visible: hiding something from an audit log quietly
// is the one thing an audit log must not do, which is why the switch is on
// the screen, says what it does, and carries into the export.
//
// MATCHED BY NAME, not by id, because the id differs on every machine the
// suite has ever been set up on. One list, used by the screen and by the
// spreadsheet, so the two cannot disagree about what a test row is.
const TEST_CLIENT_NAMES = Object.freeze(["Smoke Test Client"]);

const ANSWER = { allow: "Allowed", decline: "Declined" };

function describe(row, nameOf) {
    // mysql2 hands a JSON column back as an object on some servers and as
    // a string on others, depending on the driver's typeCast. Both arrive
    // here, so both are read: a list that silently shows nothing because
    // of a driver setting is worse than one that shows JSON.
    const d = parseDetail(row && row.detail);
    const bits = [];
    const add = (x) => { if (x) bits.push(x); };

    switch (row && row.action) {
        case "presence_export":
            add(RANGE(d));
            add(COUNT(d.rows, "row", "rows"));
            break;

        case "audit_export":
            add(RANGE(d));
            add(COUNT(d.rows, "row", "rows"));
            break;

        case "chat_export":
            add(RANGE(d));
            add(COUNT(d.messages, "message", "messages"));
            if (d.threads) add("threads included");
            add(d.reason ? `Reason: ${d.reason}` : null);
            break;

        case "message_deleted":
            add(d.sender_key === "system"
                ? "A message dChat wrote itself"
                : "Somebody else's message");
            add(d.conversation_id ? `in chat ${d.conversation_id}` : null);
            add(d.reason ? `Reason: ${d.reason}` : null);
            break;

        case "dm_review_requested":
            add(d.escalation_id ? `For ${REF(d.escalation_id)}` : null);
            add(d.waiting_on ? COUNT(d.waiting_on, "person to answer", "people to answer") : null);
            add(d.mode === "open" ? "Asking is turned off, so it was allowed at once" : null);
            add(d.reason ? `Reason: ${d.reason}` : null);
            break;

        case "dm_review_answered":
            add(ANSWER[d.answer] || null);
            add(d.escalation_id ? `for ${REF(d.escalation_id)}` : null);
            add(d.still_waiting_on
                ? COUNT(d.still_waiting_on, "person still to answer", "people still to answer")
                : (d.answer === "allow" ? "everybody has now allowed it" : null));
            break;

        case "dm_review_opened":
            add(d.escalation_id ? `For ${REF(d.escalation_id)}` : null);
            // The slice that was shown, so an opening can be checked
            // afterwards against what it was allowed to show.
            add(d.from && d.to ? `${d.from} to ${d.to}` : null);
            add(COUNT(d.messages, "message read", "messages read"));
            add(d.status === "opened_unanswered"
                ? "Opened on the urgent override, with no answer"
                : "Both people had allowed it");
            break;

        case "dm_review_overridden":
            add(d.escalation_id ? `For ${REF(d.escalation_id)}` : null);
            add(d.waited_minutes ? COUNT(d.waited_minutes, "minute waited", "minutes waited") : null);
            add("urgent escalation, nobody answered");
            break;

        case "dm_review_closed":
            add(d.by === "timer"
                ? "Closed by itself when its time ran out"
                : d.by === "escalation"
                    ? `Closed because the escalation was ${d.escalation_status || "closed"}`
                    : "Closed by the person reading it");
            add(d.minutes_open ? COUNT(d.minutes_open, "minute open", "minutes open") : null);
            break;

        case "escalation_raised":
            add(d.urgency === "urgent" ? "Urgent" : "Normal urgency");
            // Who it is for, in the words the screen uses. An old row has
            // no scope at all and simply says nothing here, which is
            // right: it was raised before the question existed.
            add(d.scope === "general" ? "for everyone on the client"
                : d.scope === "resource" ? "for named people"
                    : d.scope === "team" ? "for one team"
                        : null);
            add(d.scope === "resource" && d.people
                ? COUNT(d.people, "person named", "people named") : null);
            add(d.from_chat ? "raised from a chat" : "raised from the Escalations page");
            add(d.notified ? COUNT(d.notified, "person told", "people told") : null);
            break;

        case "escalation_acknowledged":
            add(d.took_ownership ? "Picked it up and became the owner" : "Picked it up");
            add(d.minutes ? COUNT(d.minutes, "minute after it was raised", "minutes after it was raised") : null);
            break;

        case "escalation_owner_set":
            // The row stores the employee id, because a name can change
            // and the record must not. The NAME is put back when the row
            // is read, so nobody has to know who DZIND002 is.
            add(d.owner
                ? `Owner set to ${d.owner_name || (nameOf && nameOf(`e:${d.owner}`)) || d.owner}`
                : "Owner cleared");
            add(d.with_acknowledgement ? "as part of acknowledging it" : null);
            break;

        case "escalation_note_added":
            // The note itself never comes near this table.
            add("An internal note was written. Clients never see one");
            break;

        case "escalation_resolved":
            // "Resolved", and how long it took. It used to end with
            // whether the resolution had been posted into a chat, which
            // was true of the app it was written for and is not true of
            // this one: an escalation is raised on its own page now and
            // belongs to no chat, so every new row said "there was no
            // chat to post it in", which reads like something went wrong
            // when nothing did. The flag is still written and is simply
            // not drawn; old rows read as "Resolved" too.
            add("Resolved");
            add(d.minutes ? COUNT(d.minutes, "minute to resolve", "minutes to resolve") : null);
            break;

        case "escalation_reopened":
            add("Reopened after being resolved");
            add(d.times ? COUNT(d.times, "time so far", "times so far") : null);
            break;

        case "escalation_withdrawn":
            add("Taken back by the person who raised it");
            add(d.minutes ? COUNT(d.minutes, "minute after raising", "minutes after raising") : null);
            break;

        default:
            break;
    }

    if (bits.length) {
        const first = bits[0];
        return [first.charAt(0).toUpperCase() + first.slice(1), ...bits.slice(1)].join(", ");
    }

    // An action with nothing worth saying, or one added since. Better an
    // empty cell than a line of JSON: the row's action already says what
    // happened, and the identifiers are in their own columns.
    return "";
}

module.exports = {
    write, ACTIONS, addressOf, describe, detailOf: parseDetail, plainAddress, REF,
    TEST_CLIENT_NAMES,
};
