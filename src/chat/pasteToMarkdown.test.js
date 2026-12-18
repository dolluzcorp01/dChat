// The paste converter. Word and Outlook markup is the real test, because
// that is where it has to work: both of them wrap everything in spans with
// inline styles rather than using b and i, which is exactly the case a naive
// converter misses.
//
// It is also checked for the thing it must never become: a way to get HTML
// into a message. Everything it returns is text.

import { htmlToMarkdown, pastedText } from "./pasteToMarkdown";

describe("pasted formatting becomes the shortcuts the server understands", () => {
    test("bold and italic by tag", () => {
        expect(htmlToMarkdown("<p>a <b>bold</b> word</p>")).toBe("a **bold** word");
        expect(htmlToMarkdown("<p>an <i>italic</i> word</p>")).toBe("an *italic* word");
        expect(htmlToMarkdown("<p><strong>both</strong> and <em>this</em></p>"))
            .toBe("**both** and *this*");
    });

    test("bold and italic by inline style, which is what Word actually sends", () => {
        expect(htmlToMarkdown('<p><span style="font-weight:700">heavy</span></p>'))
            .toBe("**heavy**");
        expect(htmlToMarkdown('<p><span style="font-weight:bold">heavy</span></p>'))
            .toBe("**heavy**");
        expect(htmlToMarkdown('<p><span style="font-style:italic">leaning</span></p>'))
            .toBe("*leaning*");
        expect(htmlToMarkdown('<p><span style="text-decoration:line-through">gone</span></p>'))
            .toBe("~~gone~~");
    });

    test("Word's nested bold does not come out as four asterisks", () => {
        const word = '<b><span style="font-weight:bold">once</span></b>';
        expect(htmlToMarkdown(word)).toBe("**once**");
    });

    test("an empty bold span produces nothing, not a pair of markers", () => {
        expect(htmlToMarkdown("<p><b></b>plain</p>")).toBe("plain");
        expect(htmlToMarkdown("<p><b>   </b>plain</p>")).toBe("plain");
    });

    test("bullet and numbered lists", () => {
        expect(htmlToMarkdown("<ul><li>one</li><li>two</li></ul>"))
            .toBe("- one\n- two");
        expect(htmlToMarkdown("<ol><li>first</li><li>second</li></ol>"))
            .toBe("1. first\n2. second");
    });

    test("a quote and a heading", () => {
        expect(htmlToMarkdown("<blockquote><p>they said this</p></blockquote>"))
            .toBe("> they said this");
        expect(htmlToMarkdown("<h2>A heading</h2>")).toBe("**A heading**");
    });

    test("code keeps its own formatting markers", () => {
        const html = "<pre><code>if (**a**) return;</code></pre>";
        expect(htmlToMarkdown(html)).toBe("```\nif (**a**) return;\n```");
        expect(htmlToMarkdown("<p>use <code>npm start</code> here</p>"))
            .toBe("use `npm start` here");
    });

    test("paragraphs become blank lines, not one run-on line", () => {
        expect(htmlToMarkdown("<p>one</p><p>two</p>")).toBe("one\n\ntwo");
        expect(htmlToMarkdown("<p>one<br>two</p>")).toBe("one\ntwo");
    });

    test("non-breaking spaces and Word's extra blank lines are tidied", () => {
        expect(htmlToMarkdown("<p>a  word</p>")).toBe("a word");
        expect(htmlToMarkdown("<p>one</p><p></p><p></p><p>two</p>")).toBe("one\n\ntwo");
    });
});

describe("links", () => {
    test("an http link keeps its address", () => {
        expect(htmlToMarkdown('<a href="https://example.invalid/x">the page</a>'))
            .toBe("the page (https://example.invalid/x)");
    });

    test("a link whose text is its address is not written twice", () => {
        expect(htmlToMarkdown('<a href="https://example.invalid/x">https://example.invalid/x</a>'))
            .toBe("https://example.invalid/x");
    });

    test("anything that is not http or https keeps only its words", () => {
        for (const href of ["javascript:alert(1)", "mailto:a@b.invalid", "#bookmark", "data:text/html,x"]) {
            const out = htmlToMarkdown(`<a href="${href}">click</a>`);
            expect(out).toBe("click");
            expect(out).not.toContain(href);
        }
    });
});

describe("it produces text and only text", () => {
    const ATTACKS = [
        "<script>alert(1)</script>",
        "<p>before<script>alert(1)</script>after</p>",
        '<img src=x onerror=alert(1)>',
        '<iframe src="https://example.invalid"></iframe>',
        "<style>body{display:none}</style>",
        '<svg onload="alert(1)"></svg>',
        '<div onclick="alert(1)">text</div>',
    ];

    test("no tag survives the conversion", () => {
        for (const attack of ATTACKS) {
            const out = htmlToMarkdown(attack);
            expect(out).not.toMatch(/<[a-zA-Z/]/);
            expect(out).not.toMatch(/javascript:/i);
            expect(out).not.toMatch(/onerror|onload|onclick/i);
        }
    });

    test("a dropped element takes its content with it", () => {
        expect(htmlToMarkdown("<style>body{display:none}</style>")).toBe("");
        expect(htmlToMarkdown("<p>before<script>alert(1)</script>after</p>")).toBe("beforeafter");
    });

    test("an attribute cannot become content", () => {
        const out = htmlToMarkdown('<p title="**sneaky**">plain</p>');
        expect(out).toBe("plain");
    });
});

describe("choosing between the two flavours of a paste", () => {
    test("plain text is used when the HTML says nothing extra", () => {
        // A paste from a plain editor carries both, and the HTML one adds
        // nothing. Converting it would put fences round it for no reason.
        expect(pastedText({ html: "<pre>one\ntwo</pre>", plain: "one\ntwo" })).toBe("one\ntwo");
        expect(pastedText({ html: "<p>just words</p>", plain: "just words" })).toBe("just words");
    });

    test("the conversion is used when there is real formatting", () => {
        expect(pastedText({ html: "<p>a <b>bold</b> word</p>", plain: "a bold word" }))
            .toBe("a **bold** word");
    });

    test("with no HTML flavour at all, the plain text is passed straight through", () => {
        expect(pastedText({ html: "", plain: "just this" })).toBe("just this");
        expect(pastedText({ html: null, plain: "just this" })).toBe("just this");
    });

    test("an empty paste is empty, not a crash", () => {
        expect(pastedText({ html: "", plain: "" })).toBe("");
        expect(htmlToMarkdown("")).toBe("");
        expect(htmlToMarkdown(null)).toBe("");
        expect(htmlToMarkdown(undefined)).toBe("");
    });
});
