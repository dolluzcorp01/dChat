// ============================================================================
//  THE SETUP GATE. Who is allowed to change dChat's setup, and over what.
//
//  THE SHAPE, AND WHY. dAdmin owns the screens; dChat owns the rules and the
//  side effects. So dAdmin's browser calls dAdmin's own backend, as every
//  other dAdmin page does, and dAdmin's backend forwards the call here,
//  server to server. That is the same shape dAdmin already uses to reach
//  dForms, which makes it a proven pattern in this suite rather than a new
//  idea.
//
//  THE KEY IS NOT A PERSON, AND THIS IS THE WHOLE POINT. A shared key says
//  "this came from dAdmin". It says nothing about who was sitting at the
//  screen, and a setup trail that can only say "dAdmin did it" is not a
//  trail. So every call carries the acting admin's employee id as well, and
//  all three of these must hold:
//
//    1. The key matches, compared in constant time.
//    2. The forwarded employee is real, active, not deleted, and has dChat
//       switched on.
//    3. Their tier is Admin or Sub Admin.
//
//  A valid key with no employee behind it is refused. An employee id with no
//  key is refused. The key can never stand in for a person.
//
//  WHAT A SUB ADMIN MAY TOUCH. An Admin may touch everything. A Sub Admin is
//  limited to the clients and teams listed for them in admin_scope, and with
//  no rows there they can touch nothing. Enforced here, on the server, on
//  every call, never by hiding a button.
//
//  NOTHING IN HERE IS EVER LOGGED. Not the key, not a comparison of it, not
//  a near miss. A log line saying a key was wrong is fine; a log line
//  carrying any part of it is not.
// ============================================================================

const crypto = require("crypto");

const dadmin = require("../auth/dadmin");
const getDBConnection = require("../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// The headers, matching what dAdmin already sends to dForms so there is one
// convention in the suite rather than two.
const KEY_HEADER = "x-admin-key";
const ACTOR_HEADER = "x-admin-emp-id";

// One message for every way the gate can refuse a caller, for the same
// reason sign-in has one: the difference between "wrong key", "no such
// employee" and "not an admin" is information, and the only person who
// learns anything from it is somebody who should not be here.
const REFUSED = "This call was refused.";

// ── The key ──────────────────────────────────────────────────────────────
// Constant time, so the comparison cannot be used to learn the key one byte
// at a time. timingSafeEqual throws on a length mismatch, which would itself
// leak the length, so both sides are hashed to a fixed width first.
function keyMatches(presented) {
    const expected = String(process.env.DCHAT_SETUP_KEY || "");
    if (!expected) return false;                       // not configured: refuse everything
    if (typeof presented !== "string" || !presented) return false;

    const a = crypto.createHash("sha256").update(presented).digest();
    const b = crypto.createHash("sha256").update(expected).digest();
    return crypto.timingSafeEqual(a, b);
}

// ── What a Sub Admin may touch ───────────────────────────────────────────
// Returns { all: true } for an Admin, or the explicit sets for a Sub Admin.
// A Sub Admin with no rows gets two empty sets, which means nothing, which
// is the correct starting point for somebody nobody has granted anything.
async function scopeFor(actor) {
    if (actor.tier === "admin") return { all: true, clients: null, teams: null };

    const rows = await q(
        `SELECT client_id, team_id
           FROM admin_scope
          WHERE emp_id = ? AND removed_time IS NULL`,
        [actor.emp_id]
    );

    const clients = new Set();
    const teams = new Set();
    for (const r of rows) {
        if (r.client_id !== null) clients.add(Number(r.client_id));
        if (r.team_id !== null) teams.add(Number(r.team_id));
    }

    // A team grant implies the client that team belongs to, for READING.
    // Without this, a Sub Admin given one team could not see the name of the
    // client it sits inside, and every screen would show "unknown".
    if (teams.size) {
        const owned = await q(
            `SELECT DISTINCT client_id FROM team WHERE team_id IN (?)`,
            [[...teams]]
        );
        for (const r of owned) clients.add(Number(r.client_id));
    }

    return { all: false, clients, teams };
}

// May this caller act on this client? Asked before every read and every
// write that names one.
function canUseClient(scope, client_id) {
    if (scope.all) return true;
    const id = Number(client_id);
    return Number.isFinite(id) && scope.clients.has(id);
}

// May this caller act on this team? A team grant, or a grant of the client
// the team belongs to, both count. The caller passes the team's own client
// id, which it has already read.
function canUseTeam(scope, team_id, client_id) {
    if (scope.all) return true;
    const t = Number(team_id);
    if (Number.isFinite(t) && scope.teams.has(t)) return true;
    return canUseClient(scope, client_id);
}

// A fragment for WHERE clauses that list clients. Returns null for an Admin,
// meaning "no restriction". For a Sub Admin with nothing, it returns a list
// that cannot match, rather than no restriction, because an empty IN list is
// a syntax error and "no restriction" would be the opposite of the truth.
function clientFilter(scope) {
    if (scope.all) return null;
    return scope.clients.size ? [...scope.clients] : [-1];
}

// ── The middleware ───────────────────────────────────────────────────────
// Express 5. Attaches req.setupActor and req.setupScope, or refuses.
function requireSetupCaller(req, res, next) {
    const presented = req.get(KEY_HEADER);
    const empId = req.get(ACTOR_HEADER);

    // The key first. An unknown caller must not be able to make dChat read
    // the directory, which would turn this endpoint into a way to ask
    // whether an employee id exists.
    if (!keyMatches(presented)) {
        console.error(`setup: refused a call to ${req.method} ${req.baseUrl}${req.path} (key)`);
        return res.status(401).json({ message: REFUSED });
    }

    if (typeof empId !== "string" || !empId.trim()) {
        console.error(`setup: refused a call to ${req.method} ${req.baseUrl}${req.path} (no acting admin)`);
        return res.status(401).json({ message: REFUSED });
    }

    dadmin
        .setupActor(empId.trim())
        .then(async (actor) => {
            if (!actor) {
                // Logged WITH the employee id, deliberately. This one is
                // worth being able to chase: either somebody is forwarding a
                // stale id, or a real admin has lost access and does not
                // know why.
                console.error(`setup: refused a call from emp_id ${empId.trim()} (not an eligible admin)`);
                return res.status(403).json({ message: REFUSED });
            }

            req.setupActor = actor;
            req.setupScope = await scopeFor(actor);
            next();
        })
        .catch((e) => {
            console.error("setup: could not check the caller:", e.message);
            res.status(503).json({ message: "dChat cannot reach its directory right now. Try again shortly." });
        });
}

module.exports = {
    requireSetupCaller,
    keyMatches,
    scopeFor,
    canUseClient,
    canUseTeam,
    clientFilter,
    KEY_HEADER,
    ACTOR_HEADER,
    REFUSED,
};
