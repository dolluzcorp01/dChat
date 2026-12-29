// ============================================================================
//  THE ONE-TIME CODE TAB IS EVERYBODY'S DOOR, and the Send pill is one pill.
//
//  Two decisions of 28 December, both Pavithran's:
//
//    - Sir's F1 page 1 does not draw the code tab as a client-only door, so
//      a Dolluz employee signs in with a code the same way a client does.
//      The setting that used to shut that door is gone from the route.
//    - Send and the little caret beside it were drawn as a pill next to a
//      square box with its own corner radius, which read as two controls
//      that happened to touch. They are one pill now.
//
//  Source-reading tests, like the rest of this folder. The shapes are
//  pinned here; the screen was opened and looked at.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");

const read = (relative) =>
    fs.readFileSync(path.join(ROOT, ...relative.split("/")), "utf8").replace(/\r\n/g, "\n");

// ══ THE DOOR IS OPEN ═════════════════════════════════════════════════════

test("the staff code route no longer asks a switch for permission", () => {
    const login = read("src/backend_routes/Login_server.js");
    const route = login.slice(login.indexOf('router.post("/code/request"'));
    const body = route.slice(0, route.indexOf("\n});"));

    assert.ok(!body.includes("staff_code_only_signin"),
        "the code-only switch is still being read, so staff are still shut out");
    assert.ok(!/status\(403\)/.test(body),
        "the route can still refuse a Dolluz employee outright");
});

test("nothing anywhere reads the retired switch", () => {
    for (const file of [
        "src/backend_routes/Login_server.js",
        "src/backend_routes/ClientLogin_server.js",
        "src/SignIn.js",
    ]) {
        assert.ok(!read(file).includes('isOn("staff_code_only_signin")'),
            `${file} still reads the switch`);
    }

    // The key stays in DEFAULTS so an old Setup History row still renders as
    // a sentence, and it says out loud that nothing reads it.
    const settings = read("src/backend_routes/utils/settings.js");
    assert.match(settings, /NOTHING READS staff_code_only_signin ANY MORE/);
});

test("what kept the door honest is all still standing", () => {
    const login = read("src/backend_routes/Login_server.js");
    const route = login.slice(login.indexOf('router.post("/code/request"'));
    const body = route.slice(0, route.indexOf("\n});"));

    // The rate limit, the expiry, and the lockout check.
    assert.match(login, /router\.post\("\/code\/request", codeLimiter/);
    assert.match(body, /OTP_TTL_MINUTES/);
    assert.match(body, /attempts\.check\(email\)/);
    assert.match(body, /retryAfterSeconds/);
});

test("an address nobody knows gets the same quiet answer, and a key line", () => {
    const login = read("src/backend_routes/Login_server.js");
    const route = login.slice(login.indexOf('router.post("/code/request"'));
    const body = route.slice(0, route.indexOf("\n});"));

    const quiet = body.slice(body.indexOf("if (!actor)"));
    assert.match(quiet, /🔑 code requested for \$\{forLog\(email\)\}/,
        "the terminal is no longer told why nothing was sent");
    assert.match(quiet, /NOTHING WAS EMAILED/);
    // No challenge in the quiet answer: a challenge is what says a code went
    // out, so handing one to an unknown address would confirm the account.
    const quietReply = quiet.slice(quiet.indexOf("return res.json"));
    assert.ok(!quietReply.startsWith("return res.json({\n            stage: \"code\",\n            challenge"),
        "the quiet answer carries a challenge");
    assert.match(quietReply, /maskEmail\(email\)/);
});

// ══ THE TAB ON THE SIGN-IN SCREEN ════════════════════════════════════════

test("the code tab asks the staff door first and the client door second", () => {
    const signin = read("src/SignIn.js");
    const fn = signin.slice(signin.indexOf("async function submitCodeRequest"));
    const body = fn.slice(0, fn.indexOf("\n    }\n"));

    const staffAt = body.indexOf("/api/v1/login/code/request");
    const clientAt = body.indexOf("/api/v1/client/code");
    assert.ok(staffAt > -1, "the staff code route is never asked");
    assert.ok(clientAt > -1, "the client code route is never asked");
    assert.ok(staffAt < clientAt, "the client door is asked first");

    // No challenge means nobody was found at that door, which is the only
    // signal there is, because both answer the same way to a stranger.
    assert.match(body, /!answer \|\| !answer\.challenge/);

    // A rate limit or a broken server is passed straight on rather than
    // spending the other door's limit on the same answer.
    assert.match(body, /staffErr\.status === 429 \|\| staffErr\.status >= 500/);
});

test("the code tab offers no trusted browser tick, for either side", () => {
    const signin = read("src/SignIn.js");
    const fn = signin.slice(signin.indexOf("async function submitCodeRequest"));
    const body = fn.slice(0, fn.indexOf("\n    }\n"));
    assert.match(body, /setTrustDays\(0\)/);
    assert.ok(!/setTrustDays\(answer/.test(body),
        "the code-only door can hand out a trusted browser, which would skip the code");
});

test("the note under the tabs no longer calls it the client door", () => {
    const signin = read("src/SignIn.js");
    assert.ok(!signin.includes("For client accounts"),
        "the old wording is still on the screen");
    assert.match(signin, /Dolluz staff and clients\. We email a code to your address/);
});

// ══ SEND AND ITS CARET ═══════════════════════════════════════════════════

test("the colour is on the pill, so the two halves cannot disagree", () => {
    const css = read("src/chat/Chats.css");
    const block = css.slice(css.indexOf(".dz-send-wrap {"), css.indexOf(".dz-send-menu {"));

    // The pill is the thing that is orange.
    assert.match(block, /\.dz-send-wrap \{[\s\S]*?background: var\(--dz-orange\)/);
    assert.match(block, /\.dz-send-wrap:hover \{\n {4}background: var\(--dz-orange-dark\)/);

    // Both halves paint nothing, including the disabled Send, which the
    // composer otherwise keeps orange in its own right.
    assert.match(block, /\.dz-composer \.dz-send-wrap \.dz-button--primary:disabled/);
    assert.match(block, /\.dz-send-caret \{[\s\S]*?background: transparent/);

    // Nothing to send: one opacity, on the pill.
    assert.match(block, /\.dz-send-wrap\.is-off \{\n {4}opacity: 0\.45/);
    assert.match(read("src/chat/Composer.js"), /dz-send-wrap\$\{ready \? "" : " is-off"\}/);

    // A narrow chevron half, divided by a white hairline at 40 per cent.
    assert.match(block, /width: 32px/);
    assert.match(block, /border-left: 1px solid rgba\(255, 255, 255, 0\.4\)/);

    // The caret's outer corners match the pill Send is cut from, rather than
    // the 6px box it used to be.
    assert.match(block, /\.dz-send-caret \{[\s\S]*?border-top-right-radius: var\(--dz-radius-pill\)/);
    assert.ok(!/border-top-right-radius: var\(--dz-radius-sm\)/.test(block),
        "the caret still has its own small corner radius");

    // The focus ring follows the pill instead of cutting its corners off.
    assert.match(block, /:focus-visible \{\n {4}border-radius: var\(--dz-radius-pill\)/);
});

test("the menu opens above the pill and lines up with its right edge", () => {
    const css = read("src/chat/Chats.css");
    const menu = css.slice(css.indexOf(".dz-send-menu {"), css.indexOf(".dz-send-item {"));
    assert.match(menu, /position: absolute/);
    assert.match(menu, /right: 0/);
    assert.match(menu, /bottom: calc\(100% \+ 8px\)/);
});

test("a group chat gets a plain Send pill and no chevron", () => {
    const composer = read("src/chat/Composer.js");
    // The caret is drawn only in a direct message, and only when not editing.
    assert.match(composer, /\{isDm && !editing && \(\n +<button/);
    assert.match(composer, /isDm && !editing \? " dz-button--split" : ""/);
});

test("the caret still says what it opens, and turns when it is open", () => {
    const composer = read("src/chat/Composer.js");
    assert.match(composer, /aria-label="More ways to send"/);
    assert.match(composer, /aria-expanded=\{sendMenu\}/);
    assert.match(read("src/chat/Chats.css"), /\.dz-send-caret\[aria-expanded="true"\] svg/);
});

test("the send sweep exists and refuses to leave localhost", () => {
    const source = read("e2e/shots-send.js");
    assert.match(source, /route\.abort\(\)/, "nothing stops it reaching a server");
    assert.match(source, /localhost\|127\\\.0\\\.0\\\.1/);
    assert.match(source, /1366/);
    assert.match(source, /1920/);
    // It reads the painted colour back, which is the only way to prove the
    // two halves agree.
    assert.match(source, /backgroundColor/);
});

// ── THE SMOKE STEPS FOR THIS ROUND ───────────────────────────────────────
//
//   1. Sign out of dChat. On the sign-in card, press "One-time code (OTP)".
//      The line under the tabs says it is for Dolluz staff and clients, and
//      says nothing about client accounts.
//   2. Type a Dolluz address that has dChat in Access Center and press
//      "Email me a code". The card turns into "Check your email", the code
//      arrives at that inbox, and the terminal prints a 📧 line for it.
//   3. Type that code. You are signed in. No password was asked for and no
//      second code was asked for.
//   4. Check the terminal for the same sign-in: the client code route was
//      never called, because the staff door answered first.
//   5. There is no "do not ask for a code again" tick on this tab.
//   6. Sign out. Do the same with a client user's address. A code arrives
//      and signs them in, exactly as before.
//   7. Sign out. Type a Dolluz address that does NOT have dChat in Access
//      Center. The screen says a code is on its way, the same as any other
//      address, and no email arrives. The terminal prints the 🔑 line
//      naming the reason.
//   8. Sign out. Type an address nobody has ever heard of. Same screen,
//      same wording, no email. Type any six digits: "That code is wrong or
//      has expired."
//   9. Ask for a code about ten times in a row. The limit answers, and it
//      says how long to wait.
//  10. The Password tab is untouched: password, then a code, unless this
//      browser is trusted.
//  11. Open a direct message. Send and the caret beside it are one orange
//      pill with a hairline between them, both rounded on the outside.
//  12. With the box empty, both halves are pale together, and the caret
//      still opens the menu. Type something: both go bright together.
//  13. Hover the caret: the whole pill darkens. Press it: the menu opens
//      above and the chevron turns over. The three items are Send now,
//      Send later and Assign as task.
//  14. Tab to Send and to the caret with the keyboard. The focus ring
//      follows the pill shape instead of cutting its corners.
//  15. Open a group chat. There is no caret at all, which is sir's rule.

test("the smoke steps for this round are written down", () => {
    const self = read("server/setup/__tests__/otp_tab_and_send.test.js");
    const steps = self.slice(self.indexOf("THE SMOKE STEPS"));
    for (const n of ["1.", "2.", "3.", "4.", "5.", "6.", "7.", "8.", "9.",
        "10.", "11.", "12.", "13.", "14.", "15."]) {
        assert.ok(steps.includes(n), `step ${n} is written`);
    }
});
