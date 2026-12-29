// ============================================================================
//  FILES. Mounted at /api/v1/files, behind verifyJWT.
//
//  EVERYTHING SHARED IN THE CHATS THIS PERSON IS IN, and nothing else. The
//  wall is built the same way as search builds it: the conversations the
//  viewer may read are worked out first, by the same helper the sidebar
//  uses, and the query is restricted to those ids. A file in another team
//  is not hidden from the list, it is not in the list; it cannot be counted,
//  paged past, or found by typing its name.
//
//  ONLY FILES THAT WERE ACTUALLY SENT. A file sitting in somebody's
//  composer has no message yet and does not belong to the conversation, so
//  it is not here. Nor is a file whose message was deleted: deleting a
//  message takes its files with it, and this page must agree with that
//  rather than quietly keep a copy on a different screen.
//
//  THIS ROUTE HANDS OUT NO BYTES. It lists rows. Opening or downloading one
//  goes through the same signed link as a file in a chat does, which checks
//  the conversation again at that moment, so a person removed from a team
//  between loading this page and clicking Download gets nothing.
//
//  PAGING IS BY ID, NOT BY OFFSET. Files arrive while somebody is reading,
//  and an OFFSET page would show them a row twice or skip one. The cursor
//  is the last attachment id seen, which cannot drift.
//
//  NOTHING IS LOGGED: not the search, not the names, not the counts. A file
//  name in this app can be a patient's name.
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

const listLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 180,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { message: "Too many requests. Give it a moment." },
});

router.use(verifyJWT);

const PAGE = 40;
const MAX_PAGE = 100;

// The words somebody typed, for a name search. The same shape as the
// message search uses, so "report 2024" finds a file with both in its name
// whichever order they are in.
function wordsOf(raw) {
    return String(raw || "")
        .replace(/[%_\\]/g, " ")
        .split(/\s+/)
        .map((w) => w.trim())
        .filter(Boolean)
        .slice(0, 6);
}

const likeTerm = (word) => `%${String(word).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// What the buttons at the top of the page mean, in SQL. Written as
// fixed strings rather than built from the request, so the only thing the
// request chooses is which of the three.
// NAMED "type", NOT "kind". A query parameter called kind is banned
// across this repository by a boundary test, because "kind" is how a
// PERSON is described here (employee or client) and a role read out of the
// address bar is the one piece of scaffolding that must never come back.
// This is about files, so it is called what it filters.
const TYPES = {
    all: "",
    images: " AND a.mime_type LIKE 'image/%'",
    documents: " AND a.mime_type NOT LIKE 'image/%' AND a.mime_type NOT LIKE 'audio/%'",
    voice: " AND a.mime_type LIKE 'audio/%'",
};

function present(row, nameOf, rooms, dmNames) {
    const room = rooms.get(Number(row.conversation_id));
    return {
        attachment_id: Number(row.attachment_id),
        message_id: Number(row.message_id),
        conversation_id: Number(row.conversation_id),
        conversation_name: (room && room.name)
            || dmNames.get(Number(row.conversation_id))
            || null,
        conversation_kind: room ? room.kind : null,
        name: row.original_name,
        mime_type: row.mime_type,
        size_bytes: Number(row.size_bytes),
        width_px: row.width_px === null ? null : Number(row.width_px),
        height_px: row.height_px === null ? null : Number(row.height_px),
        duration_ms: row.duration_ms === null ? null : Number(row.duration_ms),
        is_image: String(row.mime_type || "").startsWith("image/"),
        scan_status: row.scan_status,
        created_time: row.created_time,
        sender: {
            member_key: row.sender_key,
            name: nameOf(row.sender_key),
        },
    };
}

// ── GET / ────────────────────────────────────────────────────────────────
// ?q= name words   ?type=all|images|documents|voice   ?conversation_id=
// ?before= attachment id   ?limit=
router.get("/", listLimiter, async (req, res) => {
    try {
        const rooms = await conv.listConversations(req.actor, req.teams);
        const byRoom = new Map(rooms.map((r) => [Number(r.conversation_id), r]));

        // The one conversation asked for, if it is one of theirs. An id
        // that is not gives an empty list, the same answer as a
        // conversation with no files, because the two must not be
        // distinguishable from out here.
        const wanted = Number(req.query.conversation_id);
        const allowed = [...byRoom.keys()]
            .filter((id) => !Number.isInteger(wanted) || id === wanted);

        const typeAsked = String(req.query.type || "all").toLowerCase();
        const type = Object.prototype.hasOwnProperty.call(TYPES, typeAsked) ? typeAsked : "all";

        const asked = Number(req.query.limit);
        const limit = Math.min(Math.max(asked || PAGE, 1), MAX_PAGE);

        if (!allowed.length) {
            return res.json({ files: [], has_more: false, next_before: null, type });
        }

        const words = wordsOf(req.query.q);
        const before = Number(req.query.before);

        const where = [
            "a.conversation_id IN (?)",
            "a.message_id IS NOT NULL",
            "a.deleted_time IS NULL",
            "m.deleted_time IS NULL",
            // A VOICE NOTE IS NOT A FILE ON THIS PAGE. It is part of a
            // conversation, it has no name anybody chose, and a Files
            // screen full of "voice-note.webm" would bury the documents
            // this page exists to find. It is still an attachment and
            // still reachable through the message it belongs to.
            "a.is_voice = 0",
        ];
        const params = [allowed];

        if (Number.isInteger(before) && before > 0) {
            where.push("a.attachment_id < ?");
            params.push(before);
        }
        for (const word of words) {
            where.push("a.original_name LIKE ? ESCAPE '\\\\'");
            params.push(likeTerm(word));
        }

        // One more than asked for, which is how the page knows whether to
        // offer "Show more" without counting the whole table.
        const rows = await q(
            `SELECT a.attachment_id, a.message_id, a.conversation_id, a.original_name,
                    a.mime_type, a.size_bytes, a.width_px, a.height_px, a.duration_ms,
                    a.scan_status, a.created_time, m.sender_key
               FROM message_attachment a
               JOIN message m ON m.message_id = a.message_id
              WHERE ${where.join(" AND ")}${TYPES[type]}
              ORDER BY a.attachment_id DESC
              LIMIT ${limit + 1}`,
            params
        );

        const page = rows.slice(0, limit);

        // A DM HAS NO NAME OF ITS OWN, it has the other person in it. The
        // sidebar works that out from the members it already holds; this
        // page has to ask, or every one to one chat on the screen would
        // read "Direct message" and a file would say nothing about where
        // it came from. One query for the page, and only when a DM is on
        // it.
        const dmRooms = [...new Set(page
            .map((r) => Number(r.conversation_id))
            .filter((id) => {
                const room = byRoom.get(id);
                return room && !room.name && room.kind === "dm";
            }))];
        const dmMembers = dmRooms.length ? await conv.memberKeysOfMany(dmRooms) : new Map();

        const nameOf = await namerFor([
            ...page.map((r) => r.sender_key),
            ...[...dmMembers.values()].flat().map((m) => m.member_key),
        ]);

        const me = conv.memberKeyOf(req.actor);
        const dmNames = new Map();
        for (const [id, members] of dmMembers) {
            const others = members.filter((m) => m.member_key !== me);
            if (others.length) dmNames.set(Number(id), others.map((m) => nameOf(m.member_key)).join(", "));
        }

        res.json({
            files: page.map((row) => present(row, nameOf, byRoom, dmNames)),
            has_more: rows.length > limit,
            next_before: page.length ? Number(page[page.length - 1].attachment_id) : null,
            type,
        });
    } catch (e) {
        console.error("file list failed:", e.code || e.message);
        res.status(503).json({ message: "Could not load files just now. Try again shortly." });
    }
});

module.exports = router;
module.exports.wordsOf = wordsOf;
module.exports.TYPES = TYPES;
