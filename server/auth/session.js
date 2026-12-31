// ============================================================================
//  THE GATE. One place decides whether somebody is still allowed in dChat.
//
//  Every REST request goes through it. Every socket connection goes through
//  it. Every socket EVENT goes through it. There is deliberately no second
//  implementation anywhere, because the promise CLAUDE.md makes - revoke,
//  deactivate or block cuts access within one minute, open connections
//  included - is only as good as the least careful copy of this check, and a
//  second copy is how that promise quietly stops being true.
//
//  WHY A TOKEN IS NOT ENOUGH. A signed token says who signed in, possibly
//  seven days ago. It cannot say whether that person still works here, still
//  has dChat switched on, or was removed from the team whose conversation
//  they are reading. So the token is only ever used to learn an id, and
//  everything that matters is asked again, of the directory, now.
//
//  FIVE QUESTIONS, EVERY TIME:
//    1. Has a session revoke happened since this token was issued?
//    2. Has THIS SESSION been signed out? Every token handed out carries a
//       name of its own, and pressing Sign out puts that one name on the
//       ended list. The same person's other browser is untouched.
//    3. Has this person signed out of ALL DEVICES since this token was
//       issued? That is the separate, louder button, and it is a stamp
//       rather than a name because it has to reach sessions nobody is
//       holding.
//    4. Is this person still live and still allowed dChat?
//    5. Which teams are they in at this moment?
//
//  FAILS CLOSED. Every path that cannot get an answer refuses. A database
//  that is briefly unreachable means "try again shortly", never "let them in
//  because we could not check". That is the whole point of the module.
// ============================================================================

const dadmin = require("./dadmin");
const signout = require("./signout");
const getDBConnection = require("../../config/db");
const { teamIdsFor } = require("../../src/backend_routes/utils/teams");
const { clientName } = require("../../src/backend_routes/utils/client_name");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// ── The answers ──────────────────────────────────────────────────────────
// Three shapes, and the caller has to handle all three. `clear` means the
// cookies are stale and should be removed; `retry` means we could not check
// and the caller should not be signed out over it.
const allow = (actor, teams) => ({ ok: true, actor, teams });

const deny = (message, reason) => ({
    ok: false,
    status: 401,
    message,
    reason,
    clear: true,
});

const cannotCheck = () => ({
    ok: false,
    status: 503,
    message: "dChat cannot reach its directory right now. Try again shortly.",
    reason: "unreachable",
    // Deliberately NOT cleared. A blip in the database is not a reason to
    // throw away a valid session and make everybody sign in again.
    clear: false,
});

// The wording a person sees when they are cut off mid-session. One sentence,
// and it says who did it, because "you have been signed out" with no reason
// reads as a bug and generates a support call.
const ENDED_BY_ADMIN = "Your session was ended by an administrator.";
const ACCESS_OFF = "Your dChat access has been switched off.";
const SESSION_OVER = "Your session has ended. Sign in again.";
// Pressing Sign out ends every session that person has, so the next
// request from another tab lands here. It says what happened rather than
// reading as a fault.
const SIGNED_OUT_ALREADY = "You signed out. Sign in again to carry on.";

// ── Staff ────────────────────────────────────────────────────────────────
async function gateEmployee(principal) {
    // 1. The revoke list.
    //
    // dadmin.login_session_revoke holds one row per app key and employee, and
    // "*" as the employee id means everybody. revokedAtSeconds returns the
    // later of the two as a UNIX timestamp.
    //
    // Compared against the token's own issue time, so a revoke kills every
    // token handed out before it and nothing handed out after. revoked_at is
    // a datetime(3) and UNIX_TIMESTAMP keeps the milliseconds, which closes
    // the hole a whole-second comparison would leave: sign in at 10:00:00.2,
    // revoked at 10:00:00.9, and the fractional value is still greater than
    // the token's 10:00:00.
    const revokedSec = await dadmin.revokedAtSeconds(principal.id);
    if (revokedSec !== null && principal.iat && revokedSec > principal.iat) {
        return deny(ENDED_BY_ADMIN, "revoked");
    }

    // 2. This one session.
    if (principal.sid && await signout.isSessionEnded(principal.sid)) {
        return deny(SIGNED_OUT_ALREADY, "signed-out");
    }

    // 3. Their own sign-out, everywhere.
    //
    // dChat's own stamp, in dChat's own database, written when they press
    // Sign out. Read with the same rule as the revoke above and to the
    // same millisecond, so a token issued and a sign-out pressed inside
    // the same second cannot pass each other. A failure throws, and the
    // caller turns that into "try again shortly" rather than letting a
    // signed-out token through because a query did not answer.
    const signedOutSec = await signout.cutAtSeconds(principal.id);
    if (signedOutSec !== null && principal.iat && signedOutSec > principal.iat) {
        return deny(SIGNED_OUT_ALREADY, "signed-out");
    }

    // 4. Still live, still allowed.
    //
    // liveEmployee is the access rule in one place: the row exists, is not
    // deleted, is active, and app_dChat is on. Deactivating somebody in
    // dAdmin, or switching dChat off for them, both land here.
    const actor = await dadmin.liveEmployee(principal.id);
    if (!actor) return deny(ACCESS_OFF, "no-access");

    // 5. Teams.
    const teams = await teamIdsFor({ kind: "employee", id: principal.id });

    return allow(actor, teams);
}

// ── Client users ─────────────────────────────────────────────────────────
// The client half of the same gate. Client sign-in is built in its own step;
// this is here now because the cut-off machinery above and the sweep below
// must treat both kinds identically from the day they exist. Building the
// sweep for staff only and adding clients later is exactly how one of them
// ends up with a check the other does not have.
//
// client_user.sessions_revoked_at is the client-side twin of
// dadmin.login_session_revoke. Revoke, Block and Deactivate all set it.
async function gateClient(principal) {
    const rows = await q(
        `SELECT client_user_id, client_id, email, first_name, last_name,
                status, deleted_time,
                UNIX_TIMESTAMP(sessions_revoked_at) AS revoked_sec
           FROM client_user
          WHERE client_user_id = ?
          LIMIT 1`,
        [principal.id]
    );

    const row = rows[0];
    if (!row || row.deleted_time) return deny(ACCESS_OFF, "no-access");

    // This one session, exactly as for an employee. A client signs in on a
    // phone and a laptop like anybody else.
    if (principal.sid && await signout.isSessionEnded(principal.sid)) {
        return deny(SIGNED_OUT_ALREADY, "signed-out");
    }

    // 'invited' means they have not finished setting up, 'deactivated' and
    // 'blocked' both mean out. Only 'active' is in, and naming the one that
    // passes rather than the three that fail means a status added later is
    // closed until somebody decides otherwise.
    if (row.status !== "active") return deny(ACCESS_OFF, "no-access");

    const revokedSec = row.revoked_sec === null ? null : Number(row.revoked_sec);
    if (revokedSec !== null && principal.iat && revokedSec > principal.iat) {
        return deny(ENDED_BY_ADMIN, "revoked");
    }

    const teams = await teamIdsFor({ kind: "client", id: row.client_user_id });

    // Never the raw address: see src/backend_routes/utils/client_name.js.
    const name = clientName(row);

    const actor = {
        kind: "client",
        client_user_id: row.client_user_id,
        client_id: row.client_id,
        name,
        first_name: row.first_name || "",
        email: row.email,
        // A client has no Dolluz role and no app tiles. Said explicitly so
        // nothing downstream has to guess what a missing field means.
        role: null,
        has_app_access: false,
    };

    return allow(actor, teams);
}

// ── The gate ─────────────────────────────────────────────────────────────
// principal is { kind: "employee" | "client", id, iat }, where iat is the
// token's issue time in whole seconds as the JWT carries it.
async function gate(principal) {
    if (!principal || principal.id === undefined || principal.id === null || principal.id === "") {
        return deny(SESSION_OVER, "no-token");
    }

    try {
        if (principal.kind === "employee") return await gateEmployee(principal);
        if (principal.kind === "client") return await gateClient(principal);
        return deny(SESSION_OVER, "unknown-kind");
    } catch (e) {
        // The reason goes to the log; the caller is told only that we could
        // not check. Never the query, never the id.
        console.error("session gate could not check:", e.message);
        return cannotCheck();
    }
}

module.exports = {
    gate,
    SIGNED_OUT_ALREADY,
    ENDED_BY_ADMIN,
    ACCESS_OFF,
    SESSION_OVER,
};
