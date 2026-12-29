// ============================================================================
//  SEARCH. Mounted at /api/v1/search, behind verifyJWT.
//
//  THE WALL IS BUILT FIRST AND THE SEARCH RUNS INSIDE IT. The list of
//  conversations this person may read is worked out by utils/conversations,
//  exactly as the sidebar does, and the query is then restricted to those
//  ids. The alternative - search everything, then filter the hits - is the
//  same shape of bug as a SELECT with the WHERE clause in the wrong place:
//  it works until a hit count, a highlight or an "approximately" leaks the
//  existence of a message nobody was allowed to see. Here a message outside
//  the wall is not found, not hidden.
//
//  A CLIENT SEARCHES THEIR OWN TEAM AND NOTHING ELSE, and that falls out of
//  the same line: their conversation list is their team's.
//
//  TWO WAYS OF SEARCHING, AND THE SHORT WORD DECIDES WHICH. FULLTEXT in
//  boolean mode over message.body_text, which handover 012 indexed for
//  this, is the fast one and the one used nearly always. But MySQL's
//  innodb_ft_min_token_size is 3, so the index does not contain a one or
//  two letter word at all: searching "hi pa" against it finds nothing, for
//  ever, however many messages say "hi pa". So when ANY word somebody typed
//  is shorter than that, the whole search falls back to LIKE over the same
//  plain text. It is a table scan inside the wall, which is why it is
//  capped and ordered newest first rather than by relevance, and why it is
//  the fallback and not the rule.
//
//  The index is on the TEXT somebody typed, not on the generated HTML, so a
//  search for a word next to an asterisk still finds it either way.
//
//  THIS SEARCHES MESSAGES. File names are searched by /api/v1/files, which
//  the same box asks at the same moment and shows under its own heading:
//  two lists because they are paged, capped and ordered differently, and
//  because the Files screen asks that very question with a bigger limit.
//  People are not searched here either; that list is already in the
//  browser and is filtered there.
//
//  NOTHING IS LOGGED. Not the query, not the hits, not the counts. A search
//  term in this app can be a patient's name.
// ============================================================================

const express = require("express");
const { rateLimit } = require("express-rate-limit");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const conv = require("./utils/conversations");
const { namerFor } = require("./utils/people");

const router = express.Router();

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// Searching is cheap for the person and expensive for the database. This is
// a ceiling on a loop, not on a person: two a second, sustained.
const searchLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { message: "Too many searches. Give it a moment." },
});

router.use(verifyJWT);

// The shortest word MySQL will index by default.
const MIN_WORD = 3;

// A query somebody typed, turned into something safe to hand to MATCH in
// boolean mode.
//
// EVERY OPERATOR IS STRIPPED rather than escaped. Boolean mode reads +, -,
// *, ", (, ), ~, < and > as instructions, and somebody typing a hyphenated
// name should not accidentally be excluding a word. What is left is words,
// each required, with a trailing * on the last one so the results narrow as
// they type.
function booleanQuery(raw) {
    const words = wordsOf(raw).filter((w) => w.length >= MIN_WORD);
    if (!words.length) return null;
    const last = words.length - 1;
    return words.map((w, i) => (i === last ? `+${w}*` : `+${w}`)).join(" ");
}

// The words somebody typed, with the boolean operators taken out, because
// those are MySQL's punctuation and not theirs. Used to choose the way of
// searching, to build the LIKE clauses and to centre the snippet.
function wordsOf(raw) {
    return String(raw || "")
        .replace(/[+\-><()~*"@]/g, " ")
        .split(/\s+/)
        .map((w) => w.trim())
        .filter(Boolean)
        .slice(0, 8);
}

// LIKE TAKES ITS OWN WILDCARDS, so a person searching for "100%" or for
// "a_b" must not have them read as "anything" and "any one character". They
// are escaped, with the backslash itself escaped first, and the clause says
// ESCAPE so it does not depend on the server's NO_BACKSLASH_ESCAPES setting.
function likeTerm(word) {
    return `%${String(word).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// A line of context around the hit, built from the TEXT and never from the
// stored HTML. Returning the HTML would put a link, a code block or a
// heading into a search result; returning a window of plain words is what a
// result is for.
const SNIPPET = 160;

function snippetOf(text, words) {
    const flat = String(text || "").replace(/\s+/g, " ").trim();
    if (flat.length <= SNIPPET) return flat;

    const lower = flat.toLowerCase();
    let at = -1;
    for (const w of words) {
        const found = lower.indexOf(w.toLowerCase());
        if (found >= 0 && (at < 0 || found < at)) at = found;
    }
    if (at < 0) return `${flat.slice(0, SNIPPET - 1)}\u2026`;

    const start = Math.max(0, at - 50);
    const end = Math.min(flat.length, start + SNIPPET);
    return `${start > 0 ? "\u2026" : ""}${flat.slice(start, end)}${end < flat.length ? "\u2026" : ""}`;
}

// ── The four filters on sir's search panel (F1 page 7) ───────────────────
//
// "From: anyone", "In: any chat", "Has file" and "Last 30 days". Each one
// NARROWS the wall, it never widens it: the conversation list is worked out
// first and every filter is an extra AND on top of it. A filter that named
// a person outside the wall finds nothing, which is the right answer and
// not an error.
//
// `from` is a member key, so it is compared as a string and never built
// into the SQL. `days` is a whole number of days, clamped, and turned into
// a moment on the server rather than taken from the browser: a browser that
// sent a date in the future would otherwise choose its own window.
const MAX_DAYS = 3650;

function filtersOf(query) {
    const clauses = [];
    const params = [];

    const from = String(query.from || "").trim().slice(0, 40);
    if (from) {
        clauses.push("m.sender_key = ?");
        params.push(from);
    }

    if (String(query.has_file || "") === "1") {
        clauses.push(
            "EXISTS (SELECT 1 FROM message_attachment a"
            + " WHERE a.message_id = m.message_id AND a.deleted_time IS NULL)"
        );
    }

    const days = Math.floor(Number(query.days));
    if (Number.isFinite(days) && days > 0) {
        clauses.push("m.created_time >= DATE_SUB(NOW(), INTERVAL ? DAY)");
        params.push(Math.min(days, MAX_DAYS));
    }

    return { clauses, params };
}

// ── GET /messages?q= ─────────────────────────────────────────────────────
router.get("/messages", searchLimiter, async (req, res) => {
    const raw = String(req.query.q || "").slice(0, 200);
    const words = wordsOf(raw);

    // ONE ANSWER, NEVER TWO. There used to be a note here saying a word was
    // too short to be indexed, printed beside an empty list. A person
    // reading "Nothing matches" and "Search needs 3 letters" at the same
    // time cannot tell which of the two is their answer. Now a short word
    // is searched for rather than explained away, and the only answer is
    // the list.
    const boolean = words.some((w) => w.length < MIN_WORD)
        ? null
        : booleanQuery(raw);

    if (!words.length) return res.json({ results: [], note: "" });

    try {
        const rooms = await conv.listConversations(req.actor, req.teams);
        if (!rooms.length) return res.json({ results: [], note: "" });

        const wanted = Number(req.query.conversation_id);
        const allowed = rooms
            .map((r) => Number(r.conversation_id))
            .filter((id) => !Number.isInteger(wanted) || id === wanted);

        if (!allowed.length) return res.json({ results: [], note: "" });

        const asked = Number(req.query.limit);
        const limit = Math.min(Math.max(asked || (boolean ? 20 : 50), 1), 50);

        // Built once and bound as parameters, never pasted in. The only
        // thing interpolated is the clause text this file wrote itself.
        const filters = filtersOf(req.query);
        const narrow = filters.clauses.length
            ? `AND ${filters.clauses.join(" AND ")}`
            : "";

        // Both queries are scoped by the same conversation_id IN (?) list,
        // which is the wall. Neither of them can be made to look outside it.
        const rows = boolean
            ? await q(
                `SELECT m.message_id, m.conversation_id, m.sender_key, m.body_text,
                        m.created_time,
                        MATCH(m.body_text) AGAINST (? IN BOOLEAN MODE) AS score
                   FROM message m
                  WHERE m.conversation_id IN (?)
                    AND m.deleted_time IS NULL
                    AND MATCH(m.body_text) AGAINST (? IN BOOLEAN MODE)
                    ${narrow}
                  ORDER BY score DESC, m.message_id DESC
                  LIMIT ${limit}`,
                [boolean, allowed, boolean, ...filters.params]
            )
            : await q(
                // Every word must appear, the way the boolean query requires
                // each one. No score to sort by here, so newest first, which
                // is what somebody looking for "hi pa" wants anyway.
                `SELECT m.message_id, m.conversation_id, m.sender_key, m.body_text,
                        m.created_time
                   FROM message m
                  WHERE m.conversation_id IN (?)
                    AND m.deleted_time IS NULL
                    AND ${words.map(() => "m.body_text LIKE ? ESCAPE '\\\\'").join(" AND ")}
                    ${narrow}
                  ORDER BY m.message_id DESC
                  LIMIT ${limit}`,
                [allowed, ...words.map(likeTerm), ...filters.params]
            );

        if (!rows.length) return res.json({ results: [], note: "" });

        // Names, for the sender and for the room the hit is in. One pass
        // over the two directories rather than one per hit. The same
        // helper the Files screen uses: two screens were doing this and
        // the second one is where a difference would have crept in.
        const byRoom = new Map(rooms.map((r) => [Number(r.conversation_id), r]));
        const nameOf = await namerFor(rows.map((r) => r.sender_key));

        res.json({
            results: rows.map((row) => {
                const room = byRoom.get(Number(row.conversation_id));
                return {
                    message_id: Number(row.message_id),
                    conversation_id: Number(row.conversation_id),
                    conversation_name: room ? room.name : null,
                    conversation_kind: room ? room.kind : null,
                    team_id: room ? Number(room.team_id) : null,
                    sender: {
                        member_key: row.sender_key,
                        name: nameOf(row.sender_key),
                        is_me: row.sender_key === conv.memberKeyOf(req.actor),
                    },
                    created_time: row.created_time,
                    snippet: snippetOf(row.body_text, words),
                };
            }),
            note: "",
        });
    } catch (e) {
        // The message is not in the log, and neither is the query.
        console.error("message search failed:", e.code || e.message);
        res.status(503).json({ message: "Could not search just now. Try again shortly." });
    }
});

module.exports = router;
