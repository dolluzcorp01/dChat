// ============================================================================
//  SHORT-LIVED SIGNED LINKS for downloading one attachment.
//
//  WHY A LINK AND NOT THE COOKIE. A download has to work in places the
//  cookie does not reach cleanly: an <img> tag, a new tab, a save-as, a
//  native viewer. The usual answer is to serve the file straight from the
//  session, and the usual bug that follows is a URL that works for anybody
//  who has it, for ever, because it was pasted into a ticket.
//
//  So: the permission check happens ONCE, in the route that mints the
//  link, against the live conversation membership. What comes out is good
//  for FIVE MINUTES, for ONE attachment, for ONE person, and for nothing
//  else. It is signed, not stored, so there is no table to clean up and no
//  window where a revoked person's link outlives the row that revoked it
//  by more than those five minutes.
//
//  THE PERSON IS IN THE SIGNATURE. A link minted for one person does not
//  work for another even inside the same conversation, because the member
//  key is signed into it and compared with the session at download time.
//  Pasting a link into a group chat therefore gives nobody anything.
//
//  ITS OWN KEY, derived rather than shared. The signing key is HKDF'd from
//  CLIENT_JWT_SECRET with a label of its own, so a download token can
//  never be mistaken for a session token by any code that verifies one,
//  and a weakness in one does not hand over the other. CLIENT_JWT_SECRET
//  is dChat's own and is never shared with the rest of the suite.
//
//  NOT A JWT. A JWT here would be a hundred bytes of algorithm negotiation
//  for a payload of three fields, and the algorithm field is the part of a
//  JWT that goes wrong. This is a payload, a dot, and an HMAC of it.
// ============================================================================

const crypto = require("crypto");

const TTL_SECONDS = 5 * 60;

let keyCache = null;

function signingKey() {
    if (keyCache) return keyCache;
    const secret = String(process.env.CLIENT_JWT_SECRET || "");
    if (secret.length < 16) {
        throw new Error("CLIENT_JWT_SECRET is missing or too short; download links cannot be signed.");
    }
    keyCache = crypto.hkdfSync(
        "sha256",
        Buffer.from(secret, "utf8"),
        Buffer.from("dchat-attachment-link"),   // salt: constant, public, distinct
        Buffer.from("download v1"),             // info: the label that separates uses
        32
    );
    keyCache = Buffer.from(keyCache);
    return keyCache;
}

// For tests that change the secret between cases.
function resetKey() {
    keyCache = null;
}

const b64 = (buf) => Buffer.from(buf).toString("base64url");

function hmac(payload) {
    return crypto.createHmac("sha256", signingKey()).update(payload).digest();
}

// attachmentId, memberKey, and whether the link opens the file in place or
// offers it as a download. The disposition is signed too, so nobody can
// turn a download into an inline view of a file type the browser renders.
function mint({ attachmentId, memberKey, inline = false, ttl = TTL_SECONDS }) {
    const body = JSON.stringify({
        a: Number(attachmentId),
        m: String(memberKey),
        i: inline ? 1 : 0,
        x: Math.floor(Date.now() / 1000) + Number(ttl),
    });
    const payload = b64(body);
    return `${payload}.${b64(hmac(payload))}`;
}

// Returns the claims, or null. Null for every kind of wrong: bad shape,
// bad signature, expired. The caller gets one answer and cannot tell the
// difference, because the difference is only useful to somebody guessing.
function read(token) {
    const text = String(token || "");
    const dot = text.indexOf(".");
    if (dot <= 0 || dot === text.length - 1) return null;

    const payload = text.slice(0, dot);
    const given = Buffer.from(text.slice(dot + 1), "base64url");

    let want;
    try {
        want = hmac(payload);
    } catch {
        return null;
    }

    // Constant time, and only after the lengths match, because
    // timingSafeEqual throws on a length mismatch.
    if (given.length !== want.length) return null;
    if (!crypto.timingSafeEqual(given, want)) return null;

    let claims;
    try {
        claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    } catch {
        return null;
    }

    if (!claims || typeof claims !== "object") return null;
    if (!Number.isInteger(claims.a) || claims.a <= 0) return null;
    if (typeof claims.m !== "string" || !claims.m) return null;
    if (!Number.isInteger(claims.x) || claims.x * 1000 <= Date.now()) return null;

    return {
        attachment_id: claims.a,
        member_key: claims.m,
        inline: claims.i === 1,
        expires_at: claims.x,
    };
}

module.exports = { mint, read, resetKey, TTL_SECONDS };
