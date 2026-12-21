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
    // Seeded by handover 007.
    private_chat_review_mode: "ask_first",
    // Kept so an old stored row still has a home. Nothing reads it: the
    // wait is in minutes now, because an hour is too coarse a unit to
    // test an override against. See handover 019.
    private_chat_urgent_hours: "2",
    private_chat_review_wait_minutes: "120",
    private_chat_review_open_minutes: "30",
    // HOW FAR BACK A REVIEW MAY READ. A chat opened for an escalation
    // used to show its whole history, so reading one about a late
    // delivery also showed last month's unrelated conversation. The
    // window starts this many days before the escalation was raised and
    // ends when it was resolved, or now while it is still open.
    private_chat_review_days_before: "7",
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
    escalation_alerts_to: "all_admins",
    escalation_email_copy: "1",
    // Who is told about EVERY escalation whatever else is set. Both frozen
    // screens say "Shoban is always notified" in their own words, so it is
    // a list here rather than a rule in code. Employee ids, comma
    // separated, and the list can only NARROW the Admin tier: a named id
    // that is not a live dChat Admin is skipped, which is what
    // utils/always_in.js enforces for the team list and for this one.
    escalation_always_notify: "DZIND002",
    away_after_minutes: "10",
    mailbox_url: "",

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
    // escalation_alerts_to and escalation_email_copy came OUT of this list
    // in the change that started reading them, which is the contract above.
    // Raising an escalation reads the first to decide who is told and the
    // second to decide whether an email goes as well, so the Settings
    // screen no longer marks either one. escalation_always_notify was never
    // in it: it arrived with the feature that reads it.
    "away_after_minutes",
    "mailbox_url",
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
    escalation_alerts_to: ["Escalation alerts", (v) =>
        ({ all_admins: "All dChat Admins", escalation_owner: "the escalation owner only" }[v] || v)],
    escalation_email_copy: ["Email copy of every escalation", ON_OFF],
    escalation_always_notify: ["Always notified of every escalation", (v) => (v ? v : "nobody")],
    away_after_minutes: ["Show as away after idle", MINUTES],
    mailbox_url: ["Mailbox URL", (v) => (v ? v : "cleared")],
    group_member_limit: ["Group member limit", (v) => `${v} people`],
    session_recheck_seconds: ["Session re-check", (v) => `every ${v} seconds`],
    invite_expiry_hours: ["Invite link lifetime", (v) => `${v} hours`],
    staff_code_only_signin: ["Code-only sign-in for staff", ON_OFF],
    private_chat_review_mode: ["Private chat review", (v) =>
        ({ ask_first: "ask first", open: "open" }[v] || v)],
    private_chat_urgent_hours: ["Urgent override", (v) => `${v} hours`],
    private_chat_review_wait_minutes: ["Private chat review wait", (v) =>
        (Number(v) >= 60 && Number(v) % 60 === 0
            ? `${Number(v) / 60} hour${Number(v) === 60 ? "" : "s"} to answer`
            : `${v} minutes to answer`)],
    private_chat_review_open_minutes: ["Private chat review stays open", (v) =>
        `${v} minutes`],
    private_chat_review_days_before: ["Private chat review reads back", (v) =>
        `${v} day${Number(v) === 1 ? "" : "s"} before the escalation`],
    always_in_every_team: ["Always in every team", (v) => (v ? v : "nobody")],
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
    describeSetting, SETTING_LABELS,
};
