// ============================================================================
//  PASTED RICH TEXT, TURNED INTO THE SHORTCUTS THE SERVER UNDERSTANDS.
//
//  WHY THIS EXISTS. The server refuses HTML: it takes text and generates the
//  HTML itself, which is the decision at the top of
//  src/backend_routes/utils/messages.js and the reason dChat cannot be fooled
//  into storing somebody else's markup. The cost of that decision landed here:
//  somebody pasting a formatted paragraph out of Word or Outlook would have
//  watched their bold and their bullets disappear.
//
//  So the conversion happens in the composer, before anything is sent. Bold
//  becomes **bold**, a bullet list becomes lines starting with "- ", a link
//  becomes its address. The person sees the shortcuts appear in the box, can
//  edit them, and sends text. The server's answer to HTML is still no.
//
//  THIS IS NOT A SANITIZER AND MUST NEVER BE MISTAKEN FOR ONE. It never
//  renders the pasted HTML and never puts it in the document: DOMParser with
//  text/html builds an inert tree, scripts in it do not run, and img and
//  iframe elements in it fetch nothing. What comes out is plain text with
//  markdown punctuation, which then goes through the same escaping as
//  anything typed by hand. Even if this function were wrong, the worst it
//  could produce is text.
//
//  WHAT IT DELIBERATELY DROPS: colours, fonts, sizes, alignment, images,
//  tables as tables, and anything Word adds for its own purposes. dChat has
//  no way to show them and a composer that pretended otherwise would lie
//  about what was going to be sent.
// ============================================================================

// Elements whose content is a block: a line of its own, with a blank line
// after it where the format calls for one.
const BLOCKS = new Set([
    "p", "div", "section", "article", "header", "footer", "tr", "table",
    "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "ul", "ol", "li",
]);

// Dropped outright, content and all. A style or script element's text is not
// something anybody meant to paste.
const DROPPED = new Set(["script", "style", "noscript", "head", "meta", "link", "title", "img", "svg", "object", "embed", "iframe"]);

const isBold = (el) => {
    const weight = (el.style && el.style.fontWeight) || "";
    if (/^(bold|bolder|[6-9]00)$/.test(weight)) return true;
    return ["b", "strong", "th"].includes(el.tagName.toLowerCase());
};

const isItalic = (el) => {
    const style = (el.style && el.style.fontStyle) || "";
    if (style === "italic" || style === "oblique") return true;
    return ["i", "em"].includes(el.tagName.toLowerCase());
};

const isStruck = (el) => {
    const deco = (el.style && el.style.textDecoration) || "";
    if (/line-through/.test(deco)) return true;
    return ["s", "strike", "del"].includes(el.tagName.toLowerCase());
};

// Wrap, but only around something there is to wrap. Word emits empty bold
// spans by the dozen, and "****" in the box reads as a mistake.
function wrap(text, marker) {
    const inner = text.trim();
    if (!inner) return text;
    // Already wrapped in the same marker, which happens with Word's nested
    // <b><span style="font-weight:bold"> pairs. Wrapping twice gives
    // "****word****", which renders as literal asterisks.
    if (inner.startsWith(marker) && inner.endsWith(marker)) return text;
    const leading = text.slice(0, text.length - text.trimStart().length);
    const trailing = text.slice(text.trimEnd().length);
    return `${leading}${marker}${inner}${marker}${trailing}`;
}

function convertNode(node, context) {
    // A text node. Word puts non-breaking spaces everywhere; they are spaces.
    if (node.nodeType === 3) {
        return String(node.nodeValue || "").replace(/ /g, " ");
    }
    if (node.nodeType !== 1) return "";

    const tag = node.tagName.toLowerCase();
    if (DROPPED.has(tag)) return "";

    if (tag === "br") return "\n";

    // Code is taken verbatim, with no inner conversion at all: formatting
    // markers inside code are part of the code.
    if (tag === "pre") {
        const code = node.textContent.replace(/ /g, " ").replace(/\s+$/, "");
        return code ? `\n\`\`\`\n${code}\n\`\`\`\n` : "";
    }
    if (tag === "code" && !context.inPre) {
        const code = node.textContent.replace(/ /g, " ").trim();
        return code ? `\`${code}\`` : "";
    }

    const kids = () =>
        Array.from(node.childNodes).map((child) => convertNode(child, context)).join("");

    if (tag === "a") {
        const text = kids().trim();
        const href = String(node.getAttribute("href") || "").trim();
        // http and https only, matching what the server will turn into a link
        // anyway. A mailto or a Word-internal bookmark becomes its text.
        if (!/^https?:\/\//i.test(href)) return text;
        // When the text already IS the address, one copy is enough.
        if (!text || text === href) return href;
        return `${text} (${href})`;
    }

    if (tag === "li") {
        const marker = context.listType === "ol" ? `${context.counter}. ` : "- ";
        if (context.listType === "ol") context.counter += 1;
        // A list inside a list is flattened to one level. dChat renders one,
        // and a nested bullet that silently became a top-level one is better
        // than indentation the reader will never see.
        const text = kids().trim().replace(/\n+/g, " ");
        return text ? `${marker}${text}\n` : "";
    }

    if (tag === "ul" || tag === "ol") {
        const was = { listType: context.listType, counter: context.counter };
        context.listType = tag;
        context.counter = 1;
        const text = kids();
        context.listType = was.listType;
        context.counter = was.counter;
        return `\n${text}\n`;
    }

    if (tag === "blockquote") {
        const text = kids().trim();
        if (!text) return "";
        return `\n${text.split("\n").map((line) => `> ${line}`).join("\n")}\n`;
    }

    if (/^h[1-6]$/.test(tag)) {
        const text = kids().trim();
        // dChat has no headings. Bold is the honest nearest thing, and it is
        // what the reader would have seen anyway.
        return text ? `\n**${text}**\n` : "";
    }

    let text = kids();

    // The three inline marks. Checked by tag AND by inline style, because
    // Word and Outlook mostly use the style and almost never the tag.
    if (isBold(node)) text = wrap(text, "**");
    if (isItalic(node)) text = wrap(text, "*");
    if (isStruck(node)) text = wrap(text, "~~");

    if (BLOCKS.has(tag)) {
        const inner = text.replace(/^\n+|\n+$/g, "");
        return inner ? `\n${inner}\n` : "";
    }

    return text;
}

// The whole job. Pass the text/html flavour of a paste; get back text.
export function htmlToMarkdown(html) {
    if (!html || typeof html !== "string") return "";

    let doc;
    try {
        // Inert. Nothing in here is attached to the page, nothing runs and
        // nothing is fetched.
        doc = new DOMParser().parseFromString(html, "text/html");
    } catch (e) {
        return "";
    }
    if (!doc || !doc.body) return "";

    const text = convertNode(doc.body, { listType: null, counter: 1, inPre: false });

    return text
        // Word puts a space before every line break and three blank lines
        // between paragraphs.
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
}

// Does this paste carry formatting worth converting, or is it plain text that
// happens to have arrived as HTML?
//
// THE QUESTION HAS TO BE ASKED OF THE MARKUP, NOT OF THE RESULT. Comparing
// the conversion against the plain flavour looks like the obvious test and is
// wrong in both directions: "a **bold** word" and "a bold word" differ by two
// asterisks, and so does a plain paste that the conversion wrapped in fences.
// One of those should keep its markers and the other should not, and the
// strings cannot tell them apart. The markup can.
//
// `pre` counts only when it holds a `code` element. A bare <pre> is how a
// plain editor and a terminal hand over text that has line breaks in it, and
// wrapping that in a code fence is a decision nobody asked for. <pre><code>
// is how a web page marks up real code.
function hasFormatting(doc) {
    const marks = "b, strong, i, em, s, strike, del, code, ul, ol, li, blockquote, h1, h2, h3, h4, h5, h6";
    if (doc.body.querySelector(marks)) return true;
    if (doc.body.querySelector("pre code")) return true;
    if (doc.body.querySelector('a[href^="http://"], a[href^="https://"]')) return true;

    // Word and Outlook mostly carry the formatting in a style attribute
    // rather than in a tag, so a document with no mark elements at all can
    // still be full of bold.
    for (const el of doc.body.querySelectorAll("[style]")) {
        if (isBold(el) || isItalic(el) || isStruck(el)) return true;
    }
    return false;
}

// What the composer actually calls. Returns the text to put in the box.
export function pastedText({ html, plain }) {
    const text = String(plain || "");
    if (!html) return text;

    let doc;
    try {
        doc = new DOMParser().parseFromString(html, "text/html");
    } catch (e) {
        return text;
    }
    if (!doc || !doc.body || !hasFormatting(doc)) return text;

    const converted = htmlToMarkdown(html);
    return converted || text;
}

export default pastedText;
