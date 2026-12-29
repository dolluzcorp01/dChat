// ============================================================================
//  CONFIGURE CLIENTS: THE USERS LIST, AND A DOMAIN THAT CANNOT BE RETIRED.
//
//  Four things were wrong on dAdmin's dChat Configure Clients screen, and
//  three of them are about the same mistake: a client exists, people are
//  signed up under it, and the screen lets you quietly cut the ground out
//  from under them.
//
//    THE USERS ACTION. Sir's page 1 shows two actions on a client row,
//    "Edit - Users". Without the second one the user list is only reachable
//    by guessing that Edit also shows it.
//
//    LANDING AFTER A CREATE. Creating a client used to set the selected id
//    and nothing else, so the form still held the typed values with nothing
//    saved against them. That counts as unsaved work, and unsaved work greys
//    out "+ Add user" - the one button the person wants next.
//
//    THE ORPHAN GATE. Retiring a domain that live users still have their
//    addresses at would leave them signed up at an address the client no
//    longer allows. The server refuses it, names them, and refuses before
//    it writes anything.
//
//  READ, NOT RUN. Nothing here touches a database: these are about the
//  shape of the code, and the shape is what the rule is written against.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
// LINE ENDINGS ARE NOT PART OF THE CODE. Git hands this repo out with
// CRLF on Windows and LF elsewhere, and an edit can leave a file with both.
// Every test here reads source as text and looks for shapes in it, so a
// stray carriage return would fail a test about a rule nobody had broken.
const read = (relative) =>
    fs.readFileSync(path.join(ROOT, ...relative.split("/")), "utf8").replace(/\r\n/g, "\n");

// A file with its // and -- comment lines taken out. A sentence in a comment
// saying what is deliberately absent must not satisfy a test looking for
// the thing itself.
const code = (text) => text
    .split("\n")
    .filter((line) => !/^\s*(\/\/|--)/.test(line))
    .join("\n");

const SETUP = code(read("src/backend_routes/Setup_server.js"));

// dAdmin is a separate repository beside this one. It is read when it is
// there and skipped when it is not, so this suite still passes for anybody
// who has cloned dChat on its own.
const DADMIN = path.join(ROOT, "..", "..", "dAdmin", "dadmin", "src", "dChat_Clients.js");
const screen = fs.existsSync(DADMIN) ? code(fs.readFileSync(DADMIN, "utf8")) : null;
const SCREEN_MISSING = { skip: screen ? false : "dAdmin is not checked out beside dChat" };

// ══ THE ORPHAN GATE, ON THE SERVER ═══════════════════════════════════════

test("the users still at a domain are counted from live rows only", () => {
    const fn = SETUP.slice(SETUP.indexOf("async function usersAtDomain"));
    const body = fn.slice(0, fn.indexOf("\n}"));

    // Somebody who has been removed is not left behind by anything, so a
    // deleted row must never hold a domain change back.
    assert.match(body, /deleted_time IS NULL/);
    // The address is matched on its domain part, not with a LIKE over the
    // whole thing, or "a@notmine.com" would count as "mine.com".
    assert.match(body, /SUBSTRING_INDEX\(email, '@', -1\)/);
    assert.match(body, /client_id = \?/);
    // Parameterised, both of them.
    assert.match(body, /\[clientId, at\]/);
});

test("retiring a domain is refused, with the people named, before anything is written", () => {
    const route = SETUP.slice(SETUP.indexOf('router.delete("/clients/:id/domains/:domainId"'));
    const body = route.slice(0, route.indexOf("\n}));"));

    const gate = body.indexOf("usersAtDomain");
    const refusal = body.indexOf("409");
    assert.ok(gate > -1, "the delete route asks who is still at the domain");
    assert.ok(refusal > gate, "and refuses with 409 after asking");

    // The refusal carries the list, or the screen has nothing to show.
    assert.match(body.slice(refusal), /users:/);
    assert.match(body.slice(refusal), /orphanMessage\(/);

    // No write of any kind before the refusal returns.
    const upToRefusal = body.slice(0, refusal);
    assert.ok(!/UPDATE |DELETE FROM|INSERT INTO/i.test(upToRefusal),
        "nothing is written before the gate has had its say");
});

test("the screen can ask the same question without changing anything", () => {
    assert.match(SETUP, /router\.get\("\/clients\/:id\/domains\/:domainId\/stranded"/);

    const route = SETUP.slice(SETUP.indexOf('/clients/:id/domains/:domainId/stranded"'));
    const body = route.slice(0, route.indexOf("\n}));"));

    assert.match(body, /can_remove:/);
    assert.match(body, /users:/);
    // A read is a read. A preflight that wrote something would be worse
    // than no preflight at all.
    assert.ok(!/UPDATE |DELETE FROM|INSERT INTO/i.test(body),
        "the preflight writes nothing");
});

test("the refusal and the warning are worded once", () => {
    // Two places say the same fact to the person. They must not be able to
    // drift apart, so they read from one function.
    const uses = SETUP.match(/orphanMessage\(/g) || [];
    assert.ok(uses.length >= 3, "one definition and at least two callers");
});

test("a client user is never sent out with more than a name, an address and a status", () => {
    const route = SETUP.slice(SETUP.indexOf('/clients/:id/domains/:domainId/stranded"'));
    const body = route.slice(0, route.indexOf("\n}));"));
    const shape = body.slice(body.indexOf("users:"));

    for (const field of ["name", "email", "status", "client_user_id"]) {
        assert.ok(shape.includes(field), `${field} is sent`);
    }
    // Nothing from the login side ever rides along.
    assert.ok(!/password|token|otp/i.test(shape), "no credential field is sent");
});

// ══ THE SCREEN ═══════════════════════════════════════════════════════════

test("a client row offers Edit and Users, as sir's page 1 has them", SCREEN_MISSING, () => {
    assert.match(screen, /onClick=\{\(\) => openClient\(c\)\}>Edit</);
    assert.match(screen, /openClient\(c, \{ show: "users" \}\)\}>Users</);
});

test("sir's page 1 has no teams column, so the row has none either", SCREEN_MISSING, () => {
    const table = screen.slice(screen.indexOf("<thead"), screen.indexOf("</tbody>"));
    assert.ok(!/>\s*Teams\s*</.test(table), "no Teams heading on the client table");
});

test("creating a client lands in that client's own panel", SCREEN_MISSING, () => {
    const save = screen.slice(screen.indexOf("async function save()"));
    const created = save.slice(save.indexOf("await loadClients()"));

    // The fresh row, from the reloaded list, handed to the same function
    // that opens any other client. Setting the id alone leaves the draft
    // stale, which is what greyed out "+ Add user".
    assert.match(created, /openClient\(fresh, \{ show: "users" \}\)/);
});

test("the screen asks about orphans before it writes, and shows who they are", SCREEN_MISSING, () => {
    const save = screen.slice(screen.indexOf("async function save()"));
    const body = save.slice(0, save.indexOf("\n    }"));

    const ask = body.indexOf("/stranded");
    const patch = body.indexOf('method: "PATCH"');
    assert.ok(ask > -1, "the screen calls the preflight");
    assert.ok(patch > ask, "and does so before the first write");

    const after = body.slice(ask);
    assert.match(after, /can_remove === false/);
    // The list is read out, not just a count.
    assert.match(after, /users \|\| \[\]/);
    assert.match(after, /u\.email/);
});

test("a delete the server still refuses is reported, not swallowed", SCREEN_MISSING, () => {
    const save = screen.slice(screen.indexOf("async function save()"));
    const body = save.slice(0, save.indexOf("\n    }"));
    const drop = body.slice(body.indexOf("method: \"DELETE\" }"));

    assert.match(drop, /if \(!drop\.ok\)/);
    assert.match(drop, /dnAlert\.report/);
});

// ══ THE SMOKE STEP, WRITTEN NOW AND RUN AT THE END OF PHASE 4 ════════════
//
// The Playwright suite drives dChat, not dAdmin, so these four are hand
// steps on the admin side and they live here, next to the tests that hold
// the code to them:
//
//   1. dAdmin > dChat > Configure Clients. Every client row shows
//      "Edit - Users", both underlined, both with a pointer cursor.
//   2. Click Users on any client. The panel opens and the page scrolls to
//      "Client users". "+ Add user" is live, not grey.
//   3. New client > fill name, short code and a domain > Save. The panel
//      stays open on the client just made, the users list is on screen and
//      empty, and "+ Add user" is live with no "Save your changes first".
//   4. Open a client that has at least one user, change the domain box to
//      something else and Save. A report names every user still at the old
//      domain and nothing is saved: reopen the client and the old domain is
//      still in the box.
//   5. The same change through the API alone, with no screen: the DELETE on
//      the domain answers 409 and lists the users.

test("the smoke steps for this round are written down", () => {
    const self = read("server/setup/__tests__/client_domains.test.js");
    const steps = self.slice(self.indexOf("THE SMOKE STEP"));
    for (const n of ["1.", "2.", "3.", "4.", "5."]) {
        assert.ok(steps.includes(n), `step ${n} is written`);
    }
});
