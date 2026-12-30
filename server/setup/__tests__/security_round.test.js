// ============================================================================
//  THE SECURITY ROUND OF 29 DECEMBER.
//
//  Seven things came out of the review and were fixed in one round. This
//  file pins every one of them, by reading the source rather than by
//  standing a server up: each is a rule about what the code must say, and a
//  rule like that is easiest to break by deleting a line somebody did not
//  understand. The behaviour itself is proved by the sign-in tests, the
//  client sign-in tests and by hand.
//
//  Numbers are the review's own, so a line here can be traced back to the
//  finding it closes.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8").replace(/\r\n/g, "\n");

// ══ 2. A TRUSTED BROWSER IS ONE BROWSER ══════════════════════════════════

test("the trust row is keyed by the browser as well as the person", () => {
    const sql = read("sql/handover/040_dchat_device_trust_and_signout.sql");

    assert.match(sql, /CREATE TABLE IF NOT EXISTS `trusted_device`/);
    assert.match(sql, /`device_hash`\s+CHAR\(64\) NOT NULL/);
    assert.match(sql, /UNIQUE KEY `uq_trusted_device` \(`emp_id`, `device_hash`\)/);

    // dChat's own database and nothing else. dadmin's table cannot carry a
    // third part of the key without dropping one other apps write through.
    assert.match(sql, /USE `dchat`;/);
    assert.doesNotMatch(sql, /ALTER TABLE `?dadmin`?\./);

    // Nothing is written, so the safe-update guard is never touched.
    assert.doesNotMatch(sql, /^\s*SET\s+SQL_SAFE_UPDATES/mi);
    assert.doesNotMatch(sql, /^\s*(INSERT|UPDATE|DELETE)\s/mi);
});

test("the browser is named by a cookie it cannot read, and only its hash is stored", () => {
    const trust = read("server/auth/device_trust.js");

    assert.match(trust, /const COOKIE = "dChat_device"/);
    assert.match(trust, /httpOnly: true/);
    assert.match(trust, /secure: isProd\(\)/);
    assert.match(trust, /sameSite: "lax"/);

    // 32 random bytes, and the database sees only a SHA-256 of them.
    assert.match(trust, /crypto\.randomBytes\(32\)/);
    assert.match(trust, /createHash\("sha256"\)/);
    assert.doesNotMatch(trust, /VALUES \(\?, \?, DATE_ADD[\s\S]{0,80}deviceId\b/);

    // The read matches BOTH, and an unreadable answer is not a trust.
    assert.match(trust, /WHERE emp_id = \? AND device_hash = \? AND trusted_until > NOW\(\)/);
    assert.match(trust, /if \(!emp_id \|\| !deviceId\) return false/);
});

test("sign-in asks about this browser, and granting trust names it", () => {
    const login = read("src/backend_routes/Login_server.js");

    assert.match(login, /deviceTrust\.isTrusted\(\s*\n?\s*actor\.emp_id, deviceTrust\.idFromCookies\(req\.cookies\)/);
    assert.match(login, /deviceTrust\.nameThisBrowser\(req, res\)/);
    assert.match(login, /deviceTrust\.trust\(actor\.emp_id, deviceId, config\.trust_days\)/);

    // The old any-browser read is gone from the sign-in path.
    assert.doesNotMatch(login, /dadmin\.hasValidTrust/);
    assert.doesNotMatch(login, /dadmin\.grantTrust/);
});

test("forget trusted browsers forgets all of mine, not just this one", () => {
    const login = read("src/backend_routes/Login_server.js");
    const route = login.slice(
        login.indexOf('router.post("/me/forget-trusted"'),
        login.indexOf('router.post("/logout"')
    );

    assert.match(route, /deviceTrust\.forgetAll\(req\.actor\.emp_id\)/);
    assert.match(route, /deviceTrust\.forgetThisBrowser\(res\)/);
    // And the old shared row, which nothing reads any more but which must
    // not outlive a button that says forget.
    assert.match(route, /dadmin\.clearTrust\(req\.actor\.emp_id\)/);

    const trust = read("server/auth/device_trust.js");
    assert.match(trust, /DELETE FROM trusted_device WHERE emp_id = \?/);
});

test("and the question it asks says all of them, like the button", () => {
    // The button read "Forget trusted devices" while the question under
    // it read "Forget this browser" and said "this browser is trusted".
    // The route clears every browser, so the question was promising
    // something smaller than it did. A person who wanted one browser
    // forgotten would have lost the lot and only found out at the next
    // sign-in on their phone.
    const page = read("src/people/People.js");
    const ask = page.slice(
        page.indexOf("async function forgetTrusted"),
        page.indexOf("async function signOutEverywhere")
    );

    assert.match(ask, /confirmLabel: "Forget trusted devices"/);
    assert.match(ask, /every device you have/);
    assert.doesNotMatch(ask, /Forget this browser/);
    assert.doesNotMatch(ask, /This browser is trusted/);
});

// ══ 5. NO ACCOUNT ENUMERATION ════════════════════════════════════════════

test("an address nobody has gets a challenge of the same shape", () => {
    const login = read("src/backend_routes/Login_server.js");
    const client = read("src/backend_routes/ClientLogin_server.js");

    for (const [name, src] of [["staff", login], ["client", client]]) {
        assert.match(src, /function decoyChallenge\(\)/, `${name}: no decoy`);
        assert.match(src, /decoy: true/, `${name}: the decoy names nobody`);
        assert.match(src, /burnSameTime\(code\)/, `${name}: the decoy answers too quickly`);
        assert.match(src, /decoded\.decoy === true/, `${name}: the verify step does not know about it`);
    }

    // The staff request route hands one out on BOTH quiet paths: an
    // address that is not a live employee, and no usable address at all.
    const route = login.slice(
        login.indexOf('router.post("/code/request"'),
        login.indexOf('router.get("/me"')
    );
    assert.equal((route.match(/challenge: decoyChallenge\(\)/g) || []).length, 2);

    // The client route's quiet answer carries one too.
    assert.match(client, /const quiet = \{\n\s*challenge: decoyChallenge\(\)/);
});

test("a decoy fails like a wrong code, not like an expired sign-in", () => {
    const login = read("src/backend_routes/Login_server.js");
    const verify = login.slice(
        login.indexOf('router.post("/code/verify"'),
        login.indexOf('router.post("/code/resend"')
    );
    const decoy = verify.slice(verify.indexOf("decoded.decoy === true"));
    assert.match(decoy.slice(0, 220), /burnSameTime\(code\)/);
    assert.match(decoy.slice(0, 220), /status\(401\)\.json\(\{ message: CODE_FAILED \}\)/);
});

// ══ 6. NO INLINE SCRIPTS ═════════════════════════════════════════════════

test("the content policy names the build's own script and nothing else", () => {
    const server = read("server.js");

    assert.match(server, /"script-src": \["'self'", \.\.\.INLINE_SCRIPTS\]/);
    assert.doesNotMatch(server, /"script-src": \[[^\]]*unsafe-inline/);

    // The hashes come from the built page, so a build that inlines nothing
    // leaves the policy at 'self'.
    assert.match(server, /function inlineScriptHashes\(\)/);
    assert.match(server, /sha256-\$\{crypto\.createHash\("sha256"\)/);

    // Styles keep theirs: React writes inline styles and that is a
    // different question from running somebody else's script.
    assert.match(server, /"style-src": \["'self'", "'unsafe-inline'"\]/);
});

// ══ 7. CHANGING A PASSWORD NEEDS THE OLD ONE ═════════════════════════════

test("a client changing their password has to produce the current one", () => {
    const client = read("src/backend_routes/ClientLogin_server.js");
    const route = client.slice(client.indexOf('router.post("/password/set"'));

    assert.match(route, /if \(user\.password_hash && !setup\)/);
    assert.match(route, /bcrypt\.compareSync\(current, user\.password_hash\)/);
    assert.match(route, /That is not your current password\./);
});

// ══ 9 AND 10. SIGNING OUT ENDS THE SESSION ═══════════════════════════════

test("the gate asks whether this person has signed out", () => {
    const session = read("server/auth/session.js");

    assert.match(session, /signout\.cutAtSeconds\(principal\.id\)/);
    assert.match(session, /signedOutSec !== null && principal\.iat && signedOutSec > principal\.iat/);
    assert.match(session, /deny\(SIGNED_OUT_ALREADY, "signed-out"\)/);
});

test("signing out writes the moment, and the sockets go with it", () => {
    const out = read("server/auth/signout.js");

    assert.match(out, /INSERT INTO staff_signout \(emp_id, cut_at\) VALUES \(\?, NOW\(3\)\)/);
    assert.match(out, /ON DUPLICATE KEY UPDATE cut_at = NOW\(3\)/);
    // A client already has a column that means this.
    assert.match(out, /UPDATE client_user SET sessions_revoked_at = NOW\(3\)/);
    assert.match(out, /bus\.endFor\(memberKey, SIGNED_OUT, sid \? \{ sid \} : undefined\)/);

    const bus = read("server/realtime/bus.js");
    assert.match(bus, /function endFor\(memberKey, message, only = null\)/);
    assert.match(bus, /emit\("session:ended"/);
    assert.match(bus, /disconnectSockets\(true\)/);
});

test("a missing handover 040 does not lock everybody out", () => {
    const out = read("server/auth/signout.js");
    assert.match(out, /e\.code === "ER_NO_SUCH_TABLE"/);
    assert.match(out, /sql\/handover\/040 has not been run/);
    // Every other failure still throws, so the gate says "try again"
    // rather than letting a signed-out token through.
    assert.match(out, /throw e;/);
});

test("both sign-out routes need a session", () => {
    const login = read("src/backend_routes/Login_server.js");
    const client = read("src/backend_routes/ClientLogin_server.js");

    assert.match(login, /router\.post\("\/logout", verifyJWT, async \(req, res\) => \{/);
    assert.match(login, /signout\.signOut\(req\.actor, req\.session_token \|\| \{\}\)/);

    assert.match(client, /router\.post\("\/logout", verifyClient, async \(req, res\) => \{/);
    assert.match(client, /signout\.signOut\(req\.actor, req\.session_token \|\| \{\}\)/);
});

// ══ 11 AND 12. SAME ORIGIN, SAID OUT LOUD ════════════════════════════════

test("a write from another origin is refused by a rule of its own", () => {
    const server = read("server.js");

    assert.match(server, /const WRITES = new Set\(\["POST", "PUT", "PATCH", "DELETE"\]\)/);
    assert.match(server, /if \(originAllowed\(origin, req\)\) return next\(\)/);
    assert.match(server, /site !== "same-origin" && site !== "none"/);

    // ONE rule, used by the CORS delegate and by this check, so widening
    // one cannot leave the other behind.
    assert.equal((server.match(/function originAllowed\(/g) || []).length, 1);
    assert.match(server, /if \(originAllowed\(origin, req\)\) return decide\(true\)/);
});

test("the socket handshake checks the origin itself", () => {
    const gateway = read("server/realtime/gateway.js");

    assert.match(gateway, /allowRequest: \(req, done\) => \{/);
    assert.match(gateway, /originOk\(req\.headers\.origin\)/);
    assert.match(gateway, /return done\(null, false\)/);
    // And the CORS block asks the same function rather than a second copy.
    assert.equal((gateway.match(/const originOk = /g) || []).length, 1);
});

// ══ SMOKE STEPS ══════════════════════════════════════════════════════════
//
// Written now, run at the end of phase 4 with the rest of the suite. Every
// one of these is a thing a person can see going wrong on a screen.
//
//  1. Sign in as staff with the password and tick "Trust this browser".
//     Sign out. Sign in again in the SAME browser: no code is asked for.
//  2. Open a private window and sign in as the same person: a code IS
//     asked for. That is the whole of finding 2.
//  3. People, Forget trusted browsers. Sign in again in the browser from
//     step 1: a code is asked for there too.
//  4. On the One-time code tab, ask for a code at an address nobody has.
//     The screen moves to the code box exactly as it does for a real
//     address. Type any six digits: "that code did not work", in the same
//     words a wrong code gives.
//  5. The same on the client sign-in screen.
//  6. Sign in in two tabs. Press Sign out in one. The other tab is thrown
//     out within a few seconds without being touched, and says the session
//     ended rather than showing a reconnecting spinner.
//  7. After that sign-out, the Back button does not bring the app back:
//     the old token is refused.
//  8. A client signs in, changes their password through the API with the
//     wrong current password: refused in words. With the right one: saved.
//  9. The app itself still works end to end with no inline script allowed:
//     sign in, open a chat, send a message, upload a file, play a voice
//     note. A blocked script shows as a blank screen, so this is the
//     check that the policy did not go too far.
// 10. Open the browser console on any screen: no content policy violation
//     is reported.
