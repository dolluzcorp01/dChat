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
//  FULLTEXT, IN BOOLEAN MODE, over message.body_text, which handover 012
//  indexed for this. Two things that follow from MySQL's defaults and are
//  worth knowing rather than discovering:
//    - innodb_ft_min_token_size is 3, so a one or two letter word finds
//      nothing. Said on the screen rather than returning a silent nothing.
//    - the index is on the TEXT somebody typed, not on the generated HTML,
//      so a search for a word next to an asterisk still finds it.
//
//  WHAT IS NOT SEARCHED, and the screen says so: files, because there are
//  none yet, and people, which is a different list and is filtered in the
//  browser from what the sidebar already has.
//
//  NOTHING IS LOGGED. Not the query, not the hits, not the counts. A search
//  term in this app can be a patient's name.
// ============================================================================

const express = require("express");
const { rateLimit } = require("express-rate-limit");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const conv = require("./utils/conversations");
const dadmin = require("../../server/auth/dadmin");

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
    const words = String(raw || "")
        .replace(/[+\-><()~*"@]/g, " ")
        .split(/\s+/)
        .map((w) => w.trim())
        .filter((w) => w.length >= MIN_WORD)
        .slice(0, 8);

    if (!words.length) return null;
    const last = words.length - 1;
    return words.map((w, i) => (i === last ? `+${w}*` : `+${w}`)).join(" ");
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

// ── GET /messages?q= ─────────────────────────────────────────────────────
router.get("/messages", searchLimiter, async (req, res) => {
    const raw = String(req.query.q || "").slice(0, 200);
    const words = raw.split(/\s+/).filter((w) => w.length >= MIN_WORD);
    const boolean = booleanQuery(raw);

    if (!boolean) {
        return res.json({
            results: [],
            // Said rather than returning an empty list, because "no results"
            // and "that word is too short to be indexed" look identical and
            // mean completely different things.
            note: raw.trim()
                ? `Search needs a word of at least ${MIN_WORD} letters.`
                : "",
        });
    }

    try {
        const rooms = await conv.listConversations(req.actor, req.teams);
        if (!rooms.length) return res.json({ results: [], note: "" });

        const wanted = Number(req.query.conversation_id);
        const allowed = rooms
            .map((r) => Number(r.conversation_id))
            .filter((id) => !Number.isInteger(wanted) || id === wanted);

        if (!allowed.length) return res.json({ results: [], note: "" });

        const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);

        const rows = await q(
            `SELECT m.message_id, m.conversation_id, m.sender_key, m.body_text,
                    m.created_time,
                    MATCH(m.body_text) AGAINST (? IN BOOLEAN MODE) AS score
               FROM message m
              WHERE m.conversation_id IN (?)
                AND m.deleted_time IS NULL
                AND MATCH(m.body_text) AGAINST (? IN BOOLEAN MODE)
              ORDER BY score DESC, m.message_id DESC
              LIMIT ${limit}`,
            [boolean, allowed, boolean]
        );

        if (!rows.length) return res.json({ results: [], note: "" });

        // Names, for the sender and for the room the hit is in. One pass
        // over the two directories rather than one per hit.
        const byRoom = new Map(rooms.map((r) => [Number(r.conversation_id), r]));
        const senders = [...new Set(rows.map((r) => r.sender_key))]
            .map((key) => ({ member_key: key, ...(conv.splitMemberKey(key) || {}) }))
            .filter((x) => x.member_type);

        const staff = senders.some((x) => x.member_type === "employee")
            ? await dadmin.listActiveEmployees()
            : [];
        const byEmp = new Map(staff.map((p) => [p.emp_id, p]));

        const userIds = senders
            .filter((x) => x.member_type === "client_user")
            .map((x) => Number(x.client_user_id));
        const users = userIds.length
            ? await q(
                `SELECT client_user_id, first_name, last_name, email
                   FROM client_user WHERE client_user_id IN (?) AND deleted_time IS NULL`,
                [userIds]
            )
            : [];
        const byUser = new Map(users.map((u) => [Number(u.client_user_id), u]));

        const nameOf = (key) => {
            const parts = conv.splitMemberKey(key);
            if (!parts) return key;
            if (parts.member_type === "employee") {
                const person = byEmp.get(parts.emp_id);
                return person ? person.name : parts.emp_id;
            }
            const user = byUser.get(Number(parts.client_user_id));
            return user
                ? (`${user.first_name || ""} ${user.last_name || ""}`.trim() || user.email)
                : "Former member";
        };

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
