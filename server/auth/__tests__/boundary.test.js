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

// ── THE EXEMPTION THAT WAS HERE IS GONE, AND SO IS THE FILE ─────────────
//
//  scripts/set-test-staff-password.js used to be excused from the two rules
//  below, on the grounds that it was local tooling rather than the app.
//  That was the wrong answer. The rules are not only about tidiness: dChat's
//  database user is granted SELECT on twenty-four employee columns and
//  account_pass is deliberately not one of them, so every statement in that
//  script would have been refused on any machine with the handover grants
//  applied. It only appeared to work on a laptop connecting as root.
//
//  The script and the SQL fixture beside it now live in the dAdmin
//  repository, which owns the employee table, and these rules apply to
//  everything here with no exceptions again. Moved 31 December.
//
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
        // account_pass is NOT here: handover 010 grants it and verifyPassword
        // reads it, which is the one place dChat touches a password hash.
        // account_pass_text, the plaintext copy of the same password that
        // dAdmin's Employee Center writes, is forbidden and always will be.
        // The word boundary matters: "account_pass" is a prefix of
        // "account_pass_text" but not a match for it, so these two are
        // independent and granting one says nothing about the other.
        "account_pass_text",
        "bank_name", "bank_account_number", "ifsc_code",
        "aadhar_number", "pan_number", "passport_number", "passport_expiry",
        "ctc", "dob", "gender", "nationality", "blood_group",
        "personal_email", "emp_mobile_no", "emp_alternate_mobile_no",
        "curr_addr_line1", "perm_addr_line1", "internal_notes",
        // reporting_manager CAME OUT of this list in the change that started
        // reading it, which is handover 025 and R3b. One employee id, saying
        // who this person reports to, read only when a resource escalation
        // is raised so that it also reaches the manager of each person it
        // names. SELECT only, and dChat cannot write a character of it. It
        // is named in exactly one function, managersOf.
        "resume_file_path", "joining_date",
        "ec1_phone", "ec2_phone", "ec3_phone",
    ];

    const named = forbidden.filter((col) => new RegExp(`\\b${col}\\b`).test(dadminCode));
    assert.deepEqual(named, [], `dadmin.js names: ${named.join(", ")}`);
});

test("the plaintext password column is named nowhere in dChat", () => {
    // dadmin.employee.account_pass_text holds the same password in the clear.
    // dChat is not granted it and must never ask for it, in any file, for any
    // reason. This checks the whole repository rather than one module,
    // because the mistake would not necessarily be made in the module.
    const offenders = [];
    for (const file of ownJsFiles(repoRoot)) {
        // Two files may say it: this one, and the grant test, which has to
        // name the column in order to prove MySQL refuses it.
        if (path.basename(file) === path.basename(__filename)) continue;
        if (path.basename(file) === "grants.dbtest.js") continue;
        if (/account_pass_text/.test(codeOf(fs.readFileSync(file, "utf8")))) {
            offenders.push(path.relative(repoRoot, file));
        }
    }
    assert.deepEqual(offenders, [], `account_pass_text appears in: ${offenders.join(", ")}`);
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

// ── 3b. The code and the handover files must agree ────────────────
// The allowlist in the code is only worth something if it says the same thing
// as the grants actually applied to the database. This reads the column lists
// out of handover 005 and 009 and compares them with the module's own list.
// It is the test that would have caught the Apps tile problem the day the
// grant was written, rather than a step later.
test("the granted column list matches handover 005, 009, 010 and 025 exactly", () => {
    const sqlDir = path.join(repoRoot, "sql", "handover");
    const columnsIn = (fileName) => {
        const text = fs.readFileSync(path.join(sqlDir, fileName), "utf8");
        const code = text.replace(/^\s*--.*$/gm, " ");
        const grant = code.match(
            /GRANT\s+SELECT\s*\(([^)]*)\)\s*ON\s+`?dadmin`?\.`?employee`?/i
        );
        assert.ok(grant, `${fileName} has no column grant on dadmin.employee`);
        return grant[1]
            .split(",")
            .map((c) => c.trim().replace(/`/g, ""))
            .filter(Boolean);
    };

    const fromSql = [
        ...columnsIn("005_dadmin_grants.sql"),
        ...columnsIn("009_dadmin_app_columns_grant.sql"),
        ...columnsIn("010_dadmin_account_pass_grant.sql"),
        ...columnsIn("025_dadmin_reporting_manager_grant.sql"),
    ].sort();

    assert.deepEqual(
        [...dadmin.GRANTED_COLUMNS].sort(),
        fromSql,
        "the code's column allowlist and the handover grants have drifted apart"
    );
});

test("the launcher switch map covers every app column the grants name", () => {
    const switches = Object.values(dadmin.APP_SWITCH).sort();
    const appColumns = dadmin.GRANTED_COLUMNS.filter((c) => c.startsWith("app_")).sort();
    assert.deepEqual(switches, appColumns, "an app column is granted but not mapped to an app, or the reverse");
});

test("the tiles are refused for an empty employee id, without a query", async () => {
    for (const bad of ["", null, undefined, 0, {}]) {
        assert.deepEqual(await dadmin.appTilesFor(bad), []);
    }
});

// ── 3c. The connection itself ─────────────────────────────────
// MySQL 8 will not send a password it has not cached over a channel it does
// not trust. There are three ways to answer that, and two of them are bad:
// fetching the server's public key from whatever answers on the port, or
// moving the account back to the old, weaker password plugin. The third is to
// encrypt the link. These tests make sure nobody quietly takes a shortcut.
test("every pool is encrypted and no pool retrieves a public key", () => {
    const factory = fs.readFileSync(path.join(repoRoot, "config", "db.js"), "utf8");
    const code = codeOf(factory);

    assert.match(code, /ssl:\s*sslOptions\(\)/, "the pool does not set ssl");
    assert.equal(
        /allowPublicKeyRetrieval/i.test(code),
        false,
        "allowPublicKeyRetrieval hands the password to whatever is listening on the port"
    );
    assert.equal(
        /mysql_native_password/i.test(code),
        false,
        "mysql_native_password is the old, weaker plugin and is not the answer here"
    );
});

test("local encrypts without checking the certificate, production verifies it", () => {
    const dbPath = require.resolve("../../../config/db");
    const wasEnv = process.env.NODE_ENV;
    const wasCa = process.env.DB_SSL_CA;

    const freshFactory = (nodeEnv, ca) => {
        // The factory reads NODE_ENV once, when it is required, which is the
        // right thing for it to do and means the two cases have to be checked
        // on two fresh copies of it.
        delete require.cache[dbPath];
        process.env.NODE_ENV = nodeEnv;
        if (ca === undefined) delete process.env.DB_SSL_CA;
        else process.env.DB_SSL_CA = ca;
        return require("../../../config/db");
    };

    try {
        // Local: encrypted, not verified.
        const local = freshFactory("", undefined).sslOptions();
        assert.equal(local.rejectUnauthorized, false, "local must still encrypt, just not verify");
        assert.equal(local.minVersion, "TLSv1.2");
        assert.equal(local.ca, undefined);

        // Production with no CA: refuses outright. The one thing that must
        // never happen is production quietly accepting any certificate.
        assert.throws(
            () => freshFactory("production", undefined).sslOptions(),
            /DB_SSL_CA is required in production/,
            "production without a CA must refuse rather than downgrade"
        );

        // Production with a CA: verified.
        const caFile = path.join(repoRoot, "package.json");   // any readable file will do here
        const prod = freshFactory("production", caFile).sslOptions();
        assert.equal(prod.rejectUnauthorized, true, "production must verify the certificate");
        assert.equal(prod.minVersion, "TLSv1.2");
        assert.ok(prod.ca, "production must load the CA file");
    } finally {
        delete require.cache[dbPath];
        if (wasEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = wasEnv;
        if (wasCa === undefined) delete process.env.DB_SSL_CA;
        else process.env.DB_SSL_CA = wasCa;
    }
});

test("server.js refuses to start as the MySQL root user", (t) => {
    // IT HAS TO BOOT THE REAL SERVER, so it needs the real .env, which is
    // gitignored. Without one, server.js stops a step earlier, for the
    // missing secrets, and the check fails saying "it exited, but not for
    // the right reason" - which tells a new person their clone is broken
    // when it is behaving exactly as designed. Found on 31 December by
    // building the commit in an empty worktree.
    //
    // It is the same rule as the local SQL checks: a thing that is
    // deliberately not in the repository is a skip, not a failure. See
    // server/setup/__tests__/local_only.js.
    if (!fs.existsSync(path.join(repoRoot, ".env"))) {
        t.skip("there is no .env on this machine, which is the normal state of a"
            + " fresh clone. server.js cannot be booted without one, so this"
            + " check is skipped rather than failed. Copy .env.example to .env"
            + " and it runs.");
        return;
    }

    const { spawnSync } = require("node:child_process");
    const run = spawnSync(
        process.execPath,
        [path.join(repoRoot, "server.js")],
        {
            cwd: repoRoot,
            encoding: "utf8",
            timeout: 15000,
            env: {
                ...process.env,
                NODE_ENV: "",
                DB_HOST: "127.0.0.1",
                DB_USER: "ROOT",       // upper case on purpose: MySQL names are not case sensitive
                DB_PASSWORD: "",
                DB_NAME: "dchat",
            },
        }
    );

    assert.equal(run.status, 1, "server.js started as root and must not");
    assert.match(
        `${run.stdout}${run.stderr}`,
        /cannot start as the MySQL root user/,
        "it exited, but not for the right reason"
    );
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

test("the committed environment template carries no values at all", () => {
    // This repository is public. The template is the one env file that IS
    // committed, so it is the one that could carry a secret into a public
    // place. Every line must be a name and an empty value, and a sweep of the
    // file by eye is exactly the check people stop doing.
    const text = fs.readFileSync(path.join(repoRoot, ".env.example"), "utf8");
    const filled = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        assert.ok(eq > 0, `.env.example has a line that is neither a comment nor a setting: ${line}`);
        if (line.slice(eq + 1).trim()) filled.push(line.slice(0, eq));
    }
    assert.deepEqual(filled, [], `.env.example has values for: ${filled.join(", ")}`);
});

test("the real .env is not tracked by git", () => {
    const { spawnSync } = require("node:child_process");
    const ls = spawnSync("git", ["ls-files", "--error-unmatch", ".env"], {
        cwd: repoRoot,
        encoding: "utf8",
    });
    assert.notEqual(ls.status, 0, ".env is tracked by git and this repository is public");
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

// ── 7. One gate, and no way round it ─────────────────────────────────────

test("there is exactly one place that decides whether an EXISTING session is still allowed", () => {
    // The promise is that revoking, deactivating or blocking cuts access
    // within a minute, on REST and on open sockets alike. That promise is
    // only as strong as the least careful copy of the check, so there must
    // not be a second copy.
    //
    // The revoke list is the sharp edge of it. Reading it means comparing a
    // revoke against a token's issue time, which means you are judging an
    // existing session, which is the gate's job and nobody else's.
    const allowed = new Set([
        path.join(repoRoot, "server", "auth", "session.js"),   // the gate
        path.join(repoRoot, "server", "auth", "dadmin.js"),    // the only reader of dadmin
    ]);

    const offenders = [];
    for (const file of ownJsFiles(repoRoot)) {
        if (allowed.has(file) || file.includes("__tests__")) continue;
        const code = codeOf(fs.readFileSync(file, "utf8"));
        if (/\brevokedAtSeconds\b/.test(code)) offenders.push(path.relative(repoRoot, file));
    }
    assert.deepEqual(
        offenders,
        [],
        `these judge a session outside the gate: ${offenders.join(", ")}`
    );
});

test("the only file that asks the directory directly, besides the gate, is the sign-in door", () => {
    // Sign-in is allowed to call liveEmployee itself, and has to: there is
    // no token yet, so there is no issue time to compare a revoke against
    // and nothing for the gate to judge. It is checking whether somebody may
    // START a session, which is a different question.
    //
    // What it must NOT do is also read the revoke list, because a file doing
    // both is a second session check wearing a sign-in badge. The test above
    // is what stops that; this one pins down who is allowed near the
    // directory at all, so a third file cannot quietly join the list.
    const allowed = new Set([
        path.join(repoRoot, "server", "auth", "session.js"),
        path.join(repoRoot, "server", "auth", "dadmin.js"),
        path.join(repoRoot, "src", "backend_routes", "Login_server.js"),
    ]);

    const offenders = [];
    for (const file of ownJsFiles(repoRoot)) {
        if (allowed.has(file) || file.includes("__tests__")) continue;
        const code = codeOf(fs.readFileSync(file, "utf8"));
        if (/\bliveEmployee\b/.test(code)) offenders.push(path.relative(repoRoot, file));
    }
    assert.deepEqual(offenders, [], `these read the directory directly: ${offenders.join(", ")}`);
});

test("the socket gateway checks on connect, on every event, and on a sweep", () => {
    // Three checks, and the sweep is the one that matters: a connection that
    // only RECEIVES sends nothing, so the per-event check would never fire
    // for the quiet tab that has been open since this morning.
    const code = codeOf(
        fs.readFileSync(path.join(repoRoot, "server", "realtime", "gateway.js"), "utf8")
    );
    assert.match(code, /io\.use\(/, "nothing checks the handshake");
    assert.match(code, /socket\.use\(/, "nothing checks inbound events");
    assert.match(code, /async function sweep\(\)/, "there is no sweep");
    // The gateway must never decide for itself who is allowed.
    assert.match(code, /require\("\.\.\/auth\/session"\)/);
});

test("the gate fails closed, and a blip is not a verdict", () => {
    const code = codeOf(fs.readFileSync(path.join(repoRoot, "server", "auth", "session.js"), "utf8"));
    // Everything the gate cannot answer becomes 503 "try again", never a
    // silent pass. The shape of the module is what guarantees it: there is
    // one try/catch and it returns cannotCheck.
    assert.match(code, /catch\s*\([^)]*\)\s*\{[^}]*cannotCheck\(\)/s);
    assert.match(code, /status:\s*503/);
    // A session is never thrown away over an unreachable database.
    assert.match(code, /clear:\s*false/);
});

test("the sweep covers both kinds of person, not just staff", () => {
    // Client sign-in is built in a later step. The cut-off machinery is not
    // waiting for it: if the client branch were missing here, it would be
    // added later by somebody who did not know the sweep existed, and
    // clients would quietly have no sixty second guarantee at all.
    const code = codeOf(fs.readFileSync(path.join(repoRoot, "server", "auth", "session.js"), "utf8"));
    assert.match(code, /gateEmployee/);
    assert.match(code, /gateClient/);
    assert.match(code, /sessions_revoked_at/);
});

// ── 8. The scaffolding that must never come back ─────────────────────────

test("the view-as switch is gone, from the code and from the screen", () => {
    // Before sign-in existed, the shell read ?as=client, ?as=employee or
    // ?as=admin out of the address bar so the rail could be judged against
    // the designs with no database behind it. A real session replaced it.
    //
    // It is checked here rather than simply deleted because that is the
    // kind of scaffolding that gets added back during an afternoon of
    // debugging and then ships: a way to assume another role, reachable by
    // typing in the address bar, needing no password.
    // THIS USED TO BAN THE QUERY STRING OUTRIGHT, and that was the wrong
    // rule written in a hurry. Reading the address bar is not the problem:
    // ?m=<message id> is how a search result opens a conversation at the
    // right place, and it is a position inside a conversation the server
    // has already decided this person may read. The problem is reading WHO
    // SOMEBODY IS from the address bar, where anybody can type it.
    //
    // So the ban is on the thing that was dangerous: the old ?as= switch,
    // and any query parameter that names a person, a role or a tier.
    const IDENTITY_PARAMS = /\b(as|role|tier|kind|viewer|actor|emp_id|empid|user_id|userid|admin|impersonate)\b/i;

    const offenders = [];
    for (const file of ownJsFiles(repoRoot)) {
        if (file.includes("__tests__")) continue;
        const code = codeOf(fs.readFileSync(file, "utf8"));

        if (/\?as=/.test(code)) offenders.push(`${path.relative(repoRoot, file)} (?as=)`);

        // Any named parameter pulled out of a query string, by any of the
        // usual routes, that looks like an identity.
        for (const read of code.matchAll(/(?:searchParams|params|query)\s*\.\s*get\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) {
            if (IDENTITY_PARAMS.test(read[1])) {
                offenders.push(`${path.relative(repoRoot, file)} (reads ?${read[1]}=)`);
            }
        }
        for (const read of code.matchAll(/req\.query\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
            if (IDENTITY_PARAMS.test(read[1])) {
                offenders.push(`${path.relative(repoRoot, file)} (reads req.query.${read[1]})`);
            }
        }
    }
    assert.deepEqual(offenders, [], `the view-as switch is back in: ${offenders.join(", ")}`);
});

// ONE FILE MAY TOUCH BROWSER STORAGE, and it is named here so that a
// second one cannot arrive quietly. src/chat/autocorrect/myWords.js keeps
// the typo fixer's on/off switch and the words somebody has told dChat
// not to change. Pavithran, 30 December: those two are to stay out of the
// database, and a preference is not a session.
//
// The allowance is narrow on purpose. The test below checks not only that
// nothing else uses storage, but that this file stores nothing which
// could be mistaken for who somebody is or what they may do.
const STORAGE_IS_ALLOWED = [path.join("src", "chat", "autocorrect", "myWords.js")];

test("nothing in dChat trusts the browser for who somebody is", () => {
    // The rail draws what /login/me returned. Nothing is read from storage,
    // because anything in localStorage is a value the person can edit, and a
    // role read from there is a role anybody can award themselves.
    const offenders = [];
    for (const file of ownJsFiles(path.join(repoRoot, "src"))) {
        if (file.includes("__tests__") || file.endsWith(".test.js")) continue;
        if (file.includes(path.join("src", "backend_routes"))) continue;
        const here = path.relative(repoRoot, file);
        if (STORAGE_IS_ALLOWED.includes(here)) continue;
        const code = codeOf(fs.readFileSync(file, "utf8"));
        if (/localStorage|sessionStorage/.test(code)) {
            offenders.push(here);
        }
    }
    assert.deepEqual(offenders, [], `these keep session state in the browser: ${offenders.join(", ")}`);
});

test("and the one file that may use storage keeps nothing but a setting", () => {
    const here = STORAGE_IS_ALLOWED[0];
    const code = codeOf(fs.readFileSync(path.join(repoRoot, here), "utf8"));

    // Every key it writes is its own, so it can never reach a value some
    // other part of dChat put there.
    assert.match(code, /const PREFIX = "dchat\.autocorrect"/);
    const keys = [...code.matchAll(/keyFor\(([^)]*)\)/g)];
    assert.ok(keys.length > 0, "the key builder has gone, so the prefix proves nothing");
    assert.ok(!/(getItem|setItem|removeItem)\(\s*["'`]/.test(code),
        "a key is being written by hand instead of through the prefix");

    // And nothing it holds is an identity, a role or a credential. The
    // person's key is used to separate two people on one laptop, never
    // read back as proof of who they are.
    for (const word of ["role", "tier", "token", "session", "password", "emp_id", "can_", "admin"]) {
        assert.ok(!new RegExp(word, "i").test(code),
            `the typo fixer is storing something that looks like ${word}`);
    }
});

// ── The address every email link is built from ───────────────────────────
//
// Reported on 19 December: invite emails from a local server pointed at
// https://dchat.dolluzcorp.com, because DCHAT_APP_URL was empty and the
// fallback is the live address. The link then carried a token only the
// local database knew, so it was dead wherever it was clicked.

function boot(env) {
    const { spawnSync } = require("node:child_process");
    return spawnSync(process.execPath, [path.join(repoRoot, "server.js")], {
        cwd: repoRoot,
        encoding: "utf8",
        timeout: 20000,
        env: {
            ...process.env,
            DB_HOST: "dchat-test-no-such-host.invalid",
            DB_USER: "dchat_app_test",
            DB_PASSWORD: "not-a-real-password",
            DB_NAME: "dchat",
            JWT_SECRET: "staff-secret-for-this-test-only-aaaaaaaa",
            CLIENT_JWT_SECRET: "client-secret-for-this-test-only-bbbb",
            DCHAT_SETUP_KEY: "setup-key-for-this-test-only-cccccccccc",
            // The developer's own mail safety lock, out of the way. Production
            // refuses to start at all with MAIL_ALLOWLIST set, which is the
            // point of it, and these checks are about a different value. Put
            // back by a test that wants it, because it comes before ...env.
            MAIL_ALLOWLIST: "",
            ...env,
        },
    });
}

test("production refuses to start with no DCHAT_APP_URL", () => {
    const run = boot({ NODE_ENV: "production", DCHAT_APP_URL: "", DB_SSL_CA: "/not/a/real/ca.pem" });
    assert.equal(run.status, 1, "it started in production with no app address");
    assert.match(`${run.stdout}${run.stderr}`, /DCHAT_APP_URL/,
        "and it has to say which value is missing");
});

test("development starts, but says out loud that the links will be wrong", () => {
    const run = boot({ NODE_ENV: "", DCHAT_APP_URL: "" });
    const said = `${run.stdout}${run.stderr}`;
    assert.match(said, /DCHAT_APP_URL is empty/);
    assert.match(said, /dchat\.dolluzcorp\.com/,
        "the warning has to name the address the links would really use");
    // It still boots: a warning that stops local work gets removed.
    assert.ok(!/cannot start[\s\S]*DCHAT_APP_URL/.test(said));
});

test("with an address set, development says nothing about it", () => {
    const run = boot({ NODE_ENV: "", DCHAT_APP_URL: "http://localhost:3000" });
    assert.ok(!/DCHAT_APP_URL is empty/.test(`${run.stdout}${run.stderr}`));
});
