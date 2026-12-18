// ============================================================================
//  THE RENDERER. No tag from a person ever reaches a reader's browser.
//
//  This is the test behind the decision at the top of utils/messages.js: the
//  server does not accept HTML, it accepts text and generates the HTML. The
//  claim is absolute, so the test is written to try to break it rather than
//  to confirm the happy path:
//
//    - every payload below is a real injection attempt, not a polite <b>
//    - the check is that the ONLY tags in the output are ones the renderer
//      wrote, which is a stronger claim than "no <script>"
//
//  A sanitizer test asks "did we remove the bad tags". This asks "was there
//  ever a tag of theirs to remove", and the answer has to be no.
//
//  No real message, person or client appears. Nothing here is logged.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert/strict");

process.env.DB_HOST = "dchat-test-no-such-host.invalid";
process.env.DB_NAME = "dchat";
process.env.DB_USER = "dchat_app_test";

const { renderBody, escapeHtml, plainText, MAX_BODY } = require("../../../src/backend_routes/utils/messages");

// The tags the renderer is allowed to produce, and nothing else may appear.
const ALLOWED = new Set([
    "p", "br", "strong", "em", "s", "code", "pre", "blockquote", "ul", "ol", "li", "a",
    // A mention, so it can be coloured. The only class the renderer writes
    // is dz-mention, and the test below holds it to that.
    "span",
]);

function tagsIn(html) {
    return [...String(html).matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)/g)].map((m) => m[1].toLowerCase());
}

function assertOnlyOurTags(html, what) {
    for (const tag of tagsIn(html)) {
        assert.ok(ALLOWED.has(tag), `${what} produced a <${tag}>, which the renderer never writes`);
    }
}

// The attributes the renderer writes, and the only ones that may appear on a
// REAL tag. Escaped text is not a tag: "&lt;img onerror=x&gt;" reads as an
// event handler to a careless regex and as four words to a browser, and the
// difference is the whole point of escaping. So this looks inside < > only.
const ALLOWED_ATTRS = new Set(["href", "target", "rel", "class"]);

function assertNoStrayAttributes(html, what) {
    for (const tag of String(html).matchAll(/<([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g)) {
        const [, name, attrs] = tag;
        for (const attr of attrs.matchAll(/([a-zA-Z-]+)\s*=/g)) {
            const key = attr[1].toLowerCase();
            assert.ok(
                ALLOWED_ATTRS.has(key),
                `${what} put ${key}= on a real <${name}>, which the renderer never writes`
            );
        }
    }
}

// ── Injection attempts ───────────────────────────────────────────────────

const ATTACKS = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<iframe src="https://example.invalid"></iframe>',
    '<svg/onload=alert(1)>',
    '<a href="javascript:alert(1)">click</a>',
    '<a href="data:text/html;base64,PHNjcmlwdD4=">click</a>',
    '<body onload=alert(1)>',
    '<div style="position:fixed;top:0">covering the page</div>',
    '<style>body{display:none}</style>',
    '<object data="x"></object>',
    '<embed src="x">',
    '<form action="https://example.invalid"><input name="p"></form>',
    '<a href="vbscript:msgbox">click</a>',
    '"><script>alert(1)</script>',
    "'><img src=x onerror=alert(1)>",
    '<<SCRIPT>alert(1);//<</SCRIPT>',
    '<scr<script>ipt>alert(1)</scr</script>ipt>',
    '<base href="https://example.invalid/">',
    '<meta http-equiv="refresh" content="0;url=https://example.invalid">',
    '<link rel="stylesheet" href="https://example.invalid/x.css">',
    '<math><mtext><script>alert(1)</script></mtext></math>',
    '<template><script>alert(1)</script></template>',
    '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
    '<textarea></textarea><script>alert(1)</script>',
];

test("no injection attempt produces a tag the renderer did not write", () => {
    for (const attack of ATTACKS) {
        const html = renderBody(attack);
        assertOnlyOurTags(html, JSON.stringify(attack));
        assertNoStrayAttributes(html, JSON.stringify(attack));
        assert.ok(!/<script/i.test(html), "a script tag survived");
        // The dangerous scheme may appear as TEXT, which is correct: somebody
        // typing it should see what they typed. What must not happen is it
        // appearing inside an href.
        assert.ok(!/<a [^>]*href="(?!https?:)/i.test(html), "a link was made to something other than http or https");
    }
});

test("an injection attempt is still readable as the text it was", () => {
    // The point is not only that it is safe. Somebody who types a tag because
    // they are talking about one should see what they typed.
    const html = renderBody("use <script> carefully");
    assert.match(html, /&lt;script&gt;/);
    assert.ok(!/<script/i.test(html));
});

test("a quote, an apostrophe and an ampersand all survive as themselves", () => {
    const html = renderBody(`Tom & Jerry's "quote"`);
    assert.match(html, /&amp;/);
    assert.match(html, /&#39;/);
    assert.match(html, /&quot;/);
    assertOnlyOurTags(html, "punctuation");
});

// ── Formatting that is supposed to work ──────────────────────────────────

test("bold, italic, strikethrough and code come out as tags", () => {
    assert.match(renderBody("**bold**"), /<strong>bold<\/strong>/);
    assert.match(renderBody("*italic*"), /<em>italic<\/em>/);
    assert.match(renderBody("_italic_"), /<em>italic<\/em>/);
    assert.match(renderBody("~~gone~~"), /<s>gone<\/s>/);
    assert.match(renderBody("`code`"), /<code>code<\/code>/);
});

test("a fenced block keeps its formatting markers as text", () => {
    const html = renderBody("```\n**not bold** and <b>not bold</b>\n```");
    assert.match(html, /<pre><code>/);
    // Inside a code block the asterisks stay visible, which is what somebody
    // pasting code expects.
    assert.match(html, /\*\*not bold\*\*/);
    assert.ok(!/<strong>/.test(html), "a code block was formatted as if it were prose");
    assertOnlyOurTags(html, "a fenced block");
});

test("lists and quotes are recognised by where a line starts", () => {
    const bullets = renderBody("- one\n- two");
    assert.match(bullets, /<ul><li>one<\/li><li>two<\/li><\/ul>/);

    const numbers = renderBody("1. one\n2. two");
    assert.match(numbers, /<ol><li>one<\/li><li>two<\/li><\/ol>/);

    const quoted = renderBody("> they said this\n> and this");
    assert.match(quoted, /<blockquote>they said this<br>and this<\/blockquote>/);
});

// ── Links ────────────────────────────────────────────────────────────────

test("http and https become links, and nothing else does", () => {
    const ok = renderBody("see https://example.invalid/page");
    assert.match(ok, /<a href="https:\/\/example\.invalid\/page" target="_blank" rel="noopener noreferrer nofollow">/);

    // An ordinary query string with two parameters stays whole.
    const query = renderBody("https://example.invalid/s?a=1&b=2");
    assert.equal(query.match(/href="([^"]*)"/)[1], "https://example.invalid/s?a=1&amp;b=2");

    for (const scheme of ["javascript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "ftp://example.invalid"]) {
        const html = renderBody(`go to ${scheme}`);
        assert.ok(!/<a /.test(html), `${scheme} was turned into a link`);
    }
});

test("a link cannot carry an attribute out of its own href", () => {
    // The URL is matched out of text that has already been escaped, so a
    // quote in the typed text cannot close the attribute.
    const html = renderBody('https://example.invalid/a"onmouseover="alert(1)');
    assertOnlyOurTags(html, "a link with a quote in it");
    assertNoStrayAttributes(html, "a link with a quote in it");

    // The href stops at the quote, so it points where the person typed and
    // not at the rest of the line.
    const href = html.match(/href="([^"]*)"/)[1];
    assert.equal(href, "https://example.invalid/a");
    assert.ok(!href.includes("onmouseover"), "the href swallowed the rest of the line");
});

// ── The plain copy ───────────────────────────────────────────────────────

test("the stored text is what was typed, not the HTML", () => {
    const typed = "**bold** and <script>";
    assert.equal(plainText(typed), typed);
    // Search reads this one, so it must not contain tags the renderer added
    // or escapes it did.
    assert.ok(!plainText(typed).includes("&lt;"));
});

test("escaping is complete, in one place", () => {
    assert.equal(escapeHtml(`<>&"'`), "&lt;&gt;&amp;&quot;&#39;");
});

test("empty and whitespace-only text render to nothing", () => {
    assert.equal(renderBody(""), "");
    assert.equal(renderBody("   \n  \n "), "");
});

test("the length limit is a real number the routes can quote", () => {
    assert.equal(typeof MAX_BODY, "number");
    assert.ok(MAX_BODY > 1000 && MAX_BODY <= 100000);
    // A long message still renders rather than throwing: refusing it is the
    // route's job, and the renderer must not be the thing that breaks first.
    const long = "a".repeat(MAX_BODY);
    assert.ok(renderBody(long).length > MAX_BODY);
});

// ── Mentions ─────────────────────────────────────────────────────────────

test("a mention is marked so it can be coloured", () => {
    const html = renderBody("@Rajinesh can you take the last 6?");
    assert.match(html, /<span class="dz-mention">@Rajinesh<\/span>/);
    assertOnlyOurTags(html, "a mention");
    assertNoStrayAttributes(html, "a mention");
});

test("the only class the renderer ever writes is dz-mention", () => {
    for (const text of [...ATTACKS, "@here @channel @a.b_c-d", "**@bold** `@code`"]) {
        const html = renderBody(text);
        for (const found of html.matchAll(/class="([^"]*)"/g)) {
            assert.equal(found[1], "dz-mention", `an unexpected class appeared for: ${text}`);
        }
    }
});

test("an email address is not turned into a mention", () => {
    const html = renderBody("mail me at neeha@dolluzcorp.invalid");
    assert.ok(!/dz-mention/.test(html), "an email address was coloured as a mention");
});

test("an @ inside a link stays inside the link", () => {
    const html = renderBody("see https://example.invalid/u/@neeha");
    assert.ok(!/dz-mention/.test(html), "part of a URL was coloured as a mention");
    assert.match(html, /href="https:\/\/example\.invalid\/u\/@neeha"/);
});
