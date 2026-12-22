// ============================================================================
//  ROUND B: THE MAILBOX IS A LINK OUT, AND IT IS CHECKED BEFORE IT IS A LINK.
//
//  The Mailbox rail item sends Dolluz staff to the company mailbox in a new
//  tab. Three rules, and each one is a test below.
//
//    1. The address comes from the mailbox_url SETTING, not from the
//       environment, so an admin can move it without a deploy. The key is
//       therefore out of NOT_YET_IN_FORCE, which is the contract the
//       settings file states at the top of itself.
//    2. The address is checked before it is handed to a browser. It goes
//       into an href, and an href is not a safe place for a string somebody
//       typed into a settings box.
//    3. An empty or unusable setting hides the item. A dead link is worse
//       than no link.
//
//  WHY TEST 2 MATTERS MORE THAN IT LOOKS. An admin with the Settings page
//  can type anything into that box. A "javascript:" address in an href runs
//  as whoever clicks it, which would turn one text field into a way to act
//  as any signed-in person in the company. The check is an allow list of
//  two protocols rather than a block list, because a block list is only as
//  good as the last thing somebody thought of.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const { safeMailboxUrl } = require("../../../src/backend_routes/Login_server");

const read = (p) => fs.readFileSync(path.join(__dirname, "../../..", p), "utf8");

test("an ordinary https address is kept", () => {
    assert.equal(safeMailboxUrl("https://mail.zoho.com"), "https://mail.zoho.com/");
    assert.equal(safeMailboxUrl("  https://mail.zoho.com/inbox  "), "https://mail.zoho.com/inbox");
});

test("plain http is allowed, because an internal mailbox may not have TLS", () => {
    assert.equal(safeMailboxUrl("http://mail.internal"), "http://mail.internal/");
});

test("nothing at all gives nothing back, which hides the item", () => {
    for (const nothing of ["", "   ", null, undefined]) {
        assert.equal(safeMailboxUrl(nothing), "");
    }
});

test("a script address is refused outright", () => {
    // The one that matters. Each of these parses as a URL, so "it parsed"
    // is not the test: the protocol is.
    for (const bad of [
        "javascript:alert(1)",
        "JavaScript:alert(1)",
        "  javascript:void(0)  ",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)",
        "file:///etc/passwd",
    ]) {
        assert.equal(safeMailboxUrl(bad), "", `${bad} should have been refused`);
    }
});

test("a half typed address is treated as no address", () => {
    for (const broken of ["mail.zoho.com", "https:/", "not a url at all", "://x"]) {
        assert.equal(safeMailboxUrl(broken), "", `${broken} should have been refused`);
    }
});

test("mailbox_url is no longer marked as not yet in force", () => {
    const { NOT_YET_IN_FORCE } = require("../../../src/backend_routes/utils/settings");
    assert.equal(
        NOT_YET_IN_FORCE.has("mailbox_url"), false,
        "Round B reads this setting, so it must have come out of the list"
    );
    // Seeded in the defaults rather than by a file somebody has to run,
    // because the Settings screen falls back to the same list, so the box
    // and the rail agree with no handover step in between.
    const { DEFAULTS } = require("../../../src/backend_routes/utils/settings");
    assert.equal(DEFAULTS.mailbox_url, "https://mail.zoho.com");
});

test("the rail item is drawn only when there is an address, and never for a client", () => {
    const src = read("src/backend_routes/Login_server.js");

    // The employee answer ties the item to the address rather than saying
    // yes on its own.
    assert.ok(
        /mailbox:\s*Boolean\(mailbox\)/.test(src),
        "the employee rail should offer Mailbox only when there is somewhere to send them"
    );
    // The client answer is a flat no, written out rather than computed.
    assert.ok(
        /mailbox:\s*false/.test(src),
        "a client must be told no outright"
    );
    assert.ok(
        /mailboxUrl:\s*""/.test(src),
        "a client must not be sent the address, even one they are not shown"
    );
});

test("the address no longer comes from the environment", () => {
    const src = read("src/backend_routes/Login_server.js");
    assert.ok(
        !/MAILBOX_URL/.test(src),
        "Round B moved this to the mailbox_url setting; the env read should be gone"
    );
    // The template still EXPLAINS where it went, which is the point of a
    // template, but it no longer offers the variable as something to set.
    const lines = read(".env.example").split(/\r?\n/);
    assert.ok(
        !lines.some((l) => /^\s*MAILBOX_URL\s*=/.test(l)),
        "the template should not offer a variable nothing reads"
    );
});

test("there is no Mailbox page any more", () => {
    const app = read("src/App.js");
    assert.ok(
        !/title="Mailbox"/.test(app),
        "the placeholder page went when the rail item became a link out"
    );
    assert.ok(
        /path="\/mailbox"\s+element=\{<Navigate to="\/chats"/.test(app),
        "an old bookmark should land on the chat list rather than nowhere"
    );
});

test("round B needs no SQL, and a cleared setting still beats the default", () => {
    // There is no handover file for the mailbox, and there should not be
    // one: a default and a seeded row would be two sources for the same
    // address, and the day they disagreed nobody would know which won.
    const files = fs.readdirSync(path.join(__dirname, "../../..", "sql/handover"));
    assert.ok(
        !files.some((f) => /mailbox/i.test(f)),
        "the address is a default in code, not a row somebody has to insert"
    );

    // The reason clearing the box works: getSetting takes the saved row
    // whenever there is one, whatever is in it, and only falls back to the
    // default when there is no row at all.
    const src = read("src/backend_routes/utils/settings.js");
    assert.ok(
        /if \(rows\.length\) value = String\(rows\[0\]\.setting_value\);/.test(src),
        "a saved row must win over the default, including an empty one"
    );
});
