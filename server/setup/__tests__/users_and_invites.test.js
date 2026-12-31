// ============================================================================
//  AN INVITE BELONGS TO A CLIENT, AND A COLLEAGUE IS NEVER A CLIENT USER.
//
//  Four rules came out of Pavithran's manual test, and three of them are
//  about the same confusion: a team was being asked for where sir's screens
//  ask for a client.
//
//    THE TEAM IS OPTIONAL. Sir's page 1 adds a user to a client, with no
//    team on the screen anywhere. The route used to refuse without one, so
//    a client created a minute ago could not be given a single user.
//
//    AN EMPLOYEE'S ADDRESS IS REFUSED. A Dolluz address belongs to somebody
//    who already has an account on the other side of the wall. Inviting it
//    as a client user builds them a second identity, and the first thing it
//    would break is "a client sees only their own team".
//
//    THERE IS NO SPECIAL ROW. The Dolluz Corp row was refused client users
//    of its own, first by guessing it from employee email domains (which
//    told a real client on gmail.com it was us) and then by a flag. Both
//    went on 28 December. The rule they stood for is already covered by
//    the one above, which is about the ADDRESS and so cannot be wrong
//    about the person.
//
//    dCHAT USERS IS ADMIN ONLY AND READ ONLY. It crosses every client at
//    once, which is the whole point of it and also the reason a Sub Admin
//    must not see it.
//
//  READ, NOT RUN. Nothing here touches a database: these are about the shape
//  of the code, and the shape is what the rules are written against.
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
const { localFile } = require("./local_only");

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
const DADMIN = code(read("server/auth/dadmin.js"));
const LOGIN = code(read("src/backend_routes/ClientLogin_server.js"));
const SQL_033 = read("sql/handover/033_dchat_invite_without_team.sql");
const SQL_034 = read("sql/handover/034_dadmin_dchat_users_page.sql");

// The route bodies, each sliced once so a test cannot accidentally read a
// rule from a neighbouring route.
const slice = (source, from, to = "\n}));") => {
    const start = source.indexOf(from);
    assert.ok(start > -1, `could not find ${from}`);
    const rest = source.slice(start);
    return rest.slice(0, rest.indexOf(to));
};

// ══ THE TEAM IS OPTIONAL ═════════════════════════════════════════════════

test("adding a user to a client does not require a team", () => {
    const route = slice(SETUP, 'router.post("/clients/:id/users"');

    // The old refusal is gone, by its words as well as by its shape.
    assert.ok(!/An invite is an invite to a team/.test(route),
        "the route still refuses an invite that names no team");
    assert.ok(!/if \(!team\) return/.test(route),
        "the route still bails out when no team was named");

    // A team that IS given is still checked against this client, or a
    // caller could post somebody into another client's team by sending its
    // number.
    assert.match(route, /team\.client_id !== client\.client_id/);
    assert.match(route, /teamInScope/);
});

test("an invite with no team still makes the account, and no membership", () => {
    const fn = slice(SETUP, "async function createInvite", "\n}\n");

    // The account row is written whether or not there is a team.
    assert.match(fn, /INSERT INTO client_user/);

    // The team membership is written only when there is a team to write it
    // against. Without the guard this inserts team_id NULL, which the
    // foreign key would refuse and the whole invite would fail.
    const membership = fn.indexOf("INSERT INTO team_member");
    assert.ok(membership > -1, "a named team still puts them in it");
    const before = fn.slice(0, membership);
    assert.match(before.slice(before.lastIndexOf("if (")), /if \(team\) \{/,
        "the membership insert is not guarded by there being a team");
});

test("the invite row carries its own client", () => {
    const fn = slice(SETUP, "async function createInvite", "\n}\n");
    assert.match(fn, /INSERT INTO client_invite \(client_id, team_id,/);

    // And the outstanding-invite sweep is by client, not by team: an invite
    // with no team would otherwise be invisible to a later one that named a
    // team, and the address would end up with two live links.
    const retire = fn.slice(fn.indexOf("UPDATE client_invite SET status = 'revoked'"));
    assert.match(retire.slice(0, 200), /WHERE client_id = \?/);
});

test("every invite query reaches its client directly, never through a team", () => {
    // An inner join through `team` would have hidden every invite made from
    // sir's page 1: Resend, Revoke and Block would all have answered "no
    // such invite" for a real, live link.
    //
    // THE OLD PATH IS GONE, by the shape of the join rather than by
    // counting queries: reaching the client through the team is exactly
    // this one line, and it is nowhere in the file.
    // Pinned to the invite alias. `client c ON c.client_id = t.client_id`
    // on its own is how every TEAM query names its client and is correct
    // there; what must not come back is an invite reaching the team first.
    assert.ok(!/(?<!LEFT )JOIN team t\s+ON t\.team_id = ci\.team_id/.test(SETUP),
        "an invite query still joins its team without LEFT, so an invite with no team is lost");

    // There are fewer invite queries than there were. The list reads
    // PEOPLE now, and the badge counts people waiting to be invited, so
    // the ones left are the newest invite per person and the single invite
    // the row actions work on. Each reaches its client its own way and
    // neither needs a team to exist.
    const direct = (SETUP.match(/JOIN client c\s+ON c\.client_id = ci\.client_id/g) || []).length;
    assert.ok(direct >= 1, `only ${direct} invite queries read the client from the invite`);
    const newest = SETUP.slice(SETUP.indexOf("async function latestInvites"));
    assert.match(newest.slice(0, 900), /MAX\(invite_id\) AS last_id/,
        "the list reads more than one invite per person and they argue");
    assert.ok(!/JOIN team/.test(newest.slice(0, 900)),
        "the newest-invite read needs a team to exist");
});

test("blocking and unblocking find an invite by its client", () => {
    // Both statements, read whole rather than through a fixed window: they
    // are the two that move an invite in or out of 'blocked'.
    // Found by their own first words rather than by sweeping every UPDATE:
    // a lazy match over the file runs past one statement into the next.
    const moves = [
        "UPDATE client_invite\n            SET status = 'blocked'",
        "UPDATE client_invite\n            SET status = CASE",
    ].map((start) => {
        const at = SETUP.indexOf(start);
        assert.ok(at > -1, `could not find the statement beginning ${start.split("\n")[1].trim()}`);
        const rest = SETUP.slice(at);
        return rest.slice(0, rest.indexOf("`,"));
    });

    for (const statement of moves) {
        assert.match(statement, /client_id = \?/,
            "a block or unblock does not find the invite by its client");
        assert.ok(!/JOIN team/.test(statement),
            "a block or unblock still joins team, so an invite with no team is missed");
    }
});

test("the invite link page reads the client from the invite", () => {
    const route = slice(LOGIN, 'router.get("/invite/:token"', "\n});");
    assert.match(route, /JOIN client c ON c\.client_id = ci\.client_id/);
    assert.ok(!/JOIN team t ON t\.team_id = ci\.team_id/.test(route),
        "the invite page still needs a team to name the client");

    // Still no team name on that page, for the reason it never had one: a
    // team name can carry a project or a condition, and the page is shown
    // before anybody has proved who they are.
    assert.ok(!/team_name/.test(route), "the invite page would show a team name");
});

// ══ A COLLEAGUE IS NEVER A CLIENT USER ═══════════════════════════════════

test("an address on the employee list cannot be invited as a client user", () => {
    // THE FOUR QUESTIONS LIVE IN ONE FUNCTION NOW. Adding somebody and
    // inviting somebody became two acts on 28 December, done from two
    // screens, and they are asked the same things in the same order
    // because they both call addressCheck.
    const fn = slice(SETUP, "async function addressCheck", "\n}\n");

    const check = fn.indexOf("employeeWithEmail");
    assert.ok(check > -1, "the invite never asks whether the address is a colleague's");

    // Before the domain rule. On the Dolluz row both are true, and "that is
    // a colleague" is the answer somebody can act on.
    const domainRule = fn.indexOf("client_domain");
    assert.ok(check < domainRule, "the colleague check runs after the domain rule");

    // FAILS CLOSED. If the directory cannot be read we cannot tell a
    // colleague from a customer, and guessing creates a duplicate account
    // for a real person.
    const guard = fn.slice(check, check + 900);
    assert.match(guard, /catch/);
    assert.match(guard, /return \{ error:/);
    assert.ok(!/return null/.test(guard.slice(guard.indexOf("catch"), guard.indexOf("catch") + 300)),
        "a directory failure lets the invite through");
});

test("the refusal names the person and points at Map employee", () => {
    const fn = slice(SETUP, "function employeeInviteRefusal", "\n}\n");
    assert.match(fn, /use Map employee/);
    assert.match(fn, /person\.name/, "the refusal does not say which colleague");
});

test("the directory is asked about every employee row, leavers included", () => {
    const fn = slice(DADMIN, "async function employeeWithEmail", "\n}\n");

    // No "deleted_time IS NULL" and no "active = 1": a leaver's address is
    // still a Dolluz address, and inviting it would build a second account
    // for somebody who already has one.
    assert.ok(!/deleted_time IS NULL/.test(fn),
        "a leaver's address would be invited as a client user");
    assert.ok(!/active = 1/.test(fn),
        "a deactivated employee's address would be invited as a client user");

    // Case cannot defeat it.
    assert.match(fn, /LOWER\(TRIM\(emp_mail_id\)\) = \?/);
    assert.match(fn, /toLowerCase\(\)/);
});

// ══ NO SPECIAL ROW ══════════════════════════════════════════════════════

test("nothing in the setup routes decides that a client row is us", () => {
    // Both attempts are gone: the guess from employee email domains, and
    // the is_internal flag that replaced it. A client is a client.
    assert.ok(!/isDolluzClient/.test(SETUP),
        "a rule that refuses one client row by name is still there");
    assert.ok(!/is_internal/.test(SETUP),
        "the setup routes still read the internal flag");
    assert.ok(!/employeeEmailDomains/.test(SETUP),
        "the setup routes still guess from employee email domains");
});

test("the client list sends no is_dolluz, so no screen can act on one", () => {
    const route = slice(SETUP, 'router.get("/clients"');
    assert.ok(!/is_dolluz/.test(route), "the screen is still told which row is us");
    assert.match(route, /client_users:/, "every client still counts its users");
});

test("the guess from employee domains is gone from the dAdmin boundary", () => {
    // Deleted rather than left unused, so it cannot be reached for again.
    assert.ok(!/async function employeeEmailDomains/.test(DADMIN),
        "employeeEmailDomains is still there to be called");
    assert.ok(!/^\s*employeeEmailDomains,/m.test(DADMIN),
        "employeeEmailDomains is still exported");
    // The one that stays, and the one that does the work now: refusing an
    // invite to somebody who already works here.
    assert.match(DADMIN, /async function employeeWithEmail/);
});

// ══ A PERSON FROM dEpr IS VETTED, A TYPED ADDRESS IS NOT ═════════════════

test("a typed address must match a domain, and a dEpr person need not", () => {
    const fn = slice(SETUP, "async function addressCheck", "\n}\n");

    const at = fn.indexOf("client_domain");
    assert.ok(at > -1, "the domain rule is gone altogether");
    assert.match(fn.slice(at, at + 900), /vettedByDepr/,
        "a stakeholder at a personal address is still refused");

    // Before anything is written, whichever way it goes.
    assert.ok(!/INSERT INTO/.test(fn.slice(0, at)),
        "something is written before the address is judged");
});

test("being vetted is read from dEpr, never believed from the request", () => {
    const fn = slice(SETUP, "async function vettedByDepr", "\n}\n");

    // The three places a client's people live in dEpr.
    assert.match(fn, /listStakeholders/);
    assert.match(fn, /listContacts/);
    assert.match(fn, /primaryContact/);
    // The address has to be in what dEpr returns, not in what was sent.
    assert.match(fn, /known\.has/);
    assert.ok(!/req\.body/.test(fn), "the request can claim somebody is vetted");

    // Fails CLOSED: dEpr unreachable means not vetted, so the domain rule
    // decides, rather than everybody getting a free pass.
    assert.match(fn, /catch \(e\)[\s\S]{0,200}return false/);
});

test("an employee's address is still refused everywhere, first of all", () => {
    const fn = slice(SETUP, "async function addressCheck", "\n}\n");
    const colleague = fn.indexOf("employeeWithEmail");
    const domain = fn.indexOf("client_domain");

    assert.ok(colleague > -1, "an employee can be invited as a client user");
    assert.ok(colleague < domain,
        "the domain rule answers before the more useful \"that is a colleague\"");

    // And the refusal points at the screen that CAN add them.
    assert.match(slice(SETUP, "function employeeInviteRefusal", "\n}\n"), /Map employee/);
});

// ══ ONE PAGE, NOT TWO ════════════════════════════════════════════════════
//
// There was a second screen called dChat Users, listing who existed, beside
// Invites and Access, listing who had been invited. Pavithran merged them on
// 28 December: an admin asking "can this person get in" was reading two
// pages and getting half an answer from each. Invites and Access is now the
// one page, and the invite is one of the things a row can do.

const ACCESS = slice(SETUP, 'router.get("/invites"', 'router.post("/invites/send"');

test("the dChat Users page and its route are gone", () => {
    assert.ok(!/router\.get\("\/users"/.test(SETUP),
        "the second list is still being served");
    assert.ok(!/USER_STATUS/.test(SETUP),
        "two meanings of status are still in the file");
    const screen = path.join(ROOT, "..", "..", "dAdmin", "dadmin", "src", "dChat_Users.js");
    assert.ok(!fs.existsSync(screen), "the dAdmin page is still there to be opened");
});

test("the one list sends nothing from the login tables", () => {
    // has_password is a yes or no about whether they have finished joining.
    // It is the one place the word appears and it never carries the value.
    assert.match(ACCESS, /password_hash IS NOT NULL AS has_password/);
    const rest = ACCESS.replace(/u\.password_hash IS NOT NULL AS has_password,/, "");
    assert.ok(!/password|token|otp|sessions_revoked/i.test(rest),
        "a credential field is read into the list");
});

test("a read that fails says which read it was", () => {
    // "Something went wrong. Please try again." is true of every failure
    // there has ever been. It was the whole of what this page said when a
    // table was missing, twice, and each time the only way forward was the
    // server log. Every read on the page names itself now, and the name
    // and MySQL's own error code come back in the answer: neither is a
    // secret and between them they say what to look at.
    for (const what of [
        "the client's people",
        "the blocked addresses",
        "the team memberships",
        "the invites",
        "who has been told about dChat",
        "the client list",
    ]) {
        assert.ok(ACCESS.includes(`stage("${what}"`), `the read of ${what} does not name itself`);
    }
    const wrapper = slice(SETUP, "const stage =", "});");
    assert.match(wrapper, /err\.stage = what/);
    assert.match(SETUP, /if \(e && e\.stage\)[\s\S]{0,400}status\(500\)/);
});

test("a missing presence table costs a column, not the page", () => {
    // utils/last_seen.js swallows "no such table" on purpose, so a database
    // without handover 014 looks perfectly well from every other screen and
    // takes only this one down. It does not any more: nobody reads as
    // Joined on the Dolluz side, and the page says why in words.
    const fn = slice(SETUP, "const MISSING_TABLE =", "const stage =");
    assert.match(fn, /ER_NO_SUCH_TABLE/);
    assert.match(fn, /handover 014/);
    const after = fn.slice(fn.indexOf("if (!MISSING_TABLE(e)) throw e;") + 31);
    assert.ok(after.length > 50, "the fail-soft branch is not there");
    assert.ok(!/throw/.test(after),
        "a missing presence table still takes the page down");
    assert.match(after, /seen: new Map\(\)/, "the page is given nothing to carry on with");
    assert.match(ACCESS, /presence\.why/, "the page never tells anybody");
});

test("the one list is read only", () => {
    assert.ok(!/INSERT INTO|UPDATE \w|DELETE FROM/i.test(ACCESS),
        "the list writes something");
});

test("blocked beats whatever the client_user row says", () => {
    // Same rule as the sign-in gate, so the screen and the door cannot tell
    // different stories about one address.
    assert.match(ACCESS, /blocked_email/);
    const branch = ACCESS.slice(ACCESS.indexOf('let status = "not_invited"'));
    assert.ok(branch.indexOf("if (block)") < branch.indexOf('"joined"'));
});

test("the teams, the presence and the invites are read once, not once per person", () => {
    assert.equal((ACCESS.match(/FROM team_member tm/g) || []).length, 0,
        "the memberships are read by their own helper");
    assert.match(SETUP, /async function teamsByPerson/);
    assert.match(SETUP, /async function everSeen/);
    assert.match(ACCESS, /await Promise\.all\(\[/);
});

test("an employee without the dChat switch is listed, and told why", () => {
    assert.match(ACCESS, /e\.has_app_access \|\| teams\.emp\.has\(e\.emp_id\)/);
    // That row is sitting in a team doing nothing and nowhere else says why.
    assert.match(ACCESS, /turn it on in Access Center/);
    assert.match(ACCESS, /no_access/);
});

test("an employee is never invited by this page into access they do not have", () => {
    // The switch in Access Center is the door. An email saying dChat is open
    // would send them to a sign-in screen that refuses them.
    assert.match(ACCESS, /can_invite: e\.has_app_access/);
});

// ══ ADDED IS NOT INVITED ═════════════════════════════════════════════════

test("Add user adds the person and sends nothing", () => {
    const route = slice(SETUP, 'router.post("/clients/:id/users"', "\n}));\n");
    assert.match(route, /VALUES \(\?, \?, 'added', \?\)/,
        "the person is not created in the new state");
    assert.ok(!/createInvite|sendTemplate|mailer\./.test(route),
        "Add user still emails somebody");
    assert.ok(!/INSERT INTO client_invite/.test(route));
    // And it is still judged by the same four questions as an invite.
    assert.match(route, /await addressCheck\(req, \{/);
});

test("somebody added and not invited cannot ask for a sign-in code", () => {
    const login = read("src/backend_routes/ClientLogin_server.js");
    const gate = slice(login, "const mayReceiveCode", ";");
    assert.match(gate, /status === "invited" \|\| user\.status === "active"/,
        "the gate would let a state it has never heard of through");
    assert.ok(!/added/.test(gate), "'added' is named in the gate as a way in");
});

test("the new state is added by a handover file and nothing is rewritten", () => {
    const sql = read("sql/handover/037_dchat_added_not_invited.sql");
    assert.match(sql, /ENUM\('added','invited','active','deactivated','blocked'\)/);
    // No UPDATE and no DELETE, so the guard is never touched.
    assert.ok(!/^\s*(UPDATE|DELETE\s+FROM)\s/im.test(sql.replace(/^\s*--.*$/gm, " ")),
        "037 rewrites existing rows");
    assert.match(sql, /zz_handover_check_037/, "037 can be run out of order");
    assert.match(sql, /CREATE TABLE IF NOT EXISTS `staff_invite`/);
    // Nothing in that table grants anything, so it holds no secret.
    const tbl = sql.slice(sql.indexOf("CREATE TABLE IF NOT EXISTS `staff_invite`"));
    assert.ok(!/token|hash|password/i.test(tbl.slice(0, 600)));
});

test("revoking an invite leaves the person added, it does not delete them", () => {
    const route = slice(SETUP, 'router.post("/invites/:id/revoke"', "\n}));\n");
    assert.match(route, /SET status = 'added'/,
        "a mapping somebody made is thrown away because an invite went out early");
    assert.ok(!/deleted_time = NOW\(3\)/.test(route));
    assert.match(route, /status = 'invited'/, "a joined account could be reset");
});


// ══ THE HANDOVERS ════════════════════════════════════════════════════════

test("033 makes client_id required and team_id optional, in that order", () => {
    const toRequired = SQL_033.indexOf("MODIFY COLUMN `client_id` INT UNSIGNED NOT NULL");
    const toOptional = SQL_033.indexOf("MODIFY COLUMN `team_id` INT UNSIGNED NULL");
    assert.ok(toRequired > -1 && toOptional > -1, "033 does not change both columns");
    assert.ok(toRequired < toOptional,
        "team_id becomes optional before client_id is required, which lets a row in with neither");
});

test("033 fills the new column from the team the invite already names", () => {
    assert.match(SQL_033, /UPDATE `client_invite` ci[\s\S]*?JOIN `team` t[\s\S]*?WHERE ci\.`client_id` IS NULL/);
    // Safe twice: only rows that are still empty.
    assert.match(SQL_033, /`client_id` IS NULL/);
});

test("033 guards its one write and puts the guard back", () => {
    const off = SQL_033.indexOf("SET SQL_SAFE_UPDATES = 0");
    const write = SQL_033.indexOf("UPDATE `client_invite` ci");
    const back = SQL_033.indexOf("SET SQL_SAFE_UPDATES = @zz_033_safe");
    assert.ok(off > -1 && write > off && back > write,
        "the guard does not come off right before the write and go back right after it");
    // And the checks above it ran with the guard as the person had it.
    assert.ok(SQL_033.indexOf("zz_handover_check_033") < off);
});

test("034 adds one admin-only access row and nothing else", () => {
    assert.match(SQL_034, /'dChat Users'/);
    assert.match(SQL_034, /1 AS `adm`, 0 AS `sub`, 0 AS `mgr`, 0 AS `usr`/);
    // No UPDATE and no DELETE, so it never touches the guard.
    assert.ok(!/^\s*(UPDATE|DELETE\s+FROM)\s/im.test(SQL_034.replace(/^\s*--.*$/gm, " ")),
        "034 writes to existing rows");
    // Collation pinned, or a utf8mb4_0900_ai_ci connection meets error 1267.
    assert.match(SQL_034, /COLLATE utf8mb4_unicode_ci/);
});

// ══ EDIT IS ONE HALF, USERS IS THE OTHER ════════════════════════════════

const CLIENTS_SCREEN = (() => {
    const p = path.join(
        ROOT, "..", "..", "dAdmin", "dadmin", "src", "dChat_Clients.js"
    );
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
})();
const NO_SCREEN = { skip: CLIENTS_SCREEN ? false : "dAdmin is not checked out here" };

const TEAMS_SCREEN = (() => {
    const p = path.join(
        ROOT, "..", "..", "dAdmin", "dadmin", "src", "dChat_Teams.js"
    );
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
})();
const NO_TEAMS = { skip: TEAMS_SCREEN ? false : "dAdmin is not checked out here" };

test("Edit and Users are two different cards, as sir's page 1 has them", NO_SCREEN, () => {
    // They used to be one card, with Users merely scrolling down it, so the
    // two actions on the row did the same thing.
    assert.match(CLIENTS_SCREEN, /showDetails/);
    assert.match(CLIENTS_SCREEN, /showUsers/);
    assert.match(CLIENTS_SCREEN, /mode === "details"/);
    assert.match(CLIENTS_SCREEN, /mode === "users"/);
    // Saving belongs to the details half only.
    assert.ok(!/usersRef/.test(CLIENTS_SCREEN), "the scroll-to hack is still there");
});

test("the Users tab waits for unsaved client details", NO_SCREEN, () => {
    const tabs = CLIENTS_SCREEN.slice(CLIENTS_SCREEN.indexOf("dchat-tabs"));
    const tab = tabs.slice(0, tabs.indexOf("</div>"));
    assert.match(tab, /disabled=\{dirty\}/,
        "a half-typed name can be abandoned by switching tab");
    assert.match(tab, /Save your changes/);
});

test("Teams and Mapping offers both pickers on every client", NO_TEAMS, () => {
    // The rule that hid "Add client user" on the Dolluz row went with the
    // whole idea of a special row.
    assert.ok(!/is_dolluz|isDolluz/.test(TEAMS_SCREEN),
        "Teams and Mapping still treats one client differently");
    assert.match(TEAMS_SCREEN, /Add client user/);
    assert.match(TEAMS_SCREEN, /Map employee/);

    // And nothing on that page talks about channels any more.
    const sw = TEAMS_SCREEN.slice(
        TEAMS_SCREEN.indexOf("dchat-includeme"),
        TEAMS_SCREEN.indexOf("Always in") + 200
    );
    assert.ok(!/channel/i.test(sw), "the leadership switch still mentions channels");
});

test("Can invite is back on Teams and Mapping, for client users only", NO_TEAMS, () => {
    // It is sir's dAdmin page 2 and it is read now: a client user with it
    // ticked gets "Invite people" inside dChat, F1 page 12. An employee
    // never has it, because an employee is never invited from dChat.
    assert.match(TEAMS_SCREEN, /<span>Can invite<\/span>/, "the tick box is missing");
    assert.match(TEAMS_SCREEN, /can_invite: !member\.can_invite/, "the tick box saves nothing");
    assert.match(
        TEAMS_SCREEN,
        /m\.member_type === "client_user" && \(/,
        "the tick box is drawn for employees too"
    );
});

test("the invite right is checked fresh, and an employee can never hold it", () => {
    // The dChat side reads team_member on every call rather than trusting
    // a token: untick the box in dAdmin and the next invite is refused.
    const file = read("src/backend_routes/TeamInvites_server.js");
    assert.match(file, /FROM team_member tm/);
    assert.match(file, /tm\.member_type = 'client_user'/);
    assert.match(file, /if \(!me \|\| !Number\(me\.can_invite\)\) return null;/);
    assert.match(file, /req\.actor\.kind !== "client"/);

    // And the admin side refuses to tick it for an employee at all.
    assert.match(SETUP, /Only a client user can be given invite rights/);
});

test("the local clean-up removes the empty auto-made channels, and only those", (t) => {
    // Gitignored on purpose, so a fresh clone skips this: see local_only.js.
    const sql = localFile(t, "sql/local/archive_auto_made_channels.sql");
    if (sql === null) return;

    // IT DELETES NOW, IT DOES NOT ARCHIVE. Archiving left them in the chat
    // list with an "Archived" tag, which is right for a room people used
    // and wrong for one nobody asked for. deleted_time is the soft delete
    // the rest of dChat already uses: every query skips the row, and
    // nothing is removed from the database.
    assert.match(sql, /SET cv\.`deleted_time` = NOW\(3\)/);
    assert.ok(!/DELETE FROM/i.test(sql), "it removes rows from the database");

    // Only channels with no messages at all, under the two automatic
    // names, and a team chat is a group so it can never be caught.
    assert.match(sql, /NOT EXISTS \(SELECT 1 FROM `message` m/);
    assert.match(sql, /cv\.`kind` = 'channel'/);

    // One write, guarded, with the guard put back.
    assert.equal((sql.match(/^UPDATE /gm) || []).length, 1, "more than one write");
    assert.match(sql, /SET\s+@\w+\s*=\s*@@SQL_SAFE_UPDATES/);
    assert.match(sql, /SET SQL_SAFE_UPDATES = 0/);
    assert.match(sql, /SET SQL_SAFE_UPDATES = @\w+/);

    for (const m of sql.match(/^SET @\w+ = '[^']*'.*$/gm) || []) {
        assert.match(m, /COLLATE utf8mb4_unicode_ci/, m.trim());
    }
});

// ══ THE SMOKE STEPS, WRITTEN NOW AND RUN AT THE END OF PHASE 4 ═══════════
//
// The Playwright suite drives dChat, not dAdmin, so items 1 to 5 are hand
// steps on the admin side and they live here, beside the tests that hold the
// code to them. The dChat half of item 2 is a real smoke step and is marked.
//
//   1. dAdmin > dChat > Teams and Mapping. No "Starter channels" boxes above
//      the teams list, no Channels card under the chosen team, and a team row
//      reads "Lead: NAME - 3 members" with no channel count. Make a team: it
//      is born with no channel at all, and dChat shows none for it.
//   2. Nothing anywhere opens a box headed "localhost:3001 says". Check every
//      Remove, Archive, Delete and Take off on the five dChat pages.
//      SMOKE (dChat): hover a message > menu > Delete; the dialog is dChat's
//      own, Escape cancels it, Enter confirms, and clicking the dark
//      background cancels. Same for Archive conversation, Leave conversation
//      and taking somebody out of a group.
//   3. Configure Clients > New Client with a domain > Save > "+ Add user".
//      There is no Team field. Type an address at the client's domain and
//      press "Add to this client": the user appears as "Not invited", the
//      toast says nobody was emailed, and no mail is written to the dev
//      outbox. Teams and Mapping > that client > a team > "Add client
//      user": they are in the list.
//   4. "+ Add user" with a Dolluz employee's address: refused, by name, and
//      pointing at Map employee. Every client offers "+ Add user", the
//      Dolluz Corp row included.
//   5. dChat > the menu. There is no "dChat Users" row any more, and
//      /dChat_Users typed into the address bar reaches nothing.
//   6. Configure Clients > a client whose domain is a public one such as
//      gmail.com. It opens normally, "+ Add user" is there, and it never
//      says it is the Dolluz Corp row. Only the real Dolluz Corp row does.
//   7. Configure Clients > a client row > Edit. The card shows the name,
//      short code, domain, Deactivate and Save, and no user list. Click the
//      Users tab: the user list and "+ Add user", and none of the client's
//      own fields. Change the name without saving: the Users tab is greyed
//      out and says to save first.
//   8. Teams and Mapping > Dolluz Corp > a team. There is no "Add client
//      user" picker, only Map employee, with a line saying why, and the
//      leadership switch note no longer mentions channels.
//   9. Make a workspace, then open dChat as a member of it: no # general,
//      no # daily-updates, no channel section at all. Existing channels
//      that have messages are untouched.
//  10. Make a team called "Team meeting". Open dChat as somebody in it:
//      one room called "Team meeting", with a team marker and the words
//      "Team chat" beside it.
//      SMOKE (dChat): open it, send a message, and check the menu: no
//      Rename, no Leave conversation, no Add member, and "Team chat info"
//      says the team's own chat is run from dAdmin.
//  11. Teams and Mapping: add somebody to that team. They appear in the
//      team chat's member list straight away. Take them out again: they
//      are gone from it. Turn the Include leadership switch off and on:
//      the same people leave and come back.
//  12. Rename the team in dAdmin: the chat's name follows. Archive the
//      team: the chat is read-only and the composer says so. Reopen it:
//      the composer works again.
//  13. Configure Clients > Edit. The domains are a list: add one, drop
//      one, see the first marked Primary, and save. Dropping a domain
//      people still sign in with is refused and names them. Then Users >
//      "+ Add user": the picker offers the primary contact as well as the
//      stakeholders, somebody whose address is at another domain can still
//      be added, and a TYPED address at another domain is refused.

//  14. dChat > Invites and Access. One table, both sides. The tiles read
//      NOT INVITED YET, INVITED NOT JOINED, JOINED and BLOCKED, and the
//      numbers match what the rows say. Filter by Side, by Client, by
//      Status, and search a name.
//  15. The person added in step 3 is there as "Not invited" with "No team
//      yet" under the client, and after step 3's mapping the team name
//      shows instead. Press Send invite: the dialog explains the one-time
//      link, the row becomes Invited, and the email is in the dev outbox
//      with a link and no team name in it. Press Revoke: the row goes back
//      to Not invited, the person is STILL on the list, and their team
//      mapping is still there. Invite them again: it works.
//  16. An employee with dChat switched on and never told reads "Not
//      invited" with "Has access, nobody has told them". Send invite: the
//      dialog says they use their usual dAdmin password, the row becomes
//      Invited, and the email has NO link in it. Press "Tell again": a
//      second email, and the row says told twice.
//  17. An employee with dChat switched OFF in Access Center reads "No
//      access", says to turn it on in Access Center, and has no invite
//      button at all. Turn the switch on in Access Center, reload: the row
//      reads "Not invited" and the button is there.
//  18. Teams and Mapping > a team. A CLIENT USER's row has a "Can invite"
//      tick box in the Side column and an employee's row does not. Tick
//      it, reload, it is still ticked. The footnote explains what it
//      does.
//  19. Sign in as the person from step 15 BEFORE the invite is sent: ask
//      for a code at their address. No code arrives and nothing in the dev
//      outbox is addressed to them. Send the invite, then ask again: the
//      code arrives and they can set a password.
//  20. Sign in to dChat as that client user with "Can invite" ticked and
//      open their team chat. The chat menu has "Invite people". It names
//      the workspace, the allowed domain, the reply-to address and the
//      hours. Type an address at another domain: the refusal names the
//      address and the allowed domain, the chip turns red and Send is
//      disabled with a reason. Fix it: Send says "Send 1 invite".
//  21. Send it. The invite appears under "Your invites" as sent, with
//      hours left, and the email in the dev outbox has the link and the
//      lead's address as Reply-To. Press Resend, then Cancel: the row
//      follows. The same invite shows on dAdmin's Invites and Access.
//  22. Untick "Can invite" in dAdmin, reload dChat: the menu item is
//      gone, and a POST to the invite route is refused.
//  23. Sign in to dChat as a Dolluz employee on the same team chat: no
//      "Invite people" anywhere. Try to tick "Can invite" for an
//      employee's row in dAdmin: it is not drawn, and the route refuses
//      it in words.
//  24. dAdmin > Invites and Access. An eye sits beside Send invite. Click
//      it: the modal shows To, Subject and the real email, there is no
//      empty CC row, and the client invite says the link is made on Send.
//      Cancel changes nothing. Open it again and press Send: the row
//      becomes Invited and the email is in the outbox.
//  25. Tick three people waiting to be invited. The bar says "3 people
//      selected (separate emails)". Preview and send: the modal says 3
//      people, lists them, and the button reads "Send to 3 people".
//      Press it: three separate emails, three rows now Invited.
//  26. Tick one client user and one employee together and press Preview:
//      it refuses in words and sends nothing, because the two sides get
//      different emails.


// ══ THE BADGE, AND THE EMAIL SHOWN BEFORE IT IS SENT ════════════

test("the badge counts everybody waiting to be invited, both sides", () => {
    const route = slice(SETUP, 'router.get("/invites/badge"', "\n}));\n");

    // The client half: added and never invited.
    assert.match(route, /status = 'added'/);

    // The Dolluz half: has access, in neither the told list nor presence.
    assert.match(route, /FROM staff_invite/);
    assert.match(route, /everSeen\(\)/);
    assert.match(route, /presence\.seen\.has/);
    assert.match(route, /has_app_access/);

    // Only an Admin sees the Dolluz half, because only an Admin can act
    // on it. A Sub Admin counting people they cannot invite is a badge
    // that never goes down.
    assert.match(route, /scope\.all/);

    // A badge that throws takes the whole menu with it.
    assert.match(route, /catch/);
});

test("the preview builds the real email and mints no link", () => {
    const route = slice(SETUP, 'router.post("/invites/preview"', "\n}));\n");

    // The same templates the sender uses, through the render-only door.
    assert.match(route, /mailer\.renderTemplate/);
    assert.match(route, /template: "client_invite"/);
    assert.match(route, /template: "staff_invite"/);

    // NOTHING LEAVES THE BUILDING and nothing is written down.
    assert.ok(!/sendTemplate|createInvite/.test(route), "the preview sends an email");
    assert.ok(!/INSERT INTO|UPDATE |DELETE FROM/.test(route), "the preview writes something");
    assert.ok(!/history\.record/.test(route), "the preview records a change that did not happen");

    // A one-time link is a credential and the preview will not make one.
    assert.match(route, /\/invite\/\.\.\./, "the preview does not say the link is a placeholder");
    assert.match(route, /randomBytes|crypto/.test(route) ? /never/ : /placeholder_link/);

    // The same wall as every other read on this page.
    assert.match(route, /clientInScope/);
    assert.match(route, /setupActor\.tier !== "admin"/);

    // Two sides, two emails, so a mixed selection is refused rather than
    // previewed as whichever came first.
    assert.match(route, /Preview and send one side at a time/);

    // Parameterised, even reading several people at once.
    assert.match(route, /ids\.map\(\(\) => "\?"\)/);
});

test("renderTemplate builds and does not send", () => {
    const mailer = read("src/backend_routes/utils/mailer.js");
    const fn = slice(mailer, "function renderTemplate", "\n}\n");
    assert.match(fn, /spec\.build/);
    assert.ok(!/queue\(|viaSendGrid|viaFile/.test(fn), "the preview path can send mail");
    // THE PREVIEW IS THE EMAIL, BYTE FOR BYTE. It used to swap the logo's
    // cid: address for the picture itself, because a cid: only resolves
    // inside a real message and would have shown as a broken image here.
    // The header became writing on 30 December, so there is nothing left to
    // stand in for and the preview hands back exactly what would be sent.
    assert.match(fn, /html: built\.html/);
    assert.ok(!/data:image/.test(fn), "the preview is doctoring the email again");
    assert.match(mailer, /module\.exports = \{ sendTemplate, renderTemplate/);
});


test("the smoke steps for this round are written down", () => {
    const self = read("server/setup/__tests__/users_and_invites.test.js");
    const steps = self.slice(self.indexOf("THE SMOKE STEPS"));
    for (const n of ["1.", "2.", "3.", "4.", "5.", "6.", "7.", "8.", "9.",
        "10.", "11.", "12.", "13.", "14.", "15.", "16.", "17.", "18.", "19.",
        "20.", "21.", "22.", "23.", "24.", "25.", "26."]) {
        assert.ok(steps.includes(n), `step ${n} is written`);
    }
});
