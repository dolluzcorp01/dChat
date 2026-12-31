// ============================================================================
//  ESCALATIONS AND THE COMMAND CENTRE, MADE SIMPLER TO READ.
//
//  Pavithran, 31 December, after using both next to the Tickets page and
//  finding Tickets the clearest of the three. The plan he approved:
//
//    Escalations  the raise form goes behind a button, the list gets the
//                 whole page, and the detail takes the Tickets shape -
//                 everything you can press down the left, Who, When and
//                 Workspace down the right, and nothing to press in the
//                 right column but one link.
//    Command      every client at once as cards with big numbers, one
//                 centre   list of every open escalation with its age, and
//                 Right now grouped by client with the online people
//                 first.
//
//  WHAT THIS FILE IS FOR. Three of the changes are the kind that get
//  quietly undone by the next round - the form creeping back onto the
//  page, a button reappearing in the facts column, a helper paragraph
//  growing back. Those are the ones pinned here. The look of it is the
//  browser test's job and the smoke steps are in e2e/27-simpler-screens.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

// ── Escalations ─────────────────────────────────────────────────────────

test("the escalations head carries the button, like the tickets head", () => {
    const esc = read("src/escalations/Escalations.js");
    const head = esc.slice(esc.indexOf('className="dz-page-head dz-esc-head"'),
                           esc.indexOf("</header>"));
    assert.match(head, /Raise escalation/, "the button is not in the header");
    assert.match(head, /onClick=\{\(\) => setRaising\(true\)\}/);
    assert.match(head, /disabled=\{raising\}/,
        "the button can be pressed while the form it opens is already open");

    // The same shape as Tickets, which is the page this one is copying.
    const tkt = read("src/tickets/Tickets.js");
    assert.match(tkt, /className="dz-page-head dz-tkt-head"/);
    for (const sheet of ["src/escalations/Escalations.css", "src/tickets/Tickets.css"]) {
        assert.match(read(sheet), /justify-content: space-between;/);
    }
});

test("the list has the whole page, and the form is a panel over it", () => {
    const esc = read("src/escalations/Escalations.js");
    assert.match(esc, /\{raising && \(/, "the form draws whether or not it was asked for");
    assert.ok(!/<aside className="dz-esc-side">/.test(esc),
        "the form is back in a column of its own beside the list");

    const css = read("src/escalations/Escalations.css");
    assert.ok(!/grid-template-columns: 360px/.test(css),
        "the page still reserves a column for the form");
    assert.match(css, /\.dz-esc-layout \{\n {4}display: block;\n\}/);
});

test("the detail puts everything you can press on the left", () => {
    const esc = read("src/escalations/Escalations.js");
    const detail = esc.slice(esc.indexOf('<div className="dz-esc-detail">'),
                             esc.indexOf("// WHERE IT WAS RAISED"));
    const main = detail.slice(detail.indexOf('className="dz-esc-detail-main"'),
                              detail.indexOf('className="dz-esc-detail-side"'));
    const side = detail.slice(detail.indexOf('className="dz-esc-detail-side"'));

    // Left, in this order: what you can do, the timeline, the notes.
    const order = ["What you can do", "Timeline", "Internal notes"];
    let at = -1;
    for (const title of order) {
        const found = main.indexOf(`>${title}<`);
        assert.ok(found > at, `${title} is out of order or missing from the left column`);
        at = found;
    }

    // Everything that acts is in there.
    for (const what of ["Acknowledge", "Mark resolved", "Reopen later", "Withdraw it", "Add a note"]) {
        assert.ok(main.includes(what), `${what} is not in What you can do`);
    }

    // Right: three headings, in the Tickets order and with the Tickets
    // words, so somebody who knows one page knows the other.
    for (const title of ["Who", "When", "Workspace"]) {
        assert.ok(side.includes(`>${title}<`), `the facts column has no ${title}`);
    }
    // And Sent to moved up here out of the timeline column.
    assert.match(side, /<dt>Sent to<\/dt>/);
    assert.ok(!/Sent to/.test(main), "Sent to is still under the timeline");

    // NOTHING TO PRESS IN THE FACTS COLUMN but the one link out to the
    // chat. A button there is the thing this round removed.
    const buttons = side.match(/<button/g) || [];
    assert.equal(buttons.length, 1, "the facts column has grown a button again");
    assert.match(side, /Open in chat/);
});

test("the standing hints are gone and the buttons carry the reason", () => {
    const esc = read("src/escalations/Escalations.js");

    // Each of these sat on the screen from the moment the panel opened,
    // saying what the greyed button and its tooltip already said.
    assert.ok(!/<p className="dz-esc-missing">Write the note first\.<\/p>/.test(esc));
    assert.ok(!/Say what was done first\. The person who raised it reads\s*\n\s*this on the escalation\./.test(esc));

    assert.match(esc, /title=\{resolution\.trim\(\)[\s\S]{0,160}Say what was done first/,
        "the resolve button does not say what is missing");
    assert.match(esc, /title=\{noteText\.trim\(\)[\s\S]{0,120}Write the note first/,
        "the add a note button does not say what is missing");

    // The form's own line waits until somebody has started filling it in.
    assert.match(esc, /\{anything && missing && !trouble && \(/);

    // And the sentences that were cut stay cut.
    assert.ok(!/The promise under this\s*\n\s*card still holds/.test(esc));
    assert.ok(!/It is about the people you pick\. They do not see it/.test(esc));
});

// ── Command centre ──────────────────────────────────────────────────────

test("the overview is one block a client: who is there, then what is open", () => {
    // Pavithran, 31 December. The client cards went, Right now took the
    // top of the page, and a slip of mine then drew the escalation list
    // inside the per client loop. He saw it and kept it: each client's
    // own escalations under their own people. So there is no separate
    // list of everybody's, and no two column grid either.
    const cc = read("src/command/CommandCentre.js");
    assert.ok(!/dz-cc-cards|dz-cc-stat-/.test(cc), "the client cards are back");
    assert.ok(!/dz-cc-client-sub/.test(cc), "the old client tabs are back");
    assert.ok(!/dz-cc-grid/.test(cc), "the overview is back to two columns");

    const css = read("src/command/CommandCentre.css");
    assert.ok(!/\.dz-cc-cards|\.dz-cc-stat(?!e)|\.dz-cc-grid/.test(css),
        "rules for a shape the page no longer has are still in the stylesheet");

    // ONE PANEL, plus the one at the foot that points at dAdmin. Three
    // would mean the list came back out from under the clients.
    const panels = [...cc.matchAll(/\n( *)<section className="dz-cc-panel">/g)];
    assert.strictEqual(panels.length, 2, "the overview is not one panel plus the dAdmin one");

    // Inside a client's block: their name, their people, their open ones.
    const group = cc.slice(cc.indexOf('className="dz-cc-group"'), cc.indexOf("dz-cc-note"));
    for (const bit of ["dz-cc-group-name", "dz-cc-people", "dz-cc-subpanel", "dz-cc-escalations"]) {
        assert.ok(group.includes(bit), `a client block has no ${bit}`);
    }
    assert.ok(group.indexOf("dz-cc-people") < group.indexOf("dz-cc-subpanel"),
        "the escalations are above the people");

    // THEIRS, NOT EVERYBODY'S. The slip drew every client's escalations
    // under every client, which read as the same one raised three times.
    assert.match(cc, /String\(e\.client_id\) === String\(c\.client_id\)/);
    // The row no longer repeats the client name: it is under it.
    assert.match(cc, /\{e\.raised_by\} in \{e\.team_name\}/);

    // The one way out to dAdmin that is left still names a real page.
    assert.match(cc, /Open dChat setup in dAdmin/);

    // TWO OR THREE ACROSS, not one under another. Pavithran, 31
    // December: stacked full width there was "so much unwanted space"
    // beside every name.
    assert.match(cc, /className="dz-cc-groups"/);
    assert.match(css, /\.dz-cc-groups \{\s*\n\s*display: grid;\s*\n\s*grid-template-columns: repeat\(auto-fit, minmax\(330px, 1fr\)\);/);
});

test("a client's open escalations are oldest first, with their age", () => {
    const cc = read("src/command/CommandCentre.js");
    assert.match(cc, /everything\.sort\(\(a, b\) => new Date\(a\.raised_time\) - new Date\(b\.raised_time\)\)/,
        "the escalations are not oldest first");
    assert.match(cc, /className="dz-cc-age"/, "a row does not say how long it has been waiting");
    // The per client filter that lived on a card's Open button is not
    // back: the blocks are the filter now.
    assert.ok(!/const shown = client/.test(cc), "the card filter is back without the cards");
    // And the age is the same wording the Escalations page uses.
    assert.match(cc, /import \{ spell \} from "\.\.\/escalations\/Escalations";/);
});

test("right now is grouped by client, online first", () => {
    const cc = read("src/command/CommandCentre.js");
    assert.match(cc, /className="dz-cc-group"/);
    assert.match(cc, /pp\.status === "online" \? 0 : pp\.status === "away" \? 1 : 2/,
        "the people are not sorted with the online ones at the top");
});

test("the developer wording is off the admin's screen", () => {
    const cc = read("src/command/CommandCentre.js");
    // A note from the build to itself, on a screen an admin reads.
    assert.ok(!/The F1 screens promise/.test(cc));
    assert.match(cc, /Clients never show hours here\./);

    // Four lines about who owns setup became one.
    assert.ok(!/which owns setup for the\s*\n\s*whole suite/.test(cc));
    assert.match(cc, /Teams, members, invites and settings are managed in dAdmin\./);

    // The empty state for a sub admin loses its lecture.
    assert.ok(!/administers nothing, which is the correct starting point/.test(cc));
});

test("the archived line is read only and points at dAdmin", () => {
    const cc = read("src/command/CommandCentre.js");
    // It sits at the foot now, next to the other line about dAdmin: it
    // used to explain the cards, and there are no cards.
    const line = cc.slice(cc.indexOf("dz-cc-archived"), cc.indexOf("Setup lives in dAdmin"));
    assert.match(line, /read-only/);
    assert.match(line, /archived in dAdmin/);
    assert.ok(!/<button/.test(line), "the archived line has a button, and dChat archives nothing");
});

test("nothing in this round touched a server route", () => {
    // The whole round is two screens. If a route had to change, the
    // answer was to leave the number out and say so, which is what
    // happened to last activity and the archived count.
    const cc = read("src/command/CommandCentre.js");
    assert.match(cc, /\/api\/v1\/admin\/overview/);
    assert.ok(!/last_activity/.test(cc),
        "the card reads a field the overview route does not send");
});

test("every link out to dAdmin names a page dAdmin really has", () => {
    // /dchat/teams was in the one link this page already had, and dAdmin
    // has no such route: its pages are /dChat_Teams and /dChat_Clients.
    const cc = read("src/command/CommandCentre.js");
    assert.ok(!/\/dchat\/teams/.test(cc), "the setup link points at a page that does not exist");

    const routes = fs.readFileSync(
        path.join(ROOT, "..", "..", "dAdmin", "dadmin", "src", "App.js"), "utf8"
    );
    for (const page of [...cc.matchAll(/setupUrl\}(\/[A-Za-z_]+)`/g)].map((m) => m[1])) {
        assert.ok(routes.includes(`path="${page}"`), `dAdmin has no route ${page}`);
    }
});

test("the confirm names who it is for once, not twice", () => {
    // Pavithran, 31 December, from the confirm for a named person: a row
    // reading "About / 1 named person" and a paragraph under it reading
    // "About: Pavithran V V" - two lines to carry one name, and the first
    // of them carried none. One row, "Escalation for", with the name in
    // it. And a Team row that was blank on every general escalation is
    // gone: the one row says General instead.
    const esc = read("src/escalations/Escalations.js");
    const at = esc.indexOf('className="dz-esc-confirm-list"');
    assert.ok(at > 0, "the confirm list is gone");
    const confirm = esc.slice(at, esc.indexOf("</dl>", at));

    assert.match(confirm, /<dt>Escalation for<\/dt>/);
    assert.match(confirm, /<dt>Escalate to<\/dt>/);
    assert.ok(!/<dt>About<\/dt>/.test(confirm), "the About row is back");
    assert.ok(!/<dt>Team<\/dt>/.test(confirm), "the blank Team row is back");

    // And the paragraph that repeated the name is gone for good, along
    // with the class it used.
    assert.ok(!/dz-esc-confirm-people/.test(esc), "the second About line is back");
    assert.ok(!/dz-esc-confirm-people/.test(read("src/escalations/Escalations.css")),
        "the rule for a line nothing renders any more is still in the stylesheet");

    // The value is the name itself, never a count of names.
    assert.ok(!/named \$\{picked\.length === 1 \? "person" : "people"\}/.test(esc),
        "the confirm still counts people instead of naming them");
    assert.match(esc, /const forWhom = scope === "general"/);
});

test("the presence report is built from the same parts as the other views", () => {
    // Pavithran, 31 December: the overview and the audit log were right
    // and the presence report did not look like either of them. Four
    // tinted boxes and a table painted green and amber down two columns
    // were the reason. The figures are the overview's block now, the
    // table has the audit log's manners, and the colour that is left is
    // the dot and the chip.
    const cc = read("src/command/CommandCentre.js");
    assert.match(cc, /label="Online, avg per day" value=\{state\.figures\.avg_online\} tone="online"/);
    assert.match(cc, /label="Away, avg per day" value=\{state\.figures\.avg_away\} tone="away"/);
    // The dot, the same one the chat list and Right now use.
    assert.match(cc, /className=\{`dz-dot dz-dot--\$\{tone\}`\}/);
    assert.match(cc, /dz-cc-livedot/);
    assert.match(cc, /className=\{`dz-cc-role\$\{r\.role === "Client" \? " is-client" : ""\}`\}/);

    // A ZERO IS NOT MARKED. An hour cell reading 0m or a dash is the
    // weight of every other cell.
    assert.match(cc, /hours\(r\.online\) \? "dz-cc-td-online" : ""/);
    assert.match(cc, /hours\(r\.away\) \? "dz-cc-td-away" : ""/);

    const css = read("src/command/CommandCentre.css");
    // The tinted figure boxes are gone, and so is the orange row.
    assert.ok(!/\.dz-cc-figurecard\.is-/.test(css), "the tinted figure boxes are back");
    assert.ok(!/tbody tr:hover \{\s*\n\s*background: var\(--dz-orange-wash\)/.test(css),
        "the table row lights up orange again");
    // A figure block is built like a client block on the overview.
    assert.match(css, /\.dz-cc-figurecard \{[^}]*border: 1px solid var\(--dz-line-2\)/);
    assert.match(css, /\.dz-cc-figurelabel \{[^}]*text-transform: uppercase/);
    // And the state colours still come from the tokens, never typed in.
    assert.ok(!/#0E8A4A|#B7791F/.test(css), "a state colour is hard coded instead of a token");
});

test("the smoke steps for this round are written down", () => {
    const spec = read("e2e/27-simpler-screens.spec.js");
    for (const step of [
        "the raise form is behind a button and Escape puts it away",
        "a client sees Who, When and Workspace and nothing to press in them",
        "staff see the actions together on the left",
        "the confirm names the person it is for, on one line",
        "the overview opens on Right now and has no client cards",
        "the presence report is built like the rest of the page",
    ]) {
        assert.ok(spec.includes(step), `the smoke step "${step}" is not written`);
    }
});
