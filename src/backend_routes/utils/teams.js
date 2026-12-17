// ============================================================================
//  Which teams a person belongs to, right now.
//
//  THE SCOPE OF EVERY QUERY AND EVERY SOCKET EVENT IN dCHAT. CLAUDE.md puts
//  it plainly: a client must never read, search, download, call or receive
//  events from another team. Every one of those checks starts here, so there
//  is one answer to "which teams" rather than one per feature, and one place
//  to get it wrong instead of forty.
//
//  Read fresh, never cached. Settings are cached for ten seconds because a
//  stale setting is a cosmetic problem; a stale team list is somebody reading
//  a conversation they were removed from. The one minute cut-off is a promise
//  about access, and a cache is exactly the thing that would quietly break it.
//
//  Teams are created in a later step. The table exists now, this reads it
//  now, and everything built on top of it inherits the scoping for free.
// ============================================================================

const getDBConnection = require("../../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// A principal is { kind: "employee" | "client", id }. Two kinds, one shape,
// because every scoping decision below this line treats them identically and
// the moment they stop being identical is the moment one of them gets missed.
function isPrincipal(principal) {
    if (!principal) return false;
    if (principal.kind !== "employee" && principal.kind !== "client") return false;
    return principal.id !== undefined && principal.id !== null && String(principal.id).length > 0;
}

// The team ids this person is a member of.
//
// Four conditions, and all four matter:
//   - the membership has not been removed
//   - the team has not been deleted
//   - the team is active rather than archived
//   - the row is for the right kind of member
//
// Archived counts as out. An archived team is one nobody should still be
// talking in, and leaving its members connected to it would mean archiving a
// team does nothing until everyone reconnects.
//
// Throws on a database error. It must: a caller that reads this as "no teams"
// would quietly show an empty app, and a caller that reads it as "all teams"
// would be a disaster. Everything above this fails closed on the throw.
async function teamIdsFor(principal) {
    if (!isPrincipal(principal)) return [];

    const employee = principal.kind === "employee";

    // The column is chosen from a fixed pair of literals, never built from
    // anything the caller supplied. The id itself is always a parameter.
    const rows = await q(
        `SELECT tm.team_id
           FROM team_member tm
           JOIN team t ON t.team_id = tm.team_id
          WHERE tm.removed_time IS NULL
            AND t.deleted_time IS NULL
            AND t.status = 'active'
            AND tm.member_type = ?
            AND ${employee ? "tm.emp_id = ?" : "tm.client_user_id = ?"}`,
        [employee ? "employee" : "client_user", principal.id]
    );

    // Sorted, so two reads of an unchanged membership compare equal and the
    // sweep does not churn rooms for no reason.
    return rows.map((r) => Number(r.team_id)).sort((a, b) => a - b);
}

// Do two team lists differ? Used by the sweep to decide whether a connection
// needs its rooms rebuilt. Both sides are sorted by teamIdsFor.
function sameTeams(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    return a.every((id, i) => id === b[i]);
}

module.exports = { teamIdsFor, sameTeams, isPrincipal };
