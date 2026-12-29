// ============================================================================
//  Asks MySQL itself whether the grants in sql/handover/005 and 006 actually
//  hold. This is the half of step 4 that cannot be proved by reading code.
//
//  Run:  npm run test:grants
//
//  NOT part of npm run test:server, deliberately. The boundary tests touch no
//  database and can run anywhere, any time, in CI. This file needs a real
//  local MySQL with handover 001 to 008 applied and a .env pointing at the
//  dchat_app user, so it is a separate command somebody chooses to run.
//
//  IT WRITES NOTHING. Every write probe is shaped so that it changes nothing
//  even in the case the test is looking for, which is the grant being too
//  wide. The UPDATE and DELETE probes carry WHERE 1 = 0, and the INSERT probe
//  selects zero rows. If a grant turns out to be wider than intended, the
//  test fails and the database is still untouched. That matters most for
//  depr, which dChat must never write to, and these probes must stay that
//  shape if anybody edits this file.
//
//  WHY THIS EXISTS AT ALL. Code that avoids a column proves only that today's
//  code avoids it. A grant that refuses the column proves that tomorrow's
//  code, and an injection that got past a parameterized query, are refused
//  too. The whole point of handover 005 is that the wall is in the database.
//  An untested wall is a wall nobody has pushed.
// ============================================================================

require("dotenv").config();

const test = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");

// The SAME TLS decision the app's pools make. Not a second copy of it: if
// this test connected in the clear while the app connected over TLS, it would
// be proving the grants on a connection the app never uses, and MySQL 8's
// password plugin behaves differently on the two.
const { sslOptions } = require("../../../config/db");

// The three answers MySQL gives when it refuses on privilege grounds. A
// missing table also comes back as a table-access refusal for an account
// without rights to it, which is MySQL declining to confirm it exists.
const DENIED = new Set([
    "ER_COLUMNACCESS_DENIED_ERROR",   // 1143
    "ER_TABLEACCESS_DENIED_ERROR",    // 1142
    "ER_DBACCESS_DENIED_ERROR",       // 1044
    "ER_SPECIFIC_ACCESS_DENIED_ERROR",
]);

let conn;

test.before(async () => {
    assert.ok(
        process.env.DB_HOST && process.env.DB_USER,
        "no database settings found. Copy .env.example to .env and fill in DB_HOST, DB_USER, DB_PASSWORD and DB_NAME first."
    );

    // Running this as root would make every probe below "succeed", which is
    // to say every wall would be absent and the file would report failure
    // after failure for the wrong reason. Said plainly instead.
    assert.notEqual(
        String(process.env.DB_USER).trim().toLowerCase(),
        "root",
        "DB_USER is root. Root bypasses every grant, so this test cannot tell you anything. Put the dchat_app account in .env."
    );
    // No `database` on purpose: every statement names its schema, so the test
    // sees the same walls a cross-database query would hit.
    conn = await mysql.createConnection({
        host: process.env.DB_HOST,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        multipleStatements: false,
        // MySQL 8 will not send a password it has not cached over a channel
        // it does not trust, which is why connecting as dchat_app used to
        // fail with PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED where root did not: root
        // had been cached and dchat_app never had. Encrypting the link is the
        // answer, and it is the same answer the app uses.
        ssl: sslOptions(),
    });
});

test.after(async () => {
    if (conn) await conn.end();
});

// Runs a statement and returns either { ok: true } or { ok: false, code }.
async function attempt(sql) {
    try {
        await conn.query(sql);
        return { ok: true };
    } catch (e) {
        return { ok: false, code: e.code, message: e.message };
    }
}

async function mustBeRefused(sql, what) {
    const r = await attempt(sql);
    assert.equal(r.ok, false, `MySQL ALLOWED this and should not have: ${what}`);
    assert.ok(
        DENIED.has(r.code),
        `${what} failed, but not on privileges. MySQL said ${r.code}: ${r.message}`
    );
}

async function mustBeAllowed(sql, what) {
    const r = await attempt(sql);
    assert.ok(r.ok, `${what} was refused and should not have been. MySQL said ${r.code}: ${r.message}`);
}

// ── Baseline. If this fails, nothing below means anything ───────────────
test("every granted employee column is readable, and no others are needed", async () => {
    // The eleven from handover 005: who the person is, and whether they may
    // use dChat at all.
    await mustBeAllowed(
        `SELECT emp_id, emp_first_name, emp_last_name, emp_mail_id, emp_profile_img,
                emp_department, job_position, emp_access_level, active, deleted_time,
                app_dChat
           FROM dadmin.employee LIMIT 1`,
        "the eleven employee columns from handover 005"
    );

    // The eleven from handover 009: one bit per app, for the Apps launcher.
    // If this one fails and the block above passed, 009 has not been run.
    await mustBeAllowed(
        `SELECT app_dAdmin, app_dAssist, app_dBug, app_dForm, app_dTime, app_dSlip,
                app_dEpr, app_dSpr, app_dNews, app_dAttendance, app_dAI
           FROM dadmin.employee LIMIT 1`,
        "the eleven app columns from handover 009 (run 009 if this is refused)"
    );

    // The password hash, from handover 010. One column, SELECT only.
    await mustBeAllowed(
        "SELECT account_pass FROM dadmin.employee LIMIT 1",
        "the password hash from handover 010 (run 010 if this is refused)"
    );

    // And the plaintext copy of the same password, which must stay refused
    // whatever else is granted. This is the single most important refusal in
    // the file: that column holds live passwords in the clear.
    await mustBeRefused(
        "SELECT account_pass_text FROM dadmin.employee LIMIT 1",
        "reading employee.account_pass_text"
    );

    // The manager column, from handover 025. One column, SELECT only, so a
    // person's card can say who they report to.
    await mustBeAllowed(
        "SELECT reporting_manager FROM dadmin.employee LIMIT 1",
        "the manager column from handover 025 (run 025 if this is refused)"
    );

    // Twenty-four in total and not one more. Asked of MySQL rather than of the
    // code, so a grant somebody widened by hand shows up here.
    const [rows] = await conn.query(
        `SELECT COUNT(*) AS n
           FROM information_schema.COLUMN_PRIVILEGES
          WHERE GRANTEE = CONCAT("'", SUBSTRING_INDEX(CURRENT_USER(), '@', 1), "'@'",
                                 SUBSTRING_INDEX(CURRENT_USER(), '@', -1), "'")
            AND TABLE_SCHEMA = 'dadmin'
            AND TABLE_NAME = 'employee'`
    );
    assert.equal(
        Number(rows[0].n),
        24,
        `dChat is granted ${rows[0].n} employee columns and should be granted exactly 24: ` +
        `11 from handover 005, 11 from 009, 1 from 010 and 1 from 025. ` +
        `If this says 23, run 025. If it says 22, run 010 as well. ` +
        `If it says 11, run 009 as well. If it says 0, ` +
        `check SHOW GRANTS by hand, because that would mean the account cannot see its ` +
        `own column grants rather than that it has none. If it says more than 24, ` +
        `somebody has widened the grant outside the handover files.`
    );
});

test("the dChat access column exists, so handover 001 ran", async () => {
    await mustBeAllowed("SELECT app_dChat FROM dadmin.employee LIMIT 1", "employee.app_dChat");
});

// ── The wall around dadmin.employee ─────────────────────────────────────
test("MySQL refuses every sensitive employee column", async () => {
    const forbidden = [
        // account_pass is deliberately absent: handover 010 grants it so
        // sign-in can check a password. account_pass_text, the plaintext
        // copy dAdmin's Employee Center writes, stays refused and is checked
        // on its own below.
        "account_pass_text",
        "bank_name",
        "bank_account_number",
        "ifsc_code",
        "aadhar_number",
        "pan_number",
        "passport_number",
        "ctc",
        "dob",
        "personal_email",
        "emp_mobile_no",
        "curr_addr_line1",
        "perm_addr_line1",
        "internal_notes",
        // reporting_manager is deliberately absent: handover 025 grants it,
        // and it holds one employee id and nothing personal.
        "ec1_phone",
    ];
    for (const col of forbidden) {
        await mustBeRefused(
            `SELECT \`${col}\` FROM dadmin.employee LIMIT 1`,
            `reading employee.${col}`
        );
    }
});

test("MySQL refuses a whole employee row", async () => {
    await mustBeRefused("SELECT * FROM dadmin.employee LIMIT 1", "SELECT * on employee");
});

test("MySQL refuses a sensitive column hidden in a WHERE clause", async () => {
    // A column does not have to be in the select list to leak. Asking
    // "which employee has this PAN number" would answer the question one bit
    // at a time, so the grant has to cover the filter as well.
    await mustBeRefused(
        "SELECT emp_id FROM dadmin.employee WHERE pan_number = 'X' LIMIT 1",
        "filtering employees by pan_number"
    );
    await mustBeRefused(
        "SELECT emp_id FROM dadmin.employee ORDER BY ctc DESC LIMIT 1",
        "ordering employees by ctc"
    );
});

test("MySQL refuses every write to the employee table", async () => {
    await mustBeRefused(
        "UPDATE dadmin.employee SET active = active WHERE 1 = 0",
        "updating the employee table"
    );
    await mustBeRefused(
        "DELETE FROM dadmin.employee WHERE 1 = 0",
        "deleting from the employee table"
    );
    await mustBeRefused(
        "INSERT INTO dadmin.employee (emp_id) SELECT emp_id FROM dadmin.employee WHERE 1 = 0",
        "inserting into the employee table"
    );
});

// ── The rest of dadmin ──────────────────────────────────────────────────
test("the five read-only dadmin tables are readable", async () => {
    for (const t of ["access_levels", "app_visibility", "login_app_config", "login_session_revoke"]) {
        await mustBeAllowed(`SELECT 1 FROM dadmin.${t} LIMIT 1`, `reading dadmin.${t}`);
    }
});

test("the read-only dadmin tables cannot be written", async () => {
    await mustBeRefused("UPDATE dadmin.access_levels SET category = category WHERE 1 = 0", "writing access_levels");
    await mustBeRefused("UPDATE dadmin.app_visibility SET mode = mode WHERE 1 = 0", "writing app_visibility");
    await mustBeRefused("UPDATE dadmin.login_app_config SET trust_days = trust_days WHERE 1 = 0", "writing login_app_config");
    await mustBeRefused("UPDATE dadmin.login_session_revoke SET revoked_by = revoked_by WHERE 1 = 0", "writing login_session_revoke");
});

test("the two shared sign-in tables are readable and writable", async () => {
    for (const t of ["login_otp", "login_2fa_trust"]) {
        await mustBeAllowed(`SELECT 1 FROM dadmin.${t} LIMIT 1`, `reading dadmin.${t}`);
        await mustBeAllowed(`DELETE FROM dadmin.${t} WHERE 1 = 0`, `writing dadmin.${t}`);
    }
});

test("every other dadmin table is unreachable", async () => {
    // password_reset_otp holds live reset codes. employee_status_history is a
    // record of who was suspended and when. login_banner and otpstorage are
    // dAdmin's own. None of them is dChat's business.
    for (const t of ["password_reset_otp", "employee_status_history", "login_banner", "otpstorage",
                     "career_level_config", "department_config", "employee_department_order"]) {
        await mustBeRefused(`SELECT 1 FROM dadmin.${t} LIMIT 1`, `reading dadmin.${t}`);
    }
});

// ── depr: read only, and only four tables ───────────────────────────────
test("the four granted depr tables are readable", async () => {
    for (const t of ["clients", "client_domains", "stakeholders", "client_contacts"]) {
        await mustBeAllowed(`SELECT 1 FROM depr.${t} LIMIT 1`, `reading depr.${t}`);
    }
});

test("MySQL refuses every write to depr", async () => {
    // These change nothing even if the grant is wrong. See the note at the top.
    await mustBeRefused("UPDATE depr.clients SET name = name WHERE 1 = 0", "updating depr.clients");
    await mustBeRefused("DELETE FROM depr.clients WHERE 1 = 0", "deleting from depr.clients");
    await mustBeRefused(
        "INSERT INTO depr.clients (id, code, name) SELECT id, code, name FROM depr.clients WHERE 1 = 0",
        "inserting into depr.clients"
    );
    await mustBeRefused("UPDATE depr.stakeholders SET active = active WHERE 1 = 0", "updating depr.stakeholders");
    await mustBeRefused("DELETE FROM depr.client_domains WHERE 1 = 0", "deleting depr domains");
});

test("the rest of depr is unreachable", async () => {
    // admin_users holds dEpr's password hashes. review_text and the score
    // tables hold the performance reviews themselves.
    for (const t of ["admin_users", "stakeholder_otps", "review_text", "review_responses",
                     "review_scores", "quarter_scores", "email_logs", "employee_allocations",
                     "sub_admin_clients", "system_settings", "employees"]) {
        await mustBeRefused(`SELECT 1 FROM depr.${t} LIMIT 1`, `reading depr.${t}`);
    }
});

// ── dChat's own database ────────────────────────────────────────────────
test("dChat can read and write its own tables", async () => {
    await mustBeAllowed("SELECT 1 FROM dchat.client LIMIT 1", "reading dchat.client");
    await mustBeAllowed("SELECT 1 FROM dchat.team LIMIT 1", "reading dchat.team");
    await mustBeAllowed("SELECT 1 FROM dchat.setting LIMIT 1", "reading dchat.setting");
    await mustBeAllowed("DELETE FROM dchat.login_attempt WHERE 1 = 0", "writing dchat.login_attempt");
});

test("handover 008 ran, so client_domain exists and the old column is gone", async () => {
    await mustBeAllowed("SELECT domain FROM dchat.client_domain LIMIT 1", "reading dchat.client_domain");
    const r = await attempt("SELECT allowed_email_domain FROM dchat.client LIMIT 1");
    assert.equal(
        r.ok,
        false,
        "client.allowed_email_domain still exists. Handover 008 drops it, so 008 has not run."
    );
});

test("the append-only tables refuse an update and a delete", async () => {
    // Enforced by triggers in handover 007, not by grants, so these come
    // back as a raised error rather than an access refusal.
    //
    // A trigger that fires BEFORE UPDATE FOR EACH ROW never runs when no
    // row matches, so "WHERE 1 = 0" would pass whether the trigger exists
    // or not and prove nothing. The probe has to aim at a real row. And
    // dchat_app holds no TRIGGER privilege, so information_schema.TRIGGERS
    // is empty for it and cannot be asked instead.
    //
    // THIS USED TO LEAVE A ROW BEHIND, ON PURPOSE. It inserted a marker
    // called "grant_test_marker" into setup_history and audit_log the
    // first time it ran, and argued that never cleaning it up was the
    // point, because the table cannot be cleaned up. It was right about
    // the table and wrong about the audit log: the row turned up on the
    // Command centre audit screen on 19 December looking like something
    // somebody had done, and there is no way to take it out again.
    //
    // A transaction proves exactly the same thing and leaves nothing. The
    // row exists inside the transaction, the trigger fires on it for real,
    // and the ROLLBACK takes it away. Both tables are InnoDB, so the
    // rollback is real and not a hope.
    for (const [table, insert] of [
        ["setup_history",
         `INSERT INTO dchat.setup_history (actor_emp_id, action, entity_type, entity_id, summary)
          VALUES ('SYSTEM', 'append_only_probe', 'test', NULL,
                  'Inside a transaction that is rolled back. Never committed.')`],
        ["audit_log",
         `INSERT INTO dchat.audit_log (actor_type, actor_id, action, entity_type, entity_id, detail)
          VALUES ('system', NULL, 'append_only_probe', 'test', NULL, NULL)`],
    ]) {
        await conn.query("START TRANSACTION");
        let u, d, inserted = false;
        try {
            await conn.query(insert);
            inserted = true;
            u = await attempt(
                `UPDATE dchat.${table} SET action = action WHERE action = 'append_only_probe'`
            );
            d = await attempt(`DELETE FROM dchat.${table} WHERE action = 'append_only_probe'`);
        } finally {
            // Always, including when the insert itself threw. A probe that
            // leaked a row would be the very thing this is fixing.
            await conn.query("ROLLBACK");
        }

        assert.ok(inserted, `could not write a probe row into dchat.${table}`);
        assert.equal(u.ok, false, `dchat.${table} accepted an UPDATE and must not`);
        assert.equal(d.ok, false, `dchat.${table} accepted a DELETE and must not`);
        assert.match(
            String(u.message || ""),
            /append only/i,
            `dchat.${table} refused the UPDATE, but not with the append-only trigger: ${u.code} ${u.message}`
        );

        // And the rollback really did take it away.
        const [left] = await conn.query(
            `SELECT COUNT(*) AS n FROM dchat.${table} WHERE action = 'append_only_probe'`
        );
        assert.equal(
            Number(left[0].n), 0,
            `the probe row survived in dchat.${table}, and it cannot be deleted`
        );
    }
});

test("no test in this suite writes a row that outlives it", async () => {
    // The one rule that matters here: these tests run against the real
    // database. An INSERT outside a transaction is a row somebody reads
    // on a screen later and cannot remove.
    const fs = require("node:fs");
    const code = fs.readFileSync(__filename, "utf8");
    const inserts = (code.match(/INSERT INTO dchat\.\w+/g) || []);
    assert.ok(inserts.length > 0, "this check found no inserts, so it proves nothing");
    // Every one of them is inside the probe above, which rolls back.
    const probe = code.slice(
        code.indexOf('test("the append-only tables refuse'),
        code.indexOf('test("no test in this suite writes a row that outlives it"')
    );
    const probeInserts = (probe.match(/INSERT INTO dchat\.\w+/g) || []);
    assert.equal(
        inserts.length, probeInserts.length,
        "a test outside the rolled-back probe writes to the real database"
    );
    assert.match(probe, /ROLLBACK/);
});

// ── Nothing else in the suite ───────────────────────────────────────────
test("no other app database is visible to the dChat account", async () => {
    const [rows] = await conn.query("SHOW DATABASES");
    const names = rows.map((r) => Object.values(r)[0]);
    const siblings = ["dslip", "dnews", "dtime", "dbug", "dforms", "dassist",
                      "dspr", "dattendance", "dolluzcorp", "dshield", "dtprm", "mysql"];
    const visible = siblings.filter((d) => names.includes(d));
    assert.deepEqual(
        visible,
        [],
        `the dChat account can see other app databases: ${visible.join(", ")}. It should see only dchat, dadmin and depr.`
    );
});
