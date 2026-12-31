// ============================================================================
//  THE EXTRA TEST ACCOUNTS, AND THE TWO RULES THEY MUST NOT BREAK.
//
//  sql/local/test_accounts_fixture.sql adds a client lead with Can invite, an
//  ordinary client user without it, and a second client that shares nothing
//  with the first. npm run smoke:set-client-password puts the passwords on
//  afterwards.
//
//  RULE ONE: NO CREDENTIAL IN THE SQL. The fixture itself is not committed,
//  because sql/local is gitignored, but it is handed about and run by hand
//  and the day somebody pastes it into the repository must not be the day a
//  password goes in with it. So it creates every account with no password at
//  all, and this file says so in a way that cannot be argued with: it reads
//  the SQL and fails if anything in it looks like a password being written.
//
//  RULE TWO: NOTHING TOUCHES A REAL CLIENT. The SQL is fenced to the two
//  clients it owns, by name, and refuses rather than warns. The password
//  script is fenced the same way, and the fence is read from the DATABASE -
//  which client this person belongs to - never from the file that named the
//  address.
//
//  It is a reader. Nothing here connects to anything and nothing is run.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

const { localFile } = require("./local_only");

// THE FIXTURE ITSELF IS NOT IN THE REPOSITORY. sql/local is gitignored, so
// a fresh clone has no copy and every check below is skipped with the
// reason on screen rather than failing on a missing file. See local_only.js.
const FIXTURE = "sql/local/test_accounts_fixture.sql";
const SCRIPT = "scripts/set-smoke-client-password.js";
const EXAMPLE = "e2e/accounts.example.json";

// ── Rule one: no credential, anywhere in it ──────────────────────────────

test("the fixture writes no password and names none", (t) => {
    const sql = localFile(t, FIXTURE);
    if (sql === null) return;

    // Every client_user insert leaves password_hash NULL. Three accounts,
    // three NULLs, and nothing else in that column.
    const inserts = [...sql.matchAll(/INSERT INTO `client_user`[\s\S]*?;/g)];
    assert.equal(inserts.length, 3, "the fixture should create exactly three people");
    for (const [one] of inserts) {
        assert.match(one, /`password_hash`/, "the column is not even named");
        assert.match(one, /NULL, 'active'/, "something other than NULL is going into password_hash");
    }

    // And no UPDATE anywhere sets it, which is how a "repair" line would
    // quietly become the thing the banner promises it is not.
    assert.ok(!/SET[\s\S]{0,200}`password_hash`\s*=/.test(sql),
        "something in the fixture writes password_hash");

    // Nor is there anything that reads like a credential in passing.
    assert.ok(!/password\s*=\s*['"]/i.test(sql), "a password literal is in the file");
    assert.ok(!/\$2[aby]\$\d\d\$/.test(sql), "a bcrypt hash is in the file");
});

test("the fixture says out loud where the passwords come from", (t) => {
    const sql = localFile(t, FIXTURE);
    if (sql === null) return;
    assert.match(sql, /npm run smoke:set-client-password/);
    assert.match(sql, /e2e\/accounts\.json/);
    assert.match(sql, /NO PASSWORD IS SET HERE AND NONE IS IN THIS FILE/);
});

test("every address it creates is at a domain that can never receive mail", (t) => {
    const sql = localFile(t, FIXTURE);
    if (sql === null) return;
    // RFC 2606 reserves .invalid: no such domain exists or can be
    // registered, so a stray invite or notification reaches nobody.
    const addresses = [...sql.matchAll(/'([\w.+-]+@[\w.-]+)'/g)].map((m) => m[1]);
    assert.ok(addresses.length >= 3, "no addresses were found at all");
    for (const one of addresses) {
        assert.match(one, /@smoketestb?\.invalid$/,
            `${one} is not at a reserved test domain`);
    }
    // And the file refuses to run if somebody edits one of them into a real
    // address.
    assert.match(sql, /NOT LIKE '%@smoketest\.invalid'/);
    assert.match(sql, /never creates an account at an address that can receive mail/);
});

// ── Rule two: real clients are not touched ───────────────────────────────

test("the fixture refuses rather than warns, and before it writes", (t) => {
    const sql = localFile(t, FIXTURE);
    if (sql === null) return;

    assert.match(sql, /CALL `zz_test_accounts_check`\(\);/);
    assert.ok(
        sql.indexOf("CALL `zz_test_accounts_check`();") < sql.indexOf("INSERT INTO"),
        "the fixture starts writing before it has checked anything"
    );

    // The four ways it could land somewhere real.
    for (const refusal of [
        /depr_client_id` IS NOT NULL/,          // linked to a real customer
        /short_code` = @zz_shortb/,             // somebody else's short code
        /already registered to another client/, // somebody else's domain
        /belonging to another client/,          // the address is somebody's
    ]) {
        assert.match(sql, refusal);
    }
    assert.ok((sql.match(/SIGNAL SQLSTATE '45000'/g) || []).length >= 7,
        "a check that cannot stop the file is a comment");
});

test("it does not create the client the other fixture owns", (t) => {
    const sql = localFile(t, FIXTURE);
    if (sql === null) return;
    // Two files that both believe they own "Smoke Test Client" would
    // disagree one day, and the suite would break on the difference.
    assert.match(sql, /There is no "Smoke Test Client"\. Run sql\/local\/recreate_smoke_fixture\.sql first/);
    assert.ok(!/INSERT INTO `client`[\s\S]{0,200}@zz_client\b/.test(sql),
        "the fixture creates the first client as well as the second");
});

test("there is no DELETE statement in it at all", (t) => {
    const sql = localFile(t, FIXTURE);
    if (sql === null) return;
    // The word appears in the banner, promising exactly this. The
    // statement is what must not be there.
    assert.ok(!/\bDELETE\s+FROM\b/i.test(sql),
        "a fixture that adds accounts has no business removing anything");
    assert.ok(!/\bTRUNCATE\b|\bDROP TABLE\b/i.test(sql));
});

test("the safe update guard comes off late and goes straight back on", (t) => {
    const sql = localFile(t, FIXTURE);
    if (sql === null) return;
    const off = sql.indexOf("SET SQL_SAFE_UPDATES = 0;");
    const back = sql.indexOf("SET SQL_SAFE_UPDATES = @zz_restore_safe;");
    const firstUpdate = sql.indexOf("\nUPDATE ");
    const lastUpdate = sql.lastIndexOf("\nUPDATE ");

    assert.ok(off > -1 && back > off, "the guard is never put back");
    assert.match(sql, /SET @zz_restore_safe = @@SQL_SAFE_UPDATES;/,
        "the old value is not saved, so putting it back is a guess");
    assert.ok(off < firstUpdate, "the first update runs with the guard still on");
    assert.ok(back > lastUpdate, "an update runs after the guard is back");
    // Not at the top: a check that stops the file must leave the session
    // exactly as it found it.
    assert.ok(off > sql.indexOf("CALL `zz_test_accounts_check`();"),
        "the guard comes off before the checks, so a refusal leaves it off");
});

test("the second client shares nothing with the first", (t) => {
    const sql = localFile(t, FIXTURE);
    if (sql === null) return;
    // Its own client row, domain, team, person and team chat, and no
    // employee at all: the strictest version of "can one client see
    // another's work".
    assert.match(sql, /'Smoke Test Client B'/);
    assert.match(sql, /'smoketestb\.invalid'/);
    assert.match(sql, /'Smoke Test Team B'/);
    assert.match(sql, /NO lead_emp_id and no employee in it/);
    // And it proves it rather than claiming it.
    assert.match(sql, /Shared teams, must be 0/);
    assert.match(sql, /Client A people inside B, must be 0/);
});

test("the one tick that the whole fixture is for is set both ways", (t) => {
    const sql = localFile(t, FIXTURE);
    if (sql === null) return;
    // One client user with can_invite 1, one with 0, in the same team.
    assert.match(sql, /@zz_lead_id, 1, 0, @zz_by/);
    assert.match(sql, /@zz_member_id, 0, 0, @zz_by/);
    // And a second run repairs a tick somebody turned off while testing.
    assert.match(sql, /`can_invite` = 1\n WHERE `team_id` = @zz_tid/);
});

test("an employee is read from dAdmin before being mapped into a team", (t) => {
    const sql = localFile(t, FIXTURE);
    if (sql === null) return;
    assert.match(sql, /FROM `dadmin`\.`employee`/);
    assert.match(sql, /e\.`deleted_time` IS NULL AND e\.`active` = 1/);
    // A name that matches two people is refused, not guessed at.
    assert.match(sql, /matches more than one employee/);
    // Empty slots are not an error: the rest of the file stands alone.
    assert.match(sql, /No employee was named at the top of this file, so none was mapped/);
    // dChat only ever reads that database.
    assert.ok(!/(INSERT|UPDATE|DELETE)[\s\S]{0,80}`dadmin`/i.test(sql),
        "the fixture writes to the dadmin database");
});

// ── The password script ──────────────────────────────────────────────────

test("the script is fenced to the fixture clients and nothing else", () => {
    const src = read(SCRIPT);
    assert.match(src, /const SMOKE_CLIENTS = \["Smoke Test Client", "Smoke Test Client B"\];/);
    // The fence is read from the database, not from the file that named
    // the address, so a real person listed by mistake is still refused.
    assert.match(src, /c\.name AS client_name/);
    assert.match(src, /if \(!SMOKE_CLIENTS\.includes\(String\(user\.client_name\)\)\)/);
    assert.match(src, /is not a smoke `/);
});

test("it is local only, and says why it stopped", () => {
    const src = read(SCRIPT);
    assert.match(src, /NODE_ENV === "production"/);
    assert.match(src, /DB_HOST is \$\{host\}, not this machine/);
});

test("it sets every client account the file names", () => {
    const src = read(SCRIPT);
    for (const key of ["client", "client_lead", "client_plain", "client_b"]) {
        assert.match(src, new RegExp(`\\["${key}",`), `${key} is not in the list`);
    }
    // One refusal does not stop the rest: they are separate accounts.
    assert.match(src, /results\.push\(await setOne\(key, what\)\)/);
    assert.match(src, /refused: `it belongs to/);
    // And a refusal is reported in the exit code rather than swallowed.
    assert.match(src, /if \(refused\) process\.exitCode = 1;/);
    assert.match(src, /process\.exit\(process\.exitCode \|\| 0\)/);
});

test("it still prints no password and no query", () => {
    const src = read(SCRIPT);
    assert.match(src, /No password was printed, and none is in any committed file/);
    // The catch prints the message only: the hash and the password are
    // among a query's parameters.
    assert.match(src, /Failed: \$\{e\.message\}/);
    // The word "password" in a sentence is fine. A password VALUE reaching
    // the console is not, and that can only happen by interpolating one.
    assert.ok(!/console\.log\([^)]*\$\{[^}]*password/i.test(src),
        "a password value is interpolated into something printed");
    assert.ok(!/console\.(log|error)\([^)]*\bhash\b/i.test(src),
        "a hash reaches the console");
});

// ── The file that holds them, which is committed and must stay empty ─────

test("the example accounts file names the new entries and holds nothing", () => {
    const raw = read(EXAMPLE);
    const parsed = JSON.parse(raw);

    for (const key of ["staff", "client", "client_lead", "client_plain", "client_b", "dadmin"]) {
        assert.ok(parsed[key], `${key} is missing from the example`);
        for (const [field, value] of Object.entries(parsed[key])) {
            assert.equal(value, "", `${key}.${field} is not empty in a committed file`);
        }
    }
    assert.equal(parsed.team, "");
    assert.equal(parsed.conversation, "");

    // It says, in its first line, that it is committed and must stay empty.
    assert.match(parsed._readme[0], /COMMITTED AND MUST STAY EMPTY/);
});

test("the suite can reach the new accounts, and skips when they are missing", () => {
    const accounts = read("e2e/accounts.js");
    assert.match(accounts, /const clientLead = personOf\("client_lead"\);/);
    assert.match(accounts, /const clientPlain = personOf\("client_plain"\);/);
    assert.match(accounts, /const clientB = personOf\("client_b"\);/);
    assert.match(accounts, /staff, client, clientLead, clientPlain, clientB,/);
    // personOf marks an account ready only when it has both halves, which
    // is what every spec skips on.
    assert.match(accounts, /ready: Boolean\(email && password\)/);
});
