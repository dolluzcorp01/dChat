// ============================================================================
//  NO CLEANUP SCRIPT MAY REMOVE AN ACCOUNT THE SMOKE SUITE SIGNS IN AS.
//
//  WHAT HAPPENED, 25 December 2026. clear_smoke_test_leftovers.sql took
//  DZIND148 out of the Smoke Test Client, having promised in its own banner
//  that "the smoke accounts keep working". DZIND148 is the smoke staff
//  account. The suite lost its chat list and thirteen tests that had passed
//  for weeks failed on an empty sidebar, which took a forty-three minute run
//  to discover.
//
//  The trap was a true sentence doing the work of a false one: both people
//  named in that script HAD joined the smoke client by hand to look around.
//  That was never evidence that the suite did not also sign in as one of
//  them. A person can be both.
//
//  WHY THE GUARD IS IN TWO HALVES. The script refuses to run if either name
//  is in a list written inside it, and it has to be written inside it: SQL
//  cannot read a file, and the real fixture is gitignored and holds
//  passwords, so nothing of ours goes near it from there. A hand-copied
//  list rots. So this file reads the REAL fixture and fails if the two have
//  drifted apart. Change the fixture without changing the script and the
//  suite goes red before anybody runs the script.
//
//  NOTHING HERE PRINTS A PASSWORD, and nothing writes the fixture anywhere.
//  Only the employee ids and the shape of the file are looked at.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
const { localFile } = require("./local_only");

const FIXTURE = path.join(ROOT, "e2e", "accounts.json");

// Every local script that takes somebody out of a workspace.
const REMOVERS = ["clear_smoke_test_leftovers.sql"];

// SQL/LOCAL IS GITIGNORED, so a fresh clone has none of these scripts and
// every check that reads one skips with the reason on screen rather than
// failing on a missing file. See local_only.js. Returns null when it is
// not there, and the caller returns at once.
const localSql = (t, name) => localFile(t, `sql/local/${name}`);

// The fixture is gitignored and is not on a fresh clone or in CI. Its
// absence is not a failure; it just means there is nothing to compare.
const fixture = fs.existsSync(FIXTURE)
    ? JSON.parse(fs.readFileSync(FIXTURE, "utf8"))
    : null;

test("every script that removes somebody carries the smoke-account guard", (t) => {
    for (const name of REMOVERS) {
        const sql = localSql(t, name);
        if (sql === null) return;
        assert.match(sql, /zz_smoke_account_guard/,
            `${name} removes people and has no guard against removing a smoke account`);
        // It must REFUSE, not skip. A script that quietly left one person in
        // would report a smaller number and look like it had worked.
        assert.match(sql, /SIGNAL SQLSTATE '45000'/);
        assert.match(sql, /REFUSED\./);
        // And the guard runs BEFORE the first write.
        assert.ok(sql.indexOf("CALL `zz_smoke_account_guard`")
            < sql.indexOf("SET SQL_SAFE_UPDATES = 0"),
            `${name} checks the guard after it has already started writing`);
    }
});

test("the guard's hand-copied list still matches the real fixture", { skip: !fixture }, (t) => {
    // Which addresses the suite actually signs in with.
    const addresses = Object.entries(fixture)
        .filter(([, v]) => v && typeof v === "object" && typeof v.email === "string")
        .map(([role, v]) => [role, v.email.trim().toLowerCase()]);
    assert.ok(addresses.length >= 2, "the fixture should hold a staff and a client account");

    for (const name of REMOVERS) {
        const sql = localSql(t, name);
        if (sql === null) return;
        for (const [role, email] of addresses) {
            // The address is written beside its employee id in a comment, so
            // the person reading the script knows who the id belongs to. If
            // the fixture changes address, this is what notices.
            assert.ok(sql.toLowerCase().includes(email),
                `${name} does not mention the ${role} account's address `
                + `${email}. If the fixture changed, the guard's list is `
                + `out of date and the script can remove the suite's own `
                + `account again.`);
        }
    }
});

test("the fixture holds no employee id the guard has not been told about", { skip: !fixture }, (t) => {
    // If somebody adds a staff account to the fixture by employee id, the
    // guard has to learn it. Written loosely on purpose: any DZ-shaped id
    // anywhere in the fixture must appear in the guard.
    const ids = [...JSON.stringify(fixture).matchAll(/\bDZ[A-Z]{3}\d{3}\b/g)]
        .map((m) => m[0]);
    for (const name of REMOVERS) {
        const sql = localSql(t, name);
        if (sql === null) return;
        for (const id of new Set(ids)) {
            assert.ok(sql.includes(id),
                `${name}'s guard does not list ${id}, which is in the fixture`);
        }
    }
});

test("the script no longer promises that the smoke accounts keep working", (t) => {
    // The promise was the bug. It is struck out in place rather than
    // deleted, so the next person reads why it was wrong instead of
    // writing it again.
    const sql = localSql(t, "clear_smoke_test_leftovers.sql");
    if (sql === null) return;
    assert.ok(!/^--\s+THE SMOKE ACCOUNTS KEEP WORKING\./m.test(sql),
        "the banner still makes the claim as a heading");
    assert.match(sql, /THAT WAS FALSE/);
});

test("the restore script puts back only the smoke staff, and only that removal", (t) => {
    const sql = localSql(t, "restore_smoke_staff.sql");
    if (sql === null) return;
    assert.match(sql, /DZIND148/);
    // DZIND002 is named only to say he stays out.
    assert.match(sql, /DZIND002 stays out/);
    assert.ok(!/SET\s+@zz_\w+\s*=\s*'DZIND002'/.test(sql),
        "the restore must not take DZIND002 as a target");
    // Fenced to the minute the cleanup ran, so an older removal made for a
    // good reason is not quietly undone.
    assert.match(sql, /removed_time` BETWEEN @zz_from AND @zz_to/);
    assert.match(sql, /2026-12-25 14:4/);
});
