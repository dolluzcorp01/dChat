// ============================================================================
//  Who dChat will accept as a setup caller.
//
//  WHY THIS FILE EXISTS. The gate tests point the database at a host that
//  does not resolve, which proves the ORDER of the checks but never runs the
//  decision itself against a real employee row. That gap shipped a bug: the
//  tier was converted twice, so every setup call was refused with "not an
//  eligible admin" while the employee row was perfectly correct. Eighty-three
//  passing tests said nothing about it, because not one of them ever handed
//  the decision a row.
//
//  So the decision is pure now, and this file hands it rows. The rows are
//  the real column names and the real values dAdmin stores, taken from
//  SELECT_EMPLOYEE in server/auth/dadmin.js.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");

process.env.DB_HOST = "dchat-test-no-such-host.invalid";
process.env.DB_NAME = "dchat";
process.env.DB_USER = "dchat_app_test";
process.env.DB_PASSWORD = "not-a-real-password";

const dadmin = require("../../auth/dadmin");

// A row exactly as dadmin.employee hands it back. Nothing here is real data.
const row = (over = {}) => ({
    emp_id: "TEST001",
    emp_first_name: "Test",
    emp_last_name: "Person",
    emp_mail_id: "test.person@example.invalid",
    emp_profile_img: null,
    emp_department: "Testing",
    job_position: "Tester",
    emp_access_level: "Admin",
    active: 1,
    deleted_time: null,
    app_dChat: 1,
    ...over,
});

// ── The four tiers dAdmin stores ─────────────────────────────────────────

test("an Admin is accepted, and is an admin", () => {
    const actor = dadmin.setupActorFrom(row({ emp_access_level: "Admin" }));
    assert.ok(actor, "a real Admin with dChat on was refused");
    assert.equal(actor.tier, "admin");
    assert.equal(actor.emp_id, "TEST001");
    assert.equal(actor.name, "Test Person");
});

test("a Sub Admin is accepted, and is a subadmin", () => {
    const actor = dadmin.setupActorFrom(row({ emp_access_level: "Sub Admin" }));
    assert.ok(actor, "a real Sub Admin with dChat on was refused");
    assert.equal(actor.tier, "subadmin");
});

test("a Manager and a User are refused", () => {
    for (const level of ["Manager", "User"]) {
        assert.equal(
            dadmin.setupActorFrom(row({ emp_access_level: level })),
            null,
            `${level} was allowed to change dChat's setup`
        );
    }
});

test("the tier that comes back is a tier, not a dAdmin label", () => {
    // The shape the rest of the code compares against. Login_server asks
    // actor.role === "admin", and the setup gate asks tier !== "admin", so
    // the two must speak the same language.
    const actor = dadmin.setupActorFrom(row());
    assert.equal(actor.tier, actor.role, "tier and role disagree");
    assert.ok(dadmin.SETUP_TIERS.includes(actor.tier));
    assert.ok(!["Admin", "Sub Admin"].includes(actor.tier), "a dAdmin label leaked out as a tier");
});

test("converting the tier a second time is what broke it, and would still break it", () => {
    // Kept as a test rather than only a comment, because the broken line
    // read perfectly well. roleTier is keyed by the dAdmin labels, so
    // feeding it an already-converted tier returns null for everybody.
    assert.equal(dadmin.roleTier("Admin"), "admin");
    assert.equal(dadmin.roleTier("admin"), null, "the double conversion no longer fails loudly");

    const actor = dadmin.setupActorFrom(row());
    assert.notEqual(actor, null);
    assert.equal(dadmin.roleTier(actor.role), null,
        "this is the value the old code checked, and it was null for every employee");
});

// ── Everything else that must still refuse ───────────────────────────────

test("an Admin without the dChat switch is refused", () => {
    assert.equal(dadmin.setupActorFrom(row({ app_dChat: 0 })), null);
    assert.equal(dadmin.setupActorFrom(row({ app_dChat: null })), null);
    assert.equal(dadmin.setupActorFrom(row({ app_dChat: "0" })), null);
    // A switch is a permission, so anything that is not a plain yes is a no.
    assert.equal(dadmin.setupActorFrom(row({ app_dChat: undefined })), null);
});

test("the switch has to be exactly on", () => {
    // The driver can hand a tinyint back as a string. "1" is still a yes.
    const actor = dadmin.setupActorFrom(row({ app_dChat: "1" }));
    assert.ok(actor, "a tinyint returned as text was read as off");
});

test("nobody at all is accepted from nothing", () => {
    assert.equal(dadmin.setupActorFrom(undefined), null);
    assert.equal(dadmin.setupActorFrom(null), null);
});

test("an unknown access level is refused rather than guessed", () => {
    for (const level of ["", null, undefined, "Super Admin", "ADMIN", "admin", "Administrator", " Admin "]) {
        assert.equal(
            dadmin.setupActorFrom(row({ emp_access_level: level })),
            null,
            `an access level of ${JSON.stringify(level)} was accepted`
        );
    }
});

// ── The query, which this file cannot run ────────────────────────────────

test("deleted and inactive people are excluded by the query, not by the decision", () => {
    // setupActorFrom is only ever handed a row the query already filtered,
    // so this checks the query carries both conditions. Without it, a
    // refactor could move the filtering out of the SQL and nothing here
    // would notice.
    const fs = require("fs");
    const path = require("path");
    const source = fs.readFileSync(path.join(__dirname, "..", "..", "auth", "dadmin.js"), "utf8");
    const fn = source.split("async function setupActor(")[1].split("\n}")[0];
    assert.match(fn, /deleted_time IS NULL/);
    assert.match(fn, /active = 1/);
    assert.match(fn, /LIMIT 1/);
});

// ── What the trail says a setting change was ─────────────────────────────
// Appended here rather than in a file of its own because it is the same
// idea: a decision that is pure, and that only a test handing it real
// values can check.

const { describeSetting, DEFAULTS, SETTING_LABELS } = require("../../../src/backend_routes/utils/settings");

test("a setting change is recorded in English, not in column names", () => {
    assert.equal(describeSetting("max_file_mb", "25"), "Max file size set to 25 MB");
    assert.equal(describeSetting("retention_mode", "1y"), "Keep messages and files set to 1 year");
    assert.equal(describeSetting("virus_scan_enabled", "0"), "Virus scanning set to off");
    assert.equal(describeSetting("allow_delete_own", "1"), "Users deleting their own messages set to on");
    assert.equal(describeSetting("notify_unread_minutes", "0"), "Email if a mention or DM is unread for set to never");
    assert.equal(describeSetting("escalation_alerts_to", "all_admins"), "Escalation alerts set to All dChat Admins");
    assert.equal(describeSetting("mailbox_url", ""), "Mailbox URL set to cleared");
});

test("every setting the screen can write has a plain English label", () => {
    // The trail is append-only, so a line worded badly is worded badly
    // forever. A new setting without a label would quietly write its own
    // column name into the record.
    const missing = Object.keys(DEFAULTS).filter((k) => !(k in SETTING_LABELS));
    assert.deepEqual(missing, [], `settings with no label: ${missing.join(", ")}`);
});

test("an unknown key still says something rather than nothing", () => {
    assert.equal(describeSetting("not_a_real_key", "7"), "not_a_real_key set to 7");
});
