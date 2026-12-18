// ============================================================================
//  WHEN SOMEBODY WAS LAST CONNECTED.
//
//  The companion to realtime/presence.js, and the opposite kind of fact.
//  Presence is true while a socket is open and is therefore in memory. Last
//  seen is true precisely when there is no socket, so there is nothing in
//  memory to read, and it has to be written down. See handover 014 for what
//  is in the table and what deliberately is not.
//
//  WRITTEN ON CONNECT AS WELL AS ON DISCONNECT. Writing only on disconnect
//  would lose the time whenever a process is killed rather than closed, and
//  the person would read as last seen whenever they happened to last close a
//  tab cleanly, which could be days out.
//
//  MISSING TABLE IS NOT A CRASH. Handover 014 is run by hand. Until it has
//  been, nothing is recorded and the header says Offline rather than a time,
//  which is the truth: dChat does not know.
//
//  NOTHING HERE DECIDES WHO MAY SEE IT. The route does that, and today only
//  one does: the other person in a one to one chat.
// ============================================================================

const getDBConnection = require("../../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

const isMissingTable = (e) =>
    Boolean(e) && (e.code === "ER_NO_SUCH_TABLE" || /doesn't exist/i.test(e.message || ""));

// Fire and forget. A socket opening or closing must never wait on this, and
// a failure here is not a reason to refuse anybody anything.
function touch(memberKey) {
    if (!memberKey) return;
    q(
        `INSERT INTO person_presence (member_key, last_seen_time)
         VALUES (?, NOW(3))
         ON DUPLICATE KEY UPDATE last_seen_time = NOW(3)`,
        [memberKey]
    ).catch((e) => {
        if (isMissingTable(e)) return;
        console.error("last seen write failed:", e.message);
    });
}

// A map of member_key to an ISO time, for the keys asked about and no
// others. An unknown key is simply absent.
async function forKeys(memberKeys) {
    const keys = [...new Set((Array.isArray(memberKeys) ? memberKeys : [])
        .map((k) => String(k).slice(0, 40)))];
    if (!keys.length) return {};

    try {
        const rows = await q(
            `SELECT member_key, last_seen_time FROM person_presence WHERE member_key IN (?)`,
            [keys]
        );
        const out = {};
        for (const row of rows) out[row.member_key] = row.last_seen_time;
        return out;
    } catch (e) {
        if (isMissingTable(e)) return {};
        throw e;
    }
}

module.exports = { touch, forKeys };
