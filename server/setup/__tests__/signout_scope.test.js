// ============================================================================
//  TWO WAYS OUT, AND THEY ARE NOT THE SAME SIZE. 29 December.
//
//  Sign out ends THIS BROWSER. Sign out of all devices ends every session
//  the person has. Until this round there was one button and it did the
//  second thing, which meant signing out of a borrowed laptop also signed
//  you out at your own desk.
//
//  WHAT MAKES THE SMALL ONE POSSIBLE: every token handed out now carries a
//  name of its own. Signing out writes that one name to session_revoked
//  and the gate refuses that one session. The big one still writes the
//  person-wide stamp handover 040 added.
//
//  Source-read, like the rest of the setup tests: these are rules about
//  what the code must say, and the behaviour itself is proved by hand and
//  by the sign-in tests.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8").replace(/\r\n/g, "\n");

// ══ THE SESSION HAS A NAME ═══════════════════════════════════════════════

test("handover 041 holds ended sessions, in dChat's own database", () => {
    const sql = read("sql/handover/041_dchat_session_revoked.sql");

    assert.match(sql, /CREATE TABLE IF NOT EXISTS `session_revoked`/);
    assert.match(sql, /`sid`\s+CHAR\(32\) NOT NULL/);
    assert.match(sql, /PRIMARY KEY \(`sid`\)/);
    assert.match(sql, /`expires_at`\s+DATETIME NOT NULL/);

    assert.match(sql, /USE `dchat`;/);
    assert.doesNotMatch(sql, /ALTER TABLE `?dadmin`?\./);
    assert.doesNotMatch(sql, /^\s*SET\s+SQL_SAFE_UPDATES/mi);
    assert.doesNotMatch(sql, /^\s*(INSERT|UPDATE|DELETE)\s/mi);

    // It needs 040, and says so rather than failing oddly.
    assert.match(sql, /zz_handover_check_041/);
    assert.match(sql, /Run 040 first/);
});

test("a dChat token carries a session name and the portal cookie does not", () => {
    const login = read("src/backend_routes/Login_server.js");
    const issue = login.slice(
        login.indexOf("async function issueSession"),
        login.indexOf("function clearSession")
    );

    assert.match(issue, /const sid = newSid\(\)/);
    assert.match(issue, /jwt\.sign\(\{ emp_id, sid \}, JWT_SECRET/);
    // THE SHARED COOKIE IS UNCHANGED. Four other apps read it, and its
    // payload is not dChat's to add to.
    assert.match(issue, /jwt\.sign\(\{ emp_id \}, JWT_SECRET/);
    assert.match(issue, /res\.cookie\("dolluzcorp_token", portal, portalCookieOptions\(\)\)/);

    // 24 bytes, which is the 32 characters the column holds.
    assert.match(login, /crypto\.randomBytes\(24\)\.toString\("base64url"\)/);
});

test("a client token carries one too", () => {
    const token = read("server/auth/client_token.js");
    assert.match(token, /crypto\.randomBytes\(24\)\.toString\("base64url"\)/);
    assert.match(token, /\{ client_user_id: clientUserId, aud: AUDIENCE, sid: newSid\(\) \}/);
    assert.match(token, /sid: decoded\.sid/);
});

test("the name reaches the route that needs it", () => {
    const login = read("src/backend_routes/Login_server.js");
    const client = read("src/backend_routes/ClientLogin_server.js");

    // The gate's answer carries the principal, so a route can know which
    // session it is serving and not only whose.
    assert.match(login, /return \{ \.\.\.decision, principal: read\.principal \}/);
    assert.match(login, /req\.session_token = \{\n\s*sid: s\.principal && s\.principal\.sid/);
    assert.match(client, /req\.session_token = \{ sid: read\.principal\.sid, exp: read\.principal\.exp \}/);
});

// ══ THE SMALL BUTTON ═════════════════════════════════════════════════════

test("sign out ends this session by name, not the person", () => {
    const out = read("server/auth/signout.js");
    const fn = out.slice(out.indexOf("async function signOut(actor"), out.indexOf("async function signOutEverywhere"));

    assert.match(fn, /endSession\(session\.sid, memberKey, session\.exp\)/);
    // The sockets of that one session, and only when there was a name to
    // match them against.
    assert.match(fn, /endSockets\(memberKey, named \? session\.sid : null\)/);
    // It must NOT touch the person-wide stamps.
    assert.doesNotMatch(fn, /cutStaff|cutClient/);
});

test("the ended list is written by name and read by name", () => {
    const out = read("server/auth/signout.js");

    assert.match(out, /INSERT INTO session_revoked \(sid, member_key, expires_at\)/);
    assert.match(out, /SELECT 1 FROM session_revoked WHERE sid = \? LIMIT 1/);
    // Rows outlive nothing: past the token's own expiry they prove nothing.
    assert.match(out, /DELETE FROM session_revoked WHERE expires_at < NOW\(\) ORDER BY expires_at LIMIT 500/);
});

test("the gate refuses one session without touching the others", () => {
    const session = read("server/auth/session.js");

    // Employee and client both, and only when the token carries a name,
    // so a session issued before this round is not refused for lacking one.
    assert.equal(
        (session.match(/principal\.sid && await signout\.isSessionEnded\(principal\.sid\)/g) || []).length,
        2
    );
});

test("a missing handover 041 does not lock everybody out", () => {
    const out = read("server/auth/signout.js");
    const fn = out.slice(out.indexOf("async function isSessionEnded"));
    assert.match(fn.slice(0, 700), /ER_NO_SUCH_TABLE/);
    assert.match(fn.slice(0, 700), /sql\/handover\/041 has not been run/);
    assert.match(fn.slice(0, 700), /throw e;/);
});

test("one session's sockets close and the rest stay up", () => {
    const bus = read("server/realtime/bus.js");
    const fn = bus.slice(bus.indexOf("function endFor"), bus.indexOf("module.exports"));

    assert.match(fn, /if \(!only \|\| !only\.sid\)/);
    assert.match(fn, /fetchSockets\(\)/);
    assert.match(fn, /principal\.sid !== only\.sid\) continue/);
});

// ══ THE BIG BUTTON ═══════════════════════════════════════════════════════

test("sign out of all devices writes the person-wide stamp", () => {
    const out = read("server/auth/signout.js");
    const fn = out.slice(out.indexOf("async function signOutEverywhere"));

    assert.match(fn, /cutClient\(actor\.client_user_id\)/);
    assert.match(fn, /cutStaff\(actor\.emp_id\)/);
    // Every socket, with no session named.
    assert.match(fn, /endSockets\(memberKey\);/);
});

test("both kinds of person have the route, and both need a session", () => {
    const login = read("src/backend_routes/Login_server.js");
    const client = read("src/backend_routes/ClientLogin_server.js");

    assert.match(login, /router\.post\("\/logout-all", verifyJWT, async \(req, res\) => \{/);
    assert.match(login, /signout\.signOutEverywhere\(req\.actor\)/);
    assert.match(login, /clearSession\(res\)/);

    assert.match(client, /router\.post\("\/logout-all", verifyClient, async \(req, res\) => \{/);
    assert.match(client, /signout\.signOutEverywhere\(req\.actor\)/);
});

test("the button is on My profile, asks first, and is there for clients too", () => {
    const people = read("src/people/People.js");

    assert.match(people, /Sign out of all devices/);
    assert.match(people, /dzConfirm\(\{\s*\n\s*title: "Sign out of dChat everywhere\?"/);
    assert.match(people, /danger: true/);

    // The client route for a client, the staff route for anybody else.
    assert.match(people, /viewer && viewer\.kind === "client"\s*\n\s*\? "\/api\/v1\/client\/logout-all"\s*\n\s*: "\/api\/v1\/login\/logout-all"/);

    // It is NOT inside the employees-only block the Forget button sits in.
    const guarded = people.slice(
        people.indexOf('viewer && viewer.kind !== "client" && ('),
        people.indexOf("Sign out of all devices")
    );
    assert.doesNotMatch(guarded, /signOutEverywhere/);

    // And the quiet button says what it now does.
    assert.match(people, /End this browser's session\. Your other devices stay signed in\./);
});

// ══ SMOKE STEPS ══════════════════════════════════════════════════════════
//
// Written now, run at the end of phase 4 with the rest of the suite.
//
//  1. Sign in as the same staff person in two browsers, A and B. In A,
//     People, Sign out. A goes to the sign-in screen; B carries on, and a
//     message sent to that person still arrives in B within a second.
//  2. In A, press Back: still signed out, not the app.
//  3. In B, People, Sign out of all devices. The dialog appears and names
//     what it will do. Cancel: still signed in.
//  4. Press it again and confirm: B goes to the sign-in screen, and A,
//     which was already out, stays out. Sign in again in B: it works.
//  5. With two tabs of the same browser open, Sign out in one. Both go,
//     because both are the same session.
//  6. The same five steps as a client user, with the client's own two
//     devices.
//  7. A socket check: with B watching a chat, press Sign out of all
//     devices in A. B is thrown out within a few seconds and says the
//     session ended rather than showing a reconnecting spinner.
//  8. Forget trusted browsers still works and still says it does not sign
//     anybody out: press it, and the session stays.
