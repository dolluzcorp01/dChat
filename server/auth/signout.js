// ============================================================================
//  SIGNING OUT, AND MAKING IT TRUE.
//
//  WHAT WAS WRONG. Sign out cleared the cookies and nothing else. The token
//  inside them stayed good for its whole week, so a copy taken before the
//  press still worked, and a socket already open in another tab carried on
//  receiving messages until that tab was closed. Found in the security
//  review of 29 December.
//
//  WHAT IT IS NOW. TWO ACTS, AND THEY ARE NOT THE SAME SIZE.
//
//    Sign out              ends THIS browser's session and nothing else.
//                          The session's own name, handed out with the
//                          token, goes on the ended list and the gate
//                          refuses that one session. The same person's
//                          other browser is untouched.
//
//    Sign out of all       ends every session that person has, anywhere,
//    devices               by writing a stamp the gate compares against
//                          the issue time of every token. This is what
//                          Sign out used to do, and it is now a button of
//                          its own, next to Forget trusted browsers.
//
//  WHY BOTH. They answer two different worries. The quiet one is pressed
//  twenty times a day and must not log somebody out of their own desk
//  because they left a borrowed laptop. The loud one is pressed once,
//  when something has gone wrong, and has to reach everything.
//
//  A CLIENT HAS NO STAMP TABLE HERE. client_user.sessions_revoked_at
//  already exists, already means exactly this, and dChat already owns it.
//
//  A TOKEN FROM BEFORE ALL THIS carries no session name. Sign out clears
//  its cookies, as it always did, and Sign out of all devices still ends
//  it outright. The first sign-in after the change is exact.
//
//  THE SOCKETS GO AT ONCE. The sweep would catch them inside a minute on
//  its own; this does not wait, because the person is watching. The quiet
//  sign-out closes the sockets of that one session; the loud one closes
//  all of them.
// ============================================================================

const getDBConnection = require("../../config/db");
const bus = require("../realtime/bus");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// The wording the front end already shows when a session ends.
const SIGNED_OUT = "You signed out.";

// ── Reading ──────────────────────────────────────────────────────────────
// The stamp as whole seconds, to compare with the token's own issue time,
// or null when this person has never signed out. A failure THROWS rather
// than answering null: the gate turns that into "cannot check, try again",
// and a sign-out that quietly stopped counting because a query failed is
// the one answer this file must never give.
let saidNoTable = false;

async function cutAtSeconds(emp_id) {
    let rows;
    try {
        rows = await q(
            `SELECT UNIX_TIMESTAMP(cut_at) AS cut_sec FROM staff_signout WHERE emp_id = ? LIMIT 1`,
            [emp_id]
        );
    } catch (e) {
        // THE ONE ERROR THAT IS NOT A FAILURE: the table is not there
        // because handover 040 has not been run yet. Treating that as
        // "cannot check" would lock every employee out of dChat between
        // deploying the code and Shoban running the file, which is a
        // worse answer than the one this gives: nobody has signed out
        // yet, because there is nowhere for a sign-out to be recorded.
        // Said once, loudly, so it is not a silent downgrade.
        if (e && e.code === "ER_NO_SUCH_TABLE") {
            if (!saidNoTable) {
                saidNoTable = true;
                console.error("sign-out stamps are OFF: sql/handover/040 has not been run."
                    + " Signing out clears the cookies but does not end the token until it is.");
            }
            return null;
        }
        throw e;
    }
    if (!rows.length || rows[0].cut_sec === null) return null;
    return Number(rows[0].cut_sec);
}

// ── Writing ──────────────────────────────────────────────────────────────
async function cutStaff(emp_id) {
    await q(
        `INSERT INTO staff_signout (emp_id, cut_at) VALUES (?, NOW(3))
         ON DUPLICATE KEY UPDATE cut_at = NOW(3)`,
        [emp_id]
    );
}

async function cutClient(client_user_id) {
    await q(
        `UPDATE client_user SET sessions_revoked_at = NOW(3) WHERE client_user_id = ?`,
        [client_user_id]
    );
}

// ── One session ──────────────────────────────────────────────────────────
// The name the token carries goes on the ended list, with the moment the
// token would have run out anyway so the row can be thrown away later.
//
// A SESSION WITH NO NAME is a token handed out before any of this. There
// is nothing to write and nothing to refuse, and saying so is not an
// error: the cookies are still cleared and the browser is still out.
async function endSession(sid, memberKey, expSeconds) {
    if (!sid || !memberKey) return false;

    const expires = Number.isFinite(Number(expSeconds))
        ? new Date(Number(expSeconds) * 1000)
        : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    try {
        await q(
            `INSERT INTO session_revoked (sid, member_key, expires_at)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE revoked_at = NOW(3)`,
            [sid, memberKey, expires]
        );
    } catch (e) {
        // Handover 041 not run yet. Said once by the reader below, not
        // once per sign-out, and the answer is the honest one: this
        // session was not recorded as ended, so the cookies are the whole
        // of it for now.
        if (e && e.code === "ER_NO_SUCH_TABLE") {
            await isSessionEnded(sid).catch(() => {});
            return false;
        }
        throw e;
    }
    sweepSoon();
    return true;
}

// Has this one session ended? One lookup on the primary key. A missing
// table means handover 041 has not been run, which is said once and read
// as "no session has ended yet" for the same reason 040 is: locking
// everybody out between a deploy and a handover file is the worse answer.
let saidNoList = false;

async function isSessionEnded(sid) {
    if (!sid) return false;
    try {
        const rows = await q(`SELECT 1 FROM session_revoked WHERE sid = ? LIMIT 1`, [sid]);
        return rows.length > 0;
    } catch (e) {
        if (e && e.code === "ER_NO_SUCH_TABLE") {
            if (!saidNoList) {
                saidNoList = true;
                console.error("per-browser sign-out is OFF: sql/handover/041 has not been run."
                    + " Sign out clears the cookies; Sign out of all devices still works.");
            }
            return false;
        }
        throw e;
    }
}

// Rows past the moment their token would have expired prove nothing. Swept
// as we go rather than by a job: a few hundred at a time, never more often
// than once an hour, and a failure is not worth a word.
let sweptAt = 0;

function sweepSoon() {
    if (Date.now() - sweptAt < 60 * 60 * 1000) return;
    sweptAt = Date.now();
    q(`DELETE FROM session_revoked WHERE expires_at < NOW() ORDER BY expires_at LIMIT 500`)
        .catch(() => {});
}

// ── The sockets ──────────────────────────────────────────────────────────
// member_key is the 'e:' or 'c:' key every room is addressed by, so this
// reaches that person's sockets and nobody else's. With a session name it
// reaches the connections of that one session; without one, all of them.
function endSockets(memberKey, sid = null) {
    if (!memberKey) return false;
    return bus.endFor(memberKey, SIGNED_OUT, sid ? { sid } : undefined);
}

const keyOf = (actor) => (actor.kind === "client"
    ? `c:${actor.client_user_id}`
    : `e:${actor.emp_id}`);

// ── THE QUIET ONE: this browser ─────────────────────────────────────────
// Never throws at the caller: a sign-out that fails its bookkeeping still
// has to clear the cookies, and the person has still gone.
async function signOut(actor, session = {}) {
    if (!actor) return { ok: false };

    const memberKey = keyOf(actor);
    try {
        const named = await endSession(session.sid, memberKey, session.exp);
        endSockets(memberKey, named ? session.sid : null);
        return { ok: true, named };
    } catch (e) {
        // By shape, never by who.
        console.error("sign-out could not be recorded:", e.message);
        endSockets(memberKey, session.sid || null);
        return { ok: false };
    }
}

// ── THE LOUD ONE: everywhere ────────────────────────────────────────────
async function signOutEverywhere(actor) {
    if (!actor) return { ok: false };

    const memberKey = keyOf(actor);
    try {
        if (actor.kind === "client") await cutClient(actor.client_user_id);
        else await cutStaff(actor.emp_id);

        endSockets(memberKey);
        return { ok: true };
    } catch (e) {
        console.error("sign-out everywhere failed:", e.message);
        return { ok: false };
    }
}

module.exports = {
    cutAtSeconds, cutStaff, cutClient,
    endSession, isSessionEnded, endSockets,
    signOut, signOutEverywhere, SIGNED_OUT,
};
