// ============================================================================
//  ONE PERSON'S OWN SETTINGS.
//
//  utils/settings.js holds what the WORKSPACE has decided. This holds what
//  ONE PERSON has decided, and the two must not be confused: an admin can
//  change the first and nobody else's copy of the second.
//
//  THE LIST IS CLOSED. A key the server does not know about is refused
//  rather than stored, so a browser cannot fill the table with rows nobody
//  reads, and so every key in it has a default written down here next to it.
//
//  MISSING TABLE IS NOT A CRASH. Handover 013 creates person_pref, and it is
//  run by hand. Until it has been, reading falls back to the defaults and
//  writing says plainly that the setting cannot be saved yet. The screen
//  stays usable either way, which is the point: a preference store that can
//  take a chat app down is worse than no preference store.
// ============================================================================

const getDBConnection = require("../../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// Every key a person may set, what it means, and what it is when nobody has
// said. Adding a key here is the whole of adding a setting.
const KNOWN = {
    // When on, the server stops sending the last line of each conversation
    // to the sidebar. See the comment at the top of handover 013.
    hide_previews: { type: "boolean", fallback: false },

    // ── NOT A DECISION. A REPORT. ────────────────────────────────────────
    // This table is documented as "what one person has DECIDED", and a
    // device zone is not a decision: it is what the browser said it was
    // set to, overwritten every time that person connects from somewhere
    // else. It lives here anyway, and the choice is worth saying plainly:
    // the alternative was a whole new table for one short string.
    //
    // It exists for ONE thing, the scheduling hint sir settled on 22
    // December - "That's 7:30 PM for Pavithran" under a time picker. It
    // is never used to draw that person's own screen, which follows their
    // device directly and asks the server nothing.
    //
    // Empty means dChat has never heard from them, and an empty answer
    // means NO HINT. Never a guess.
    device_zone: { type: "zone", fallback: "" },
};

// A zone name this runtime will actually format in. Anything else is
// refused rather than stored: the column would otherwise fill with
// whatever a browser felt like sending.
function isRealZone(value) {
    const want = String(value || "").trim();
    if (!want || want.length > 60) return false;
    try {
        new Intl.DateTimeFormat("en-GB", { timeZone: want }).format(new Date());
        return true;
    } catch (e) {
        return false;
    }
}

const isMissingTable = (e) =>
    Boolean(e) && (e.code === "ER_NO_SUCH_TABLE" || /doesn't exist/i.test(e.message || ""));

const defaults = () => {
    const out = {};
    for (const [key, spec] of Object.entries(KNOWN)) out[key] = spec.fallback;
    return out;
};

function cast(key, raw) {
    const spec = KNOWN[key];
    if (!spec) return undefined;
    if (spec.type === "boolean") return raw === "1" || raw === "true";
    // A zone that has since been dropped from the runtime's list reads
    // back as nothing, which means no hint rather than a wrong one.
    if (spec.type === "zone") return isRealZone(raw) ? String(raw) : "";
    return String(raw);
}

// Everything this person has set, with the defaults filled in. Never throws
// for a missing table: see the header.
async function prefsFor(memberKey) {
    const out = defaults();
    if (!memberKey) return out;

    try {
        const rows = await q(
            `SELECT pref_key, pref_value FROM person_pref WHERE member_key = ?`,
            [memberKey]
        );
        for (const row of rows) {
            const value = cast(row.pref_key, row.pref_value);
            if (value !== undefined) out[row.pref_key] = value;
        }
    } catch (e) {
        if (!isMissingTable(e)) throw e;
        // Handover 013 has not been run. Defaults, quietly: the alternative
        // is every screen in dChat failing over a setting nobody has set.
    }
    return out;
}

// One setting. Returns { ok } or { ok: false, message }, never throws for
// the two things that can reasonably go wrong.
async function setPref(memberKey, key, value) {
    if (!memberKey) return { ok: false, message: "There is nobody to save this for." };
    const spec = KNOWN[key];
    if (!spec) return { ok: false, message: "That is not a setting dChat keeps." };

    if (spec.type === "zone" && !isRealZone(value)) {
        return { ok: false, message: "That is not a time zone this server knows." };
    }

    const stored = spec.type === "boolean" ? (value ? "1" : "0") : String(value).slice(0, 200);

    try {
        await q(
            `INSERT INTO person_pref (member_key, pref_key, pref_value)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE pref_value = VALUES(pref_value)`,
            [memberKey, key, stored]
        );
        return { ok: true };
    } catch (e) {
        if (isMissingTable(e)) {
            return {
                ok: false,
                message: "dChat cannot save your settings yet. Ask your Dolluz admin to finish the database setup.",
            };
        }
        throw e;
    }
}

// The device zone one person's dChat last connected from, or "" when
// dChat has never heard from them. The scheduling hint in R7 and R9 reads
// this, and an empty answer means it draws no hint at all.
async function zoneFor(memberKey) {
    const prefs = await prefsFor(memberKey);
    return prefs.device_zone || "";
}

// The same question for several people at once, as { member_key: zone },
// so a picker listing ten people asks once rather than ten times. A
// person dChat has never heard from is simply not in the answer.
async function zonesFor(memberKeys) {
    const keys = [...new Set((memberKeys || []).filter(Boolean).map(String))];
    const out = {};
    if (!keys.length) return out;

    try {
        const rows = await q(
            `SELECT member_key, pref_value
               FROM person_pref
              WHERE pref_key = 'device_zone'
                AND member_key IN (${keys.map(() => "?").join(",")})`,
            keys
        );
        for (const row of rows) {
            const zone = cast("device_zone", row.pref_value);
            if (zone) out[row.member_key] = zone;
        }
    } catch (e) {
        if (!isMissingTable(e)) throw e;
        // Handover 013 has not been run. No zones, so no hints.
    }
    return out;
}

module.exports = { KNOWN, defaults, prefsFor, setPref, zoneFor, zonesFor, isRealZone };
