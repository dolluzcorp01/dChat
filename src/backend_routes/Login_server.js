// ============================================================================
//  Staff sign-in.
//
//  Built from dSlip's Login_server.js, which CLAUDE.md names as the house
//  pattern, with the differences listed below. Client sign-in is a separate
//  flow with its own secret and is not in this file.
//
//  THE SHAPE: password, then a code emailed to the work address. The password
//  step issues nothing but a short-lived challenge that says "the password
//  was right". Only the code step issues a session. A challenge is refused
//  everywhere a session is expected, so the code can never be skipped by
//  presenting the challenge as a session.
//
//  WHAT IS DIFFERENT FROM dSlip, and why:
//
//  1. The token expires. dSlip signs a token with no expiry at all, so a
//     stolen cookie is good forever unless somebody revokes it by hand.
//     CLAUDE.md requires an expiry here: seven days on web.
//
//  2. Codes come from crypto.randomInt, not Math.random. Most of the suite
//     still uses the weaker one. A predictable sign-in code is not a second
//     factor, it is a formality.
//
//  3. The lockout is in a table, not in memory, so a restart does not forgive
//     five wrong passwords. See utils/login_attempts.js.
//
//  4. An address with no account behind it is treated identically to a real
//     one at every step: same counter, same lock, same words, same time
//     taken. See the note on verifyPassword in server/auth/dadmin.js.
//
//  5. Two cookies are set, not one. dChat's own, and the shared portal cookie
//     written exactly the way Inside D writes it, so the Apps tiles open
//     already signed in. Signing out of dChat clears both, which does end the
//     portal session, and the sign-out confirmation says so in plain words.
//
//  6. There is no "forgot password" here. dChat is granted SELECT on the
//     password hash and nothing more: it cannot change anybody's password,
//     deliberately. The link goes to the Inside D portal, which is where the
//     one shared password is already reset today. Building a second reset
//     that wrote to dadmin.employee would mean granting dChat the right to
//     change every employee's password, and dChat is the most exposed app in
//     the suite.
//
//  NOTHING IN THIS FILE IS EVER LOGGED: not a code, not a token, not a
//  password, not an address. Errors are logged by shape only.
// ============================================================================

require("dotenv").config();

const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { rateLimit } = require("express-rate-limit");

const dadmin = require("../../server/auth/dadmin");
const sessionGate = require("../../server/auth/session");
const clientToken = require("../../server/auth/client_token");
const deviceTrust = require("../../server/auth/device_trust");
const signout = require("../../server/auth/signout");
const attempts = require("./utils/login_attempts");
const { sendTemplate, forLog } = require("./utils/mailer");
const settings = require("./utils/settings");
const { getSetting, sessionDays } = settings;
const conv = require("./utils/conversations");
const launcher = require("./utils/launcher");
const {
    KNOWN: PERSON_PREFS,
    defaults: personPrefDefaults,
    prefsFor,
    setPref,
} = require("./utils/person_pref");

const router = express.Router();

const JWT_SECRET = process.env.JWT_SECRET;
const isProd = () => process.env.NODE_ENV === "production";

// ── Timings ──────────────────────────────────────────────────────────────
// The code lives five minutes. dSlip uses two, which is tight once an email
// has to be delivered, read on a phone and typed; five is still far shorter
// than the window anybody could use it in. The challenge outlives the code on
// purpose, so asking for a new code does not also mean retyping the password.
const OTP_TTL_MINUTES = 5;
const OTP_MAX_ATTEMPTS = 5;
const CHALLENGE_TTL = "15m";
const RESEND_GAP_SECONDS = 30;
// HOW LONG A STAFF SIGN-IN LASTS IS A SETTING NOW, not a constant: see
// session_days_web in utils/settings.js, where the range and the reasons
// for both ends of it are written down. This is the value the app shipped
// with and what it falls back to if the setting cannot be read, and it is
// the only thing left here.
//
// Mobile is read from the same place when the mobile apps exist. Nothing
// in this file can issue a mobile token today.
const SESSION_DAYS_FALLBACK = 7;

// ── The one thing a failed sign-in ever says ─────────────────────────────
// One message for every cause: no such address, deleted, deactivated, dChat
// access switched off, wrong password. It names both possibilities out loud,
// so being told it reveals nothing about which one applies. A message that
// said "no dChat access" would confirm the person works here, and a message
// that said "wrong password" would confirm the address exists.
const SIGNIN_FAILED =
    "We could not sign you in. Check your email and password, then try again. " +
    "If it keeps failing, ask your Dolluz admin whether your dChat access is switched on.";

const CODE_FAILED =
    "That code is not right, or it has expired. Ask for a new one and try again.";

// ── Rate limits ──────────────────────────────────────────────────────────
// Per address, in front of the per-account lockout rather than instead of it.
// The lockout stops one account being guessed at; this stops one machine
// working through a list of accounts. CLAUDE.md asks for both.
const signInLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { message: "Too many sign-in attempts from this device. Try again in a few minutes." },
});

const codeLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 30,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { message: "Too many attempts from this device. Try again in a few minutes." },
});

// ── Helpers ──────────────────────────────────────────────────────────────

const isText = (v, max = 200) =>
    typeof v === "string" && v.trim().length > 0 && v.length <= max;

// Enough of the address to confirm the right inbox, not enough to publish it.
function maskEmail(address) {
    const [user, domain] = String(address || "").split("@");
    if (!domain) return "your work address";
    const head = user.slice(0, 2);
    return `${head}${"*".repeat(Math.max(user.length - 2, 1))}@${domain}`;
}

// THE MAILBOX ADDRESS, CHECKED BEFORE IT IS HANDED TO A BROWSER.
//
// This string is typed by an admin into a settings box and then put into
// an href. Two things have to be true before that is safe, and neither of
// them is true just because the box has something in it.
//
// It must be http or https. A "javascript:" address in an href runs as the
// signed-in person the moment somebody clicks the rail, which would turn a
// settings field into a way to act as anybody in the company. The protocol
// is checked against a list of two rather than against a list of things to
// refuse, because a refusal list is only ever as good as the last thing
// somebody thought of.
//
// And it must parse at all. A half-typed address is a broken rail item,
// and the rule is that an empty setting hides the item: a setting that
// cannot be understood is the same thing as an empty one.
//
// Returns "" for anything it will not vouch for, and "" is what hides the
// Mailbox item.
function safeMailboxUrl(raw) {
    const text = String(raw || "").trim();
    if (!text) return "";
    try {
        const url = new URL(text);
        if (url.protocol !== "http:" && url.protocol !== "https:") return "";
        return url.toString();
    } catch {
        return "";
    }
}

function initialsOf(name) {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

// ── Cookies ──────────────────────────────────────────────────────────────
//
// TWO of them, and the second one is the interesting one.
//
// dChat_token is dChat's own session, scoped to dChat's own subdomain.
//
// dolluzcorp_token is the shared portal cookie, and it is written here
// EXACTLY as Inside D writes it: same name, same payload of nothing but
// emp_id, same shared signing key, same seven day token, httpOnly, secure
// and SameSite None in production only, domain .dolluzcorp.com in production
// and unset otherwise, and no maxAge, so the browser treats it as a session
// cookie even though the token inside is good for a week. Every one of those
// has to match, because a cookie cleared with different options is a cookie
// the browser keeps.
//
// This is the one deliberate piece of coupling in dChat and it is why staff
// tokens use the shared secret. Nothing in Inside D changes.
function portalCookieOptions() {
    const prod = isProd();
    return {
        httpOnly: true,
        secure: prod,
        sameSite: prod ? "None" : "Lax",
        ...(prod ? { domain: ".dolluzcorp.com" } : {}),
    };
}

// days matters only when remember is on, because that is the only branch
// that sets a maxAge. It is defaulted so clearSession, which passes false,
// does not have to know or care what the current setting is.
function ownCookieOptions(remember, days = SESSION_DAYS_FALLBACK) {
    const prod = isProd();
    return {
        httpOnly: true,
        secure: prod,
        sameSite: prod ? "None" : "Lax",
        ...(prod ? { domain: ".dchat.dolluzcorp.com" } : {}),
        // "Keep me signed in" decides whether the cookie outlives the browser,
        // not how long the token is good for. The token lasts the same
        // either way, so unticking the box cannot be used to get a longer
        // session: it can only make the browser forget sooner.
        ...(remember ? { maxAge: days * 24 * 60 * 60 * 1000 } : {}),
    };
}

// ASYNC, BECAUSE THE LENGTH IS NOW ASKED FOR RATHER THAN KNOWN. The three
// callers are all inside async handlers, so this costs one await each and
// at most one query every ten seconds: the settings helper caches.
//
// A token already issued is never reissued, which is what makes "changes
// apply to new sign-ins" true: the expiry is inside the token, so
// shortening the setting cannot throw anybody out where they are sitting.
// Cutting somebody off now is a revoke, which is a different thing and
// bites within a minute.
// THE SESSION'S OWN NAME. 24 random bytes, base64url, which is the 32
// characters session_revoked.sid is sized for. It is what makes Sign out
// mean THIS BROWSER: the name goes on the ended list and the gate refuses
// that one session, leaving the same person's other browsers alone.
const newSid = () => crypto.randomBytes(24).toString("base64url");

async function issueSession(res, emp_id, remember) {
    let days = SESSION_DAYS_FALLBACK;
    try {
        days = (await sessionDays()).web;
    } catch (e) {
        console.error("session length read failed, using the shipped value:", e.message);
    }

    // TWO TOKENS, AND THE DIFFERENCE IS ONE CLAIM.
    //
    // dChat's own cookie carries the session name. The shared portal
    // cookie does NOT: it is written exactly as Inside D writes it, payload
    // included, and that is the one piece of coupling in this app. Adding a
    // claim to a token four other apps read is not dChat's call to make.
    //
    // Which one dChat reads is settled: principalFromCookies takes
    // dChat_token first, so a dChat session always has its name.
    const sid = newSid();
    const own = jwt.sign({ emp_id, sid }, JWT_SECRET, { expiresIn: `${days}d` });
    const portal = jwt.sign({ emp_id }, JWT_SECRET, { expiresIn: `${days}d` });

    res.cookie("dChat_token", own, ownCookieOptions(remember, days));
    // The shared portal cookie carries no maxAge and never has: it lasts
    // as long as the browser is open, whatever the token inside says.
    res.cookie("dolluzcorp_token", portal, portalCookieOptions());
}

function clearSession(res) {
    // Cleared with the same options they were set with, or the browser keeps
    // a copy the clear did not match and the person stays signed in.
    res.clearCookie("dChat_token", ownCookieOptions(false));
    res.clearCookie("dolluzcorp_token", portalCookieOptions());
    // And the client cookie, which the same middleware may be clearing on
    // behalf of a client whose access was cut. Clearing a cookie that is not
    // there costs one header and nothing else; leaving one behind when the
    // gate has just refused it is a person who stays signed in.
    clientToken.clear(res);
}

// ── Who is calling ────────────────────────────────────────────
// Two halves, kept apart on purpose.
//
// THIS file turns a browser cookie into a principal: a kind, an id and the
// moment the token was issued. That is a web concern and it belongs beside
// the code that writes the cookies.
//
// server/auth/session.js then decides whether that principal is still
// allowed. That is an access concern, it is the same question for a REST
// request and for a socket event, and there is exactly one copy of it.
//
// The socket gateway calls principalFromCookies and then the same gate, so
// an open connection is judged by the identical rule as a page load.

// Cookie to principal. No database, no decisions: just "who does this token
// claim to be, and is the signature real".
function principalFromCookies(cookies) {
    const token = cookies?.dChat_token || cookies?.dolluzcorp_token;

    // NO STAFF COOKIE: this may still be a client, who carries a different
    // cookie signed with a different secret. The client branch is read here,
    // in the one reader, rather than in a second one beside it. Everything
    // downstream - the gate, the sweep, the socket handshake - then treats
    // the two kinds identically, which is the only way the one minute
    // cut-off stays true for both.
    //
    // Staff first, deliberately. A browser holding both cookies belongs to
    // somebody who signed in as staff on a machine a client used, and the
    // staff session is the newer of the two.
    if (!token) {
        const asClient = clientToken.principalFromCookies(cookies);
        if (asClient) return asClient;
        return { error: { status: 401, message: "Not signed in.", clear: false } };
    }

    let decoded;
    try {
        decoded = jwt.verify(token, JWT_SECRET);
    } catch (e) {
        // Expired or tampered with. Both are "sign in again", and the
        // difference is not the caller's business.
        return { error: { status: 401, message: sessionGate.SESSION_OVER, clear: true } };
    }

    if (!decoded || !decoded.emp_id) {
        return { error: { status: 401, message: sessionGate.SESSION_OVER, clear: true } };
    }

    // A challenge token proves only that the password step passed. It must
    // never authenticate a real request or open a socket, or the emailed
    // code could be skipped entirely by presenting the challenge as a
    // session.
    if (decoded.stage) {
        return { error: { status: 401, message: sessionGate.SESSION_OVER, clear: true } };
    }

    return {
        principal: {
            kind: "employee",
            id: decoded.emp_id,
            iat: decoded.iat,
            // Undefined on a token handed out before sessions had names,
            // and on the shared portal cookie. The gate reads it only when
            // it is there, so neither case is refused.
            sid: decoded.sid,
            exp: decoded.exp,
        },
    };
}

// Cookie to allowed actor, in one call. Used by verifyJWT below and by
// nothing else: every route goes through the middleware.
async function resolveSession(req) {
    const read = principalFromCookies(req.cookies);
    if (read.error) return { ok: false, ...read.error };
    const decision = await sessionGate.gate(read.principal);
    // The principal travels with the answer so a route can know WHICH
    // session it is serving, not only whose. Sign out is the one that
    // needs it: it ends this browser's session by name.
    return { ...decision, principal: read.principal };
}

// Exported for every later route and for the socket gateway.
function verifyJWT(req, res, next) {
    resolveSession(req).then((s) => {
        if (!s.ok) {
            if (s.clear) clearSession(res);
            return res.status(s.status).json({ message: s.message });
        }
        req.actor = s.actor;
        req.emp_id = s.actor.emp_id;
        // The name and expiry of the session this request came in on.
        // Empty on a token handed out before sessions had names.
        req.session_token = {
            sid: s.principal && s.principal.sid,
            exp: s.principal && s.principal.exp,
        };
        // The caller's teams, read on this request and not a moment earlier.
        // Every scoped query uses this rather than asking again, so one
        // request cannot see two different team lists part way through.
        req.teams = s.teams;
        next();
    }).catch((e) => {
        console.error("session middleware failed:", e.message);
        res.status(503).json({ message: "dChat cannot reach its directory right now. Try again shortly." });
    });
}

// ── The emailed code ─────────────────────────────────────────────────────
// Generated from a cryptographic source, stored only as a bcrypt hash, and
// never logged, never put in the outbox payload, never returned to the
// browser. One live code per employee: asking for another replaces it and
// resets the attempt counter.
async function issueCode(actor) {
    const code = String(crypto.randomInt(100000, 1000000));
    const hash = bcrypt.hashSync(code, 10);
    const expires = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000);

    await dadmin.putLoginOtp(actor.emp_id, actor.email, hash, expires);

    // A CODE THAT DID NOT GO OUT IS NOT A CODE SENT. This used to ignore the
    // answer, so a refusal from the mail provider left the screen saying
    // "we have emailed you" and the person waiting for something that was
    // never going to come. The outbox row still carries the reason; the
    // caller now hears about it and says so.
    const mail = await sendTemplate({
        to: actor.email,
        template: "staff_signin_code",
        vars: {
            firstName: actor.first_name || "there",
            code,
            minutes: OTP_TTL_MINUTES,
        },
    });
    if (!mail || mail.ok !== true) {
        throw new Error("the sign-in code could not be emailed");
    }

    return maskEmail(actor.email);
}

function challengeFor(emp_id, remember) {
    return jwt.sign(
        { emp_id, app: dadmin.APP_KEY, stage: "otp", remember: Boolean(remember) },
        JWT_SECRET,
        { expiresIn: CHALLENGE_TTL }
    );
}

// THE DECOY. An address nobody has an account for is handed one of these
// instead of nothing at all.
//
// WHY. The words were already identical for a stranger and for a real
// employee, but the SHAPE was not: a real one came back with a challenge
// in it and a stranger's did not, so anybody could tell a live dChat
// address from a made-up one by looking for that one field. Found in the
// security review of 29 December.
//
// It is signed the same way and has the same shape, and it carries no
// employee id, so there is nothing in it to use. Presented to the verify
// step it fails exactly as a wrong code does, with the same words and the
// same status, after the same bcrypt comparison so it takes the same time.
function decoyChallenge() {
    return jwt.sign(
        { decoy: true, app: dadmin.APP_KEY, stage: "otp" },
        JWT_SECRET,
        { expiresIn: CHALLENGE_TTL }
    );
}

// A bcrypt comparison against a hash of nothing anybody has. Burned so the
// decoy path costs what the real one costs rather than answering early,
// which would put back the difference the decoy is there to remove.
const NOBODY_HASH = bcrypt.hashSync(crypto.randomBytes(18).toString("base64url"), 10);

function burnSameTime(code) {
    try {
        bcrypt.compareSync(String(code || ""), NOBODY_HASH);
    } catch (e) {
        // Nothing to do and nothing to say: the comparison exists only for
        // the time it takes.
    }
}

function readChallenge(token) {
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.stage !== "otp" || decoded.app !== dadmin.APP_KEY) return null;
        // A decoy is a real, valid challenge that names nobody. It is
        // returned so the verify step can fail it like a wrong code
        // rather than like an expired sign-in, which would be the tell
        // all over again.
        if (decoded.decoy === true) return decoded;
        if (!decoded.emp_id) return null;
        return decoded;
    } catch (e) {
        return null;
    }
}

// ── POST /password ───────────────────────────────────────────────────────
router.post("/password", signInLimiter, async (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
    const password = req.body?.password;
    const remember = Boolean(req.body?.remember);

    if (!isText(email, 255) || !isText(password)) {
        // Shape check only. Still the same words, so a malformed request
        // cannot be used to tell a real address from a made-up one either.
        return res.status(401).json({ stage: "failed", message: SIGNIN_FAILED });
    }

    // Read BEFORE the password is looked at. Reading it afterwards would make
    // a locked real address take a bcrypt comparison longer than a locked
    // unknown one, and the clock would answer what the words refuse to.
    const lock = await attempts.check(email);
    if (lock.locked) {
        return res.status(429).json({
            stage: "locked",
            retryAfterSeconds: lock.retryAfterSeconds,
            message: `Too many sign-in attempts. Try again in ${Math.ceil(lock.retryAfterSeconds / 60)} minutes.`,
        });
    }

    try {
        const found = await dadmin.employeeByEmail(email);

        // The comparison runs whether or not anybody was found, and takes the
        // same time either way.
        const passwordOk = await dadmin.verifyPassword(found ? found.emp_id : null, password);

        // A correct password is not permission. The record still has to be
        // live and still have the dChat switch on, and liveEmployee is the
        // only thing that decides that.
        const actor = passwordOk && found ? await dadmin.liveEmployee(found.emp_id) : null;

        if (!actor) {
            const after = await attempts.recordFailure(email);
            if (after.locked) {
                return res.status(429).json({
                    stage: "locked",
                    retryAfterSeconds: after.retryAfterSeconds,
                    message: `Too many sign-in attempts. Try again in ${Math.ceil(after.retryAfterSeconds / 60)} minutes.`,
                });
            }
            return res.status(401).json({ stage: "failed", message: SIGNIN_FAILED });
        }

        await attempts.clear(email);

        const config = await dadmin.loginConfig();
        // THIS BROWSER, not this person. The cookie names the browser and
        // the row has to match both; no cookie means no trust and a code
        // is sent. See server/auth/device_trust.js.
        const trusted = await deviceTrust.isTrusted(
            actor.emp_id, deviceTrust.idFromCookies(req.cookies)
        );

        if (config.two_factor_enabled !== 1 || trusted) {
            // SAID OUT LOUD, because "no code arrived" and "no code was
            // ever meant to arrive" look identical from the sign-in screen.
            console.log(`🔑 ${forLog(actor.email)} signed in without a code: `
                + (config.two_factor_enabled !== 1
                    ? "two factor is switched off for dChat in login_app_config."
                    : "this browser is on its own trusted list, so no code is sent."));
            await issueSession(res, actor.emp_id, remember);
            return res.json({ stage: "signed-in" });
        }

        const sentTo = await issueCode(actor);
        return res.json({
            stage: "code",
            challenge: challengeFor(actor.emp_id, remember),
            sentTo,
            expiresInMinutes: OTP_TTL_MINUTES,
            trustDays: config.trust_days,
        });
    } catch (e) {
        console.error("sign-in failed:", e.message);
        return res.status(503).json({
            stage: "failed",
            message: "dChat cannot reach its directory right now. Try again shortly.",
        });
    }
});

// ── POST /code/verify ────────────────────────────────────────────────────
router.post("/code/verify", codeLimiter, async (req, res) => {
    const decoded = readChallenge(req.body?.challenge);
    if (!decoded) {
        return res.status(401).json({ message: "That sign-in has expired. Start again." });
    }

    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    if (!/^\d{6}$/.test(code)) {
        return res.status(401).json({ message: CODE_FAILED });
    }

    // A challenge handed to an address nobody has an account for. It fails
    // here, as a wrong code, with the same words and after the same work.
    if (decoded.decoy === true) {
        burnSameTime(code);
        return res.status(401).json({ message: CODE_FAILED });
    }

    try {
        const row = await dadmin.getLoginOtp(decoded.emp_id);
        if (!row) return res.status(401).json({ message: CODE_FAILED });

        if (new Date(row.expires_at).getTime() <= Date.now()) {
            await dadmin.clearLoginOtp(row.otp_id);
            return res.status(401).json({ message: CODE_FAILED });
        }

        if (Number(row.attempts) >= OTP_MAX_ATTEMPTS) {
            // Burned. A new code has to be asked for, which is one more
            // email to the real owner of the address.
            await dadmin.clearLoginOtp(row.otp_id);
            return res.status(401).json({ message: CODE_FAILED });
        }

        let matched = false;
        try {
            matched = bcrypt.compareSync(code, row.otp_hash);
        } catch (e) {
            matched = false;
        }

        if (!matched) {
            await dadmin.countOtpAttempt(row.otp_id);
            return res.status(401).json({ message: CODE_FAILED });
        }

        await dadmin.clearLoginOtp(row.otp_id);

        // Asked again, deliberately. Between the password step and this one
        // somebody could have been deactivated or had dChat switched off, and
        // a code typed thirty seconds too late must not get them in.
        const actor = await dadmin.liveEmployee(decoded.emp_id);
        if (!actor) return res.status(401).json({ message: SIGNIN_FAILED });

        if (req.body?.trustDevice) {
            const config = await dadmin.loginConfig();
            // The browser names itself here and nowhere else: the cookie is
            // written on the way out and the row stores only its hash.
            const deviceId = deviceTrust.nameThisBrowser(req, res);
            await deviceTrust.trust(actor.emp_id, deviceId, config.trust_days);
        }

        await attempts.clear(actor.email);
        await issueSession(res, actor.emp_id, decoded.remember);
        return res.json({ stage: "signed-in" });
    } catch (e) {
        console.error("code check failed:", e.message);
        return res.status(503).json({ message: "dChat cannot reach its directory right now. Try again shortly." });
    }
});

// ── POST /code/resend ────────────────────────────────────────────────────
router.post("/code/resend", codeLimiter, async (req, res) => {
    const decoded = readChallenge(req.body?.challenge);
    if (!decoded) {
        return res.status(401).json({ message: "That sign-in has expired. Start again." });
    }

    // Nobody to resend to, and the answer is the one a real resend gives.
    if (decoded.decoy === true) {
        return res.json({ sentTo: "your work address", expiresInMinutes: OTP_TTL_MINUTES });
    }

    try {
        // A gap between codes, so the button cannot be used to post a stream
        // of emails to somebody's inbox.
        const existing = await dadmin.getLoginOtp(decoded.emp_id);
        if (existing) {
            const age = (Date.now() - new Date(existing.created_time).getTime()) / 1000;
            if (age < RESEND_GAP_SECONDS) {
                return res.status(429).json({
                    retryAfterSeconds: Math.ceil(RESEND_GAP_SECONDS - age),
                    message: `Wait ${Math.ceil(RESEND_GAP_SECONDS - age)} seconds before asking for another code.`,
                });
            }
        }

        const actor = await dadmin.liveEmployee(decoded.emp_id);
        if (!actor) return res.status(401).json({ message: SIGNIN_FAILED });

        const sentTo = await issueCode(actor);
        return res.json({ sentTo, expiresInMinutes: OTP_TTL_MINUTES });
    } catch (e) {
        console.error("code resend failed:", e.message);
        return res.status(503).json({ message: "dChat cannot reach its directory right now. Try again shortly." });
    }
});

// ── POST /code/request ───────────────────────────────────────────────────
// The "One-time code" tab on the sign-in screen, and it is OPEN TO DOLLUZ
// STAFF, not only to clients.
//
// It used to be shut behind a setting (staff_code_only_signin, default off).
// The reasoning was that two-factor is on for dChat, so the password door
// asks for two things while a code-only door asks for one, and the lower
// wall sets the height of both. Sir's F1 page 1 does not draw the tab as a
// client-only door, and Pavithran decided on 28 December that an employee
// uses it the same way a client does. The switch is gone and nothing reads
// it any more. What is left standing in its place: the code is emailed, so
// it still takes the real mailbox, it expires, the attempt limit holds, and
// the rate limit on this route is unchanged.
//
// The answer is the SAME for every address, whether or not anybody has an
// account, so this cannot be used to find out who works here.
router.post("/code/request", codeLimiter, async (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
    if (!isText(email, 255)) {
        console.log("🔑 code requested with no usable address. Nothing sent, and the screen"
            + " says the same as it would to anybody.");
        return res.json({
            stage: "code",
            challenge: decoyChallenge(),
            sentTo: "your work address",
            expiresInMinutes: OTP_TTL_MINUTES,
        });
    }

    const lock = await attempts.check(email);
    if (lock.locked) {
        return res.status(429).json({
            retryAfterSeconds: lock.retryAfterSeconds,
            message: `Too many sign-in attempts. Try again in ${Math.ceil(lock.retryAfterSeconds / 60)} minutes.`,
        });
    }

    try {
        const found = await dadmin.employeeByEmail(email);
        const actor = found ? await dadmin.liveEmployee(found.emp_id) : null;

        // When there is nobody, nothing is sent and the answer is identical.
        // There is no challenge in it either way: the challenge is returned
        // only to somebody who then has to produce the code.
        //
        // IT IS SILENT TO THE BROWSER, NOT TO THE TERMINAL. Telling the
        // screen apart from "we emailed you" would let anybody test which
        // addresses work here. Telling the person running the server is a
        // different matter: without this line, an address that is right in
        // dAdmin but switched off for dChat looks exactly like a mail
        // provider swallowing the email, and the two were indistinguishable
        // for an afternoon on 28 December.
        if (!actor) {
            console.log(`🔑 code requested for ${forLog(email)}, but that is not a live dChat`
                + " employee: no such address in Manage Employees, or dChat is switched off"
                + " for them in Access Center, or they are deactivated or revoked."
                + " NOTHING WAS EMAILED. The screen is told the same thing either way.");
            return res.json({
                stage: "code",
                challenge: decoyChallenge(),
                sentTo: maskEmail(email),
                expiresInMinutes: OTP_TTL_MINUTES,
            });
        }

        const sentTo = await issueCode(actor);
        return res.json({
            stage: "code",
            challenge: challengeFor(actor.emp_id, Boolean(req.body?.remember)),
            sentTo,
            expiresInMinutes: OTP_TTL_MINUTES,
        });
    } catch (e) {
        console.error("code request failed:", e.message);
        return res.status(503).json({ message: "dChat cannot reach its directory right now. Try again shortly." });
    }
});

// ── GET /me ──────────────────────────────────────────────────────────────
// Who is signed in, and what the left rail should show them. Every one of
// these decisions is made here and none of them is made in the browser: the
// front end draws what this says and the server refuses anything it did not
// offer. Role is never read from the client.
router.get("/me", verifyJWT, async (req, res) => {
    const actor = req.actor;

    // A CLIENT SEES A SMALLER APP, and the server is what makes it smaller.
    //
    // No Mailbox: that is a Dolluz company mailbox and a client has no
    // business being pointed at it. The Apps launcher is read rather than
    // refused, and today it comes back empty, so the rail hides the item
    // rather than drawing an empty grid. No command centre: that is F2, and
    // the F2 header says in its own words that clients never see this page.
    //
    // None of this is a permission. Every admin route re-derives the role on
    // the server, and a client who edited this answer in their browser would
    // get a rail full of 401s.
    if (actor.kind === "client") {
        let prefs = {};
        try {
            prefs = await prefsFor(conv.memberKeyOf(actor));
        } catch (e) {
            console.error("person prefs read failed:", e.message);
            prefs = personPrefDefaults();
        }

        // Today this is empty: the only client tile, dEpr, is seeded off in
        // handover 020 because dEpr has no session a dChat client could
        // carry into it. It is READ rather than assumed, so switching that
        // row on gives clients the tile with no code change here.
        let clientTiles = [];
        try {
            clientTiles = await launcher.tilesFor(actor);
        } catch (e) {
            console.error("launcher read failed:", e.message);
        }

        return res.json({
            prefs,
            viewer: {
                kind: "client",
                client_user_id: actor.client_user_id,
                client_id: actor.client_id,
                name: actor.name,
                firstName: actor.first_name,
                initials: initialsOf(actor.name),
                email: actor.email,
                avatar: null,
                role: null,
            },
            can: {
                chats: true,
                // R7. A client assigns tasks to the Dolluz people they work
                // with, and is assigned them, which is what was asked for.
                tickets: true,
                escalations: true,
                files: true,
                people: true,
                mailbox: false,
                apps: clientTiles.length > 0,
                commandCentre: false,
            },
            tiles: clientTiles,
            mailboxUrl: "",
            portalUrl: "",
            // The composer draws its counter against this and refuses the
            // same length the server refuses. Sent to both sides from one
            // place so the box and the route cannot disagree.
            messageMaxChars: await settings.messageMaxChars(),
            // And how long a message may be edited for, so the Edit button
            // is not offered on a message the edit route will refuse. Same
            // reason, same one place.
            messageEditWindowHours: await settings.messageEditWindowHours(),
        });
    }

    let tiles = [];
    try {
        tiles = await launcher.tilesFor(actor);
    } catch (e) {
        // A launcher that cannot be read is an empty launcher, not a failed
        // page. The rail hides the Apps item and everything else still works.
        console.error("launcher read failed:", e.message);
    }

    // F2, the command centre, is Admin and Sub Admin. A Sub Admin sees only
    // their assigned clients and teams, which is enforced on every admin
    // route rather than here. The per-page access grid in dAdmin governs the
    // dAdmin-side setup pages, not this rail.
    const isAdmin = actor.role === "admin" || actor.role === "subadmin";

    // WHERE THE MAILBOX LIVES, read from the workspace setting rather
    // than from the environment. It is set on the dAdmin dChat Settings
    // screen, which has always been able to save it; this is the change
    // that starts reading it, so the key comes out of NOT_YET_IN_FORCE in
    // the same breath. A setting that cannot be read is a blank one, which
    // hides the item rather than taking the rail down with it.
    let mailbox = "";
    try {
        mailbox = safeMailboxUrl(await getSetting("mailbox_url"));
    } catch (e) {
        console.error("mailbox setting read failed:", e.message);
    }

    // Their own settings, which the screens read as they draw rather than
    // asking for separately. Never throws: see utils/person_pref.js.
    let prefs = {};
    try {
        prefs = await prefsFor(conv.memberKeyOf(actor));
    } catch (e) {
        console.error("person prefs read failed:", e.message);
        prefs = personPrefDefaults();
    }

    res.json({
        prefs,
        viewer: {
            kind: "employee",
            emp_id: actor.emp_id,
            name: actor.name,
            firstName: actor.first_name,
            initials: initialsOf(actor.name),
            email: actor.email,
            avatar: actor.avatar,
            role: actor.role,
            department: actor.department,
            position: actor.position,
        },
        can: {
            chats: true,
            tickets: true,
            escalations: true,
            files: true,
            people: true,
            // Employees only, and only when there is somewhere to send
            // them. An empty or unusable setting means no rail item at
            // all, because a dead link is worse than no link.
            mailbox: Boolean(mailbox),
            apps: tiles.length > 0,
            commandCentre: isAdmin,
        },
        tiles,
        mailboxUrl: mailbox,
        portalUrl: String(process.env.PORTAL_URL || "").trim() || "https://inside.dolluzcorp.com",
        messageMaxChars: await settings.messageMaxChars(),
        messageEditWindowHours: await settings.messageEditWindowHours(),
    });
});

// ── PATCH /me/prefs ──────────────────────────────────────────────────────
// One person changing their own settings, and only their own: the key is
// built from the signed-in actor, never from the body, so there is no
// request shape that saves a setting for somebody else.
//
// The list of settings is closed in utils/person_pref.js. An unknown key is
// refused rather than stored.
router.patch("/me/prefs", verifyJWT, async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const keys = Object.keys(body).filter((k) => Object.prototype.hasOwnProperty.call(PERSON_PREFS, k));

    if (!keys.length) return res.status(400).json({ message: "Nothing to change." });

    try {
        const me = conv.memberKeyOf(req.actor);
        for (const key of keys) {
            const done = await setPref(me, key, body[key]);
            if (!done.ok) return res.status(503).json({ message: done.message });
        }
        res.json({ prefs: await prefsFor(me) });
    } catch (e) {
        console.error("person prefs write failed:", e.message);
        res.status(503).json({ message: "Could not save that setting. Try again shortly." });
    }
});

// ── POST /me/forget-trusted ──────────────────────────────────────────────
// "Ask me for a code again." Ticking "trust this device" after a code
// writes a row to the shared login_2fa_trust table, and while it is in
// date the sign-in skips the code step entirely: no email is sent, and
// none was ever meant to be. There was no way to undo that from inside
// dChat, so the only way back to a code was a hand-written DELETE.
//
// THIS APP ONLY. clearTrust pins app_key to dChat, so whatever the same
// person told dAdmin or dSlip about their browser is left alone. Taking
// those away from a dChat screen would be dChat deciding something for
// apps it does not own.
//
// IT DOES NOT SIGN ANYBODY OUT. The session that is open stays open; what
// changes is the NEXT sign-in. Saying otherwise on the button would be a
// promise the route does not keep.
//
// Only a Dolluz employee has trust to forget. A client signs in with a
// code every time and has no row in that table at all, so they are
// refused here rather than told nothing happened.
router.post("/me/forget-trusted", verifyJWT, async (req, res) => {
    if (req.actor.kind === "client") {
        return res.status(403).json({
            message: "Client sign-in always asks for a code, so there is nothing to forget.",
        });
    }
    try {
        // ALL OF THEM, which is what the button says: every browser this
        // person has ever trusted, not the one they are sitting at. The
        // usual reason to press it is a laptop that is no longer theirs.
        const forgotten = await deviceTrust.forgetAll(req.actor.emp_id);

        // And the browser in front of them stops claiming to be a browser
        // dChat has seen before, so the next sign-in here is a new one too.
        deviceTrust.forgetThisBrowser(res);

        // The old shared row, from before trust was per browser. Nothing
        // reads it any more, but leaving it behind would mean a row that
        // says "trusted" outliving the press of a button that says forget.
        await dadmin.clearTrust(req.actor.emp_id).catch(() => {});

        console.log(`🔑 ${forLog(req.actor.email)} asked dChat to forget their trusted browsers`
            + ` (${forgotten}). The next dChat sign-in will email a code.`);
        res.json({ ok: true, forgotten });
    } catch (e) {
        console.error("forget trusted devices failed:", e.message);
        res.status(503).json({ message: "Could not do that just now. Try again shortly." });
    }
});

// ── POST /logout ─────────────────────────────────────────────────────────
// Clears BOTH cookies. That ends the portal session too, and every other app
// leaning on it. That is the correct reading of what a sign-out button
// promises, and the confirmation on the screen says so before it happens.
//
// No session is required to call it. Somebody holding a cookie that is
// already dead still needs it cleared, and refusing them would leave it in
// the browser.
// A SESSION IS REQUIRED, because this now does something: it writes the
// moment the person signed out, and the gate refuses every token issued
// before it. Something that cuts sessions cannot be open to an unsigned
// caller.
//
// Nobody is left holding a dead cookie by that. verifyJWT clears the
// cookies itself on a session it refuses, so a stale one is cleared on the
// way to the 401 and the browser ends up in the same state either way.
router.post("/logout", verifyJWT, async (req, res) => {
    // The record first, then the cookies. The other way round would leave a
    // moment where the browser is signed out and the token is not, which is
    // the exact gap this closes.
    //
    // THIS BROWSER ONLY. The session's own name comes off the token this
    // request arrived with, so the desk upstairs stays signed in.
    const done = await signout.signOut(req.actor, req.session_token || {});
    clearSession(res);
    res.json({ ok: true, scope: done.named ? "this-browser" : "cookies-only" });
});

// ── POST /logout-all ─────────────────────────────────────────────────────
// WHAT SIGN OUT USED TO DO, and now a button of its own on My profile,
// next to Forget trusted browsers. Every session this person has, on every
// device, ends at once: the stamp is compared against the issue time of
// every token they hold, so one that is sitting in a drawer is as dead as
// the one in front of them.
//
// It serves clients too. verifyJWT resolves either kind, and the helper
// writes to whichever stamp belongs to them.
router.post("/logout-all", verifyJWT, async (req, res) => {
    const done = await signout.signOutEverywhere(req.actor);
    if (!done.ok) {
        return res.status(503).json({ message: "Could not do that just now. Try again shortly." });
    }

    // The browser that asked is signed out like all the others, so its
    // cookies go with it rather than being left to fail on the next call.
    clearSession(res);

    const who = req.actor.kind === "client" ? req.actor.email : req.actor.email;
    console.log(`🔑 ${forLog(who)} signed out of every device.`);
    res.json({ ok: true });
});

module.exports = router;
module.exports.verifyJWT = verifyJWT;
module.exports.resolveSession = resolveSession;
module.exports.principalFromCookies = principalFromCookies;
module.exports.clearSession = clearSession;
module.exports.maskEmail = maskEmail;
module.exports.initialsOf = initialsOf;
module.exports.safeMailboxUrl = safeMailboxUrl;
module.exports.SIGNIN_FAILED = SIGNIN_FAILED;
