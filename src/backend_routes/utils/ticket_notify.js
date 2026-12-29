// ============================================================================
//  TELLING PEOPLE ABOUT A TASK.
//
//  ONE PLACE, AND THERE IS A REASON IT IS NOT TEN. Ten things can happen
//  to a task - assigned, started, ETA changed, handed on, done, reopened,
//  cancel asked, cancel accepted, cancel declined, gone overdue - and every
//  one of them has to tell the right people, in the app, on the rail badge,
//  and by email. Ten routes each deciding that for themselves is ten chances to
//  get the audience wrong, and the one that gets it wrong sends a person's
//  work to somebody who is not on the task.
//
//  SO THE AUDIENCE IS WORKED OUT HERE, FROM THE ROW, and never from
//  anything a request said. It is the three roles on the task, minus
//  whoever did the thing, because nobody needs telling about their own
//  action. Admins are NOT told: sir's answer 9 is that they may see a task,
//  and a notification is not seeing, it is being sent for.
//
//  WHAT GOES OUT, AND WHAT CANNOT:
//
//    IN THE APP, over the socket, the whole row. It is going only to people
//    the fence already lets read it, and the screen needs the new state.
//
//    BY EMAIL, NOTHING AT ALL, since 29 December. Pavithran asked for task
//    mail to stop: everything here is on the screen within a second and on
//    the rail badge, and ten events each mailing three people is how a
//    notification ends up in a folder nobody opens. The ticket_update
//    template is still in the mailer, unused, because this will be asked
//    for again and the switch is one block in tell(), below.
//
//    IF IT COMES BACK it comes back as it was: the reference and nothing
//    else. Not the title, not the description, not the ETA, and NOT WHICH
//    OF THE TEN THINGS HAPPENED. "Your task is overdue" in a subject line
//    tells a mail server, a phone lock screen and anybody over a shoulder
//    that this person is late with something, which is nobody's business
//    but theirs and the two people on the task.
//
//    IN THE LOG, the reference and the verb. Never a title.
//
//  NOTHING HERE BLOCKS A ROUTE. A task that was marked done is done
//  whether or not a socket was attached, and a route that failed because a
//  notification failed would be a route that undoes real work for the sake
//  of telling somebody about it.
// ============================================================================

const getDBConnection = require("../../../config/db");
const bus = require("../../../server/realtime/bus");
const conv = require("./conversations");
const dadmin = require("../../../server/auth/dadmin");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// The ten. Kept as a list so a typo in a route is a crash here rather than
// a notification nobody ever receives.
const EVENTS = Object.freeze([
    "assigned",
    // Handover 039. The person it is for pressed Start, which is the only
    // way a task becomes In progress.
    "started",
    "eta_changed",
    "handed_on",
    "done",
    "reopened",
    "cancel_requested",
    "cancel_accepted",
    "cancel_declined",
    "overdue",
]);

// TKT-014. The same shape the route and the screen use; it is duplicated
// rather than imported because importing the route file here would be a
// circle, and a three line function is cheaper than one.
const referenceOf = (id) => `TKT-${String(id).padStart(3, "0")}`;

// Everybody on a task, as member keys, with no duplicates. The worker is
// usually the owner, which is why this is a Set.
function peopleOn(row) {
    return [...new Set([row.assigner_key, row.owner_key, row.worker_key].filter(Boolean))];
}

// Their email addresses, for the ones that have one. A client user's
// address comes from the database; an employee's from dAdmin.
async function addressesFor(keys) {
    const split = keys.map((key) => ({ key, ...(conv.splitMemberKey(key) || {}) }))
        .filter((x) => x.member_type);

    const out = [];

    const empIds = split.filter((x) => x.member_type === "employee").map((x) => x.emp_id);
    if (empIds.length) {
        const staff = await dadmin.listActiveEmployees();
        for (const person of staff) {
            if (empIds.includes(person.emp_id) && person.email) {
                // The key rides along so a caller that started from member
                // keys can match an address back to one. The ticket mail
                // does not need it; the unread sweep does, and a second
                // copy of this lookup is a second place for a deactivated
                // person to keep receiving mail.
                out.push({
                    key: `e:${person.emp_id}`,
                    email: person.email,
                    firstName: person.first_name || person.name || "there",
                });
            }
        }
    }

    const userIds = split
        .filter((x) => x.member_type === "client_user")
        .map((x) => Number(x.client_user_id));
    if (userIds.length) {
        const users = await q(
            `SELECT client_user_id, first_name, email FROM client_user
              WHERE client_user_id IN (?) AND deleted_time IS NULL AND status = 'active'`,
            [userIds]
        );
        for (const u of users) {
            if (u.email) {
                out.push({
                    key: `c:${u.client_user_id}`,
                    email: u.email,
                    firstName: u.first_name || "there",
                });
            }
        }
    }

    return out;
}

// ── TELL THEM ────────────────────────────────────────────────────────────
//
//   row    the ticket as the database has it, AFTER the change
//   event  one of EVENTS
//   byKey  who did it, so they are not told about themselves. Null for the
//          overdue sweeper, which nobody did: both people hear about that.
//   extra  anything the screen needs that is not on the row, such as the
//          key of the person the work was handed to. Never emailed.
//
// Returns the keys it told, so a route can log the count and a test can
// read the audience rather than infer it.
async function tell(row, event, byKey, extra = {}) {
    if (!EVENTS.includes(event)) {
        throw new Error(`ticket_notify: no such event "${event}"`);
    }
    if (!row || !row.ticket_id) return [];

    const reference = referenceOf(row.ticket_id);
    const audience = peopleOn(row).filter((key) => key !== byKey);
    if (!audience.length) return [];

    // IN THE APP FIRST, because it is instant and it is the one somebody is
    // actually looking at. The payload carries the row, which every person
    // in the audience is already allowed to read.
    try {
        bus.toMembers(audience, "ticket:update", {
            ticket_id: Number(row.ticket_id),
            reference,
            event,
            status: row.status,
            cancel_state: row.cancel_state,
            // Null, not zero, when the task has no deadline. Handover 038:
            // Number(null) is 0, which the card would draw as 1970 and read
            // as overdue forever.
            eta_ms: row.eta_ms === null || row.eta_ms === undefined ? null : Number(row.eta_ms),
            worker_key: row.worker_key,
            ...extra,
        });
    } catch (e) {
        // A socket that is not attached is not a reason to fail a route.
        console.error(`ticket ${reference} ${event}: could not reach the socket:`, e.message);
    }

    // AND NO EMAIL. Pavithran, 29 December: "for tickets for now no need i
    // will tell you if that needed in future". Ten events each mailing
    // three people is the notification that gets filtered to a folder, and
    // everything a task does is already on the screen within a second and
    // on the rail badge.
    //
    // THE TEMPLATE IS LEFT IN THE MAILER, unused, because this is a
    // decision that is expected to be taken again: switching it back on is
    // this block, not a template written from nothing. Nothing else about
    // telling people has changed - the socket above is still the same
    // socket and the audience is still worked out from the row.

    // The reference, the verb and a count. NEVER a title.
    console.log(`ticket ${reference} ${event}: told ${audience.length}`);
    return audience;
}

// addressesFor is exported because the unread sweep needs exactly the same
// lookup: member keys in, real addresses out, both directories in one pass,
// nobody inactive. A second copy of it is a second place for a deactivated
// person to keep receiving mail.
module.exports = { tell, EVENTS, peopleOn, referenceOf, addressesFor };
