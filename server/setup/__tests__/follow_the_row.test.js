// ============================================================================
//  A ROW DOES NOT VANISH WHEN YOU ACT ON IT.
//
//  Pavithran, 31 December, from the chair. Escalations page, Open chip,
//  one escalation waiting, open it and press Acknowledge. It worked, and
//  the row went: an acknowledged escalation cannot be in the Open list.
//  The card closed with it and the page said "Nothing is open right now",
//  which from the outside is indistinguishable from the thing having been
//  deleted. He only found it again by pressing the other chips.
//
//  The same shape of bug was in the Tickets page, which has the same
//  chips over the same kind of list, so both are fixed by one rule in
//  src/utils/followTheRow.js and both are checked here. The rule's own
//  cases are in src/utils/followTheRow.test.js; this file is about the two
//  pages actually using it, and using it the same way.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

const PAGES = [
    { file: "src/escalations/Escalations.js", row: "escalation_id", chips: "FILTERS" },
    { file: "src/tickets/Tickets.js", row: "ticket_id", chips: "STATUSES" },
];

test("the rule lives in one place, and nobody has written it again", () => {
    const rule = read("src/utils/followTheRow.js");
    assert.match(rule, /export default function followTheRow/);
    // It decides and nothing else: no screen, no fetch, no storage, which
    // is why it can be tested on its own.
    assert.ok(!/useState|useEffect|api\.|fetch\(|localStorage/.test(rule),
        "the rule has grown a screen or a network call");
});

for (const page of PAGES) {
    test(`${page.file} follows the row rather than letting it disappear`, () => {
        const src = read(page.file);

        assert.match(src, /import followTheRow from "\.\.\/utils\/followTheRow";/,
            "this page does not use the shared rule");
        assert.match(src, /followTheRow\(\{/, "the rule is imported and never asked");

        // The three facts it needs, each read from the real thing rather
        // than guessed: the chip somebody is on, whether the row survived
        // the reload, and the chips this page has.
        assert.match(src, /filter: (status|mine)/);
        assert.match(src, new RegExp(`stillThere: rows\\.some\\(\\(\\w+\\) => \\w+\\.${page.row} === moved\\.id\\)`),
            "whether the row is still in the list is not being read from the list");
        assert.match(src, new RegExp(`known: ${page.chips}\\.map\\(\\(f\\) => f\\.value\\)`));

        // THE RELOAD HANDS THE LIST BACK. Without this the page cannot
        // know whether the row left, and the whole fix is a guess.
        assert.match(src, /\/\/ Handed back so the caller can see whether the row it just\n\s+\/\/ acted on is still in this list\. See followTheRow\.\n\s+return rows;/,
            "the loader no longer returns its rows");

        // AND THE CARD STAYS OPEN WHEN THE TAB MOVES. Following the row
        // to another chip and closing it on the way would be the same
        // disappearance with extra steps.
        const moving = src.slice(src.indexOf("if (move)"), src.indexOf("} else if (gone)"));
        assert.ok(!/delete\("open"\)|setOpenId\(null\)/.test(moving),
            "the detail is closed while the tab moves, so the row still vanishes");

        // AND THE ONE CASE THAT IS REALLY GONE IS SAID OUT LOUD.
        const went = src.slice(src.indexOf("} else if (gone)"));
        assert.match(went.slice(0, 400), /setTold\(/,
            "a row that left every chip goes quiet instead of saying so");
    });
}

test("the escalation detail tells the page what each action makes it", () => {
    const src = read("src/escalations/Escalations.js");
    assert.match(src, /act\("ack", "\/acknowledge", null, "acknowledged"\)/);
    assert.match(src, /act\("resolve", "\/resolve", \{ resolution_note: resolution \}, "resolved"\)/);
    assert.match(src, /act\("reopen", "\/reopen", null, "open"\)/);
    // Withdrawing gives no status on purpose: there is no list for it.
    assert.match(src, /onChanged\(\{ id, status: null, reference: esc\.reference \}\);/);
    // Setting an owner moves nothing, so it passes no status and the
    // page leaves the tab exactly where it was.
    assert.match(src, /act\("owner", "\/owner", \{ owner_emp_id: value \|\| null \}\)/);
});

test("the task detail hands back the status the server just set", () => {
    const src = read("src/tickets/Tickets.js");
    assert.match(src, /status: \(data && data\.ticket && data\.ticket\.status\) \|\| null,/,
        "the task page is guessing the new status instead of reading the answer");
    assert.match(src, /reference: item\.reference,/);
});

test("both pages say it in words, and the words go away by themselves", () => {
    for (const page of PAGES) {
        const src = read(page.file);
        assert.match(src, /const TOLD_MS = 9000;/, `${page.file} has no life on its message`);
        assert.match(src, /setTimeout\(\(\) => setTold\(null\), TOLD_MS\)/,
            `${page.file} leaves the message on the screen for good`);
        assert.match(src, /role="status"/, `${page.file} does not announce it to a screen reader`);
    }
});

test("a resolution is green, and nothing else is", () => {
    // Pavithran, 31 December. Orange means "something moved", which is
    // right for acknowledged and right for withdrawn. Green is the end of
    // the thing, and it is the same green the Resolved badge already
    // wears, so the two cannot drift apart.
    const esc = read("src/escalations/Escalations.js");
    assert.match(esc, /tone: move === "resolved" \? "done" : "",/,
        "the escalation line no longer turns green on a resolution");
    assert.match(esc, /dz-esc-told\$\{told\.tone === "done" \? " is-done" : ""\}/);
    // Withdrawn keeps the orange: it is not good news.
    assert.match(esc, /was withdrawn, so it is off every list\.`, tone: "" \}/);

    const tkt = read("src/tickets/Tickets.js");
    assert.match(tkt, /tone: move === "done" \? "done" : "",/);
    assert.match(tkt, /dz-tkt-told\$\{told\.tone === "done" \? " is-done" : ""\}/);

    for (const sheet of ["src/escalations/Escalations.css", "src/tickets/Tickets.css"]) {
        const css = read(sheet);
        assert.match(css, /\.dz-(esc|tkt)-told\.is-done \{\n\s+border-color: var\(--dz-green\);\n\s+background: var\(--dz-green-bg\);\n\}/,
            `${sheet} does not paint the finished line green`);
    }

    // And the green is the shared one, not a colour typed in by hand.
    assert.match(read("src/index.css"), /--dz-green: #0E8A4A;/);
});

test("the smoke step for this round is written down", () => {
    const spec = read("e2e/26-follow-the-row.spec.js");
    for (const step of [
        "acknowledging on the Open chip moves to Acknowledged and keeps the card open",
        "resolving on the Acknowledged chip moves to Resolved",
        "withdrawing says so instead of letting the row disappear",
        "a task marked done on the Open chip moves to Done",
    ]) {
        assert.ok(spec.includes(step), `the smoke step "${step}" is not written`);
    }
});
