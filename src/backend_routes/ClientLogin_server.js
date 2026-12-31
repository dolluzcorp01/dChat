// ============================================================================
//  CLIENT SIGN-IN. The other half of the door.
//
//  A client user is not a Dolluz employee and is never treated as one:
//
//    - Their session is signed with CLIENT_JWT_SECRET, which is dChat's own
//      and is shared with nothing. A stolen staff secret cannot mint a client
//      session, and a stolen client secret cannot mint a staff one.
//    - Their cookie is dChat_client_token. The shared dolluzcorp_token is
//      NEVER written for a client: that cookie is the key to every other
//      Dolluz app and a client has no business holding one.
//    - They never touch dadmin.employee. Everything about them lives in
//      dchat.client_user.
//
//  THE ORDER THE FLOW RUNS IN, from CLAUDE.md and Addendum 04:
//    1. An invite link, valid 72 hours, the token stored only as a hash.
//    2. Email plus a one-time code. That is the only door at this point,
//       because a person who has never signed in has no password.
//    3. They set a password.
//    4. After that, password or code, their choice.
//
//  WHAT THIS FILE NEVER REVEALS. Not whether an address is known, not
//  whether an account is active, deactivated or blocked, not whether a
//  password was wrong rather than missing. Every failure on the public
//  routes produces one answer, and asking for a code produces the same
//  answer whether or not one was sent. An invite-only app whose sign-in page
//  confirms addresses is a list of this client's staff for anybody who asks.
//
//  WHAT IT DOES SAY OUT LOUD: an invite link that has expired, been revoked
//  or already been used says so. That is not a secret - whoever is holding
//  the link was sent it - and "something went wrong" there sends somebody
//  back to their mail client to click the same dead link again.
// ============================================================================

const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { rateLimit } = require("express-rate-limit");

const getDBConnection = require("../../config/db");
const { clientName } = require("./utils/client_name");
const sessionGate = require("../../server/auth/session");
const clientToken = require("../../server/auth/client_token");
const signout = require("../../server/auth/signout");
const attempts = require("./utils/login_attempts");
const { sendTemplate } = require("./utils/mailer");

const router = express.Router();

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

const isProd = () => process.env.NODE_ENV === "production";

const CLIENT_SECRET = clientToken.secret;

const OTP_TTL_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
const CHALLENGE_TTL = "20m";
const RESEND_GAP_SECONDS = 30;

// The minimum a client password may be. Deliberately a length rule and
// nothing else: composition rules push people towards Password1! and a
// passphrase that would take a century to guess fails most of them.
const PASSWORD_MIN = 10;

// One answer for every way a sign-in can fail, and it names the
// possibilities out loud so that being shown it reveals none of them.
const SIGNIN_FAILED =
    "We could not sign you in. Check the email and password, or use a one-time code instead. "
    + "If you were removed from your workspace, ask your Dolluz contact.";

const CODE_FAILED = "That code is wrong or has expired. Ask for a new one.";

// ── Rate limits ──────────────────────────────────────────────────────────
// Per address, not per account, because an account is what we are refusing
// to confirm exists. Separate limiters per door so a flood on one does not
// lock the other.
const limiterFor = (max, minutes, message) =>
    rateLimit({
        windowMs: minutes * 60 * 1000,
        max,
        standardHeaders: true,
        legacyHeaders: false,
        message: { message },
    });

const passwordLimiter = limiterFor(12, 10, "Too many attempts. Wait a few minutes and try again.");
const codeLimiter = limiterFor(8, 10, "Too many code requests. Wait a few minutes and try again.");
const inviteLimiter = limiterFor(30, 10, "Too many attempts. Wait a few minutes and try again.");

// ── Small helpers ────────────────────────────────────────────────────────

const isText = (v, max = 200) =>
    typeof v === "string" && v.trim().length > 0 && v.trim().length <= max;

const cleanEmail = (v) => (typeof v === "string" ? v.trim().toLowerCase() : "");

function maskEmail(address) {
    const [user, domain] = String(address || "").split("@");
    if (!user || !domain) return "your email address";
    const head = user.slice(0, 2);
    return `${head}${"*".repeat(Math.max(user.length - 2, 1))}@${domain}`;
}

function initialsOf(name) {
    const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

// Never the raw address: see utils/client_name.js.
const nameOf = (row) => clientName(row);

const hashToken = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");

// ── The cookie ───────────────────────────────────────────────────────────
// Written, read and cleared in server/auth/client_token.js, which is also
// what the one principal reader uses. Two copies of the cookie options is
// how a cookie gets set with one set of flags and cleared with another.
const issueClientSession = clientToken.issue;
const clearClientSession = clientToken.clear;
const clientPrincipalFromCookies = clientToken.principalFromCookies;

// ── Who is calling, for the routes that need a session ───────────────────
// The same gate as everything else, reached through the client cookie. No
// second implementation: session.js asks the three questions and this only
// turns a cookie into something to ask them about.
function verifyClient(req, res, next) {
    const read = clientPrincipalFromCookies(req.cookies);
    if (!read) return res.status(401).json({ message: "Not signed in." });
    if (read.error) {
        if (read.error.clear) clearClientSession(res);
        return res.status(read.error.status).json({ message: read.error.message });
    }

    sessionGate
        .gate(read.principal)
        .then((s) => {
            if (!s.ok) {
                if (s.clear) clearClientSession(res);
                return res.status(s.status).json({ message: s.message });
            }
            req.actor = s.actor;
            req.teams = s.teams;
            // Which session this is, so Sign out can end this browser and
            // leave the person's phone alone.
            req.session_token = { sid: read.principal.sid, exp: read.principal.exp };
            next();
        })
        .catch((e) => {
            console.error("client session middleware failed:", e.message);
            res.status(503).json({ message: "dChat cannot reach its directory right now. Try again shortly." });
        });
}

// ── The challenge ────────────────────────────────────────────────────────
// Handed out only to somebody who then has to produce the code. It carries
// the account id so the verify step does not take an email from the body,
// which is what would otherwise let somebody ask for a code at their own
// address and verify it against another account.
function challengeFor(clientUserId, purpose, remember, mobile) {
    return jwt.sign(
        {
            client_user_id: clientUserId,
            stage: "otp",
            purpose,
            remember: Boolean(remember),
            mobile: Boolean(mobile),
        },
        CLIENT_SECRET(),
        { expiresIn: CHALLENGE_TTL }
    );
}

// THE DECOY, for an address no account answers to. The twin of the one on
// the staff side, and there for the same reason: the words were already
// the same for a stranger and for a real client, but a real one came back
// with a challenge in it and a stranger's did not, so the shape of the
// answer said what the words would not. Found in the security review of
// 29 December.
//
// It names nobody, so there is nothing in it to use, and presented to the
// verify step it fails like a wrong code rather than like an expired
// sign-in, after the same bcrypt comparison so it takes the same time.
function decoyChallenge() {
    return jwt.sign({ decoy: true, stage: "otp" }, CLIENT_SECRET(), { expiresIn: CHALLENGE_TTL });
}

const NOBODY_HASH = bcrypt.hashSync(crypto.randomBytes(18).toString("base64url"), 10);

function burnSameTime(code) {
    try {
        bcrypt.compareSync(String(code || ""), NOBODY_HASH);
    } catch (e) {
        // It exists only for the time it takes.
    }
}

function readChallenge(token) {
    try {
        const decoded = jwt.verify(token, CLIENT_SECRET());
        if (decoded.stage !== "otp") return null;
        if (decoded.decoy === true) return decoded;
        if (!decoded.client_user_id) return null;
        return decoded;
    } catch (e) {
        return null;
    }
}

// ── The emailed code ─────────────────────────────────────────────────────
// Cryptographic source, stored only as a bcrypt hash, never logged, never
// put in the outbox payload, never returned to the browser. One live code
// per account per purpose: asking again replaces it and resets the counter,
// which is what the unique key on the table enforces.
async function issueCode(user, purpose) {
    const code = String(crypto.randomInt(100000, 1000000));
    const hash = bcrypt.hashSync(code, 10);

    await q(
        `INSERT INTO client_user_otp (client_user_id, email, purpose, otp_hash, expires_at, attempts)
         VALUES (?, ?, ?, ?, NOW() + INTERVAL ? MINUTE, 0)
         ON DUPLICATE KEY UPDATE
            email = VALUES(email), otp_hash = VALUES(otp_hash),
            expires_at = VALUES(expires_at), attempts = 0,
            created_time = NOW(3)`,
        [user.client_user_id, user.email, purpose, hash, OTP_TTL_MINUTES]
    );

    // SAME RULE AS THE STAFF SIDE: if the provider refused it, the screen
    // must not claim a code is on its way. The route above turns this into
    // "dChat cannot send a code right now", which is true and actionable.
    const mail = await sendTemplate({
        to: user.email,
        template: "client_signin_code",
        vars: {
            firstName: user.first_name || "there",
            code,
            minutes: OTP_TTL_MINUTES,
        },
    });
    if (!mail || mail.ok !== true) {
        throw new Error("the sign-in code could not be emailed");
    }

    return maskEmail(user.email);
}

// ── Reading an account ───────────────────────────────────────────────────
// Everything the routes below need, in one query, including whether the
// address is blocked. Blocked is a separate table and a separate decision
// from the status column: an address can be blocked for a client before
// anybody at it ever had an account.
async function userByEmail(email) {
    const rows = await q(
        `SELECT cu.client_user_id, cu.client_id, cu.email, cu.first_name, cu.last_name,
                cu.password_hash, cu.status, cu.deleted_time,
                c.name AS client_name,
                (SELECT COUNT(*) FROM blocked_email b
                  WHERE b.client_id = cu.client_id AND b.email = cu.email
                    AND b.unblocked_time IS NULL) AS blocked
           FROM client_user cu
           JOIN client c ON c.client_id = cu.client_id
          WHERE cu.email = ? AND cu.deleted_time IS NULL
          LIMIT 1`,
        [email]
    );
    return rows[0] || null;
}

async function userById(id) {
    const rows = await q(
        `SELECT cu.client_user_id, cu.client_id, cu.email, cu.first_name, cu.last_name,
                cu.password_hash, cu.status, cu.deleted_time,
                c.name AS client_name,
                (SELECT COUNT(*) FROM blocked_email b
                  WHERE b.client_id = cu.client_id AND b.email = cu.email
                    AND b.unblocked_time IS NULL) AS blocked
           FROM client_user cu
           JOIN client c ON c.client_id = cu.client_id
          WHERE cu.client_user_id = ? AND cu.deleted_time IS NULL
          LIMIT 1`,
        [id]
    );
    return rows[0] || null;
}

// May this account be sent a code at all? "invited" counts as yes, because
// that is exactly the state a first sign-in starts from. Deactivated and
// blocked do not, and a blocked address does not either whatever the status
// column says.
const mayReceiveCode = (user) =>
    Boolean(user)
    && !user.deleted_time
    && Number(user.blocked) === 0
    && (user.status === "invited" || user.status === "active");

// A client who has signed in with a code but has no password yet is NOT
// fully in. gateClient refuses them, because client_user.status is still
// 'invited' until the password is set. So the set-password step cannot use
// the ordinary gate: it runs on a setup token instead, which is a session
// that can do exactly one thing.
function setupTokenFor(clientUserId, remember, mobile) {
    return jwt.sign(
        { client_user_id: clientUserId, stage: "set_password", remember: Boolean(remember), mobile: Boolean(mobile) },
        CLIENT_SECRET(),
        { expiresIn: "20m" }
    );
}

function readSetupToken(token) {
    try {
        const decoded = jwt.verify(token, CLIENT_SECRET());
        if (decoded.stage !== "set_password" || !decoded.client_user_id) return null;
        return decoded;
    } catch (e) {
        return null;
    }
}

// ── GET /invite/:token ───────────────────────────────────────────────────
// PUBLIC. What the Join screen draws: who invited you, which client, and how
// long the link has left. No team name, for the same reason the email
// carries none - a team name can carry a project or a condition.
//
// The email is returned MASKED. The person holding the link was sent it at
// that address, so showing them which address it went to is a kindness; the
// full address is not needed to sign in, because the code goes to the
// invited address whatever is typed.
router.get("/invite/:token", inviteLimiter, async (req, res) => {
    try {
        const rows = await q(
            `SELECT ci.invite_id, ci.email, ci.status, ci.team_id,
                    ci.expires_at < NOW() AS expired,
                    ci.client_id, c.name AS client_name,
                    (SELECT COUNT(*) FROM blocked_email b
                      WHERE b.client_id = ci.client_id AND b.email = ci.email
                        AND b.unblocked_time IS NULL) AS blocked
               FROM client_invite ci
               JOIN client c ON c.client_id = ci.client_id
              WHERE ci.token_hash = ?
              LIMIT 1`,
            [hashToken(req.params.token)]
        );

        const invite = rows[0];

        // One answer for "no such link" and "revoked", because a revoked
        // link should read as dead rather than as "it was real once".
        if (!invite || invite.status === "revoked" || invite.status === "blocked" || Number(invite.blocked) > 0) {
            return res.status(404).json({
                state: "dead",
                message: "This invite link is no longer valid. Ask whoever invited you for a new one.",
            });
        }

        if (invite.status === "joined") {
            return res.json({
                state: "joined",
                message: "This invite has already been used. Sign in with your email instead.",
                email: maskEmail(invite.email),
            });
        }

        if (Number(invite.expired) === 1 || invite.status === "expired") {
            return res.json({
                state: "expired",
                message: "This invite link has expired. Ask whoever invited you for a new one.",
                email: maskEmail(invite.email),
            });
        }

        const user = await userByEmail(invite.email);

        res.json({
            state: "ok",
            email: maskEmail(invite.email),
            clientName: invite.client_name,
            // Whether they already have a password decides which screen they
            // see after the code: set one, or straight in.
            hasPassword: Boolean(user && user.password_hash),
        });
    } catch (e) {
        console.error("invite lookup failed:", e.message);
        res.status(503).json({ message: "dChat cannot reach its directory right now. Try again shortly." });
    }
});

// ── POST /invite/:token/code ─────────────────────────────────────────────
// PUBLIC. Sends the one-time code to the INVITED address, never to an
// address in the body. There is no body: the link decides who gets the mail.
router.post("/invite/:token/code", codeLimiter, async (req, res) => {
    try {
        const rows = await q(
            `SELECT ci.invite_id, ci.email, ci.status, ci.expires_at < NOW() AS expired
               FROM client_invite ci
              WHERE ci.token_hash = ? AND ci.status = 'sent'
              LIMIT 1`,
            [hashToken(req.params.token)]
        );

        const invite = rows[0];
        if (!invite || Number(invite.expired) === 1) {
            return res.status(404).json({
                message: "This invite link is no longer valid. Ask whoever invited you for a new one.",
            });
        }

        const user = await userByEmail(invite.email);
        if (!mayReceiveCode(user)) {
            return res.status(404).json({
                message: "This invite link is no longer valid. Ask whoever invited you for a new one.",
            });
        }

        const sentTo = await issueCode(user, "first_sign_in");

        res.json({
            challenge: challengeFor(user.client_user_id, "first_sign_in", true, Boolean(req.body?.mobile)),
            sentTo,
            expiresInMinutes: OTP_TTL_MINUTES,
        });
    } catch (e) {
        console.error("invite code request failed:", e.message);
        res.status(503).json({ message: "dChat cannot send a code right now. Try again shortly." });
    }
});

// ── POST /code ───────────────────────────────────────────────────────────
// PUBLIC. A code for somebody who already has an account. The answer is
// identical whether or not one was sent, and there is no challenge in it
// when there is nobody to send to: the challenge is the thing that would
// otherwise confirm the address.
router.post("/code", codeLimiter, async (req, res) => {
    const email = cleanEmail(req.body?.email);
    const remember = req.body?.remember === undefined ? true : Boolean(req.body.remember);
    const mobile = Boolean(req.body?.mobile);

    // The same shape as the real answer, challenge included. See
    // decoyChallenge above: without it, the missing field was the tell.
    const quiet = {
        challenge: decoyChallenge(),
        sentTo: email ? maskEmail(email) : "your email address",
        expiresInMinutes: OTP_TTL_MINUTES,
    };

    if (!isText(email, 180)) return res.json(quiet);

    const lock = await attempts.check(email);
    if (lock.locked) {
        return res.status(429).json({
            retryAfterSeconds: lock.retryAfterSeconds,
            message: `Too many sign-in attempts. Try again in ${Math.ceil(lock.retryAfterSeconds / 60)} minutes.`,
        });
    }

    try {
        const user = await userByEmail(email);
        if (!mayReceiveCode(user)) return res.json(quiet);

        const purpose = user.password_hash ? "sign_in" : "first_sign_in";
        const sentTo = await issueCode(user, purpose);

        res.json({
            challenge: challengeFor(user.client_user_id, purpose, remember, mobile),
            sentTo,
            expiresInMinutes: OTP_TTL_MINUTES,
        });
    } catch (e) {
        console.error("client code request failed:", e.message);
        res.status(503).json({ message: "dChat cannot send a code right now. Try again shortly." });
    }
});

// ── POST /code/resend ────────────────────────────────────────────────────
router.post("/code/resend", codeLimiter, async (req, res) => {
    const decoded = readChallenge(req.body?.challenge);
    if (!decoded) return res.status(400).json({ message: "Start again from the sign-in screen." });

    // Nobody to resend to, and the answer is the one a real resend gives.
    if (decoded.decoy === true) {
        return res.json({ sentTo: "your email address", expiresInMinutes: OTP_TTL_MINUTES });
    }

    try {
        const user = await userById(decoded.client_user_id);
        if (!mayReceiveCode(user)) {
            return res.status(400).json({ message: "Start again from the sign-in screen." });
        }

        // A resend that arrives seconds after the last one is a double click
        // or an impatient person, and sending two codes invalidates the one
        // already in their inbox.
        const last = await q(
            `SELECT TIMESTAMPDIFF(SECOND, created_time, NOW(3)) AS age
               FROM client_user_otp
              WHERE client_user_id = ? AND purpose = ?
              LIMIT 1`,
            [decoded.client_user_id, decoded.purpose]
        );
        const age = last[0] ? Number(last[0].age) : RESEND_GAP_SECONDS;
        if (age < RESEND_GAP_SECONDS) {
            return res.status(429).json({
                retryAfterSeconds: RESEND_GAP_SECONDS - age,
                message: `Wait ${RESEND_GAP_SECONDS - age} seconds before asking for another code.`,
            });
        }

        const sentTo = await issueCode(user, decoded.purpose);
        res.json({ sentTo, expiresInMinutes: OTP_TTL_MINUTES });
    } catch (e) {
        console.error("client code resend failed:", e.message);
        res.status(503).json({ message: "dChat cannot send a code right now. Try again shortly." });
    }
});

// Everything that happens once a code or a password has been accepted,
// in one function, so no caller can do three of the four and forget one.
//
// 1. The code row goes, so it cannot be used twice.
// 2. A pending invite for this person is marked joined.
// 3. 'invited' becomes 'active', but only once there is a password: the
//    status is what the gate reads, and letting somebody in before they have
//    set one would leave an account with no second factor at all.
// 4. The failure counter for the address is cleared.
async function finishSignIn(user, { purpose = "sign_in", activate = false } = {}) {
    await q(`DELETE FROM client_user_otp WHERE client_user_id = ? AND purpose = ?`,
        [user.client_user_id, purpose]).catch(() => {});

    await q(
        `UPDATE client_invite
            SET status = 'joined', joined_client_user_id = ?, joined_time = NOW(3)
          WHERE email = ? AND status = 'sent'`,
        [user.client_user_id, user.email]
    ).catch((e) => console.error("invite could not be marked joined:", e.message));

    if (activate && user.status !== "active") {
        await q(
            `UPDATE client_user SET status = 'active', updated_by = ? WHERE client_user_id = ?`,
            [`c:${user.client_user_id}`, user.client_user_id]
        );
    }

    await q(`UPDATE client_user SET last_login_time = NOW(3) WHERE client_user_id = ?`,
        [user.client_user_id]).catch(() => {});

    await attempts.clear(user.email).catch(() => {});
}

// ── POST /code/verify ────────────────────────────────────────────────────
// PUBLIC, but only to somebody holding a challenge. Two outcomes:
//
//   - They already have a password: the session cookie is set and they are
//     in.
//   - They do not: NO session cookie. A setup token comes back instead, good
//     for twenty minutes and for one thing, and the password step exchanges
//     it for a real session. That is step 3 of the flow and it is not
//     optional: the account stays 'invited', which the gate refuses, until
//     the password exists.
router.post("/code/verify", codeLimiter, async (req, res) => {
    const decoded = readChallenge(req.body?.challenge);
    const code = String(req.body?.code || "").replace(/\D/g, "");

    if (!decoded || code.length !== 6) {
        return res.status(400).json({ message: CODE_FAILED });
    }

    // A challenge handed to an address no account answers to. It fails
    // here, as a wrong code, with the same words and after the same work.
    if (decoded.decoy === true) {
        burnSameTime(code);
        return res.status(400).json({ message: CODE_FAILED });
    }

    try {
        const user = await userById(decoded.client_user_id);
        if (!mayReceiveCode(user)) return res.status(400).json({ message: CODE_FAILED });

        const rows = await q(
            `SELECT otp_id, otp_hash, attempts, expires_at < NOW() AS expired
               FROM client_user_otp
              WHERE client_user_id = ? AND purpose = ?
              LIMIT 1`,
            [decoded.client_user_id, decoded.purpose]
        );

        const otp = rows[0];
        if (!otp || Number(otp.expired) === 1) {
            return res.status(400).json({ message: CODE_FAILED });
        }

        if (Number(otp.attempts) >= OTP_MAX_ATTEMPTS) {
            await q(`DELETE FROM client_user_otp WHERE otp_id = ?`, [otp.otp_id]);
            return res.status(429).json({
                message: "Too many wrong codes. Ask for a new one.",
            });
        }

        if (!bcrypt.compareSync(code, otp.otp_hash)) {
            await q(`UPDATE client_user_otp SET attempts = attempts + 1 WHERE otp_id = ?`, [otp.otp_id]);
            return res.status(400).json({ message: CODE_FAILED });
        }

        if (!user.password_hash) {
            // Step 3. No cookie yet, on purpose.
            await q(`DELETE FROM client_user_otp WHERE otp_id = ?`, [otp.otp_id]);
            return res.json({
                stage: "set_password",
                setupToken: setupTokenFor(user.client_user_id, decoded.remember, decoded.mobile),
                minLength: PASSWORD_MIN,
                firstName: user.first_name || "",
            });
        }

        await finishSignIn(user, { purpose: decoded.purpose, activate: true });
        await issueClientSession(res, user.client_user_id, {
            remember: decoded.remember !== false,
            mobile: Boolean(decoded.mobile),
        });
        res.json({ stage: "in" });
    } catch (e) {
        console.error("client code verify failed:", e.message);
        res.status(503).json({ message: "dChat cannot reach its directory right now. Try again shortly." });
    }
});

// ── POST /password/set ───────────────────────────────────────────────────
// Step 3. Exchanges the setup token for a real session, and this is the only
// route that may do it. It also serves a signed-in client changing their
// password, which is the same act with a different proof in front of it.
router.post("/password/set", passwordLimiter, async (req, res) => {
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (password.length < PASSWORD_MIN) {
        return res.status(400).json({
            message: `Use at least ${PASSWORD_MIN} characters. A short phrase you will remember is better than a short word.`,
        });
    }
    if (password.length > 200) {
        return res.status(400).json({ message: "That password is too long." });
    }

    // Two ways to prove who is asking. A setup token, which is the first
    // sign-in, or an existing session, which is a change of password.
    const setup = readSetupToken(req.body?.setupToken);
    let clientUserId = setup ? setup.client_user_id : null;

    if (!clientUserId) {
        const read = clientPrincipalFromCookies(req.cookies);
        if (!read || read.error) {
            return res.status(401).json({ message: "Start again from the sign-in screen." });
        }
        clientUserId = read.principal.id;
    }

    try {
        const user = await userById(clientUserId);
        if (!user || Number(user.blocked) > 0 || user.deleted_time
            || (user.status !== "invited" && user.status !== "active")) {
            return res.status(401).json({ message: "Start again from the sign-in screen." });
        }

        // A change of password, as opposed to setting the first one, has to
        // produce the current one. Otherwise anybody with a borrowed tab
        // could lock the owner out of the account.
        if (user.password_hash && !setup) {
            const current = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
            if (!current || !bcrypt.compareSync(current, user.password_hash)) {
                return res.status(400).json({ message: "That is not your current password." });
            }
        }

        await q(
            `UPDATE client_user SET password_hash = ?, updated_by = ? WHERE client_user_id = ?`,
            [bcrypt.hashSync(password, 10), `c:${user.client_user_id}`, user.client_user_id]
        );

        if (setup) {
            await finishSignIn({ ...user, password_hash: "set" }, { purpose: "first_sign_in", activate: true });
            await issueClientSession(res, user.client_user_id, {
                remember: setup.remember !== false,
                mobile: Boolean(setup.mobile),
            });
        }

        res.json({ ok: true, stage: setup ? "in" : "changed" });
    } catch (e) {
        console.error("client password set failed:", e.message);
        res.status(503).json({ message: "Could not save that password. Try again shortly." });
    }
});

// ── POST /password ───────────────────────────────────────────────────────
// Step 4, the ordinary door for somebody who has been here before.
//
// Unlike staff sign-in there is no second factor on this route, and that is
// a decision rather than an omission: the account's second factor is the
// code door beside it, the password is theirs alone rather than one dAdmin
// also holds in plain text, and a client who has to wait for an email every
// single morning stops using the app. The code route remains, and Revoke
// still cuts every session inside a minute.
router.post("/password", passwordLimiter, async (req, res) => {
    const email = cleanEmail(req.body?.email);
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const remember = req.body?.remember === undefined ? true : Boolean(req.body.remember);
    const mobile = Boolean(req.body?.mobile);

    if (!isText(email, 180) || !password) {
        return res.status(401).json({ message: SIGNIN_FAILED });
    }

    const lock = await attempts.check(email);
    if (lock.locked) {
        return res.status(429).json({
            retryAfterSeconds: lock.retryAfterSeconds,
            message: `Too many sign-in attempts. Try again in ${Math.ceil(lock.retryAfterSeconds / 60)} minutes.`,
        });
    }

    try {
        const user = await userByEmail(email);

        // The comparison runs against a dummy hash when there is no account,
        // so a missing address and a wrong password take the same time. The
        // sign-in page is otherwise a way to find out which of this client's
        // people are in dChat, by stopwatch.
        const hash = user && user.password_hash
            ? user.password_hash
            : "$2a$10$0000000000000000000000000000000000000000000000000000";
        const passwordOk = bcrypt.compareSync(password, hash);

        const allowed = Boolean(user)
            && user.status === "active"
            && Number(user.blocked) === 0
            && !user.deleted_time;

        if (!passwordOk || !allowed) {
            const after = await attempts.recordFailure(email);
            if (after.locked) {
                return res.status(429).json({
                    retryAfterSeconds: after.retryAfterSeconds,
                    message: `Too many sign-in attempts. Try again in ${Math.ceil(after.retryAfterSeconds / 60)} minutes.`,
                });
            }
            return res.status(401).json({ message: SIGNIN_FAILED });
        }

        await finishSignIn(user, { purpose: "sign_in", activate: false });
        await issueClientSession(res, user.client_user_id, { remember, mobile });
        res.json({ stage: "in" });
    } catch (e) {
        console.error("client password sign-in failed:", e.message);
        res.status(503).json({ message: "dChat cannot reach its directory right now. Try again shortly." });
    }
});

// ── POST /logout ─────────────────────────────────────────────────────────
// Clears the client cookie and NOTHING ELSE. A client never held the shared
// portal cookie, so there is none to clear, and clearing one would mean
// signing out whoever else used this browser.
//
// No session required: somebody holding a dead cookie still needs it gone.
// A SESSION IS REQUIRED, because this now does something: it writes the
// moment the person signed out, and the gate refuses every token issued
// before it. Something that cuts sessions cannot be open to an unsigned
// caller. verifyClient clears a stale cookie on its way to the 401, so
// nobody is left holding one.
router.post("/logout", verifyClient, async (req, res) => {
    // THIS BROWSER ONLY. The phone stays signed in, which is what
    // everybody means by signing out of a borrowed laptop.
    const done = await signout.signOut(req.actor, req.session_token || {});
    clearClientSession(res);
    res.json({ ok: true, scope: done.named ? "this-browser" : "cookies-only" });
});

// ── POST /logout-all ─────────────────────────────────────────────────────
// Every session this client has, anywhere, ended at once. The twin of the
// staff route of the same name, and the button sits in the same place on
// My profile.
router.post("/logout-all", verifyClient, async (req, res) => {
    const done = await signout.signOutEverywhere(req.actor);
    if (!done.ok) {
        return res.status(503).json({ message: "Could not do that just now. Try again shortly." });
    }
    clearClientSession(res);
    res.json({ ok: true });
});

module.exports = router;
module.exports.clientPrincipalFromCookies = clientPrincipalFromCookies;
module.exports.clearClientSession = clearClientSession;
module.exports.verifyClient = verifyClient;
module.exports.maskEmail = maskEmail;
module.exports.initialsOf = initialsOf;
module.exports.nameOf = nameOf;
module.exports.PASSWORD_MIN = PASSWORD_MIN;
module.exports.SIGNIN_FAILED = SIGNIN_FAILED;
