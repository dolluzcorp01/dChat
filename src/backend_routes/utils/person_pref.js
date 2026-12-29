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

    // ── MY PROFILE, F1 PAGE 6 ────────────────────────────────────────────
    //
    // The Status card on that screen offers three things and this is where
    // all three live, because every one of them is a decision this person
    // made about themselves.
    //
    // WHAT THE DOT DOES WITHOUT THEM. Presence is counted from open sockets
    // in server/realtime/presence.js: online while a tab is open, away when
    // every tab says so, offline at zero. That is a report, and these are a
    // decision, and the decision wins while it lasts.
    //
    //   auto   follow the tabs, which is the screen's "Online"
    //   away   say away whatever the tabs say
    //   dnd    say do not disturb until `dnd_until_ms`, then fall back to
    //          auto on its own
    //
    // DO NOT DISTURB ENDS BY ITSELF. The screen says "Do not disturb - 1
    // hour" and means it: there is no "until I turn it off" on it. The
    // moment is stored rather than a timer being held, so it survives a
    // restart and so a person who closed their laptop at 4:55 is not still
    // quiet on Monday.
    presence_choice: { type: "choice", fallback: "auto", choices: ["auto", "away", "dnd"] },
    dnd_until_ms: { type: "number", fallback: 0 },

    // "Status message" on the same card. Short, because it sits on one line
    // beside a name in a list, and it is shown to this person's own teams
    // and nobody else.
    status_message: { type: "text", fallback: "", max: 80 },

    // ── NOTIFICATIONS, THE SAME SCREEN ───────────────────────────────────
    // Three switches, worded as F1 page 6 words them. All three default ON:
    // somebody who has never opened this screen should be told things.
    notify_browser: { type: "boolean", fallback: true },
    // "Email me if a mention or DM is unread for 15 min". The sweeper that
    // acts on it is server/mail/unread.js, and the mail it sends says only
    // that there is something to read.
    notify_unread_email: { type: "boolean", fallback: true },
    notify_escalations: { type: "boolean", fallback: true },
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
    // A choice that is no longer one of the choices reads back as the
    // fallback. The alternative is a screen drawing a radio group with
    // nothing selected because the database holds a word it has never
    // heard of.
    if (spec.type === "choice") {
        return spec.choices.includes(String(raw)) ? String(raw) : spec.fallback;
    }
    if (spec.type === "number") {
        const n = Number(raw);
        return Number.isFinite(n) ? n : spec.fallback;
    }
    if (spec.type === "text") return String(raw).slice(0, spec.max || 200);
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
    if (spec.type === "choice" && !spec.choices.includes(String(value))) {
        return { ok: false, message: "That is not one of the choices." };
    }
    if (spec.type === "number" && !Number.isFinite(Number(value))) {
        return { ok: false, message: "That is not a number." };
    }

    const stored = spec.type === "boolean"
        ? (value ? "1" : "0")
        : spec.type === "text"
            ? String(value).slice(0, spec.max || 200)
            : String(value).slice(0, 200);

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

// ── WHAT ONE PERSON HAS SAID ABOUT THEIR OWN DOT ─────────────────────────
//
// Read by the gateway when they connect and by the People page for
// everybody on a team. Returns the decision only: the dot itself is
// presence's to work out, and this is the thing that overrides it.
//
// AN EXPIRED DO NOT DISTURB IS NOT A DO NOT DISTURB. The hour is checked
// here, once, rather than at every place that draws a dot, so a stale row
// can never make somebody quiet for ever.
function noteOf(prefs, now = Date.now()) {
    const until = Number(prefs.dnd_until_ms) || 0;
    const dnd = prefs.presence_choice === "dnd" && until > now;
    return {
        choice: dnd ? "dnd" : (prefs.presence_choice === "away" ? "away" : "auto"),
        dnd_until_ms: dnd ? until : 0,
        status_message: prefs.status_message || "",
    };
}

// The same question for several people at once, as { member_key: note }.
// One query for a whole team list rather than one per row.
async function notesFor(memberKeys, now = Date.now()) {
    const keys = [...new Set((memberKeys || []).filter(Boolean).map(String))];
    const out = {};
    if (!keys.length) return out;

    try {
        const rows = await q(
            `SELECT member_key, pref_key, pref_value
               FROM person_pref
              WHERE pref_key IN ('presence_choice', 'dnd_until_ms', 'status_message')
                AND member_key IN (${keys.map(() => "?").join(",")})`,
            keys
        );
        const byKey = new Map();
        for (const row of rows) {
            if (!byKey.has(row.member_key)) byKey.set(row.member_key, defaults());
            const one = byKey.get(row.member_key);
            const value = cast(row.pref_key, row.pref_value);
            if (value !== undefined) one[row.pref_key] = value;
        }
        for (const key of keys) {
            out[key] = noteOf(byKey.get(key) || defaults(), now);
        }
    } catch (e) {
        if (!isMissingTable(e)) throw e;
        // Handover 013 has not been run. Nobody has said anything, which is
        // the same answer as nobody having set anything.
        for (const key of keys) out[key] = noteOf(defaults(), now);
    }
    return out;
}

module.exports = {
    KNOWN, defaults, prefsFor, setPref, zoneFor, zonesFor, isRealZone,
    noteOf, notesFor,
};
