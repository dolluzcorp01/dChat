// ============================================================================
//  THE CLIENT SESSION COOKIE. One place writes it, one place reads it, one
//  place clears it.
//
//  It sits here rather than in the route file because two things need it and
//  they must not disagree: the client sign-in routes, which hand it out, and
//  the one principal reader every REST request and every socket handshake
//  goes through. A second copy of the cookie options is how a cookie gets
//  set with one set of flags and cleared with another, which leaves somebody
//  signed in after pressing Sign out.
//
//  CLIENT_JWT_SECRET is dChat's own and is shared with nothing. The staff
//  secret opens every Dolluz app; this one opens a client's workspace and
//  nothing else, and neither can mint a token for the other side.
// ============================================================================

const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const COOKIE = "dChat_client_token";
const AUDIENCE = "dchat-client";

// THE SHIPPED LENGTHS, and now only the fallback. How long a client stays
// signed in is a setting, session_days_web and session_days_mobile, read
// from the same helper the staff login uses so the two can never drift
// apart. The range and the reasons for both ends of it are written down
// beside the defaults in src/backend_routes/utils/settings.js.
const WEB_DAYS = 7;
const MOBILE_DAYS = 30;

const { sessionDays } = require("../../src/backend_routes/utils/settings");

const isProd = () => process.env.NODE_ENV === "production";

// Read at call time, never at require time. A module that captures a secret
// on load fails at import rather than at the first sign-in, which is much
// harder to read in a log.
function secret() {
    const s = String(process.env.CLIENT_JWT_SECRET || "").trim();
    if (!s) throw new Error("CLIENT_JWT_SECRET is not set");
    return s;
}

// httpOnly so no script can read it. Host-only, with no domain, so it is
// never sent to another Dolluz subdomain: a client has no business holding a
// cookie that anything but dChat sees. SameSite lax so the link in an invite
// email still arrives signed in.
function cookieOptions(remember, days) {
    const prod = isProd();
    return {
        httpOnly: true,
        secure: prod,
        sameSite: "lax",
        path: "/",
        // "Keep me signed in" decides whether the cookie outlives the
        // browser, not how long the token is good for.
        ...(remember ? { maxAge: days * 24 * 60 * 60 * 1000 } : {}),
    };
}

// ASYNC, because the length is asked for rather than known. A token
// already issued is never reissued, so changing the setting applies to
// new sign-ins and throws nobody out where they are sitting.
// THE SESSION'S OWN NAME, exactly as the staff side writes one: 24 random
// bytes, base64url, 32 characters, which is what session_revoked.sid
// holds. It is what makes Sign out mean THIS BROWSER rather than every
// browser the person owns.
const newSid = () => crypto.randomBytes(24).toString("base64url");

async function issue(res, clientUserId, { remember = true, mobile = false } = {}) {
    let days = mobile ? MOBILE_DAYS : WEB_DAYS;
    try {
        const set = await sessionDays();
        days = mobile ? set.mobile : set.web;
    } catch (e) {
        console.error("session length read failed, using the shipped value:", e.message);
    }
    const token = jwt.sign(
        { client_user_id: clientUserId, aud: AUDIENCE, sid: newSid() },
        secret(),
        { expiresIn: `${days}d` }
    );
    res.cookie(COOKIE, token, cookieOptions(remember, days));
}

function clear(res) {
    res.clearCookie(COOKIE, cookieOptions(false, WEB_DAYS));
}

// Cookie to principal. No database, no decisions: who does this token claim
// to be, and is the signature real. server/auth/session.js then asks the
// three questions that decide whether they are still allowed, exactly as it
// does for an employee.
//
// Returns null when there is no client cookie at all, so the caller can fall
// through to the staff cookie without treating an absent one as a failure.
function principalFromCookies(cookies) {
    const token = cookies?.[COOKIE];
    if (!token) return null;

    let decoded;
    try {
        decoded = jwt.verify(token, secret(), { audience: AUDIENCE });
    } catch (e) {
        return { error: { status: 401, message: "Your session has ended. Sign in again.", clear: true } };
    }

    // A challenge or a setup token proves only that one step passed. Neither
    // may authenticate a request, or the code step could be skipped by
    // presenting the challenge as a session.
    if (!decoded || !decoded.client_user_id || decoded.stage) {
        return { error: { status: 401, message: "Your session has ended. Sign in again.", clear: true } };
    }

    return {
        principal: {
            kind: "client",
            id: decoded.client_user_id,
            iat: decoded.iat,
            // Undefined on a token handed out before sessions had names.
            sid: decoded.sid,
            exp: decoded.exp,
        },
    };
}

module.exports = {
    COOKIE, AUDIENCE, WEB_DAYS, MOBILE_DAYS,
    secret, issue, clear, principalFromCookies,
};
