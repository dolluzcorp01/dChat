// ============================================================================
//  THE ROUND BUILT FROM THE THREE TESTER REPORTS, 31 December.
//
//  Three passes were made through the whole product by hand: role A as a
//  client, role B as Dolluz staff and the command centre, role C through the
//  dChat pages inside dAdmin. What they found is fixed here, and each fix has
//  a check below so that none of them can come back quietly.
//
//  WHAT IS CHECKED, in the order the reports raised it:
//
//   1. A client typing /command-centre got the page shell: its heading, its
//      tabs, its explanations, empty. The server was refusing every call
//      behind it, so nothing private was ever shown, but a screen built for
//      running Dolluz should not draw for somebody it is not for.
//   2. A client user with no name in dEpr was shown as their raw personal
//      address, everywhere a name goes: the People list, the command
//      centre, every line of the audit log, the task lines.
//   3. "Can invite", ticked in dAdmin, needed a refresh before dChat showed
//      the item. Covered in team_chat.test.js, beside the event it rides on.
//   4. /apps did the same as 1.
//   5. Escape closed one of dChat's four dialogs and none of its menus.
//   6. The People page promised a dot and showed a word and a clock.
//
//  HOW THEY ARE CHECKED. Mostly by reading the source, which is what the
//  rest of this folder does and is honest about: a check that reads source
//  proves the line is written, not that the screen behaves. The one thing
//  here that can be run is run - the naming rule is a pure function, so it
//  is called rather than read.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, ...p.split("/")), "utf8").replace(/\r\n/g, "\n");

// ══ 1 and 4. A SCREEN THAT IS NOT THEIRS DOES NOT DRAW ═══════════════════

test("the command centre and Apps send away anybody the rail does not offer them to", () => {
    const app = read("src/App.js");

    // One guard, used by both, reading the same `can` the rail is drawn
    // from. Two separate conditions would be two things to keep in step.
    assert.match(app, /function OnlyIf\(\{ able, children \}\)/);
    assert.match(app, /able\(can\) \? children : <Navigate to="\/chats" replace \/>/);

    assert.match(app, /<OnlyIf able=\{\(can\) => can\.commandCentre\}>/);
    assert.match(app, /<OnlyIf able=\{\(can\) => can\.apps\}>/);

    // AND IT WAITS. The session arrives a moment after the first render,
    // and sending somebody away while `can` is still null would bounce an
    // admin out of the page they asked for.
    assert.match(app, /if \(!can\) return <Holding \/>;/);
});

test("the server still decides, and says no to a client either way", () => {
    // The guard above is tidiness. This is the fence, and it is unchanged:
    // a client is given neither capability, so even a browser that was
    // made to render the page would get nothing to put in it.
    const login = read("src/backend_routes/Login_server.js");

    // The client answer is given before the employee one: the route
    // returns early for a client, so the client block comes first.
    // "kind: employee" appears earlier in the file too, on another
    // route, so the one that matters is the one after the client block.
    const clientAt = login.indexOf('kind: "client"');
    const staffAt = login.indexOf('kind: "employee"', clientAt);
    assert.ok(clientAt > 0 && staffAt > clientAt, "the two viewer blocks have moved");

    // Off for a client, outright.
    assert.match(login.slice(clientAt, staffAt), /commandCentre: false,/);

    // And only the two admin tiers for anybody else.
    assert.match(login, /const isAdmin = actor\.role === "admin" \|\| actor\.role === "subadmin";/);
    assert.match(login.slice(staffAt), /commandCentre: isAdmin,/);
});

// ══ 2. A NAME IS NEVER A RAW EMAIL ADDRESS ═══════════════════════════════

const { clientName, clientNameOf, beforeTheAt } = require("../../../src/backend_routes/utils/client_name");

test("a client user with a name keeps it", () => {
    assert.equal(clientName({ first_name: "Sarah", last_name: "Mathews", email: "s@x.com" }), "Sarah Mathews");
    assert.equal(clientName({ first_name: "Sarah", last_name: "", email: "s@x.com" }), "Sarah");
    assert.equal(clientName({ first_name: "", last_name: "Mathews", email: "s@x.com" }), "Mathews");
});

test("a client user with no name falls back to the part before the @, never the address", () => {
    const row = { first_name: "", last_name: "", email: "sarah.mathews@gmail.com" };
    assert.equal(clientName(row), "sarah.mathews");

    // The whole point: the domain never reaches a label.
    assert.ok(!clientName(row).includes("@"));
    assert.ok(!clientName(row).includes("gmail"));
});

test("the fallback reads client_email too, because half the routes call it that", () => {
    assert.equal(clientName({ client_email: "george@hcltech.com" }), "george");
});

test("whitespace and a missing name are not an empty label", () => {
    assert.equal(clientName({ first_name: "  ", last_name: "  ", email: "a.b@c.com" }), "a.b");
    assert.equal(clientName({ first_name: "", last_name: "", email: "" }), "Client user");
    assert.equal(clientName({ first_name: "", last_name: "", email: "   " }), "Client user");
    assert.equal(clientName(null), "Client user");
    // An address with nothing in front of the @ is not a label either.
    assert.equal(clientName({ email: "@nowhere.com" }), "Client user");
});

test("something that is not an address at all is left alone", () => {
    // A name that somehow arrived in the email column is still better than
    // the words "Client user", so it stands as it is.
    assert.equal(beforeTheAt("Reception Desk"), "Reception Desk");
    assert.equal(clientNameOf("", "", "Reception Desk"), "Reception Desk");
});

test("it never prettifies, because an invented name is a lie about a person", () => {
    // "sarah.mathews" is not turned into "Sarah Mathews". dChat does not
    // know that is her name and must not show a guess as though it did.
    assert.equal(clientName({ email: "sarah.mathews@x.com" }), "sarah.mathews");
    assert.equal(clientName({ email: "SMathews@x.com" }), "SMathews");
});

test("no route builds a client user's name by hand any more", () => {
    // ONE PLACE, or the day the rule changes it changes in nine places and
    // three of them are missed. This is the check that keeps it one.
    const files = [
        "src/backend_routes/utils/people.js",
        "src/backend_routes/People_server.js",
        "src/backend_routes/Workspaces_server.js",
        "src/backend_routes/Conversations_server.js",
        "src/backend_routes/Setup_server.js",
        "src/backend_routes/ClientLogin_server.js",
        "src/backend_routes/TeamInvites_server.js",
        "server/auth/session.js",
    ];

    // The two shapes the old code was written in, either of them ending in
    // the address. Comments are stripped first: this file and the helper
    // both describe the old shape in words.
    const byHand = [
        /\.trim\(\)\s*\|\|\s*\w+\.(email|client_email)\b/,
        /join\("\s"\)(\.trim\(\))?\s*\|\|\s*\w+\.(email|client_email)\b/,
    ];

    const offenders = [];
    for (const file of files) {
        const code = read(file)
            .replace(/\/\*[\s\S]*?\*\//g, " ")
            .replace(/^[\t ]*\/\/.*$/gm, " ");
        if (byHand.some((re) => re.test(code))) offenders.push(file);
    }
    assert.deepEqual(offenders, [],
        `these build a client user's name themselves and will show a raw address: ${offenders.join(", ")}`);
});

test("every one of those files goes through the helper", () => {
    for (const file of [
        "src/backend_routes/utils/people.js",
        "src/backend_routes/People_server.js",
        "src/backend_routes/Workspaces_server.js",
        "src/backend_routes/Conversations_server.js",
        "src/backend_routes/Setup_server.js",
        "src/backend_routes/ClientLogin_server.js",
        "src/backend_routes/TeamInvites_server.js",
        "server/auth/session.js",
    ]) {
        const src = read(file);
        assert.match(src, /require\(["'][^"']*client_name["']\)/, `${file} does not require the helper`);
        assert.match(src, /\bclientName\(/, `${file} requires the helper and never calls it`);
    }
});

test("the audit log and the task lines get it for free", () => {
    // Neither builds a name: both ask utils/people for one, which is the
    // reason fixing one file fixed four screens.
    assert.match(read("src/backend_routes/utils/audit.js"), /nameOf/);
    assert.match(read("src/backend_routes/Tickets_server.js"), /const nameOf = await namerFor\(/);
});

// ══ 5. ESCAPE CLOSES IT ══════════════════════════════════════════════════

test("there is one Escape hook and it stands aside for an open confirm", () => {
    const hook = read("src/utils/useEscapeToClose.js");

    assert.match(hook, /import \{ isConfirmOpen \} from "\.\.\/ui\/Confirm";/);
    assert.match(hook, /if \(isConfirmOpen\(\)\) return;/);
    // A dropdown inside a dialog answers Escape first and says so.
    assert.match(hook, /if \(e\.defaultPrevented\) return;/);
    // On the window, because the focus is often nowhere the dialog holds.
    assert.match(hook, /window\.addEventListener\("keydown", onKey\)/);
    assert.match(hook, /window\.removeEventListener\("keydown", onKey\)/);

    // And Confirm offers the answer rather than this hook reaching into it.
    assert.match(read("src/ui/Confirm.js"), /export function isConfirmOpen\(\) \{/);
});

test("every dialog and the room menu use it", () => {
    for (const file of [
        "src/chat/NewConversation.js",
        "src/chat/GroupPeople.js",
        "src/chat/InvitePeople.js",
    ]) {
        const src = read(file);
        assert.match(src, /import useEscapeToClose from "\.\.\/utils\/useEscapeToClose";/, `${file}`);
        assert.match(src, /useEscapeToClose\(onClose\);/, `${file} imports the hook and never calls it`);
    }

    // The room menu is not a dialog, so it passes the second argument: the
    // hook is live only while the menu is open. Escape on the chat itself
    // still belongs to the composer, which uses it to leave an edit.
    const chats = read("src/chat/Chats.js");
    assert.match(chats, /useEscapeToClose\(closeRoomMenu, showMenu\);/);
    assert.match(chats, /const closeRoomMenu = useCallback\(\(\) => setShowMenu\(false\), \[\]\);/);
});

test("the composer still owns Escape while somebody is editing", () => {
    // The hook must not have taken this over. Leaving an edit is a
    // different thing from closing a dialog and is handled on the box.
    assert.match(read("src/chat/Composer.js"), /if \(e\.key === "Escape" && editing\)/);
});

// ══ 6. THE PEOPLE PAGE SAYS WHAT IT SHOWS ════════════════════════════════

test("the foot of the People page no longer promises a dot and nothing else", () => {
    const people = read("src/people/People.js");

    // The old sentence is gone.
    assert.ok(!/You see an online or away dot only/.test(people),
        "the line still says a dot only, and the row still shows a word and a clock");

    // A client is told what they actually get, including the clock, which
    // is the part the old sentence denied.
    assert.match(people, /You see whether somebody is online or away and the time/);
    assert.match(people, /where they are, and nothing else about them/);

    // And it is not said to a Dolluz person, who sees more than that.
    assert.match(people, /viewer\.kind === "client" \?/);
});

test("and the server still gives a client nothing but that", () => {
    // The sentence was changed because the rows were right, not the other
    // way round. This is the line that makes the rows right: a client is
    // sent no address, no employee id and no role.
    const server = read("src/backend_routes/People_server.js");
    assert.match(server, /\.\.\.\(toStaff/);
    const staffOnly = server.slice(server.indexOf("...(toStaff"), server.indexOf("...(toStaff") + 400);
    assert.match(staffOnly, /id: employee \? r\.emp_id/);
    assert.match(staffOnly, /email: employee/);
    assert.match(staffOnly, /role: employee/);
});

// ══ HOUSEKEEPING ═════════════════════════════════════════════════════════

test("the tester reports are not committed", () => {
    // They name real clients, real teams and real people, and quote what
    // was on screen. This repository is public.
    assert.match(read(".gitignore"), /^test-reports\/$/m);
});

test("a check that needs a gitignored file skips rather than fails", () => {
    // A fresh clone has no sql/local and no e2e/accounts.json. Those
    // checks used to crash with ENOENT and an absolute path from somebody
    // else's laptop, which tells a new person the build is broken when it
    // is not.
    const helper = read("server/setup/__tests__/local_only.js");
    assert.match(helper, /function localFile\(t, relative\)/);
    assert.match(helper, /t\.skip\(why\(relative\)\)/);

    // Every test file that reads a local-only path goes through it, and
    // returns the moment it is handed null: t.skip marks the test and then
    // carries straight on, so a missing return would fail anyway.
    for (const file of [
        "server/setup/__tests__/include_switch.test.js",
        "server/setup/__tests__/layout_and_mail.test.js",
        "server/setup/__tests__/users_and_invites.test.js",
        "server/setup/__tests__/smoke_accounts.test.js",
        // test_accounts_fixture.test.js uses the helper the same way and
        // is deliberately not in this list: it belongs to a round that is
        // still uncommitted, and naming it here would make this check fail
        // on a clone that has this commit and not that one.
    ]) {
        const src = read(file);
        assert.match(src, /require\("\.\/local_only"\)/, `${file} does not use the helper`);
        assert.match(src, /if \(sql === null\) return;/, `${file} does not return after a skip`);
    }

    // And the one that walks the whole folder checks the folder is there.
    assert.match(read("server/setup/__tests__/schema_columns.test.js"), /if \(!fs\.existsSync\(LOCAL\)\) \{/);

    // .env is the same rule. The one check that boots the real server
    // cannot run without it, and used to fail saying "it exited, but not
    // for the right reason", which reads like a broken clone.
    const boundary = read("server/auth/__tests__/boundary.test.js");
    assert.match(boundary, /if \(!fs\.existsSync\(path\.join\(repoRoot, "\.env"\)\)\) \{/);
    assert.match(boundary, /there is no \.env on this machine/);
});

test("a table dChat does not own is not judged against dChat's schema", () => {
    // dadmin.employee is in the handover files only because one of them
    // adds app_dChat to it. That single ALTER was enough to make the
    // column checker believe it knew the table, and every real dAdmin
    // column a local script named was then reported as not existing.
    const src = read("server/setup/__tests__/schema_columns.test.js");
    assert.match(src, /const created = new Set\(\);/);
    assert.match(src, /created\.add\(table\.toLowerCase\(\)\);/);
    assert.match(src, /if \(!schema\.has\(table\) \|\| !created\.has\(table\)\) return;/);
});

// ══ THE SMOKE STEPS ══════════════════════════════════════════════════════
//
//  Written in the round that builds the thing, run once at the end of
//  phase 4. CLAUDE.md. This check is what stops "written" quietly
//  becoming "meant to write".

test("this round's smoke steps are written down", () => {
    const spec = read("e2e/25-tester-round.spec.js");

    for (const line of [
        "a client typing the command centre address lands on Chats",
        "a client typing the Apps address lands on Chats",
        "no name on a People row is a raw email address",
        "Escape closes the New chat dialog",
        "Escape closes the room menu",
        "the foot of the People page matches the rows above it",
    ]) {
        assert.ok(spec.includes(line), `no smoke step for: ${line}`);
    }

    // And it is in the suite's own numbering, so nobody has to remember it.
    assert.ok(fs.existsSync(path.join(ROOT, "e2e", "25-tester-round.spec.js")));
});
