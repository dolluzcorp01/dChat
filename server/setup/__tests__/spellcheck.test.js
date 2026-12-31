// ============================================================================
//  SPELLCHECK: ON IN THE MESSAGE BOX, OFF EVERYWHERE ELSE.
//
//  Pavithran, 30 December. A red underline is useful under a sentence
//  somebody is writing to a client and useless under a search term, an
//  email address, a sign-in code or a person's name, where it would mark
//  almost every field on the screen and so mean nothing anywhere.
//
//  The switch is the page's own spellcheck attribute, which every element
//  inherits: off on the body, back on for the one box that holds prose.
//  That way a field added next month is off without anybody remembering
//  to switch it off, and there is exactly one place to look.
//
//  IT IS THE BROWSER'S DICTIONARY AND NOTHING ELSE. No library was added,
//  no text leaves the machine, and autocorrect stays off so nothing is
//  ever silently rewritten in a message about a patient.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

test("the page switches spellcheck off for everything", () => {
    const html = read("public/index.html");
    assert.match(html, /<body spellcheck="false">/,
        "the page no longer switches spellcheck off, so search, email, code and name fields underline");
});

test("the message box switches it back on, with no autocorrect", () => {
    const src = read("src/chat/Composer.js");
    const box = src.slice(src.indexOf('className="dz-composer-box"'), src.indexOf('aria-label="Write a message"'));

    assert.match(box, /spellCheck=\{true\}/, "the message box is not checked");
    assert.match(box, /autoCorrect="off"/,
        "autocorrect is on, so a word could be rewritten in a message without anybody seeing it");
});

test("editing a message uses that same box, so it is checked too", () => {
    // There is no second editor. Chats.js hands the message being edited
    // to the composer and the composer becomes the edit box, which is why
    // one spellCheck covers both. If a separate editor ever appears, this
    // test is the thing that notices.
    const chats = read("src/chat/Chats.js");
    assert.match(chats, /<Composer[\s\S]{0,400}editing=\{/,
        "the composer is no longer the edit box, so the edit box needs its own spellCheck");

    const list = read("src/chat/MessageList.js");
    assert.ok(!/<textarea/.test(list),
        "there is an editor in the message list now, and it is inside the copy shield");
});

test("a right click in a typing field is the browser's, not ours", () => {
    // The scroller refuses copy, cut and the browser's menu so a
    // conversation cannot be lifted out whole. A field somebody is typing
    // in is the opposite case: their own unsent words, and the right click
    // menu there is where the spelling suggestions are.
    const list = read("src/chat/MessageList.js");

    assert.match(list, /function inABox\(e\)/, "the shield no longer stands aside for typing fields");
    assert.match(list, /closest\("input, textarea, \[contenteditable='true'\]"\)/);

    for (const handler of ["onCopy", "onCut", "onContextMenu"]) {
        const re = new RegExp(`${handler}=\\{\\(e\\) => \\{ if \\(!inABox\\(e\\)\\) e\\.preventDefault\\(\\); \\}\\}`);
        assert.match(list, re, `${handler} still fires inside a typing field`);
    }

    // And dChat's own menu stays on messages: it bows out of a field too.
    assert.match(list, /if \(inABox\(e\)\) return;\n\s*e\.preventDefault\(\);\n\s*if \(message\.deleted\) return;/);
});

test("the composer does not block copy, cut or the right click itself", () => {
    const src = read("src/chat/Composer.js");
    assert.ok(!/onContextMenu/.test(src), "the composer cancels the browser menu, so there are no suggestions");
    assert.ok(!/onCopy|onCut/.test(src), "the composer blocks copy or cut out of a person's own draft");
});

test("the sign-in fields stay unchecked, and nothing else turns it on", () => {
    // The page attribute covers these, and SignIn.js says so itself on the
    // code box. The point of this test is the second half: a spellCheck
    // switched on anywhere but the composer is a field that should not
    // have it.
    assert.match(read("src/SignIn.js"), /spellCheck="false"/);

    const walk = (dir, hits = []) => {
        for (const name of fs.readdirSync(path.join(ROOT, dir))) {
            const rel = `${dir}/${name}`;
            if (fs.statSync(path.join(ROOT, rel)).isDirectory()) {
                if (name !== "__tests__") walk(rel, hits);
            } else if (/\.js$/.test(name) && !/\.test\.js$/.test(name)) {
                if (/spellCheck=\{true\}|spellCheck="true"/.test(read(rel))) hits.push(rel);
            }
        }
        return hits;
    };

    assert.deepEqual(walk("src"), ["src/chat/Composer.js"],
        "spellcheck is switched on somewhere other than the message box");
});
