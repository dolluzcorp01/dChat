// ============================================================================
//  THE PRESENCE ROLLUP. Four numbers per employee per day, and no history.
//
//  WHAT THIS IS FOR. The F2 presence report: first online, last seen, total
//  online and away, per person per day, with an Excel export. That is the
//  only thing that reads it.
//
//  WHAT IT DELIBERATELY IS NOT. There is no table of connects and
//  disconnects anywhere in dChat, and this is why: a row per event would
//  also be, as a side effect, a minute-by-minute record of when every
//  client's staff were at their desk, kept until somebody deleted it.
//  Nobody asked for that. So the rollup IS the storage: a state change adds
//  seconds to a running total and the moment itself is forgotten.
//
//  A CLIENT IS NEVER WRITTEN. The F1 screen says clients see a dot only and
//  the F2 screen says clients never see hours. A key starting "c:" is
//  dropped here before any SQL is built, and the table has a CHECK that
//  refuses one as well, so neither layer is the only thing standing between
//  a client and a timesheet.
//
//  IT NEVER THROWS INTO A SOCKET. Presence is a dot. A database that will
//  not take a rollup must not disconnect anybody or stop a message being
//  delivered, so every failure here is logged by shape and swallowed.
//
//  ACCURACY, HONESTLY. The totals are built from state changes, so a server
//  that is restarted loses the span in progress, up to the moment of the
//  last change. The alternative is writing every few seconds, which is the
//  event log this module exists to avoid. The report says what it counts.
// ============================================================================

const getDBConnection = require("../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// member_key -> { state, since } for the span currently running. In memory
// for the same reason presence.js is: one pm2 process in fork mode holds
// every connection, so this map is the whole truth.
const running = new Map();

// ── THE REPORTING DAY IS IST, AND SIR'S RULE 7 KEEPS IT THAT WAY ─────────
// The reporting day is IST, which is what the rest of the suite uses and
// what config/db.js sets the connection to. Worked out here rather than in
// SQL so the key and the row agree even if a span crosses midnight.
//
// This is the ONE place in dChat that still holds an offset as a number,
// and it is deliberate. on_date is a bucket, not a moment: it answers
// "which working day was this", and the working day at Dolluz is the
// Indian one wherever the person reading the report happens to be. If
// this followed the reader, the same row would land in two different days
// for two different people and the totals would stop adding up.
//
// first_online and last_seen in the same table ARE moments, and they are
// drawn in the reader's own zone like everything else.
const IST_OFFSET_MINUTES = 330;

function dayOf(when) {
    const shifted = new Date(when.getTime() + IST_OFFSET_MINUTES * 60 * 1000);
    return shifted.toISOString().slice(0, 10);
}

const isStaff = (memberKey) => typeof memberKey === "string" && memberKey.startsWith("e:");

// Add the span that just ended to the day it started in. A span that
// crossed midnight is attributed to the day it began, which is what
// somebody reading "16 Dec" expects of a shift that ran past twelve.
async function bank(memberKey, state, from, to) {
    const seconds = Math.max(0, Math.round((to - from) / 1000));
    if (!seconds) return;

    const column = state === "away" ? "away_seconds" : "online_seconds";

    await q(
        `INSERT INTO presence_day
              (member_key, on_date, first_online, last_seen, online_seconds, away_seconds)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
            first_online = LEAST(first_online, VALUES(first_online)),
            last_seen    = GREATEST(last_seen, VALUES(last_seen)),
            ${column}    = ${column} + VALUES(${column})`,
        [
            memberKey, dayOf(from), from, to,
            state === "away" ? 0 : seconds,
            state === "away" ? seconds : 0,
        ]
    );
}

// The one function the gateway calls. It is told what the dot now says and
// works out the rest: closing the span that was running and starting a new
// one, or neither when nothing changed.
//
// state is "online", "away" or "offline", exactly as presence.statusOf
// returns it.
async function record(memberKey, state) {
    if (!isStaff(memberKey)) return;

    const now = new Date();
    const was = running.get(memberKey);

    if (was && was.state === state) return;

    if (was) {
        try {
            await bank(memberKey, was.state, was.since, now);
        } catch (e) {
            console.error("presence rollup could not be written:", e.message);
        }
    }

    if (state === "offline") {
        running.delete(memberKey);
        return;
    }

    running.set(memberKey, { state, since: now });

    // The first appearance of the day has to land even if the person stays
    // online for hours before the next state change, or the report shows
    // nothing for somebody who is sitting there using the app.
    if (!was) {
        try {
            await q(
                `INSERT INTO presence_day
                      (member_key, on_date, first_online, last_seen, online_seconds, away_seconds)
                 VALUES (?, ?, ?, ?, 0, 0)
                 ON DUPLICATE KEY UPDATE last_seen = GREATEST(last_seen, VALUES(last_seen))`,
                [memberKey, dayOf(now), now, now]
            );
        } catch (e) {
            console.error("presence rollup could not be opened:", e.message);
        }
    }
}

// Close every running span. Called when the process is going down, so a
// planned restart does not lose the afternoon.
async function flush() {
    const now = new Date();
    const keys = [...running.keys()];
    for (const key of keys) {
        const was = running.get(key);
        running.delete(key);
        try {
            await bank(key, was.state, was.since, now);
        } catch (e) {
            console.error("presence rollup could not be flushed:", e.message);
        }
    }
    return keys.length;
}

// Tests only.
function reset() {
    running.clear();
}

module.exports = { record, flush, reset, dayOf, isStaff };
