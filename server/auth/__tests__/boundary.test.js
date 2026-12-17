// ============================================================================
//  Proves the two coupling boundaries hold, WITHOUT touching a database.
//
//  Run:  npm run test:server
//
//  These tests read the repository's own source. They are the cheap half of
//  step 4; the other half (grants.test.js) asks MySQL itself and needs a
//  database. Both must pass.
//
//  What this file is really for: a boundary that is only a convention gets
//  crossed by the next person in a hurry, and a reviewer cannot be relied on
//  to notice a second getDBConnection("dadmin") in a file of four hundred
//  lines. These tests notice.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "..", "..", "..");
const dadminSrc = fs.readFileSync(path.join(repoRoot, "server", "auth", "dadmin.js"), "utf8");
const deprSrc = fs.readFileSync(path.join(repoRoot, "server", "auth", "depr.js"), "utf8");

const dadmin = require("../dadmin");
const depr = require("../depr");

// Comments say the words on purpose: both modules explain, at length, exactly
// which columns and tables they are forbidden to touch, and a scan of the raw
// text would read those explanations as offences. Every test below therefore
// scans the CODE, with block and line comments stripped first.
//
// Naive, and sufficient here: neither module contains a "//" or "/*" inside a
// string. If one ever does, this strips too much and the test gets stricter,
// never looser, which is the safe direction to be wrong in.
function codeOf(source) {
    return source
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .replace(/^[\t ]*\/\/.*$/gm, " ")
        .replace(/[\t ]\/\/.*$/gm, " ");
}

const dadminCode = codeOf(dadminSrc);
const deprCode = codeOf(deprSrc);

// Every .js file dChat owns. node_modules, the build output and the
// front end's compiled assets are not ours to police.
function ownJsFiles(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (["node_modules", "build", ".git", "coverage"].includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) ownJsFiles(full, out);
        else if (entry.name.endsWith(".js")) out.push(full);
    }
    return out;
}

// ── 1. Nobody else may open these two pools ─────────────────────────────
test("only the two coupling modules open the dadmin and depr pools", () => {
    const allowed = new Set([
        path.join(repoRoot, "server", "auth", "dadmin.js"),
        path.join(repoRoot, "server", "auth", "depr.js"),
    ]);

    const offenders = [];
    for (const file of ownJsFiles(repoRoot)) {
        const code = codeOf(fs.readFileSync(file, "utf8"));
        const hits = code.match(/getDBConnection\(\s*["'](dadmin|depr)["']\s*\)/g);
        if (hits && !allowed.has(file)) offenders.push(path.relative(repoRoot, file));
    }

    assert.deepEqual(
        offenders,
        [],
        `these files open a coupled pool directly and must go through server/auth instead: ${offenders.join(", ")}`
    );
});

// The pool test above only catches the front door. mysql2 can be required
// directly, which would open a connection the factory never saw and the
// boundary never covered. Two files may: the factory itself, and the grant
// test, which has to reach MySQL without a database selected in order to ask
// what it is refused.
test("nothing opens a database connection behind the factory's back", () => {
    const allowed = new Set([
        path.join(repoRoot, "config", "db.js"),
        path.join(repoRoot, "server", "auth", "__tests__", "grants.dbtest.js"),
    ]);

    const offenders = [];
    for (const file of ownJsFiles(repoRoot)) {
        const code = codeOf(fs.readFileSync(file, "utf8"));
        if (/require\(\s*["']mysql2?(\/promise)?["']\s*\)/.test(code) && !allowed.has(file)) {
            offenders.push(path.relative(repoRoot, file));
        }
    }

    assert.deepEqual(
        offenders,
        [],
        `these files require the driver directly instead of using config/db.js: ${offenders.join(", ")}`
    );
});

// ── 2. dadmin.js names no employee column it has no grant for ───────────
// The eleven granted columns are in EMPLOYEE_COLUMNS. These are the ones that
// must never appear: the password columns, the bank and identity documents,
// the salary and the home addresses. If a future query needs one of these,
// the answer is that dChat does not need it.
test("dadmin.js never names a forbidden employee column", () => {
    const forbidden = [
        "account_pass", "account_pass_text",
        "bank_name", "bank_account_number", "ifsc_code",
        "aadhar_number", "pan_number", "passport_number", "passport_expiry",
        "ctc", "dob", "gender", "nationality", "blood_group",
        "personal_email", "emp_mobile_no", "emp_alternate_mobile_no",
        "curr_addr_line1", "perm_addr_line1", "internal_notes",
        "resume_file_path", "reporting_manager", "joining_date",
        "ec1_phone", "ec2_phone", "ec3_phone",
    ];

    const named = forbidden.filter((col) => new RegExp(`\\b${col}\\b`).test(dadminCode));
    assert.deepEqual(named, [], `dadmin.js names: ${named.join(", ")}`);
});

test("dadmin.js never selects a whole employee row", () => {
    assert.equal(
        /SELECT\s+\*/i.test(dadminCode),
        false,
        "a SELECT * would pull every column the grant allows and break the first time the grant widens"
    );
});

// ── 3. dadmin.js reads and writes only the tables it is granted ─────────
test("dadmin.js names only the six granted dadmin tables", () => {
    const granted = new Set([
        "employee",
        "access_levels",
        "app_visibility",
        "login_app_config",
        "login_session_revoke",
        "login_otp",
        "login_2fa_trust",
    ]);

    // "ON DUPLICATE KEY UPDATE <column>" is not a table reference, so it is
    // taken out before the scan rather than excused afterwards.
    const sql = dadminCode.replace(/ON\s+DUPLICATE\s+KEY\s+UPDATE/gi, " ");

    const named = new Set();
    const pattern = /\b(?:FROM|INTO|UPDATE|JOIN)\s+`?([a-z_][a-z_0-9]*)`?/gi;
    let m;
    while ((m = pattern.exec(sql)) !== null) named.add(m[1].toLowerCase());

    const strangers = [...named].filter((t) => !granted.has(t));
    assert.deepEqual(strangers, [], `dadmin.js names ungranted tables: ${strangers.join(", ")}`);
});

test("dadmin.js writes to the two shared login tables and nothing else", () => {
    const sql = dadminCode.replace(/ON\s+DUPLICATE\s+KEY\s+UPDATE/gi, " ");

    const writes = new Set();
    const pattern = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+`?([a-z_][a-z_0-9]*)`?/gi;
    let m;
    while ((m = pattern.exec(sql)) !== null) writes.add(m[1].toLowerCase());

    assert.deepEqual(
        [...writes].sort(),
        ["login_2fa_trust", "login_otp"],
        "the only writable dadmin tables are the two shared sign-in tables"
    );
});

test("every shared-table statement in dadmin.js is scoped to the dChat app key", () => {
    // Pulled apart on the template literals, so each statement is checked on
    // its own rather than the file as a whole.
    const statements = dadminCode.match(/`[^`]*\b(?:FROM|INTO|UPDATE)\b[^`]*`/g) || [];
    const shared = statements.filter((s) =>
        /login_app_config|login_session_revoke|login_otp|login_2fa_trust/i.test(s)
    );

    assert.ok(shared.length >= 5, "expected the shared-table statements to be found");

    for (const s of shared) {
        // A statement addressing one row by its own primary key needs no app
        // filter: otp_id is unique across apps and was handed out by a read
        // that did filter. Everything else must name app_key.
        const byOwnKey = /\bWHERE\s+otp_id\s*=\s*\?/i.test(s);
        // An INSERT names app_key in its column list rather than in a WHERE,
        // and the value is still a parameter. Both forms count as scoped.
        const scoped = /app_key\s*=\s*\?/i.test(s) || /INSERT\s+INTO[^(]*\(\s*app_key\b/i.test(s);
        assert.ok(
            byOwnKey || scoped,
            `a shared-table statement is not scoped to app_key: ${s.slice(0, 90)}`
        );
    }
});

// ── 4. Role tiers ────────────────────────────────────────────────────────
test("role tiers map exactly as dAdmin's own gate maps them", () => {
    assert.equal(dadmin.roleTier("Admin"), "admin");
    assert.equal(dadmin.roleTier("Sub Admin"), "subadmin");
    assert.equal(dadmin.roleTier("Manager"), "manager");
    assert.equal(dadmin.roleTier("User"), "user");
});

test("an unrecognised role is no role at all", () => {
    for (const bad of ["admin", "ADMIN", "Superuser", "", null, undefined, 1, {}]) {
        assert.equal(dadmin.roleTier(bad), null, `"${String(bad)}" must not map to a tier`);
    }
});

test("a role with no tier is granted no page, without asking the database", async () => {
    // allowedPages returns before it builds a statement, so this runs with no
    // database at all. A tier it cannot place must never fall through to "all".
    for (const bad of ["superuser", "", null, undefined]) {
        const pages = await dadmin.allowedPages(bad);
        assert.equal(pages.size, 0);
    }
});

test("an empty or non-text employee id is refused before any query", async () => {
    for (const bad of ["", null, undefined, 0, {}]) {
        assert.equal(await dadmin.liveEmployee(bad), null);
        assert.equal(await dadmin.employeeByEmail(bad), null);
    }
});

// ── 5. depr is read only, proved in code as well as by the grant ────────
test("depr.js exports no function that can write", () => {
    const writable = /\b(INSERT|UPDATE|DELETE|REPLACE|TRUNCATE|DROP|ALTER)\b\s+(?:INTO|FROM|TABLE|`?[a-z_])/i;
    // The guard's own keyword list is allowed to say the words.
    const code = deprCode.replace(/const WRITE_WORDS[\s\S]*?;\n/, " ");
    assert.equal(writable.test(code), false, "depr.js contains a write statement");
});

test("the guard refuses anything that is not a plain SELECT", async () => {
    const refused = [
        "INSERT INTO clients (id) VALUES ('X')",
        "UPDATE clients SET name = 'X' WHERE id = 'Y'",
        "DELETE FROM clients WHERE id = 'Y'",
        "TRUNCATE TABLE clients",
        "DROP TABLE clients",
        "GRANT ALL ON depr.* TO 'x'@'localhost'",
        "  update clients set name = 'x'",
    ];
    for (const sql of refused) {
        await assert.rejects(
            () => depr.readOnly(sql),
            /read only/,
            `the guard let this through: ${sql}`
        );
    }
});

test("the guard cannot be fooled by a comment or a second statement", async () => {
    const sneaky = [
        "/* SELECT */ DELETE FROM clients",
        "-- SELECT\nUPDATE clients SET name = 'x'",
        "SELECT 1; DELETE FROM clients",
        "SELECT 1; DROP TABLE stakeholders",
    ];
    for (const sql of sneaky) {
        await assert.rejects(() => depr.readOnly(sql), /read only/, `the guard let this through: ${sql}`);
    }
});

test("depr.js names only the four granted depr tables", () => {
    const granted = new Set(["clients", "client_domains", "stakeholders", "client_contacts"]);
    const named = new Set();
    const pattern = /\b(?:FROM|JOIN)\s+`?([a-z_][a-z_0-9]*)`?/gi;
    let m;
    while ((m = pattern.exec(deprCode)) !== null) named.add(m[1].toLowerCase());

    const strangers = [...named].filter((t) => !granted.has(t));
    assert.deepEqual(strangers, [], `depr.js names ungranted tables: ${strangers.join(", ")}`);
});

test("depr.js never names dEpr's own account or review tables", () => {
    const offLimits = [
        "admin_users", "stakeholder_otps", "review_text", "review_responses",
        "review_scores", "quarter_scores", "scoring_results", "email_logs",
        "employee_allocations", "sub_admin_clients", "system_settings",
    ];
    const named = offLimits.filter((t) => new RegExp(`\\b${t}\\b`).test(deprCode));
    assert.deepEqual(named, [], `depr.js names: ${named.join(", ")}`);
});

test("a missing client id returns nothing instead of every row", async () => {
    for (const bad of ["", null, undefined, 0, {}]) {
        assert.deepEqual(await depr.domainsForClient(bad), []);
        assert.deepEqual(await depr.listStakeholders(bad), []);
        assert.deepEqual(await depr.listContacts(bad), []);
        assert.equal(await depr.getClient(bad), null);
        assert.equal(await depr.getStakeholder(bad), null);
    }
});

// ── 6. The whole repository, not just these two files ───────────────────
test("no dChat file contains an em dash or an en dash", () => {
    const offenders = [];
    for (const file of ownJsFiles(repoRoot)) {
        if (/[\u2013\u2014]/.test(fs.readFileSync(file, "utf8"))) {
            offenders.push(path.relative(repoRoot, file));
        }
    }
    assert.deepEqual(offenders, [], `dashes found in: ${offenders.join(", ")}`);
});
