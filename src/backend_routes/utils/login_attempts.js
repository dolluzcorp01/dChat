// ============================================================================
//  The sign-in lockout counter, in dchat.login_attempt.
//
//  In a table rather than in memory, which is the one place dChat differs
//  from dAttendance here. dAttendance keeps its counter in a process
//  variable, so a restart forgives every failed attempt and a second process
//  would have its own separate count. A table survives both.
//
//  THE RULE THAT MATTERS MOST IN THIS FILE: an address with no account
//  behind it is counted, locked and answered exactly like a real one. Not
//  approximately: the same row is written, the same lock applies, the same
//  words come back. If an unknown address were cheaper to try, trying
//  addresses would be how you learn who works here, and in an invite-only
//  app for an organisation handling patient data, the staff list is not a
//  free thing to give away.
//
//  That is also why the counter is read BEFORE the password is checked and
//  never after. Reading it afterwards would make a locked known address take
//  a bcrypt comparison longer than a locked unknown one, and the clock would
//  answer the question the words refused to.
//
//  Nothing here is ever logged. Not the address, not the outcome.
// ============================================================================

const getDBConnection = require("../../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// Five wrong tries, then fifteen minutes. CLAUDE.md sets both numbers.
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

// How long a run of failures stays "the same run". Four wrong passwords on
// Monday and one on Friday is not somebody guessing, and should not lock a
// real person out on their Friday morning typo.
const WINDOW_MINUTES = 60;

// The address, lowercased and trimmed, is the identity. Lowercased because
// mail addresses are not case sensitive in practice and five tries must not
// become ten by varying the capitals.
const normalize = (email) => String(email || "").trim().toLowerCase().slice(0, 190);

// Resolves to { locked: false } or { locked: true, retryAfterSeconds }.
// Called before the password is looked at, for every address, real or not.
async function check(email) {
    const identity = normalize(email);
    if (!identity) return { locked: false };

    try {
        const rows = await q(
            `SELECT locked_until, TIMESTAMPDIFF(SECOND, NOW(3), locked_until) AS secs
               FROM login_attempt
              WHERE identity_type = 'unknown' AND identity = ?
              LIMIT 1`,
            [identity]
        );
        const row = rows[0];
        if (!row || !row.locked_until) return { locked: false };

        const secs = Number(row.secs);
        if (!(secs > 0)) return { locked: false };

        return { locked: true, retryAfterSeconds: secs };
    } catch (e) {
        // Fails OPEN, and this is the one place in dChat's sign-in that does.
        // The lockout is a brake on guessing, not the authentication itself:
        // the password still has to be right on the very next line. A
        // database hiccup that locked every employee out of chat during an
        // escalation would be a worse outcome than a few extra guesses
        // getting through, and the per-address rate limit in front of the
        // route is still in effect either way.
        console.error("lockout read failed:", e.message);
        return { locked: false };
    }
}

// One wrong try. Returns the same shape as check(), describing the state
// AFTER this failure, so the caller can say "locked" on the fifth one.
//
// identity_type is always 'unknown' at this point and that is deliberate,
// not laziness: knowing whether the address belongs to an employee, to a
// client user or to nobody is exactly the thing being kept quiet, and a
// counter that recorded it would be a list of which addresses exist,
// readable by anyone who later got at the dchat database.
async function recordFailure(email) {
    const identity = normalize(email);
    if (!identity) return { locked: false };

    try {
        // One statement, so two attempts racing cannot both read four and
        // both write five. The count resets itself when the last failure is
        // older than the window, and the lock is set on the same pass.
        await q(
            `INSERT INTO login_attempt
                 (identity_type, identity, failed_count, first_failed_at, last_failed_at, locked_until)
             VALUES ('unknown', ?, 1, NOW(3), NOW(3), NULL)
             ON DUPLICATE KEY UPDATE
                 failed_count = IF(last_failed_at < NOW(3) - INTERVAL ? MINUTE, 1, failed_count + 1),
                 first_failed_at = IF(last_failed_at < NOW(3) - INTERVAL ? MINUTE, NOW(3), first_failed_at),
                 locked_until = IF(
                     IF(last_failed_at < NOW(3) - INTERVAL ? MINUTE, 1, failed_count + 1) >= ?,
                     NOW(3) + INTERVAL ? MINUTE,
                     locked_until
                 ),
                 last_failed_at = NOW(3)`,
            [identity, WINDOW_MINUTES, WINDOW_MINUTES, WINDOW_MINUTES, MAX_FAILURES, LOCK_MINUTES]
        );
    } catch (e) {
        console.error("lockout write failed:", e.message);
        return { locked: false };
    }

    return check(email);
}

// A sign-in that worked. The run of failures is over, so it is cleared
// rather than left to age out: somebody who mistyped four times and then got
// it right should not be one typo from a lockout tomorrow.
async function clear(email) {
    const identity = normalize(email);
    if (!identity) return;
    try {
        await q(
            `DELETE FROM login_attempt
              WHERE identity_type = 'unknown' AND identity = ?`,
            [identity]
        );
    } catch (e) {
        console.error("lockout clear failed:", e.message);
    }
}

// Housekeeping, called on a timer from server.js. Rows that are neither
// locked nor recently failed say nothing and are removed, so the table stays
// the size of "who is having trouble right now" rather than growing forever
// into a list of every address anybody has ever typed at the sign-in screen.
async function prune() {
    try {
        const r = await q(
            `DELETE FROM login_attempt
              WHERE (locked_until IS NULL OR locked_until < NOW(3))
                AND last_failed_at < NOW(3) - INTERVAL 1 DAY`
        );
        return r.affectedRows || 0;
    } catch (e) {
        console.error("lockout prune failed:", e.message);
        return 0;
    }
}

module.exports = { check, recordFailure, clear, prune, MAX_FAILURES, LOCK_MINUTES, WINDOW_MINUTES };
