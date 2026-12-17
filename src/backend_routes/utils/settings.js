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
    private_chat_urgent_hours: "2",
    virus_scan_enabled: "0",
    group_member_limit: "12",
    session_recheck_seconds: "60",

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
});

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

module.exports = { getSetting, isOn, clearSettingCache, DEFAULTS };
