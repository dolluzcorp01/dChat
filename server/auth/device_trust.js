// ============================================================================
//  A TRUSTED BROWSER. One place decides which browser may skip the code.
//
//  WHAT WAS WRONG. "Trust this browser for 30 days" wrote one row per
//  person in dadmin.login_2fa_trust, keyed by the app and the employee.
//  Nothing in it said WHICH browser, so ticking the box once switched the
//  sign-in code off for that person in every browser, everywhere, for the
//  whole window. The second factor was gone for anybody holding only the
//  password. Found in the security review of 29 December.
//
//  WHAT IT IS NOW. The browser names itself with a cookie it cannot read,
//  written by this file: 32 random bytes, httpOnly. The database stores
//  only the SHA-256 of those bytes, so a copy of the table is not a set of
//  keys to anybody's sign-in. A trust row matches one person AND one
//  browser, and a sign-in from anywhere else asks for a code.
//
//  WHY THE TABLE IS dChat's OWN. dadmin's table cannot carry a third part
//  of the key: its unique key is (app_key, emp_id) and every other dApp
//  writes through it, so widening it would mean dropping a key other apps
//  depend on. CLAUDE.md allows new columns and rows in dadmin, never a
//  change to what is already there. So dChat keeps its own list in its own
//  database and stops reading dadmin's. See sql/handover/040.
//
//  EVERYBODY RE-TRUSTS ONCE. The old rows are not read any more, so the
//  first sign-in after this change emails a code even to somebody who
//  ticked the box last week. That is the change working.
//
//  NOTHING HERE IS EVER LOGGED. Not the cookie, not the hash, not a near
//  miss. The cookie is a credential for skipping a factor and is treated
//  as one.
// ============================================================================

const crypto = require("crypto");

const getDBConnection = require("../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

const COOKIE = "dChat_device";

// Long enough that the browser keeps it well past any trust window an
// admin can set: the setting tops out at a year, and a cookie that expired
// first would silently turn every trusted browser back into a new one.
const COOKIE_DAYS = 400;

const isProd = () => process.env.NODE_ENV === "production";

// THE COOKIE IS NOT THE SESSION. It is host-only, with no domain, so it
// never travels to another Dolluz subdomain: no other app has any business
// learning which browser dChat trusts. SameSite lax, because it only ever
// has to arrive on dChat's own sign-in screen.
function cookieOptions() {
    return {
        httpOnly: true,
        secure: isProd(),
        sameSite: "lax",
        path: "/",
        maxAge: COOKIE_DAYS * 24 * 60 * 60 * 1000,
    };
}

// 32 bytes, from the cryptographic source. base64url so it is a cookie
// value with nothing in it that needs escaping.
const newId = () => crypto.randomBytes(32).toString("base64url");

const hashOf = (id) => crypto.createHash("sha256").update(String(id)).digest("hex");

// What the browser sent, if anything, and only if it is the right shape.
// A value of another shape is not an error: it is a browser with no device
// cookie, which is the ordinary case on a first sign-in.
function idFromCookies(cookies) {
    const raw = cookies && cookies[COOKIE];
    if (typeof raw !== "string") return null;
    if (!/^[A-Za-z0-9_-]{43}$/.test(raw)) return null;
    return raw;
}

// Give this browser a name if it has none, and make sure the cookie is
// fresh either way so a browser in daily use never ages out of its own
// trust. Returns the id to store against the trust row.
function nameThisBrowser(req, res) {
    const existing = idFromCookies(req.cookies);
    const id = existing || newId();
    res.cookie(COOKIE, id, cookieOptions());
    return id;
}

function forgetThisBrowser(res) {
    res.clearCookie(COOKIE, { ...cookieOptions(), maxAge: undefined });
}

// ── The question the sign-in asks ────────────────────────────────────────
// This person, THIS browser, still in date. No cookie means no trust, and
// a database that cannot answer means no trust either: failing closed here
// costs somebody an email, and failing open costs the second factor.
async function isTrusted(emp_id, deviceId) {
    if (!emp_id || !deviceId) return false;
    try {
        const rows = await q(
            `SELECT trust_id
               FROM trusted_device
              WHERE emp_id = ? AND device_hash = ? AND trusted_until > NOW()
              LIMIT 1`,
            [emp_id, hashOf(deviceId)]
        );
        if (!rows.length) return false;

        // Best effort. Knowing a browser is in daily use is useful; failing
        // a sign-in because the note could not be written is not.
        q(`UPDATE trusted_device SET last_used_time = NOW(3) WHERE trust_id = ?`,
            [rows[0].trust_id]).catch(() => {});

        return true;
    } catch (e) {
        console.error("trusted browser read failed:", e.message);
        return false;
    }
}

// ── Granting ─────────────────────────────────────────────────────────────
// Trusting the same browser again moves the date on the row that is there
// rather than adding a second, which is what the unique key is for.
async function trust(emp_id, deviceId, days) {
    if (!emp_id || !deviceId) return;
    const d = Math.max(1, Math.min(365, Number(days) || 0));
    await q(
        `INSERT INTO trusted_device (emp_id, device_hash, trusted_until, granted_days)
         VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? DAY), ?)
         ON DUPLICATE KEY UPDATE trusted_until = VALUES(trusted_until),
                                 granted_days  = VALUES(granted_days),
                                 last_used_time = NOW(3)`,
        [emp_id, hashOf(deviceId), d, d]
    );
}

// ── Forgetting ───────────────────────────────────────────────────────────
// ALL OF THEM, which is what the button says. Somebody pressing "Forget
// trusted browsers" has usually lost a laptop, and forgetting only the one
// they are sitting at would be the exact opposite of what they came for.
async function forgetAll(emp_id) {
    if (!emp_id) return 0;
    const r = await q(`DELETE FROM trusted_device WHERE emp_id = ?`, [emp_id]);
    return r && r.affectedRows ? r.affectedRows : 0;
}

module.exports = {
    COOKIE, COOKIE_DAYS,
    cookieOptions, idFromCookies, nameThisBrowser, forgetThisBrowser,
    isTrusted, trust, forgetAll, hashOf, newId,
};
