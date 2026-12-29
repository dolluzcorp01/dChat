// ============================================================================
//  server/auth/dadmin.js
//
//  THE ONLY FILE IN dChat THAT MAY TOUCH THE dadmin DATABASE.
//
//  CLAUDE.md: "All coupling to dAdmin lives in server/auth/dadmin.js."
//  That is a hard boundary, not a suggestion. No route, no socket handler and
//  no utility may call getDBConnection("dadmin") for itself. If something new
//  needs an employee fact, it gets a named function here, reviewed once, and
//  every caller shares it. The reason is simple: dadmin holds the payroll,
//  bank and identity-document columns of every employee in the company, and
//  dChat has no business with a single one of them.
//
//  THREE LAYERS GUARD THAT, deliberately overlapping:
//    1. MySQL grants. sql/handover/005 gives the dchat_app user SELECT on
//       eleven named employee columns and nothing else. A query for
//       bank_account_number is refused by the server, not by this code.
//    2. The allowlist below, which mirrors the grant. A test reads this
//       file's own source and fails if any other dadmin column is named in it.
//    3. Review. One file to read.
//
//  WRITES. dChat writes to exactly two dadmin tables, login_otp and
//  login_2fa_trust, because Addendum 06 says to reuse the shared sign-in
//  plumbing rather than build a second copy of it. Every statement against
//  them filters on app_key = 'dChat'. Nothing else in dadmin is writable.
//
//  LOGS. Never a code, a token, a password or a message. Errors are logged by
//  shape ("otp read failed"), never by content.
// ============================================================================

const bcrypt = require("bcryptjs");

const getDBConnection = require("../../config/db");

// The pool is fetched per query rather than on require, so loading this file
// never touches configuration. getDBConnection caches, so this is one object
// lookup and not a second pool. It matters because server.js refuses to start
// as the MySQL root user, and that check has to be able to run before
// anything has opened a connection to argue about.
const db = () => getDBConnection("dadmin");

// Which login_app_config / login_otp / login_session_revoke rows govern dChat.
// Every statement in this file that touches a shared table filters on it.
const APP_KEY = "dChat";

// Which employee.app_* column is dChat's access switch. New in handover 001.
const APP_COLUMN = "app_dChat";

// The dAdmin access grid stores dChat's pages under this category.
const ACCESS_CATEGORY = "dChat";

// ── The column allowlist ─────────────────────────────────────────────────
// Exactly the columns granted in sql/handover/005 and 009, in the same order.
// Kept as data, and asserted against this file's own text by the unit test,
// so the grant and the code cannot drift apart unnoticed.
//
// Eleven from 005: who the person is and whether they may use dChat.
const EMPLOYEE_COLUMNS = Object.freeze([
    "emp_id",
    "emp_first_name",
    "emp_last_name",
    "emp_mail_id",
    "emp_profile_img",
    "emp_department",
    "job_position",
    "emp_access_level",
    "active",
    "deleted_time",
    APP_COLUMN,
]);

// One more from handover 010, kept apart from the list above because it is
// not like the others and should not blend in: the bcrypt hash of the
// password an employee uses for every app in the suite.
//
// It is read in exactly one place, verifyPassword below, and it is SELECT
// only: dChat cannot change anybody's password, which is why "Forgot
// password?" sends people to the Inside D portal instead of resetting the
// shared password here. Read the top of handover 010 for what this grant
// costs and for the alternative if it is ever judged too wide.
const PASSWORD_COLUMN = "account_pass";

// One more, from handover 025, and kept apart from the eleven above for the
// same reason the password is: it answers a different question.
//
// reporting_manager holds one employee id: who this person reports to. It is
// read in exactly one place, managersOf below, and only when a resource
// escalation is raised, because sir's rule is that such an escalation also
// reaches the manager of each person it names. The answer is written into
// dchat.escalation_audience at raise time and never read again, so an
// escalation records the manager who was in post when it was raised.
//
// SELECT only. Who reports to whom stays dAdmin's to change.
const MANAGER_COLUMN = "reporting_manager";

// ── The launcher switches ────────────────────────────────────────────────
// The other eleven, from handover 009: one bit per app, read for the Apps
// item in the left rail and for nothing else.
//
// Keyed by the name app_visibility uses, which is not always the column name:
// the app is called dForms and the column is app_dForm. dAdmin's own access
// gate has the same pair, spelled the same way.
//
// "Inside D" is deliberately absent. It is the portal itself rather than an
// app somebody is granted, so it has no switch and is always offered.
const APP_SWITCH = Object.freeze({
    "dAdmin": "app_dAdmin",
    "dAssist": "app_dAssist",
    "dBug": "app_dBug",
    "dForms": "app_dForm",
    "dTime": "app_dTime",
    "dSlip": "app_dSlip",
    "dEpr": "app_dEpr",
    "dSpr": "app_dSpr",
    "dNews": "app_dNews",
    "dAttendance": "app_dAttendance",
    "dAI": "app_dAI",
    "dChat": APP_COLUMN,
});

// Every employee column dChat may read, which is the union of the two grants
// and the list the boundary test checks this file against.
const GRANTED_COLUMNS = Object.freeze([
    ...EMPLOYEE_COLUMNS,
    ...Object.values(APP_SWITCH).filter((c) => c !== APP_COLUMN),
    PASSWORD_COLUMN,
    MANAGER_COLUMN,
]);

// Promise wrapper over the callback pool, the same shape dSlip uses.
const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// ── Role tiers ───────────────────────────────────────────────────────────
// employee.emp_access_level is free text in the database, so it is mapped
// here rather than trusted. An unrecognised value maps to null, and a null
// tier can never be granted a page. Same four values dAdmin's AccessGate
// uses, so a role means the same thing in both apps.
const ROLE_COLUMN = Object.freeze({
    "Admin": "admin_access",
    "Sub Admin": "subadmin_access",
    "Manager": "manager_access",
    "User": "user_access",
});

const ROLE_TIER = Object.freeze({
    "Admin": "admin",
    "Sub Admin": "subadmin",
    "Manager": "manager",
    "User": "user",
});

function roleTier(accessLevel) {
    return ROLE_TIER[accessLevel] || null;
}

// ── The actor ────────────────────────────────────────────────────────────
// One shape for "a Dolluz employee as dChat sees them". Nothing in it is
// sensitive, and nothing outside this file ever sees a raw dadmin row.
function toActor(row) {
    if (!row) return null;
    const first = (row.emp_first_name || "").trim();
    const last = (row.emp_last_name || "").trim();
    const name = `${first} ${last}`.trim();
    return {
        kind: "employee",
        emp_id: row.emp_id,
        name: name || row.emp_id,
        first_name: first,
        email: row.emp_mail_id,
        avatar: row.emp_profile_img || null,
        department: row.emp_department || null,
        position: row.job_position || null,
        role: roleTier(row.emp_access_level),
        // Kept so a caller can tell "no such person" from "person without the
        // switch" where that distinction is safe to make. Sign-in must NOT use
        // it: a made-up address has to behave exactly like a real one.
        has_app_access: Number(row[APP_COLUMN]) === 1,
    };
}

const SELECT_EMPLOYEE = `
    SELECT emp_id, emp_first_name, emp_last_name, emp_mail_id, emp_profile_img,
           emp_department, job_position, emp_access_level, active, deleted_time,
           ${APP_COLUMN}
      FROM employee`;

// ── THE access rule ──────────────────────────────────────────────────────
// "May this employee use dChat right now." The record exists, is not deleted,
// is active, and has the dChat switch on. Asked on every request and on every
// socket event, so a leaver, a deactivation or a switched-off access column
// takes effect on the next click rather than at the next sign-in.
//
// Addendum 06 is explicit that the switch is enforced from day one, unlike
// app_dAI which has no check behind it. This function is that enforcement,
// and it is the only place the check lives.
//
// Resolves to an actor, or null. Throws on a database error, so the caller
// fails CLOSED: if dadmin cannot be reached, nobody is admitted.
async function liveEmployee(emp_id) {
    if (typeof emp_id !== "string" || !emp_id) return null;
    const rows = await q(
        `${SELECT_EMPLOYEE}
          WHERE emp_id = ? AND deleted_time IS NULL AND active = 1
          LIMIT 1`,
        [emp_id]
    );
    const actor = toActor(rows[0]);
    if (!actor || !actor.has_app_access) return null;
    return actor;
}

// The setup caller.
//
// Who dAdmin is allowed to act as when it forwards a setup call. Everything
// liveEmployee demands - real, not deleted, active, dChat switched on - plus
// a tier of Admin or Sub Admin, because changing who a client is and who can
// talk to them is not a thing a Manager or a User gets to do.
//
// It lives HERE rather than in the setup guard for one reason: this file is
// the only place in dChat allowed to read an employee row, and a guard that
// did its own lookup would be a second answer to "who is this person", which
// is exactly the thing the boundary tests exist to prevent.
//
// Returns null for anyone who fails any part of it. The caller cannot tell
// which part, and does not need to: the answer to the admin is the same
// either way.
// The tiers allowed to change dChat's setup.
const SETUP_TIERS = Object.freeze(["admin", "subadmin"]);

// The decision, with no database in it, so it can be tested against real row
// shapes rather than only against an unreachable host.
//
// THE TRAP THIS SHAPE EXISTS TO CLOSE, because it already caught us once:
// toActor has ALREADY turned emp_access_level into a tier and put it in
// .role. Calling roleTier on that a second time reads perfectly well and
// returns null for EVERYBODY, including a real Admin, because the map is
// keyed by the dAdmin labels ("Admin") and not by the tiers ("admin"). The
// symptom is every setup call refused with "not an eligible admin" and a
// correct-looking employee row, which sends you looking at the row.
// Login_server asks the same question the right way: actor.role === "admin".
function setupActorFrom(row) {
    const actor = toActor(row);
    if (!actor || !actor.has_app_access) return null;
    if (!SETUP_TIERS.includes(actor.role)) return null;
    return { ...actor, tier: actor.role };
}

async function setupActor(emp_id) {
    if (typeof emp_id !== "string" || !emp_id.trim()) return null;
    const rows = await q(
        `${SELECT_EMPLOYEE}
          WHERE emp_id = ? AND deleted_time IS NULL AND active = 1
          LIMIT 1`,
        [emp_id.trim()]
    );
    return setupActorFrom(rows[0]);
}

// Sign-in lookup. Deliberately does NOT apply the access rule: the sign-in
// route needs the same answer, the same wording and the same timing whether
// the address belongs to nobody, to a leaver or to somebody without the dChat
// switch. It applies liveEmployee itself once the password has been checked.
async function employeeByEmail(email) {
    if (typeof email !== "string" || !email) return null;
    const rows = await q(
        `${SELECT_EMPLOYEE}
          WHERE emp_mail_id = ?
          LIMIT 1`,
        [email.trim()]
    );
    if (!rows[0]) return null;
    return {
        ...toActor(rows[0]),
        is_live: rows[0].deleted_time === null && Number(rows[0].active) === 1,
    };
}

// The people directory and the "map an employee to a team" picker in dAdmin.
// Everyone who can use dChat, nobody who cannot.
// The same row, asked for a different reason, and named for that reason.
//
// liveEmployee answers "may this person START a session", which is a
// sign-in question and belongs to the sign-in door alone; a boundary test
// keeps every other file away from it. The setup screens ask something
// else: "is this a real employee I can make a team lead, or map into a
// team". Same row, no session in sight. Sharing the name would have meant
// widening that test until it stopped saying anything.
async function employeeForSetup(emp_id) {
    if (typeof emp_id !== "string" || !emp_id.trim()) return null;
    const rows = await q(
        `${SELECT_EMPLOYEE}
          WHERE emp_id = ? AND deleted_time IS NULL AND active = 1
          LIMIT 1`,
        [emp_id.trim()]
    );
    const actor = toActor(rows[0]);
    if (!actor || !actor.has_app_access) return null;
    return actor;
}

async function listLiveEmployees() {
    const rows = await q(
        `${SELECT_EMPLOYEE}
          WHERE deleted_time IS NULL AND active = 1 AND ${APP_COLUMN} = 1
          ORDER BY emp_first_name, emp_last_name`
    );
    return rows.map(toActor);
}

// Everybody on the payroll, switch or no switch.
//
// listLiveEmployees answers "who can use dChat today", and for anything that
// GRANTS access that is the right list. Two jobs need a different one:
//
//   1. The team mapping picker. Showing only people with the switch on makes
//      a brand new deployment look broken - the admin who just turned their
//      own access on sees a list of one and no way to tell whether the rest
//      of the company is missing or simply switched off. The picker lists
//      everyone and marks who still needs the switch, which is a sentence an
//      admin can act on in Access Center.
//
//   2. Resolving a name for an id already written down. A mapped employee, a
//      team lead or the actor on a trail row keeps their row after the switch
//      goes off, and showing a bare employee id where a name used to be helps
//      nobody.
//
// has_app_access rides along on every actor, so a caller that must still
// refuse somebody can, and the two questions stay apart in the code.
async function listActiveEmployees() {
    const rows = await q(
        `${SELECT_EMPLOYEE}
          WHERE deleted_time IS NULL AND active = 1
          ORDER BY emp_first_name, emp_last_name`
    );
    return rows.map(toActor);
}

// "Is this address a Dolluz employee's?"
//
// Asked before a client user is invited, and the only question that matters
// there is whether the address belongs to somebody on the payroll - not
// whether they are active, not whether they have dChat. A leaver's address
// is still a Dolluz address, and inviting it as a client user would create
// a second account for a person who already has one, on the wrong side of
// the wall. So this reads every row, deleted included, and the caller
// refuses on any of them.
//
// Returns { emp_id, name } or null. Case does not matter: the column is
// utf8mb4_unicode_ci, so the comparison is already case-insensitive, and the
// address is trimmed and lowered here as well so a caller cannot defeat it
// with a capital letter.
async function employeeWithEmail(email) {
    if (typeof email !== "string" || !email.trim()) return null;
    const rows = await q(
        `SELECT emp_id, emp_first_name, emp_last_name, emp_mail_id
           FROM employee
          WHERE LOWER(TRIM(emp_mail_id)) = ?
          LIMIT 1`,
        [email.trim().toLowerCase()]
    );
    if (!rows[0]) return null;
    const name = `${(rows[0].emp_first_name || "").trim()} ${(rows[0].emp_last_name || "").trim()}`.trim();
    return { emp_id: rows[0].emp_id, name: name || rows[0].emp_id, email: rows[0].emp_mail_id };
}

// NO employeeEmailDomains HERE, and it is not coming back.
//
// There was one, added so dChat could recognise its own client row from the
// domains employees use. It was wrong: a test employee on gmail.com made
// gmail.com "a Dolluz domain", and a real client whose allowed domain is
// gmail.com was told it was the Dolluz row and could never be given a user.
// Addresses are shared, reused and public, so they cannot say who a client
// IS. That fact lives on the client row now, in `client.is_internal`, set
// by hand in handover 035.

// One active employee, switch or no switch, for the same reason as above.
// Mapping somebody into a team is a plan for who talks to whom, and that plan
// is often drawn before Access Center catches up. The caller is handed
// has_app_access and decides; it must not be used to admit a session.
async function employeeForMapping(emp_id) {
    if (typeof emp_id !== "string" || !emp_id.trim()) return null;
    const rows = await q(
        `${SELECT_EMPLOYEE}
          WHERE emp_id = ? AND deleted_time IS NULL AND active = 1
          LIMIT 1`,
        [emp_id.trim()]
    );
    return toActor(rows[0]);
}

// ── Who reports to whom ──────────────────────────────────────────────────
// THE ONLY PLACE dChat READS A REPORTING LINE. One query for a whole set of
// employees, because a resource escalation may name several and a query per
// person would be a query per checkbox.
//
// Returns a Map from employee id to their manager's employee id. An employee
// with no manager recorded, or whose manager is not a live dChat employee,
// is simply absent from the map: a missing manager is an ordinary answer and
// the caller SKIPS them, which is sir's rule in his own words.
//
// THE MANAGER MUST BE A LIVE dChat EMPLOYEE to come back. Putting somebody
// on an escalation who cannot open dChat would be telling nobody; and the
// manager's own dChat switch is the thing that says whether they may read
// one at all.
//
// Throws nothing. A directory that cannot be read means no managers on this
// call, which is fewer people told rather than a raise that fails. The
// escalation itself must not be lost because a reporting line could not be
// looked up.
async function managersOf(empIds) {
    const wanted = [...new Set(
        (Array.isArray(empIds) ? empIds : [])
            .map((v) => String(v || "").trim())
            .filter(Boolean)
    )];
    if (!wanted.length) return new Map();

    try {
        const rows = await q(
            `SELECT emp_id, ${MANAGER_COLUMN}
               FROM employee
              WHERE emp_id IN (?) AND deleted_time IS NULL AND active = 1`,
            [wanted]
        );

        // The managers themselves, checked against the same live-and-switched-on
        // rule every other audience member passes.
        const live = new Set((await listLiveEmployees()).map((p) => p.emp_id));

        const out = new Map();
        for (const row of rows) {
            const boss = String(row[MANAGER_COLUMN] || "").trim();
            if (!boss) continue;
            if (!live.has(boss)) continue;
            // Nobody is their own manager for this purpose. A record that
            // points at itself would put the resource on their own
            // escalation, which is exactly what sir's answer 2 forbids.
            if (boss === row.emp_id) continue;
            out.set(row.emp_id, boss);
        }
        return out;
    } catch (e) {
        console.error("reporting managers could not be read:", e.message);
        return new Map();
    }
}

// ── The password ─────────────────────────────────────────────────────────
// THE ONLY PLACE dChat READS A PASSWORD HASH, and the only place it compares
// one. Everything about staff sign-in funnels through this function, so if
// the decision is ever taken to stop reading the hash and ask dAdmin over
// the server-to-server channel instead, this is the single function that
// changes and nothing above it has to know.
//
// Three things it does that are easy to leave out:
//
//   1. It never throws on bad input. bcrypt throws when handed a number, an
//      object or undefined, and this runs inside a sign-in route that needs
//      no session, so a throw here would be a way for anybody to take the
//      process down with one request.
//
//   2. It takes the same time whether the person exists or not. A missing
//      employee is compared against a real bcrypt hash of a value nobody
//      knows, so the work is done and the answer is still no. Returning
//      early for an unknown address would make unknown addresses measurably
//      faster to try, and the clock would then answer the question the
//      wording of the error carefully refuses to.
//
//   3. It says nothing about why. Not deleted, not inactive, no dChat
//      access, no such person, wrong password: all false, all identical.
//
// The caller still has to ask liveEmployee separately. A correct password
// is not permission.
const MAX_PASSWORD_LENGTH = 200;   // far above any real password, and a cap
                                   // on how much text can be fed to bcrypt

// A real bcrypt hash, of a value that is not a password and is not secret.
// Its only job is to cost the same to compare against as a real one.
const DUMMY_HASH = "$2a$10$N9qo8uLOickgx2ZMRZoMye1VdLLDVxvBTHVLKoVQ5n2u4YJ.Qm7Oe";

function isText(v) {
    return typeof v === "string" && v.length > 0 && v.length <= MAX_PASSWORD_LENGTH;
}

async function verifyPassword(emp_id, plain) {
    let hash = null;
    if (typeof emp_id === "string" && emp_id) {
        const rows = await q(
            `SELECT ${PASSWORD_COLUMN} AS hash
               FROM employee
              WHERE emp_id = ? AND deleted_time IS NULL AND active = 1
              LIMIT 1`,
            [emp_id]
        );
        if (rows[0] && typeof rows[0].hash === "string") hash = rows[0].hash;
    }

    // The comparison runs either way. When there is no hash to compare
    // against, it runs against the dummy and the answer is thrown away.
    const against = hash || DUMMY_HASH;
    let matched = false;
    try {
        matched = bcrypt.compareSync(isText(plain) ? plain : "", against);
    } catch (e) {
        // A damaged hash in the database is a no, not a crash.
        console.error("password compare failed:", e.message);
        matched = false;
    }

    return Boolean(hash) && isText(plain) && matched;
}

// ── The role grid ────────────────────────────────────────────────────────
// dAdmin's Access Configuration page, read the same way dAdmin's own gate
// reads it, including the newest-row-wins dedupe. access_levels has no unique
// key on (category, page_name), so duplicates are possible and an older row
// must never be allowed to grant what a newer one withdrew.
//
// Returns a Set of the dChat page names open to that tier. An unknown tier
// gets an empty set, so it can be granted nothing at all.
async function allowedPages(tier) {
    const column = ROLE_COLUMN[
        Object.keys(ROLE_TIER).find((k) => ROLE_TIER[k] === tier)
    ];
    if (!column) return new Set();

    // The column name is chosen from the frozen map above and never from a
    // request, which is why it can be interpolated. Every value is a
    // parameter. There is no other interpolation anywhere in this file.
    const rows = await q(
        `SELECT page_name, ${column} AS allowed
           FROM access_levels
          WHERE category = ?
          ORDER BY access_id DESC`,
        [ACCESS_CATEGORY]
    );

    const seen = new Set();
    const open = new Set();
    for (const row of rows) {
        if (seen.has(row.page_name)) continue;   // newest access_id already decided
        seen.add(row.page_name);
        if (Number(row.allowed) === 1) open.add(row.page_name);
    }
    return open;
}

// ── The launcher tiles ───────────────────────────────────────────────────
// What the Apps item in the left rail offers. Two facts decide it, and both
// have to say yes:
//
//   1. app_visibility, which dAdmin's Inside D > App Visibility page writes.
//      A hidden app is offered to nobody.
//   2. The employee's own app_* switch, granted by handover 009. An app
//      somebody has not been given is not offered to them.
//
// Before 009 only the first was readable, so the tiles could say "this app
// exists" but not "you can open it", and a person could click through to a
// sign-in wall. Nothing leaked, because every app gates itself, but it was a
// poor thing to show on purpose.
//
// dChat is left out of its own launcher: you are already in it.
//
// The maintenance flag is reported rather than used to hide a tile. An app in
// maintenance is still the person's app, and "down for maintenance" on the
// tile is a more useful answer than the tile quietly disappearing.
async function appTilesFor(emp_id) {
    if (typeof emp_id !== "string" || !emp_id) return [];

    // The column list is built from the frozen map above and never from a
    // request. Every value in this file is still a parameter.
    const columns = Object.values(APP_SWITCH).join(", ");

    const [mine] = await q(
        `SELECT ${columns}
           FROM employee
          WHERE emp_id = ? AND deleted_time IS NULL AND active = 1
          LIMIT 1`,
        [emp_id]
    );
    if (!mine) return [];

    const visible = await q(
        `SELECT app_name, mode, maintenance
           FROM app_visibility
          WHERE mode <> 'hidden'
          ORDER BY app_name`
    );

    return visible
        .filter((row) => {
            if (row.app_name === ACCESS_CATEGORY) return false;   // not its own tile
            const column = APP_SWITCH[row.app_name];
            if (!column) return true;                             // the portal itself
            return Number(mine[column]) === 1;
        })
        .map((row) => ({
            app: row.app_name,
            mode: row.mode,
            maintenance: Number(row.maintenance) === 1,
        }));
}

// ── Sign-in policy ───────────────────────────────────────────────────────
// dChat never writes this row. The dAdmin login config screen does.
// Fails CLOSED: a missing row, a missing table or a database error all mean
// two-factor ON, because a configuration problem must never quietly turn a
// security control off. Handover 004 seeds dChat with two-factor on and a
// seven day trust window.
async function loginConfig() {
    const safe = { two_factor_enabled: 1, trust_days: 7, rotate_seconds: 3 };
    try {
        const rows = await q(
            `SELECT two_factor_enabled, trust_days, rotate_seconds
               FROM login_app_config
              WHERE app_key = ?
              LIMIT 1`,
            [APP_KEY]
        );
        if (!rows.length) return safe;
        return {
            two_factor_enabled: Number(rows[0].two_factor_enabled) === 1 ? 1 : 0,
            trust_days: Number(rows[0].trust_days) || safe.trust_days,
            rotate_seconds: Number(rows[0].rotate_seconds) || safe.rotate_seconds,
        };
    } catch (e) {
        console.error("login config read failed:", e.message);
        return safe;
    }
}

// ── Revocation ───────────────────────────────────────────────────────────
// The second half of the one minute cut-off. A token is dead if it was issued
// in a second STRICTLY EARLIER than the revocation. Whole seconds matter: the
// `iat` claim has one second of resolution, so a revoke at 10:00:00.500
// followed by a fresh sign-in at 10:00:00.700 would otherwise kill the new
// token the instant it was issued.
//
// emp_id '*' is the app-wide marker: one row ends every dChat session.
//
// DELIBERATELY DIFFERENT FROM dSlip, which logs a database error here and
// lets the session live. dChat throws, so the caller fails closed. Two
// reasons. First, CLAUDE.md promises revoke, deactivate and Block cut access
// within one minute, and "unless the database hiccups" is not that promise.
// Second, it costs nothing: the employee re-read on the next line uses the
// same pool, so a database that cannot answer this cannot admit anybody
// anyway. Returns seconds, or null when the person has never been revoked.
async function revokedAtSeconds(emp_id) {
    const rows = await q(
        `SELECT UNIX_TIMESTAMP(MAX(revoked_at)) AS sec
           FROM login_session_revoke
          WHERE app_key = ? AND emp_id IN (?, '*')`,
        [APP_KEY, emp_id]
    );
    const sec = rows[0] && rows[0].sec;
    return sec ? Math.floor(Number(sec)) : null;
}

// ── Device trust ─────────────────────────────────────────────────────────
// Inside the window the emailed code is not asked for again. Per app and per
// employee, not per device: the shared table has nowhere to put a device
// fingerprint, which is why the sign-in screen says "any browser".
async function hasValidTrust(emp_id) {
    try {
        const rows = await q(
            `SELECT trust_id
               FROM login_2fa_trust
              WHERE app_key = ? AND emp_id = ? AND trusted_until > NOW()
              LIMIT 1`,
            [APP_KEY, emp_id]
        );
        return rows.length > 0;
    } catch (e) {
        // Fails closed: untrusted, so the code is asked for.
        console.error("trust read failed:", e.message);
        return false;
    }
}

async function grantTrust(emp_id, days) {
    const d = Math.max(1, Math.min(365, Number(days) || 0));
    await q(
        `INSERT INTO login_2fa_trust (app_key, emp_id, trusted_until, granted_days)
         VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? DAY), ?)
         ON DUPLICATE KEY UPDATE trusted_until = VALUES(trusted_until),
                                 granted_days  = VALUES(granted_days)`,
        [APP_KEY, emp_id, d, d]
    );
}

async function clearTrust(emp_id) {
    await q(`DELETE FROM login_2fa_trust WHERE app_key = ? AND emp_id = ?`, [APP_KEY, emp_id]);
}

// ── Sign-in codes ────────────────────────────────────────────────────────
// This file stores and fetches the HASH. It never generates a code, never
// compares one and never sees one in plain text: that happens in the sign-in
// route, and the code itself never reaches a log, an error or this module.
//
// One live code per (app, employee). Asking for another replaces it and
// resets the attempt counter, which is why the upsert exists.
async function putLoginOtp(emp_id, email, otp_hash, expires_at) {
    await q(
        `INSERT INTO login_otp (app_key, emp_id, email, otp_hash, expires_at, attempts)
         VALUES (?, ?, ?, ?, ?, 0)
         ON DUPLICATE KEY UPDATE otp_hash   = VALUES(otp_hash),
                                 email      = VALUES(email),
                                 expires_at = VALUES(expires_at),
                                 attempts   = 0`,
        [APP_KEY, emp_id, email, otp_hash, expires_at]
    );
}

async function getLoginOtp(emp_id) {
    const rows = await q(
        `SELECT otp_id, otp_hash, expires_at, attempts
           FROM login_otp
          WHERE app_key = ? AND emp_id = ?
          LIMIT 1`,
        [APP_KEY, emp_id]
    );
    return rows[0] || null;
}

// Counted up, never down, and checked against the cap by the caller.
async function countOtpAttempt(otp_id) {
    await q(`UPDATE login_otp SET attempts = attempts + 1 WHERE otp_id = ?`, [otp_id]);
}

// Called the moment a code is accepted, so it cannot be replayed.
async function clearLoginOtp(otp_id) {
    await q(`DELETE FROM login_otp WHERE otp_id = ?`, [otp_id]);
}

// Health check and the start-up probe. Cheap, and names no table, so it
// cannot be the thing that reveals a missing grant.
async function ping() {
    await q("SELECT 1");
    return true;
}

module.exports = {
    APP_KEY,
    APP_COLUMN,
    ACCESS_CATEGORY,
    EMPLOYEE_COLUMNS,
    APP_SWITCH,
    GRANTED_COLUMNS,
    PASSWORD_COLUMN,
    MANAGER_COLUMN,
    ROLE_TIER,
    roleTier,
    liveEmployee,
    setupActor,
    setupActorFrom,
    SETUP_TIERS,
    employeeByEmail,
    employeeWithEmail,
    verifyPassword,
    employeeForSetup,
    employeeForMapping,
    listLiveEmployees,
    listActiveEmployees,
    managersOf,
    allowedPages,
    appTilesFor,
    loginConfig,
    revokedAtSeconds,
    hasValidTrust,
    grantTrust,
    clearTrust,
    putLoginOtp,
    getLoginOtp,
    countOtpAttempt,
    clearLoginOtp,
    ping,
};
