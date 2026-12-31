// ============================================================================
//  THE 28 DECEMBER BUG ROUND: a page squashed into a box, an email that
//  never arrived, chips on two lines and names cut in half.
//
//  These are source-reading tests, like the rest of this folder. They pin
//  the decisions, not the pixels: the pixels were checked by opening the
//  real screens at 1366 and 1920 and looking at them, which is the only
//  thing that can check a layout, and the two sweep scripts that did it
//  are in e2e/.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");

const { localFile } = require("./local_only");

// Line endings are not part of the code: a Windows checkout has CRLF and
// these tests look for shapes in text.
const read = (relative) =>
    fs.readFileSync(path.join(ROOT, ...relative.split("/")), "utf8").replace(/\r\n/g, "\n");

// ══ THE EMAIL THAT NEVER ARRIVED ═════════════════════════════════════════

test("the sender is the address SendGrid has verified", () => {
    const mailer = read("src/backend_routes/utils/mailer.js");

    // noreply@dolluzcorp.com is used by nothing else in the suite and is
    // not known to be verified; connect@dolluzcorp.com is what dAdmin,
    // dBug and dAssist all send from, so it is known to work. An
    // unverified sender fails with a silent 403.
    assert.match(mailer, /const FROM_FALLBACK = "connect@dolluzcorp\.com";/);
    assert.ok(!/noreply@dolluzcorp\.com"/.test(mailer), "the unverified sender is still the default");

    // Still overridable, because production may want its own.
    assert.match(mailer, /process\.env\.DCHAT_FROM_EMAIL/);
});

test("a refusal from the mail provider is logged with its reason", () => {
    const mailer = read("src/backend_routes/utils/mailer.js");

    // SendGrid throws "Forbidden" and puts the sentence that explains it in
    // the response body. Logging only the message is what made this one
    // take an afternoon.
    assert.match(mailer, /function sendGridReason/);
    assert.match(mailer, /e\.response\.body\.errors/);
    assert.match(mailer, /\$\{e\.message\}: \$\{why\} \(from \$\{fromEmail\(\)\}\)/);
});

test("a code that did not go out is never reported as sent", () => {
    for (const file of [
        "src/backend_routes/Login_server.js",
        "src/backend_routes/ClientLogin_server.js",
    ]) {
        const source = read(file);
        const fn = source.slice(
            source.indexOf("async function issueCode"),
            source.indexOf("\n}\n", source.indexOf("async function issueCode"))
        );
        assert.match(fn, /const mail = await sendTemplate\(/, `${file}: the answer is thrown away`);
        assert.match(fn, /if \(!mail \|\| mail\.ok !== true\)/, `${file}: a failure is not noticed`);
        assert.match(fn, /throw new Error\("the sign-in code could not be emailed"\)/);
    }
});

test("no email, log or thrown message carries the code itself", () => {
    const mailer = read("src/backend_routes/utils/mailer.js");
    const reason = mailer.slice(mailer.indexOf("function sendGridReason"), mailer.indexOf("async function viaSendGrid"));
    // The reason is about the envelope: an address, a key, a sender. The
    // only thing read out of the provider's answer is its own message.
    assert.ok(!/\bcode\b/.test(reason), "the provider's reason could carry the code");
});

test("every email says so in the terminal, going out and coming back", () => {
    const mailer = read("src/backend_routes/utils/mailer.js");
    const send = mailer.slice(mailer.indexOf("async function sendTemplate"));

    // One line as it goes, naming the way out, and one for the outcome.
    // The first matters most when the second never comes.
    assert.match(send, /console\.log\(`📧 \$\{template\} -> \$\{forLog\(to\)\} \| \$\{route\}`\)/);
    assert.match(send, /console\.log\(`📧 \$\{template\} -> \$\{forLog\(to\)\} \| SENT`\)/);
    assert.match(send, /NOT SENT: \$\{e\.message\}/);

    // The route says which door it took and, for SendGrid, who it is from:
    // an unverified sender is the commonest reason nothing arrives.
    assert.match(send, /SendGrid as \$\{fromEmail\(\)\}/);
    assert.match(send, /no SENDGRID_API_KEY, writing to \.mail-dev/);
});

test("the terminal lines can never carry a code, a subject or a body", () => {
    const mailer = read("src/backend_routes/utils/mailer.js");
    const lines = (mailer.match(/console\.(log|error)\([^;]*📧[^;]*\);/g) || []);
    assert.ok(lines.length >= 3, "the mail log lines were not found, so this proves nothing");
    for (const line of lines) {
        // A sign-in code email carries the code IN its subject line, so the
        // subject is as forbidden here as the code itself.
        for (const banned of ["built.", "subject", "vars", "html", "text", "code", "token", "link"]) {
            assert.ok(!line.includes(banned), `a mail log line mentions ${banned}: ${line}`);
        }
    }
});

test("an address is whole on a laptop and masked on the server", () => {
    const mailer = read("src/backend_routes/utils/mailer.js");
    const fn = mailer.slice(mailer.indexOf("function forLog"), mailer.indexOf("// ── The one function"));
    assert.match(fn, /if \(!isProd\(\)\) return who/);
    assert.match(fn, /\$\{who\.slice\(0, 2\)\}\*\*\*\*\$\{who\.slice\(at\)\}/);
});

test("a refusal that the screen must not explain is still explained to the terminal", () => {
    const login = read("src/backend_routes/Login_server.js");
    const route = login.slice(
        login.indexOf('router.post("/code/request"'),
        login.indexOf('router.get("/me"')
    );

    // The browser is told the same thing either way, so nobody can test
    // which addresses work. The terminal is told which of the two it was.
    assert.match(route, /NOTHING WAS EMAILED/);
    assert.match(route, /forLog\(email\)/);
    assert.ok(
        (route.match(/sentTo: maskEmail\(email\)/g) || []).length === 1,
        "the answer to an unknown address changed shape"
    );

    // And signing in with no code at all says why, because that looks
    // exactly like a lost email from the screen.
    assert.match(login, /signed in without a code/);
    assert.match(login, /two factor is switched off for dChat in login_app_config/);
    assert.match(login, /this browser is on its own trusted list/);
});

// ══ THE PAGE FRAME NOTHING WAS LOADING ═══════════════════════════════════

test("the page frame lives in a stylesheet every page loads", () => {
    const index = read("src/index.css");

    // .dz-page and the heading classes were in Placeholder.css, which is
    // imported by Placeholder.js and nothing else, and Placeholder.js is
    // rendered nowhere: the file left the bundle and four pages lost their
    // padding. index.css is loaded by index.js for the whole app.
    for (const rule of [".dz-page {", ".dz-page-head {", ".dz-page-title {", ".dz-page-summary {"]) {
        assert.ok(index.includes(rule), `${rule} is not in index.css`);
    }
    assert.match(index, /\.dz-page \{\n\s+padding: var\(--dz-space-6\);/);

    // The 1100px cap is deliberately not brought back: it has not been in
    // force for weeks and two pages already override it.
    const frame = index.slice(index.indexOf("THE PAGE FRAME"));
    assert.ok(!/max-width: 1100px/.test(frame), "the old cap came back with the padding");
});

// ══ THE PICKER LIST THAT ATE THE PEOPLE PAGE ═════════════════════════════

test("a dialog's picker list cannot reach the People page", () => {
    const chats = read("src/chat/Chats.css");

    // .dz-people is the People page's root AND was the class on the picker
    // list inside two dialogs. Chats.css loads last, so the page inherited
    // the list's 240px cap: the whole page in a short scrolling box.
    assert.match(chats, /\.dz-modal \.dz-people \{/);
    assert.ok(!/^\.dz-people \{/m.test(chats), "the unscoped rule is still there");
    assert.ok(!/^\.dz-person \{/m.test(chats), "the picker row still styles the page's rows");
    assert.match(chats, /\.dz-modal \.dz-person \{/);
});

// ══ THE CHAT LIST ════════════════════════════════════════════════════════

test("the five filter chips are on one row", () => {
    const chats = read("src/chat/Chats.css");
    const rule = chats.slice(chats.indexOf(".dz-chips {"), chats.indexOf(".dz-chip {"));
    assert.match(rule, /flex-wrap: nowrap;/);
    // A chip gives way by shrinking, so a count appearing cannot push one
    // onto a second line.
    assert.match(chats, /\.dz-chips > \.dz-chip \{[^}]*flex: 0 1 auto;/);
});

test("the room's name has the first line to itself", () => {
    const list = read("src/chat/ConversationList.js");
    const first = list.slice(
        list.indexOf('<span className="dz-room-line">'),
        list.indexOf('dz-room-line--second')
    );
    // Nothing but the name, the two flags and the time on line one.
    assert.ok(!/dz-room-tag/.test(first), "a tag is still on the first line");
    assert.match(first, /dz-room-name/);

    const second = list.slice(list.indexOf('dz-room-line--second'));
    assert.match(second, /dz-room-tag--team/, "the team marker did not move down");
    assert.match(second, /\{tag && <span className="dz-room-tag">\{tag\}<\/span>\}/);

    const css = read("src/chat/Chats.css");
    assert.match(css, /\.dz-room-name \{[^}]*flex: 1 1 auto;/);
});

// ══ THE TRUSTED BROWSER THAT WAS SWALLOWING THE CODE ═════════════════════

test("forgetting a trusted browser is dChat's own business and nobody else's", () => {
    const auth = read("server/auth/dadmin.js");

    // The table is shared by the whole suite, one row per app per person.
    // Deleting by emp_id alone would take away the trust this person gave
    // dAdmin and dSlip as well.
    assert.match(
        auth,
        /DELETE FROM login_2fa_trust WHERE app_key = \? AND emp_id = \?`, \[APP_KEY, emp_id\]/,
        "clearTrust does not pin the app"
    );
});

test("the route is signed in, employees only, and does not sign anybody out", () => {
    const login = read("src/backend_routes/Login_server.js");
    const route = login.slice(
        login.indexOf('router.post("/me/forget-trusted"'),
        login.indexOf('// ── POST /logout')
    );
    assert.ok(route.length > 100, "the route is not there");

    assert.match(route, /verifyJWT/, "anybody could call it");
    assert.match(route, /req\.actor\.kind === "client"/, "a client is not turned away");
    assert.match(route, /dadmin\.clearTrust\(req\.actor\.emp_id\)/);

    // IT ACTS ON THE CALLER AND NOBODY ELSE. No id is read from the body,
    // so there is nothing to point at another person.
    assert.ok(!/req\.body/.test(route), "the route reads something from the request body");

    // It does not end the session: the button does not promise that.
    assert.ok(!/clearSession|issueSession/.test(route), "it signs somebody out as a side effect");
});

test("My profile offers it to employees and not to clients", () => {
    const page = read("src/people/People.js");
    assert.match(page, /Forget trusted devices/);
    assert.match(page, /viewer && viewer\.kind !== "client" && \(/, "a client is offered it too");
    assert.match(page, /api\.post\("\/api\/v1\/login\/me\/forget-trusted"\)/);

    // Asked before it happens, and the words say what actually changes.
    assert.match(page, /dzConfirm\(\{/);
    assert.match(page, /You stay signed in now/);
    assert.match(page, /other Dolluz apps are/);
});

test("the local script clears one person, one app, and puts the guard back", (t) => {
    // Gitignored on purpose, so a fresh clone skips this: see local_only.js.
    const sql = localFile(t, "sql/local/forget_2fa_trust_dzind148.sql");
    if (sql === null) return;

    // It is a local file and says so where somebody will see it.
    const head = sql.slice(0, 400);
    assert.ok(head.includes("LOCAL ONLY"));
    assert.ok(head.includes("NEVER RUN THIS ON PRODUCTION"));

    // One write, and it names both halves of the key.
    assert.equal((sql.match(/^DELETE FROM/gm) || []).length, 1, "more than one write");
    assert.match(
        sql,
        /DELETE FROM `login_2fa_trust`\n WHERE `app_key` = @app\n {3}AND `emp_id` {2}= @who;/
    );

    // The guard comes off on the line before the write and goes back to
    // what it was, not to 1.
    assert.match(sql, /SET @safe_was = @@SQL_SAFE_UPDATES;\nSET SQL_SAFE_UPDATES = 0;\n\nDELETE FROM/);
    assert.match(sql, /SET SQL_SAFE_UPDATES = @safe_was;/);
    assert.ok(!/SET SQL_SAFE_UPDATES = 1/.test(sql), "it turns the guard on for somebody who had it off");

    // Both string variables are pinned, or MySQL refuses the comparison
    // with error 1267.
    for (const line of sql.match(/^SET @(who|app) = '[^']*'.*$/gm) || []) {
        assert.match(line, /COLLATE utf8mb4_unicode_ci/, `not pinned: ${line}`);
    }

    // Counted before and after, so running it proves something.
    assert.ok(sql.includes("'before' AS `when`"));
    assert.ok(sql.includes("'after' AS `when`"));
});

// ══ THE SWEEPS THAT LOOKED AT THE REAL SCREENS ═══════════════════════════

test("both layout sweeps exist and refuse to leave localhost", () => {
    for (const file of ["e2e/shots-pages.js", "e2e/shots-dadmin.js"]) {
        const source = read(file);
        assert.match(source, /route\.abort\(\)/, `${file}: nothing stops it reaching a server`);
        assert.match(source, /localhost\|127\\\.0\\\.0\\\.1/);
        assert.match(source, /1366/);
        assert.match(source, /1920/);
    }
});

// ── THE SMOKE STEPS FOR THIS ROUND ───────────────────────────────────────
//
//   1. Sign in to dChat as staff and ask for the code. It arrives at the
//      real inbox within a minute. Nothing new appears in .mail-dev for an
//      allowlisted address, because it went out for real.
//   2. Break it on purpose: put an unverified address in DCHAT_FROM_EMAIL
//      and ask again. The screen says dChat cannot send a code right now,
//      NOT "we have emailed you", and the backend log names the sender and
//      the provider's own reason.
//   3. dChat > People. It fills the window, scrolls with the page, and has
//      no scrollbar of its own. Shrink the window to 1366 wide: still one
//      page, still no inner box.
//   4. dChat > Chats. All, Unread, Groups, Tasks and Mentions sit on one
//      row at 1366 and at 1920. Send yourself enough to put a count on
//      Unread and Mentions: still one row.
//   5. The chat list rows read "Team meeting" and "Dolluz Corp employees"
//      in full, with "Team chat" and the client name on the line below,
//      beside the last message.
//   6. Walk every dChat page - Chats, Tickets, Files, People, Escalations,
//      Command centre, Apps - at 1366 and 1920. Each starts clear of the
//      rail, nothing is cut, nothing wraps that should not.
//   7. dAdmin > dChat > Settings. The help text under "Longest message"
//      runs the full width of the card, and every control stays beside its
//      own label.
//   8. dAdmin > dChat > Setup History. "Pavithran V V" and "Al-Futtaim"
//      each stay on one line.
//   9. dAdmin > dChat > Invites and Access. The eye sits level with Send
//      invite, not below it.
//  10. dChat > People > My profile, as a Dolluz employee. "Forget trusted
//      devices" is there. Press it: the dialog says you stay signed in and
//      that other Dolluz apps are untouched. Confirm. The row reads
//      "Trusted browsers forgotten", goes grey, and the note under it says
//      the next sign-in will email a code. You are still signed in.
//  11. Sign out and sign in again with your password. A code is asked for
//      and the terminal prints a 📧 line for it. Tick "trust this device"
//      on the way in, sign out, sign in again: no code, and the terminal
//      says this browser is on the trusted list.
//  12. Sign in as a client. There is no "Forget trusted devices" row in My
//      profile at all, and a POST to the route is refused in words.

test("the smoke steps for this round are written down", () => {
    const self = read("server/setup/__tests__/layout_and_mail.test.js");
    const steps = self.slice(self.indexOf("THE SMOKE STEPS"));
    for (const n of ["1.", "2.", "3.", "4.", "5.", "6.", "7.", "8.", "9.",
        "10.", "11.", "12."]) {
        assert.ok(steps.includes(n), `step ${n} is written`);
    }
});

// ══ THE BUBBLE THAT WAS AS WIDE AS ITS LONGEST WORD ══════════════════════
//
// 28 December. "test schedule" came out on two lines in a bubble 83px wide
// with 700px of empty window beside it, and every short message in the app
// was broken the same way. The cause was the message row being a flex
// column: Chrome sized the bubble across the page to its longest WORD
// rather than to its longest LINE. The page sweep missed it because every
// room it opened was empty, so there was no bubble on screen to measure.

test("a message row is a grid, not a flex column", () => {
    const css = read("src/chat/Chats.css");
    // From the bubble section onwards: .dz-message-head has a rule of its
    // own further up the file, so the end has to be looked for AFTER the
    // start rather than from the top.
    const from = css.indexOf("/* ---- bubbles ---");
    const row = css.slice(from, css.indexOf(".dz-message-head {", from));
    assert.ok(from > -1 && row.length > 200, "the bubble section moved or went away");

    assert.match(row, /\.dz-message \{[\s\S]*?display: grid;[\s\S]*?justify-items: start;/);
    assert.match(row, /\.dz-message\.is-mine \{\n {4}justify-items: end;/);
    assert.ok(!/\.dz-message \{[\s\S]*?display: flex;/.test(row),
        "the row is a flex column again, which sizes a bubble to its longest word");
});

test("the width cap is a share of the row, not of the bubble's own wrapper", () => {
    const css = read("src/chat/Chats.css");
    // On .dz-message-main, which is a grid item in the full width row.
    assert.match(css, /\.dz-message-main \{[\s\S]*?max-width: min\(620px, 78%\);/);
    // And NOT on the bubble, where 78% was 78% of a box the width of the
    // bubble itself: a circle that resolved to nothing useful.
    const body = css.slice(css.indexOf(".dz-message-body {\n    position: relative;"));
    assert.ok(!/max-width: min\(620px, 78%\)/.test(body.slice(0, 300)),
        "the cap is back on the bubble, where it means a share of itself");
});

test("there is a sweep that opens a room WITH messages in it", () => {
    const source = read("e2e/shots-bubbles.js");
    assert.match(source, /route\.abort\(\)/, "nothing stops it reaching a server");
    assert.match(source, /localhost\|127\\\.0\\\.0\\\.1/);
    assert.match(source, /1366/);
    assert.match(source, /1920/);
    // The three things that went wrong, each measured.
    assert.match(source, /one\.lines > 1/, "it does not check that a short message is one line");
    assert.match(source, /did not wrap at all/, "it does not check that a long one still wraps");
    assert.match(source, /fromRight/, "it does not check which edge a bubble sits on");
});
