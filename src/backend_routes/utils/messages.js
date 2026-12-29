// ============================================================================
//  MESSAGE TEXT: how it is stored, and how it becomes safe HTML.
//
//  THE DECISION THIS FILE IS BUILT ON, AND IT IS A DEPARTURE FROM v6.
//  v6 says: rich text, and sanitize all HTML with DOMPurify on output. That
//  means the browser sends HTML, the server stores somebody else's HTML, and
//  everything afterwards depends on the sanitizer being right every time it
//  runs. dChat will hold messages written by people outside the company, in
//  an app being built HIPAA-ready, so the cost of the sanitizer being wrong
//  once is the highest in the suite.
//
//  So the server does not accept HTML AT ALL. It accepts text, and it
//  generates the HTML itself:
//
//      body_text  - exactly what the person typed. The source of truth, and
//                   what search reads.
//      body_html  - produced here, from that text, by escaping it first and
//                   then adding only the tags this file writes.
//
//  There is no path by which a tag from a request reaches the database or a
//  reader's browser. A sanitizer decides which of somebody else's tags to
//  keep, and can be wrong; this never has anybody else's tags to keep. The
//  formatting people actually use - bold, italic, code, quotes, lists, links
//  - all still work, through the markdown shortcuts v6 asks for anyway.
//
//  If rich paste from Word is wanted later, it is the FRONT END's job to turn
//  that paste into these shortcuts before sending. The server's answer stays
//  no.
//
//  LINKS ARE http AND https ONLY, and they carry rel="noopener noreferrer
//  nofollow" and target="_blank". javascript:, data: and vbscript: are not
//  refused by a filter here, they are simply never matched: a URL has to
//  look like http:// or https:// to become a link at all, and anything else
//  stays as the text the person typed.
//
//  NOTHING IN THIS FILE LOGS A MESSAGE BODY. Not on an error, not on a
//  truncation, not at any length. CLAUDE.md: logs never contain message text.
// ============================================================================

const getDBConnection = require("../../../config/db");
const conv = require("./conversations");

const db = () => getDBConnection(process.env.DB_NAME);

const settings = require("./settings");

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// Long enough for anything anybody types into a chat box, short enough that
// a single message cannot be used to fill a disk. A paste over this is
// refused with the length said out loud, never silently cut: a message that
// lost its second half without saying so is worse than one that was refused.
//
// THIS IS THE FLOOR, NOT THE LIMIT. The limit an admin sets lives in the
// `message_max_chars` setting and is read by maxBody() below. This number
// is what the app ships with and what it falls back to when the setting
// cannot be read, and it is still exported because the renderer's own
// tests measure against a fixed number.
const MAX_BODY = 8000;

// The limit in force right now. ASYNC, because it reads a setting, which
// is why the two routes that check a length await it. Ten second cache in
// the settings helper, so this is not a query per message.
async function maxBody() {
    return settings.messageMaxChars();
}

// ── Escaping ─────────────────────────────────────────────────────────────
// First and unconditionally, before any tag is added. Every later step in
// this file appends tags to text that has already been through here, so
// there is no ordering in which a < from a person survives as a <.
function escapeHtml(text) {
    return String(text)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

// ── The renderer ─────────────────────────────────────────────────────────
// Text in, HTML out. The only tags that can appear in the result are the
// ones written literally below.
//
// Code comes out first and goes back last, so formatting markers inside a
// code block stay visible as themselves. That is what somebody pasting code
// expects, and it is also why the inline pass cannot be run over the whole
// string in one go.
function renderBody(text) {
    const safe = escapeHtml(String(text).replace(/\r\n/g, "\n")).trim();
    if (!safe) return "";

    const kept = [];
    const keep = (html) => {
        kept.push(html);
        // A placeholder that cannot be typed: the text was escaped above, so
        // a person's own \u0000 is impossible here.
        return `\u0000${kept.length - 1}\u0000`;
    };

    // Fenced blocks first, then inline code. The language tag, if any, is
    // dropped rather than put in a class, because a class attribute built
    // from a request is a thing to avoid when nothing needs it.
    let out = safe
        .replace(/```[^\n]*\n([\s\S]*?)```/g, (m, code) => keep(`<pre><code>${code.replace(/\n$/, "")}</code></pre>`))
        .replace(/```([\s\S]*?)```/g, (m, code) => keep(`<pre><code>${code}</code></pre>`))
        .replace(/`([^`\n]+)`/g, (m, code) => keep(`<code>${code}</code>`));

    // Lines, so quotes and lists can be recognised by where they start.
    const lines = out.split("\n");
    const blocks = [];
    let list = null;          // 'ul' or 'ol' while one is open
    let quote = [];

    const closeList = () => {
        if (list) { blocks.push(`</${list}>`); list = null; }
    };
    const closeQuote = () => {
        if (quote.length) {
            blocks.push(`<blockquote>${quote.join("<br>")}</blockquote>`);
            quote = [];
        }
    };

    for (const raw of lines) {
        const line = raw.trimEnd();

        const bullet = line.match(/^\s*[-*]\s+(.+)$/);
        const numbered = line.match(/^\s*\d+[.)]\s+(.+)$/);
        const quoted = line.match(/^\s*&gt;\s?(.*)$/);   // escaped '>' by now

        if (quoted) {
            closeList();
            quote.push(inline(quoted[1]));
            continue;
        }
        closeQuote();

        if (bullet) {
            if (list !== "ul") { closeList(); blocks.push("<ul>"); list = "ul"; }
            blocks.push(`<li>${inline(bullet[1])}</li>`);
            continue;
        }
        if (numbered) {
            if (list !== "ol") { closeList(); blocks.push("<ol>"); list = "ol"; }
            blocks.push(`<li>${inline(numbered[1])}</li>`);
            continue;
        }

        closeList();
        blocks.push(line ? `<p>${inline(line)}</p>` : "");
    }
    closeQuote();
    closeList();

    out = blocks.filter(Boolean).join("");

    // Code back in, last, so nothing above reformatted it.
    out = out.replace(/\u0000(\d+)\u0000/g, (m, i) => kept[Number(i)] ?? "");

    return out;
}

// Bold, italic and links, inside one line. Runs on already-escaped text.
function inline(text) {
    return String(text)
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>")
        .replace(/(^|[\s(])_([^_\n]+)_/g, "$1<em>$2</em>")
        .replace(/~~([^~]+)~~/g, "<s>$1</s>")
        // http and https only, and the href is the matched text itself,
        // which has already been escaped. A scheme that is not one of these
        // two is never matched, so it stays as plain text.
        //
        // The match stops at a quote ENTITY as well as at a raw quote. By
        // this point a typed " is already &quot;, which holds no raw quote
        // and so cannot break out of the attribute - but without this the
        // href would swallow the rest of the line and point somewhere
        // nobody typed. &amp; is deliberately NOT a stopping point, because
        // a query string with two parameters in it is an ordinary link.
        .replace(
            /\bhttps?:\/\/[^\s<>"']{2,500}/g,
            (match) => {
                const url = match.split(/&quot;|&#39;/)[0];
                if (url.length < 11) return match;      // nothing left after the scheme
                const rest = match.slice(url.length);
                return `<a href="${url}" target="_blank" rel="noopener noreferrer nofollow">${url}</a>${rest}`;
            }
        )
        // A mention, so it can be the orange the F1 screen shows. LAST, and
        // only at the start of a word, which is what keeps it off the two
        // things that also contain an @: an email address, where the @ has a
        // letter in front of it, and a link, where it has a slash.
        //
        // IT MARKS, IT DOES NOT RESOLVE. Whether somebody was really
        // mentioned is message_mention, written by the server from the
        // membership of the room. This is the colour, and colouring a name
        // nobody can be notified at is a cosmetic mistake rather than a
        // privacy one.
        .replace(
            /(^|[\s(])@([A-Za-z0-9][A-Za-z0-9._-]{0,39})/g,
            '$1<span class="dz-mention">@$2</span>'
        );
}

// What search reads and what a notification counts without quoting. The
// person's own text, with the formatting markers left in: they are part of
// what was typed, and stripping them would mean a search for a word next to
// an asterisk could not find it.
function plainText(text) {
    return String(text).replace(/\r\n/g, "\n").trim();
}

// ── Reading one message, in scope ────────────────────────────────────────
// The same wall as a conversation, reached through the conversation. A
// message id is a number somebody can count upwards through, so this is the
// only way any route in dChat gets from an id to a row.
//
// Returns null for out of scope, deleted, or absent, which the routes answer
// as the same "not found" for the reason in utils/conversations.js.
async function loadMessage(messageId, actor, teams) {
    const id = Number(messageId);
    if (!Number.isInteger(id) || id <= 0) return null;

    const rows = await q(
        `SELECT m.message_id, m.conversation_id, m.sender_type, m.sender_emp_id,
                m.sender_client_user_id, m.sender_key, m.kind, m.body_text,
                m.body_html, m.parent_message_id, m.reply_count,
                m.attachment_count, m.forwarded_from_id, m.client_nonce,
                m.created_time, m.edited_time, m.deleted_time, m.deleted_by,
                m.ticket_id
           FROM message m
          WHERE m.message_id = ?
          LIMIT 1`,
        [id]
    );
    const message = rows[0];
    if (!message) return null;

    // The conversation check is the access check. It is done second and it
    // is not optional: without it this function would be a way to read any
    // message in the database by id.
    const conversation = await conv.loadConversation(message.conversation_id, actor, teams);
    if (!conversation) return null;

    return { message, conversation };
}

// Who hears about a message. The conversation's live members, read from the
// database, never from the request.
const audienceOf = (conversationId) =>
    conv.memberKeysOf(conversationId).then((rows) => rows.map((r) => r.member_key));

module.exports = {
    MAX_BODY,
    maxBody,
    escapeHtml,
    renderBody,
    plainText,
    loadMessage,
    audienceOf,
};
