// ============================================================================
//  Settings, read from dchat.setting.
//
//  Two rules worth stating, because both are easy to get wrong later.
//
//  1. EVERY SETTING HAS A DEFAULT IN CODE. A missing row must never mean
//     "undefined" leaking into a decision. Handover 007 seeds the five that
//     matter, but a setting added after that file shipped will have no row
//     until somebody saves it on the Settings screen, and the app has to
//     behave sensibly in between. The default is always the SAFE answer, not
//     the convenient one.
//
//  2. SETTINGS ARE CACHED FOR A FEW SECONDS, NOT FOREVER. A setting read on
//     every message would be a query per message, and a setting cached for an
//     hour would make the Settings screen feel broken. Ten seconds is short
//     enough that a change looks immediate and long enough that nothing is
//     hammered. Anything that MUST take effect at once, such as revoking a
//     session, does not come through here: see server/auth/dadmin.js.
// ============================================================================

const getDBConnection = require("../../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// The safe answer for every setting dChat reads, and the only place a new one
// should be introduced. Values are strings, matching the column.
const DEFAULTS = Object.freeze({
    // THE FIVE PRIVATE CHAT REVIEW SETTINGS ARE GONE. The feature they
    // governed was removed whole in phase 5, and handover 021 deletes their
    // stored rows. A key removed from here is a key getSetting now refuses
    // by name rather than answering for, which is what we want: anything
    // still asking for one is a leftover and should fail loudly.
    virus_scan_enabled: "0",
    group_member_limit: "12",
    session_recheck_seconds: "60",

    // ── Drawn on the frozen Settings screen ──────────────────────────────
    // None of these is read by anything yet, because the features they
    // govern are phase 2. They are here, and savable, because the admin's
    // decision is real now and losing it until the feature ships would mean
    // asking for it twice. NOT_YET_IN_FORCE below is what keeps that honest:
    // the Settings screen marks every one of them, so nobody believes a
    // setting is doing something it is not.
    //
    // When a feature lands, its key comes OUT of NOT_YET_IN_FORCE in the
    // same change that starts reading it. That is the whole contract.
    retention_mode: "forever",
    message_edit_window_hours: "24",
    allow_delete_own: "1",
    max_file_mb: "25",
    // How many files may ride on one message. Beside the size limit,
    // because the two answer the same question from different ends: one
    // very large file, or forty small ones. Read for real by the upload
    // and the send routes, so it is NOT in NOT_YET_IN_FORCE.
    max_files_per_message: "10",
    allowed_file_types: "pdf, docx, xlsx, pptx, csv, txt, png, jpg, heic",
    notify_unread_minutes: "15",
    // escalation_alerts_to WAS HERE and is retired by handover 024. It chose
    // between "all dChat Admins" and "the escalation owner only", and R3b
    // answers that question with the company recipient list instead: one
    // place decides who is told, because two places deciding is one of them
    // being wrong. The handover deletes the stored row, so a value saved
    // before R3b is not left behind for somebody to change and then wonder
    // why nothing happened.
    escalation_email_copy: "1",
    // escalation_always_notify WAS HERE and is retired by handover 024 with
    // escalation_alerts_to. "Shoban is always notified", which both frozen
    // screens say in their own words, is now the "always included" flag on
    // dchat.escalation_recipient: the same answer in a shape an admin can
    // manage, with names beside the ids, and the same list the raiser picks
    // the other recipients from.
    away_after_minutes: "10",

    // ── WHO CAN CREATE CHANNELS ─────────────────────────────────────────
    //
    // F2 page 9 draws this dropdown in "Presence and channels" with
    // "Admins only" in it, so those are the words and that is the default.
    //
    // IT IS A dADMIN QUESTION, NOT A dCHAT ONE. Nobody creates a channel
    // from inside dChat at all: the screens offer no way to and the New
    // chat dialog has two tabs. A channel is born on the Create workspace
    // form, so this decides which dAdmin people may put one there.
    //
    // Two values, and the default is the narrower reading of the screen's
    // own word "admins":
    //   "admins"     Super admins and Sub Admins who hold Teams and Mapping
    //   "superadmin" Super admins only
    //
    // The safe answer would have been "superadmin", and it is not the
    // default, because the screen shows "Admins only" and a Sub Admin who
    // may already add and remove the people in a workspace is not widened
    // by being allowed to name a room they are all in anyway.
    channel_creators: "admins",

    // ── HOW LONG SOMEBODY STAYS SIGNED IN ───────────────────────────────
    //
    // The values CLAUDE.md fixed and the app has always used: 7 days on
    // the web, 30 on a phone. They move out of a constant and into here
    // so an admin can shorten them without a deploy, which is the only
    // direction anybody ever needs in a hurry.
    //
    // CHANGES APPLY TO NEW SIGN-INS. A token already issued says its own
    // expiry inside itself and is not reissued, so shortening this does
    // not throw anybody out mid-afternoon. Cutting somebody off NOW is a
    // revoke, which is a different button and takes a minute.
    //
    // THE RANGE HAS A FLOOR AS WELL AS A CEILING, and the floor is the
    // unusual part. This is the first setting that decides how long a
    // security token lives, and a one minute session is as much a bug as
    // a one year one: too short and people are signed out mid sentence
    // and start propping the door open some other way. See sessionDays()
    // below for the two numbers and why they are where they are.
    // ONE NUMBER FOR BOTH SIDES. The limit used to be written 8000 in the
    // server's message helper and 8000 again in the composer, two copies
    // that happened to agree. Nothing made them agree, and the day one
    // moved, the box would let somebody type a message the server then
    // refused. Both now read this.
    //
    // 8000 is what the app has always enforced, so making it a setting
    // changes nothing until somebody changes it.
    message_max_chars: "8000",
    session_days_web: "7",
    session_days_mobile: "30",

    // WHERE THE MAILBOX ITEM IN THE LEFT RAIL SENDS DOLLUZ STAFF.
    //
    // SEEDED, not empty, by Shoban's decision on 22 December. This address
    // is where it has always pointed: it used to be a fallback next to an
    // environment variable in Login_server.js, and round B moved it here
    // so an admin can change it from the dAdmin Settings screen instead of
    // waiting for a deploy.
    //
    // It is a DEFAULT rather than a seeded database row on purpose. The
    // Settings screen falls back to this list when no row has been saved,
    // so the box shows this address and marks it as the default, and the
    // rail and the screen agree without anybody running a file by hand.
    //
    // CLEARING THE BOX STILL HIDES THE ITEM. Saving an empty value writes
    // a real row, and a row always beats a default, so an admin who clears
    // this gets no Mailbox item rather than silently getting Zoho back.
    // That is the rule round B is built on: a dead link is worse than no
    // link, and so is a link somebody thought they had removed.
    mailbox_url: "https://mail.zoho.com",

    // Who is in every team, every channel and every group chat without
    // anybody adding them. Employee ids, separated by commas.
    //
    // NOT "every Admin", which is what this used to be and what made it
    // worth a setting. dAdmin's Admin tier is managed for reasons that have
    // nothing to do with dChat, and a promotion granted elsewhere must not
    // quietly put somebody into every client conversation in the suite. The
    // list can only narrow that tier, never widen it: see utils/always_in.js.
    //
    // Default: the one person the build is for. Read for real, so it is NOT
    // in NOT_YET_IN_FORCE.
    always_in_every_team: "DZIND002",

    // Not seeded. Whether a Dolluz employee may sign in with an emailed code
    // alone, with no password.
    //
    // OFF, deliberately, and this is the safe answer rather than the one the
    // F1 screen draws. Two-factor is switched ON for dChat in
    // login_app_config, which means the password door asks for two things.
    // A code-only door asks for one: whoever can read the mailbox is in. That
    // is not a second way in, it is a lower wall beside a high one, and the
    // height of the wall is then whatever the lower one is.
    //
    // Client users are different and are not governed by this: they have no
    // password until they set one, so a code is the only thing they can have,
    // and that flow is built in its own step.
    staff_code_only_signin: "0",

    // How long an invite link works for. 72 hours is what the frozen Invites
    // screen states in its own words, so it is the default here rather than
    // a number chosen separately that would then contradict the screen.
    // Read for real by the invite routes, so it is NOT in NOT_YET_IN_FORCE.
    invite_expiry_hours: "72",
});

// Settings that are stored and shown but that NOTHING READS YET, because the
// feature they govern has not been built. The Settings screen puts a marker
// against each one.
//
// This list exists so the marker cannot drift from the truth. The temptation
// is to write the note in the screen's markup, where it becomes a comment
// nobody updates and the screen quietly starts lying about which settings
// are live. Here it sits next to the defaults, in the file a developer has
// to open anyway when they start reading a setting.
const NOT_YET_IN_FORCE = new Set([
    "retention_mode",
    // message_edit_window_hours and allow_delete_own came OUT of this list in
    // the change that started reading them, which is the contract above.
    // Messages read the first before every edit and the second before
    // somebody deletes their own, so the Settings screen no longer marks
    // either one.
    // max_file_mb and allowed_file_types came OUT of this list in the
    // change that started reading them, which is the contract above. Every
    // upload reads both: the first decides how big a file may be, the
    // second decides which formats are accepted, and a format name the
    // server has never been taught is ignored rather than guessed at.
    "notify_unread_minutes",
    // escalation_email_copy came OUT of this list in the change that started
    // reading it, which is the contract above. It decides whether an email
    // goes out as well as the in-app event, so the Settings screen no longer
    // marks it. escalation_always_notify was never in it: it arrived with
    // the feature that read it. escalation_alerts_to and
    // escalation_always_notify are gone altogether - see the notes in
    // DEFAULTS where each of them used to be.
    "away_after_minutes",
    // mailbox_url came OUT of this list in the change that started reading
    // it, which is the contract above. The rail reads it when it decides
    // whether to draw the Mailbox item and where that item points, so the
    // Settings screen no longer marks it as not yet in force.
    // group_member_limit came OUT of this list in the same change that
    // started reading it, which is the contract the note above describes.
    // Conversations read it when a group chat is created and when somebody
    // is added to one, so the Settings screen no longer marks it.
    // virus_scan_enabled is NOT in this list. It is read, and the answer is
    // no: it stays off until the server has the memory for a scanner, which
    // is a standing rule rather than a thing waiting to be built. The frozen
    // screen draws it switched ON; the rule wins and the screen says why.
]);

const CACHE_MS = 10 * 1000;
const cache = new Map();   // key -> { value, until }

// Global settings only for now. client_id 0 means global; per-client
// overrides arrive with the Settings screen and will take a client id here.
async function getSetting(key) {
    if (!(key in DEFAULTS)) {
        // A typo in a key would otherwise read as "setting is off", silently.
        throw new Error(`Unknown setting "${key}". Add it to DEFAULTS with its safe value.`);
    }

    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.value;

    let value = DEFAULTS[key];
    try {
        const rows = await q(
            `SELECT setting_value
               FROM setting
              WHERE client_id = 0 AND setting_key = ?
              LIMIT 1`,
            [key]
        );
        if (rows.length) value = String(rows[0].setting_value);
    } catch (e) {
        // Falls back to the default, which is the safe answer by construction.
        console.error(`setting read failed for ${key}:`, e.message);
    }

    cache.set(key, { value, until: Date.now() + CACHE_MS });
    return value;
}

const isOn = async (key) => (await getSetting(key)) === "1";

// ── HOW LONG A SIGN-IN LASTS, IN DAYS, CLAMPED ───────────────────────────
//
// One place, read by the staff login and by the client login, so the two
// cannot drift apart.
//
// THE FLOOR IS ONE DAY. Shorter than that and a token can expire while
// somebody is still at their desk, which does not make dChat safer: it
// makes people keep a second tab open, or write the password down, or ask
// for the limit to be removed altogether. A session that ends while you
// are using it is a door propped open somewhere else.
//
// THE CEILING IS NINETY DAYS, because a token is the one thing a revoke
// cannot reach into: revoking cuts the open connection within a minute
// and stops the next request, but a token that lives a year is a year of
// something to steal. Ninety days is already generous for a phone.
//
// Anything outside the range, or anything that is not a number at all, is
// pulled back to the nearest end rather than refused. A settings box with
// a typo in it must not be able to stop everybody signing in.
const SESSION_DAYS_MIN = 1;
const SESSION_DAYS_MAX = 90;

const clampDays = (raw, fallback) => {
    // AN EMPTY BOX IS NOT A ZERO. Number("") and Number(null) are both 0,
    // which would clamp to the floor, so an admin who cleared the field
    // would silently get the SHORTEST session the app allows rather than
    // the one it ships with. Cleared means "I have not set this", and
    // that is the fallback. This was found by the test below, not in the
    // browser, which is the only reason it is not in production.
    const text = String(raw ?? "").trim();
    if (!text) return fallback;

    const n = Math.round(Number(text));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(SESSION_DAYS_MAX, Math.max(SESSION_DAYS_MIN, n));
};

async function sessionDays() {
    let web = Number(DEFAULTS.session_days_web);
    let mobile = Number(DEFAULTS.session_days_mobile);
    try {
        web = clampDays(await getSetting("session_days_web"), web);
        mobile = clampDays(await getSetting("session_days_mobile"), mobile);
    } catch (e) {
        // A setting that cannot be read falls back to the shipped value,
        // which is the safe answer: sign-in keeps working on the length
        // it has always had.
        console.error("session length read failed:", e.message);
    }
    return { web, mobile };
}

// ── How long a message may be ────────────────────────────────────────────
//
// Below 500 a normal paragraph would not fit and the setting would be a
// way to break the app from a text box. Above 10000 a single message
// starts to be a way to fill a disk, which is the reason there is a limit
// at all. Same clamping rule as the session lengths: a typo is pulled back
// to the nearest end rather than refused, because a settings box must not
// be able to stop everybody sending.
const MESSAGE_MIN_CHARS = 500;
const MESSAGE_MAX_CHARS = 10000;

const clampChars = (raw, fallback) => {
    // An empty box means "I have not set this", not zero. See clampDays.
    const t = String(raw ?? "").trim();
    if (!t) return fallback;
    const n = Math.round(Number(t));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(MESSAGE_MAX_CHARS, Math.max(MESSAGE_MIN_CHARS, n));
};

// ── HOW LONG A MESSAGE MAY BE EDITED FOR ───────────────────────
//
// message_edit_window_hours has been read by the edit route since the day it
// came out of NOT_YET_IN_FORCE. R3b sends it to the browser as well, because
// the SCREEN has to know it too: offering Edit on a message the server will
// refuse to edit is a button that opens the box, takes the words, and then
// says no. Hiding it is the whole of BIG 3's fourth item.
//
// ZERO MEANS EDITING IS OFF, which is what the edit route already does with
// it, so it is not clamped up to a minimum the way a length or a session is.
// A negative or unreadable value is the shipped default rather than off: a
// typo in a settings box must not quietly stop everybody editing.
async function messageEditWindowHours() {
    const shipped = Number(DEFAULTS.message_edit_window_hours);
    try {
        const raw = String(await getSetting("message_edit_window_hours") ?? "").trim();
        if (!raw) return shipped;
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0) return shipped;
        return n;
    } catch (e) {
        console.error("message edit window read failed:", e.message);
        return shipped;
    }
}

async function messageMaxChars() {
    const shipped = Number(DEFAULTS.message_max_chars);
    try {
        return clampChars(await getSetting("message_max_chars"), shipped);
    } catch (e) {
        // A setting that cannot be read falls back to the shipped value.
        // Sending keeps working on the length it has always had.
        console.error("message length read failed:", e.message);
        return shipped;
    }
}

// For tests and for the Settings screen, which must show a change at once
// rather than up to ten seconds later.
function clearSettingCache() {
    cache.clear();
}

// ── Saying what changed, in English ──────────────────────────────────────
// The setup trail is read by people, not by the code that wrote it. A line
// saying "max_file_mb set to 25" makes the reader translate a column name
// in their head; "Max file size set to 25 MB" does not. The trail is also
// append-only, so a badly worded line is there forever.
//
// A key with no entry here falls back to its own name, which is ugly on
// purpose: it is a visible reminder to add one rather than a silent gap.
const ON_OFF = (v) => (v === "1" ? "on" : "off");
const MINUTES = (v) => (v === "0" ? "never" : `${v} minutes`);

const SETTING_LABELS = Object.freeze({
    retention_mode: ["Keep messages and files", (v) =>
        ({ forever: "Forever", "1y": "1 year", "2y": "2 years", "7y": "7 years" }[v] || v)],
    message_edit_window_hours: ["Message edit window", (v) =>
        (v === "0" ? "not allowed" : `${v} hours`)],
    allow_delete_own: ["Users deleting their own messages", ON_OFF],
    max_file_mb: ["Max file size", (v) => `${v} MB`],
    max_files_per_message: ["Max files per message", (v) => `${v} files`],
    allowed_file_types: ["Allowed file types", (v) => v],
    virus_scan_enabled: ["Virus scanning", ON_OFF],
    notify_unread_minutes: ["Email if a mention or DM is unread for", MINUTES],
    escalation_email_copy: ["Email copy of every escalation", ON_OFF],
    away_after_minutes: ["Show as away after idle", MINUTES],
    message_max_chars: ["Longest message", (v) => `${v} characters`],
    session_days_web: ["Stay signed in on the web for", (v) => `${v} days`],
    session_days_mobile: ["Stay signed in on a phone for", (v) => `${v} days`],
    mailbox_url: ["Mailbox URL", (v) => (v ? v : "cleared")],
    // NOTHING READS group_member_limit ANY MORE. Sir overruled the screen's
    // "Up to 12 people per group" in writing, so the two checks that read it
    // are gone. The key stays in DEFAULTS and here so an old Setup History
    // row still renders as a sentence rather than a raw key, and so getSetting
    // does not throw if something old asks.
    group_member_limit: ["Group member limit", (v) => `${v} people`],
    session_recheck_seconds: ["Session re-check", (v) => `every ${v} seconds`],
    invite_expiry_hours: ["Invite link lifetime", (v) => `${v} hours`],
    staff_code_only_signin: ["Code-only sign-in for staff", ON_OFF],
    always_in_every_team: ["Always in every team", (v) => (v ? v : "nobody")],
    channel_creators: ["Who can create channels", (v) =>
        ({ admins: "Admins only", superadmin: "Super admin only" }[v] || v)],
});

function describeSetting(key, value) {
    const entry = SETTING_LABELS[key];
    if (!entry) return `${key} set to ${value}`;
    const [label, format] = entry;
    return `${label} set to ${format(String(value))}`;
}

module.exports = {
    getSetting, isOn, clearSettingCache,
    DEFAULTS, NOT_YET_IN_FORCE,
    sessionDays, clampDays, SESSION_DAYS_MIN, SESSION_DAYS_MAX,
    messageMaxChars, clampChars, MESSAGE_MIN_CHARS, MESSAGE_MAX_CHARS,
    messageEditWindowHours,
    describeSetting, SETTING_LABELS,
};
