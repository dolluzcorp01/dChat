// ============================================================================
//  THE UNREAD SWEEP. "Email me if a mention or DM is unread for 15 min."
//
//  F1 page 6 offers that switch and this is the thing behind it. The dot on
//  the rail is enough while dChat is open; this is for the hour somebody is
//  not looking at it.
//
//  WHAT COUNTS, AND WHAT DELIBERATELY DOES NOT.
//
//  A direct message, or a message in any room that named this person -
//  @them, @channel or @here. NOT every unread message in every channel: a
//  busy workspace would email somebody all day and the switch would be off
//  by Tuesday. The switch says "a mention or DM" and that is exactly what
//  this asks for.
//
//  FIFTEEN MINUTES, measured from when the message was sent. A message two
//  minutes old is not unread, it is new.
//
//  MUTED IS MUTED, and so is "notifications off" for a room. A conversation
//  muted until some time is not emailed about before then, and one set to
//  none is not emailed about at all: muting a room and then being emailed
//  about it is the app ignoring the only instruction it was given.
//
//  SOMEBODY WHO HAS LEFT A ROOM hears nothing about it either - the
//  membership row stays for the history, and removed_time is what says it
//  is no longer theirs.
//
//  SENT ONCE, and that is what handover 031's column is for. Without it the
//  sweep would find the same unread message every few minutes and send the
//  same email until the person read it. The mark is the highest message id
//  they have been emailed about in that conversation, so a message that
//  arrives a minute after the email is still a reason to send another one
//  later - a time-based mark would silently swallow it.
//
//  THE MARK GOES DOWN FIRST, as it does in the overdue sweep, and for the
//  same reason: the other order can email somebody twice if the process
//  stops in between, and the unread dot is on their rail either way.
//
//  THE EMAIL CARRIES NOTHING. Not the words, not the sender, not the room,
//  not a count. "You have an update, open dChat". The log line is a count
//  too: no key, no room, no address.
//
//  THREE MINUTES BETWEEN SWEEPS. Fifteen is the promise, so a sweep every
//  three means nobody waits more than eighteen, and it is small enough that
//  a day of it is under five hundred queries.
// ============================================================================

const getDBConnection = require("../../config/db");
const personPref = require("../../src/backend_routes/utils/person_pref");
const notify = require("../../src/backend_routes/utils/ticket_notify");
const { sendTemplate } = require("../../src/backend_routes/utils/mailer");

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        getDBConnection(process.env.DB_NAME).query(sql, params, (e, r) =>
            (e ? reject(e) : resolve(r)))
    );

// The promise on the switch, in minutes.
const QUIET_MINUTES = 15;

// How many people to email in one pass. A ceiling rather than a page: if
// five hundred people are owed an email at once, something else has gone
// wrong and sending five hundred would make it worse. The rest are picked
// up at the next sweep.
const BATCH = 50;

// One row per person who is owed an email, carrying the conversation and
// the message id to mark. A person in three quiet conversations gets ONE
// email, not three, so the rows are grouped by person below.
async function owed(now) {
    return q(
        `SELECT cm.conversation_id,
                cm.member_key,
                MAX(m.message_id) AS newest_id
           FROM conversation_member cm
           JOIN conversation c
             ON c.conversation_id = cm.conversation_id
            AND c.deleted_time IS NULL
           JOIN message m
             ON m.conversation_id = cm.conversation_id
            AND m.deleted_time IS NULL
            AND m.sender_key <> cm.member_key
            AND m.message_id > IFNULL(cm.last_read_message_id, 0)
            AND m.message_id > IFNULL(cm.unread_told_message_id, 0)
            AND m.created_time < DATE_SUB(?, INTERVAL ? MINUTE)
          WHERE cm.removed_time IS NULL
            AND cm.notify_pref <> 'none'
            AND (cm.muted_until IS NULL OR cm.muted_until < ?)
            AND (
                 c.kind = 'dm'
                 OR EXISTS (
                     SELECT 1 FROM message_mention mn
                      WHERE mn.message_id = m.message_id
                        AND mn.mention_key IN (cm.member_key, '@channel', '@here')
                 )
                )
          GROUP BY cm.conversation_id, cm.member_key
          LIMIT ${BATCH * 4}`,
        [now, QUIET_MINUTES, now]
    );
}

async function sweep(at = new Date()) {
    const rows = await owed(at);
    if (!rows.length) return 0;

    // One email per person, however many quiet rooms they have. The marks
    // are still per conversation, because that is where "already told"
    // lives.
    const byPerson = new Map();
    for (const row of rows) {
        if (!byPerson.has(row.member_key)) byPerson.set(row.member_key, []);
        byPerson.get(row.member_key).push(row);
    }

    const keys = [...byPerson.keys()].slice(0, BATCH);

    // THE SWITCH DECIDES. Its fallback is on, which is what the screen
    // shows a new account, so somebody who has never opened the profile
    // panel still gets the email the screen says they will.
    const prefs = await Promise.all(keys.map((k) => personPref.prefsFor(k)));
    const wanted = keys.filter((k, i) => Boolean((prefs[i] || {}).notify_unread_email));
    if (!wanted.length) return 0;

    // Matched BY KEY, never by position: addressesFor reads two directories
    // and a person who has been deactivated since the message arrived is
    // simply not in the answer, which would otherwise shift everybody after
    // them onto the wrong address.
    const addresses = new Map(
        (await notify.addressesFor(wanted)).map((a) => [a.key, a])
    );
    let sent = 0;

    for (const key of wanted) {
        const person = addresses.get(key);

        // THE MARK GOES DOWN FIRST, in every room this person is owed an
        // email for, and the WHERE repeats the condition so two servers
        // running this at once cannot both claim the same row.
        let claimed = 0;
        for (const row of byPerson.get(key)) {
            const done = await q(
                `UPDATE conversation_member
                    SET unread_told_message_id = ?
                  WHERE conversation_id = ?
                    AND member_key = ?
                    AND IFNULL(unread_told_message_id, 0) < ?`,
                [row.newest_id, row.conversation_id, key, row.newest_id]
            );
            claimed += done.affectedRows;
        }
        if (!claimed) continue;

        if (!person || !person.email) continue;

        try {
            await sendTemplate({
                to: person.email,
                template: "chat_unread",
                vars: { firstName: person.firstName },
            });
            sent += 1;
        } catch (e) {
            // The mark stays down and the address is not logged. The dot is
            // on their rail either way, and a retry loop around somebody's
            // inbox is worse than one missed email.
            console.error("unread sweep: an update mail did not send:", e.message);
        }
    }

    return sent;
}

module.exports = { sweep, BATCH, QUIET_MINUTES };
