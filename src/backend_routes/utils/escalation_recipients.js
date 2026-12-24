// ============================================================================
//  WHO AN ESCALATION MAY BE SENT TO, AND WHO IS ALWAYS ON IT.
//
//  ONE LIST FOR THE WHOLE COMPANY, in dchat.escalation_recipient, managed
//  from dAdmin on the dChat Settings page. Sir's answer 4. A list per client
//  or per team would be a list per workspace to keep up to date, and the day
//  one of them is wrong is the day an escalation reaches nobody.
//
//  "ALWAYS INCLUDED" IS A FLAG ON A ROW, NOT A TIER. dAdmin has no super
//  admin and R3b does not add one. One row carries the flag, seeded to
//  DZIND002 by handover 024, and an admin can move it without a deploy. The
//  flag means:
//
//    general escalation   that person and NOBODY ELSE. Locked, because a
//                         general escalation is the whole company's problem
//                         and goes to the one person who answers for it.
//    team / resource      pre-ticked, and the raiser may add others from
//                         the list beside them.
//
//  MORE THAN ONE ROW MAY CARRY THE FLAG. "Sir and his second" is a thing an
//  admin may reasonably want, and a column holding one id would have to be
//  widened the day they ask. Everything below treats it as a set.
//
//  THE LIST IS NARROWED BY THE DIRECTORY, NEVER WIDENED BY IT. A recipient
//  who has left, been deactivated or had their dChat switch turned off is
//  skipped, because putting them on an escalation would be telling nobody.
//  Unlike utils/always_in.js this does NOT narrow to the Admin tier: a
//  recipient is somebody who should hear about escalations, which is a
//  different question from whether they administer dChat, and sir's answer
//  5 is explicit that these people acknowledge and resolve.
//
//  NO NAME AND NO EMAIL IS STORED. Both are read from dAdmin when a screen
//  or an email needs one, so somebody who is renamed is renamed everywhere.
// ============================================================================

const getDBConnection = require("../../../config/db");
const dadmin = require("../../../server/auth/dadmin");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

const cleanId = (v) => String(v === undefined || v === null ? "" : v).trim().toUpperCase().slice(0, 20);

// The rows as they are stored, live ones only. No directory lookup, so this
// is what the audience writer uses when it only needs ids.
async function recipientRows() {
    try {
        return await q(
            `SELECT emp_id, always_included
               FROM escalation_recipient
              WHERE removed_time IS NULL
              ORDER BY emp_id`
        );
    } catch (e) {
        // An empty list rather than a throw. A raise must not fail because
        // the recipient table could not be read; it falls back to the
        // raiser alone, which is fewer people told rather than none, and
        // the log says so.
        console.error("the escalation recipient list could not be read:", e.message);
        return [];
    }
}

// The list as a screen draws it: id, name, and whether the flag is on.
// Anybody who is not a live dChat employee is dropped, and dropped OUT LOUD,
// so a list that silently does nothing says so in the log.
async function listRecipients() {
    const rows = await recipientRows();
    if (!rows.length) return [];

    let staff = [];
    try {
        staff = await dadmin.listLiveEmployees();
    } catch (e) {
        console.error("could not read the directory for the recipient list:", e.message);
        return [];
    }

    const byId = new Map(staff.map((p) => [String(p.emp_id).toUpperCase(), p]));
    const out = [];

    for (const row of rows) {
        const person = byId.get(String(row.emp_id).toUpperCase());
        if (!person) {
            console.warn(`escalation recipient ${row.emp_id} is not a live dChat employee. Skipped.`);
            continue;
        }
        out.push({
            emp_id: person.emp_id,
            name: person.name,
            // The screen says what somebody does, because a list of ids is
            // a list nobody can check. NO EMAIL: a client never reads this
            // list, but the rule that this file sends no address is not
            // one worth having an exception to.
            position: person.position || null,
            always_included: Number(row.always_included) === 1,
        });
    }

    return out.sort((a, b) => {
        if (a.always_included !== b.always_included) return a.always_included ? -1 : 1;
        return a.name.localeCompare(b.name);
    });
}

// Just the ids, for the raise route. Live, switched on, and nothing else.
async function recipientIds() {
    return (await listRecipients()).map((p) => p.emp_id);
}

// The flagged ones. Used twice: to lock a general escalation to them, and to
// pre-tick them on the other two shapes.
async function alwaysIncludedIds() {
    return (await listRecipients()).filter((p) => p.always_included).map((p) => p.emp_id);
}

// ── Changing the list ────────────────────────────────────────────────────
// Only ever called from the dAdmin-facing setup routes, which do their own
// tier check first. Nothing here decides who may call it.

// Add somebody, or put somebody back who was taken off. The row is kept and
// un-removed rather than inserted twice, because the escalations they were
// already on point here by employee id.
async function addRecipient(empId, { alwaysIncluded = false }, byEmpId) {
    const id = cleanId(empId);
    if (!id) return null;

    await q(
        `INSERT INTO escalation_recipient (emp_id, always_included, added_by)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE
              always_included = VALUES(always_included),
              added_by        = VALUES(added_by),
              added_time      = NOW(3),
              removed_by      = NULL,
              removed_time    = NULL`,
        [id, alwaysIncluded ? 1 : 0, byEmpId || null]
    );
    return id;
}

// A SOFT delete. See the header: taking somebody off the list must not take
// their name off the escalations they were already on.
async function removeRecipient(empId, byEmpId) {
    const id = cleanId(empId);
    if (!id) return false;

    const done = await q(
        `UPDATE escalation_recipient
            SET removed_time = NOW(3), removed_by = ?
          WHERE emp_id = ? AND removed_time IS NULL`,
        [byEmpId || null, id]
    );
    return Number(done.affectedRows) > 0;
}

// Move the "always included" flag, or clear it. Used on its own rather than
// through addRecipient so that a switch on the screen cannot accidentally
// un-remove somebody.
async function setAlwaysIncluded(empId, on, byEmpId) {
    const id = cleanId(empId);
    if (!id) return false;

    const done = await q(
        `UPDATE escalation_recipient
            SET always_included = ?, added_by = IFNULL(added_by, ?)
          WHERE emp_id = ? AND removed_time IS NULL`,
        [on ? 1 : 0, byEmpId || null, id]
    );
    return Number(done.affectedRows) > 0;
}

module.exports = {
    listRecipients,
    recipientIds,
    alwaysIncludedIds,
    addRecipient,
    removeRecipient,
    setAlwaysIncluded,
};
