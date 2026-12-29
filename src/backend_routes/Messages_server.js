// ============================================================================
//  MESSAGES. Sending, reading back, editing, deleting, threads, reactions,
//  mentions, pins, saved messages, forwarding and read receipts.
//
//  TWO ROUTERS, because the two halves are reached differently:
//    byConversation  /api/v1/conversations/:id/messages   list, send, read
//    byMessage       /api/v1/messages/:id                 everything else
//  Both sit behind verifyJWT and both get from an id to a row only through
//  utils/messages.loadMessage, which gets there only through
//  utils/conversations.loadConversation. A message id is a number somebody
//  can count upwards through, so there is exactly one door and it is the
//  same door the conversation uses.
//
//  THE SERVER NEVER ACCEPTS HTML. It takes text and generates the HTML. The
//  reasoning is at the top of utils/messages.js and it is the single most
//  important decision in this file.
//
//  NO MESSAGE TEXT IS EVER LOGGED. Not in an error, not in an audit row, not
//  in the outbox. An audit row carries ids and counts; a notification says
//  only that there is something to read. CLAUDE.md, twice over.
//
//  TWO SETTINGS START BEING READ HERE and both come out of NOT_YET_IN_FORCE
//  in the same change, which is the contract utils/settings.js describes:
//  message_edit_window_hours and allow_delete_own.
//
//  A FILE IS UPLOADED BEFORE IT IS SENT. Send does not carry bytes; it
//  carries the ids of files already uploaded to THIS conversation by THIS
//  person and not yet attached to anything. Claiming them is a single
//  UPDATE with all four of those conditions in its WHERE clause, so a
//  second press, a replayed request or an id belonging to somebody else
//  claims nothing rather than being refused after the fact.
// ============================================================================

const express = require("express");
const { rateLimit } = require("express-rate-limit");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const bus = require("../../server/realtime/bus");
const { getSetting } = require("./utils/settings");
const conv = require("./utils/conversations");
const msg = require("./utils/messages");
const { namerFor } = require("./utils/people");
const attachments = require("./Attachments_server");
const fileStore = require("../../server/files/storage");

const getDb = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        getDb().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// Sending is the one route in dChat that a person hits repeatedly and fast.
// Tight enough to stop a script, loose enough that nobody typing can feel it:
// sixty a minute is a message a second, sustained, for a minute.
const sendLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { message: "You are sending too fast. Give it a moment." },
});

const NOT_FOUND = "Message not found.";
const CONV_NOT_FOUND = "Conversation not found.";

// ── Shaping ──────────────────────────────────────────────────────────────
// What the browser is told about a message. Built here rather than returning
// the row, so a column added later is not served to everybody by accident.
//
// A DELETED MESSAGE KEEPS ITS PLACE AND LOSES ITS CONTENT. The row is still
// returned, because the thread it was in has to keep its shape and "this
// message was deleted" has to be drawable. Neither body comes back: a
// deleted message must not be readable through the API that draws the
// tombstone.
function present(row, actor) {
    const mine = row.sender_key === conv.memberKeyOf(actor);
    const deleted = Boolean(row.deleted_time);

    return {
        message_id: Number(row.message_id),
        conversation_id: Number(row.conversation_id),
        sender: {
            key: row.sender_key,
            kind: row.sender_type,
            is_me: mine,
        },
        kind: row.kind,
        // Returned to its own sender only, and only so the browser can match
        // the message against the optimistic copy it drew and replace it. It
        // is the sender's own value coming back to them; to anybody else it
        // would say nothing and is left out.
        client_nonce: mine ? (row.client_nonce || null) : undefined,
        body_html: deleted ? null : row.body_html,
        body_text: deleted ? null : row.body_text,
        deleted: deleted,
        edited: Boolean(row.edited_time),
        edited_time: row.edited_time,
        parent_message_id: row.parent_message_id === null ? null : Number(row.parent_message_id),
        reply_count: Number(row.reply_count || 0),
        attachment_count: Number(row.attachment_count || 0),
        // Filled by decorate, in one query for the whole page. Undefined
        // rather than [] when nothing asked for them, so a route that does
        // not decorate does not claim a message has no files.
        attachments: row.attachments === undefined ? undefined : row.attachments,
        forwarded: Boolean(row.forwarded_from_id),
        // THE TASK CARD. A system message with a ticket_id is not a line of
        // text, it is a card: the reference, who it is for and the status,
        // with a click that opens the task. Handover 030, and sir's part 3.
        //
        // The card holds the task's ID and nothing else of its own, so it
        // can never disagree with the task it names; `ticket` below is
        // filled by decorate from the task as it stands right now.
        ticket_id: row.ticket_id === null || row.ticket_id === undefined
            ? null
            : Number(row.ticket_id),
        ticket: row.ticket === undefined ? undefined : row.ticket,
        created_time: row.created_time,
        // Filled by the list route, which reads them in one query for the
        // whole page rather than one query per message.
        reactions: row.reactions === undefined ? undefined : row.reactions,
        pinned: row.pinned === undefined ? undefined : Boolean(row.pinned),
        saved: row.saved === undefined ? undefined : Boolean(row.saved),
        mentions_me: row.mentions_me === undefined ? undefined : Boolean(row.mentions_me),
        // "Seen by 3", on your own messages only. Worked out from the read
        // pointers, filled by seenCounts below. Never sent for somebody
        // else's message: who has read what is between a person and the
        // thing they wrote, and a reader should not be able to ask the API
        // who else has caught up.
        seen_by: mine ? (row.seen_by === undefined ? undefined : Number(row.seen_by)) : undefined,
    };
}

// ── Seen by N ────────────────────────────────────────────────────────────
// ONE QUERY FOR A PAGE, not one per message. Every live member's read
// pointer comes back once, and each of the sender's own messages is counted
// against that list in memory.
//
// WHAT IT COUNTS: other live members whose pointer has reached this message.
// Not the sender, who has obviously read it, and not people who have left,
// whose having read it is no longer a fact about this room.
//
// WHY NOT message_receipt: that table is one row per message per reader, and
// at a thousand messages in a busy channel it is a thousand rows to write
// for a number that is already derivable. See the note on it in handover 012.
async function seenCounts(rows, actor, conversationId) {
    const me = conv.memberKeyOf(actor);
    const mine = rows.filter((r) => r.sender_key === me);
    if (!mine.length) return rows;

    const readers = await q(
        `SELECT member_key, last_read_message_id
           FROM conversation_member
          WHERE conversation_id = ? AND removed_time IS NULL AND member_key <> ?`,
        [Number(conversationId), me]
    );

    const pointers = readers
        .map((r) => Number(r.last_read_message_id || 0))
        .filter((n) => n > 0);

    for (const row of mine) {
        const id = Number(row.message_id);
        row.seen_by = pointers.reduce((n, upto) => (upto >= id ? n + 1 : n), 0);
    }
    return rows;
}

// Reactions, pins, saves and "did this mention me" for one page of messages,
// in four queries rather than four per message.
async function decorate(rows, actor) {
    if (!rows.length) return rows;
    const ids = rows.map((r) => Number(r.message_id));
    const me = conv.memberKeyOf(actor);

    const [reactions, pins, saves, mentions, files] = await Promise.all([
        q(`SELECT message_id, emoji, member_key FROM message_reaction
            WHERE message_id IN (?)`, [ids]),
        q(`SELECT message_id FROM message_pin
            WHERE message_id IN (?) AND unpinned_time IS NULL`, [ids]),
        q(`SELECT message_id FROM message_saved
            WHERE message_id IN (?) AND member_key = ?`, [ids, me]),
        q(`SELECT message_id, mention_key FROM message_mention
            WHERE message_id IN (?) AND mention_key IN (?, '@channel', '@here')`, [ids, me]),
        // The storage key is not selected. It is not needed to draw a file
        // and it has no business leaving the database.
        q(`SELECT attachment_id, message_id, original_name, mime_type, size_bytes,
                  width_px, height_px, duration_ms, is_voice, waveform,
                  scan_status, created_time
             FROM message_attachment
            WHERE message_id IN (?) AND deleted_time IS NULL
            ORDER BY attachment_id ASC`, [ids]),
    ]);

    const byId = new Map(rows.map((r) => [Number(r.message_id), r]));
    for (const r of rows) {
        r.reactions = [];
        r.attachments = [];
        r.pinned = false;
        r.saved = false;
        r.mentions_me = false;
    }

    // Grouped per emoji, with a count and whether this reader is in it,
    // which is what the row of little pills under a message needs.
    const grouped = new Map();
    for (const r of reactions) {
        const key = `${r.message_id}|${r.emoji}`;
        if (!grouped.has(key)) grouped.set(key, { emoji: r.emoji, count: 0, mine: false, message_id: Number(r.message_id) });
        const g = grouped.get(key);
        g.count += 1;
        if (r.member_key === me) g.mine = true;
    }
    for (const g of grouped.values()) {
        const row = byId.get(g.message_id);
        if (row) row.reactions.push({ emoji: g.emoji, count: g.count, mine: g.mine });
    }

    for (const f of files) {
        const row = byId.get(Number(f.message_id));
        // A deleted message keeps its place and loses its content, and its
        // files are part of its content.
        if (row && !row.deleted_time) row.attachments.push(attachments.present(f));
    }

    // ── WHO HAS PLAYED THE VOICE NOTES ON THIS PAGE ──────────────────────
    //
    // Asked only when there is a recording on the page, and asked once for
    // all of them: a list that asked per bubble would ask forty times to
    // draw one line. Without this a reload would forget every played tick,
    // and the sender would see "Not played yet" under a note somebody had
    // listened to an hour ago.
    const voices = files.filter((f) => f.is_voice).map((f) => Number(f.attachment_id));
    if (voices.length) {
        const heard = await attachments.playedOn(voices, me);
        for (const row of rows) {
            for (const file of row.attachments) {
                if (file.is_voice) {
                    file.played = heard.get(Number(file.attachment_id))
                        || { names: [], count: 0, me: false };
                }
            }
        }
    }

    for (const p of pins) { const row = byId.get(Number(p.message_id)); if (row) row.pinned = true; }
    for (const s of saves) { const row = byId.get(Number(s.message_id)); if (row) row.saved = true; }
    for (const m of mentions) { const row = byId.get(Number(m.message_id)); if (row) row.mentions_me = true; }

    // ── THE TASK CARDS ON THIS PAGE ──────────────────────────────────────
    //
    // One query for the page, like everything else here, and only when the
    // page has a card on it at all: most pages have none and must not pay a
    // query for the possibility.
    //
    // WHAT THE CARD IS TOLD: the reference, the status, whether it is late,
    // and who it is for. NOT the title and NOT the description. A card sits
    // in a conversation that may have more people in it than the task does -
    // today a DM has exactly two and so does a task, but a card is a message
    // and messages outlive the shape of the thing that made them - so the
    // card says what a task is called by its number and nothing a person
    // typed. Opening it is how you read the rest, and opening it goes
    // through the ticket fence.
    const cardIds = [...new Set(rows
        .map((r) => Number(r.ticket_id))
        .filter((n) => Number.isInteger(n) && n > 0))];
    if (cardIds.length) {
        const tasks = await q(
            `SELECT ticket_id, status, eta_ms, owner_key, assigner_key, cancel_state
               FROM ticket
              WHERE ticket_id IN (?) AND deleted_time IS NULL`,
            [cardIds]
        );
        const nameOf = await namerFor(tasks.flatMap((t) => [t.owner_key, t.assigner_key]));
        const byTicket = new Map(tasks.map((t) => [Number(t.ticket_id), {
            ticket_id: Number(t.ticket_id),
            reference: `TKT-${String(t.ticket_id).padStart(3, "0")}`,
            status: t.status,
            // Worked out from the same moment every other screen reads, so a
            // card and the Tickets page cannot disagree about who is late.
            overdue: (t.status === "open" || t.status === "in_progress")
                && t.eta_ms !== null
                && t.eta_ms !== undefined
                && Number(t.eta_ms) < Date.now(),
            cancel_state: t.cancel_state,
            owner_name: nameOf(t.owner_key),
            assigner_name: nameOf(t.assigner_key),
        }]));
        for (const row of rows) {
            if (!row.ticket_id) continue;
            // A card whose task has gone is still a message. It draws as a
            // card that cannot be opened rather than disappearing, because a
            // gap in a conversation is worse than a card that says so.
            row.ticket = byTicket.get(Number(row.ticket_id)) || null;
        }
    }

    return rows;
}

// ── Writing the mention rows ─────────────────────────────────────────────
// The browser says who it meant; the server keeps only the ones who are
// really in the conversation. A request naming somebody outside it would
// otherwise write a row that puts a badge, and later an email, in front of
// somebody who cannot even open the message.
//
// @channel and @here carry no id, deliberately: resolving them now would
// freeze the membership of this moment, and somebody added in an hour should
// see the badge while somebody removed should not.
async function writeMentions(messageId, conversationId, asked, text) {
    const live = new Set((await conv.memberKeysOf(conversationId)).map((m) => m.member_key));
    const wanted = [...new Set((Array.isArray(asked) ? asked : []).map((k) => String(k).slice(0, 40)))]
        .filter((k) => live.has(k));

    for (const key of wanted) {
        const parts = conv.splitMemberKey(key);
        if (!parts) continue;
        await q(
            `INSERT IGNORE INTO message_mention
                  (message_id, mention_type, member_type, emp_id, client_user_id)
             VALUES (?, 'person', ?, ?, ?)`,
            [messageId, parts.member_type, parts.emp_id, parts.client_user_id]
        );
    }

    // Read off the text, because these two are typed rather than picked.
    for (const word of ["channel", "here"]) {
        if (new RegExp(`(^|\\s)@${word}\\b`).test(text)) {
            await q(
                `INSERT IGNORE INTO message_mention (message_id, mention_type)
                 VALUES (?, ?)`,
                [messageId, word]
            );
        }
    }

    return wanted;
}

// An admin action that is not the sender's own. Kept forever, append only,
// and it carries ids and a reason only: never the message.
//
// IT GOES THROUGH THE SHARED WRITER NOW. This file used to insert its own
// row, with its own actor format and a free-text action, and the two
// showed up on the audit screen as different kinds of thing: the Action
// filter could not find them and the Who column showed an id beside the
// other writer's names. One writer, one closed list of actions, one actor
// format. See utils/audit.js.
const auditLog = require("./utils/audit");

async function audit(req, { action, entity_id, client_id, team_id, detail }) {
    await auditLog.write(req, {
        action,
        entity_type: "message",
        entity_id,
        client_id: client_id ?? null,
        team_id: team_id ?? null,
        detail,
    });
}

// ============================================================================
//  ROUTER ONE: inside a conversation
// ============================================================================

const byConversation = express.Router({ mergeParams: true });
byConversation.use(verifyJWT);

// ── GET /api/v1/conversations/:id/messages ───────────────────────────────
// Newest first, walking backwards by message_id, which is what the index on
// (conversation_id, message_id) is for. `before` is the cursor: pass the
// oldest id you already have and you get the page before it.
//
// Replies are left out of the main list and read through the thread route,
// the way the F1 right panel draws them. Otherwise a long thread would push
// the conversation itself off the screen.
byConversation.get("/", async (req, res) => {
    try {
        const conversation = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!conversation) return res.status(404).json({ message: CONV_NOT_FOUND });

        const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
        const before = Number(req.query.before);
        const around = Number(req.query.around);

        const COLUMNS = `m.message_id, m.conversation_id, m.sender_type, m.sender_key,
                    m.kind, m.body_html, m.body_text, m.parent_message_id,
                    m.reply_count, m.attachment_count, m.forwarded_from_id,
                    m.client_nonce, m.created_time, m.edited_time, m.deleted_time,
                    m.ticket_id`;

        let rows;
        let reachedEnd = false;

        if (Number.isInteger(around) && around > 0) {
            // ── A PAGE CENTRED ON ONE MESSAGE ────────────────────────────
            // What a search result needs: open the conversation at the hit
            // rather than at the bottom and make somebody scroll up through
            // a year. Half the page before it, half after, in two queries
            // because "the rows either side of this one" is not one.
            //
            // The id is not trusted. It is only ever used as a position
            // inside a conversation this person has already been allowed
            // into, so a made-up number lands somewhere harmless in their
            // own conversation rather than reading somebody else's.
            const half = Math.max(1, Math.floor(limit / 2));
            const [earlier, later] = await Promise.all([
                q(`SELECT ${COLUMNS} FROM message m
                    WHERE m.conversation_id = ? AND m.parent_message_id IS NULL
                      AND m.message_id <= ?
                    ORDER BY m.message_id DESC LIMIT ${half + 1}`,
                    [conversation.conversation_id, around]),
                q(`SELECT ${COLUMNS} FROM message m
                    WHERE m.conversation_id = ? AND m.parent_message_id IS NULL
                      AND m.message_id > ?
                    ORDER BY m.message_id ASC LIMIT ${half}`,
                    [conversation.conversation_id, around]),
            ]);
            // earlier is newest first; later is oldest first. Both are put
            // back into one newest-first list, which is what the tail of
            // this route expects.
            rows = [...later.reverse(), ...earlier];
            reachedEnd = earlier.length <= half;
        } else {
            const params = [conversation.conversation_id];
            let cursor = "";
            if (Number.isInteger(before) && before > 0) {
                cursor = "AND m.message_id < ?";
                params.push(before);
            }

            rows = await q(
                `SELECT ${COLUMNS}
                   FROM message m
                  WHERE m.conversation_id = ?
                    AND m.parent_message_id IS NULL
                    ${cursor}
                  ORDER BY m.message_id DESC
                  LIMIT ${limit}`,
                params
            );
            reachedEnd = rows.length < limit;
        }

        await decorate(rows, req.actor);
        await seenCounts(rows, req.actor, conversation.conversation_id);

        res.json({
            messages: rows.map((r) => present(r, req.actor)).reverse(),
            // The id to pass back as `before` for the page before this one.
            // null when this page reached the start of the conversation.
            next_before: reachedEnd || !rows.length
                ? null
                : Number(rows[rows.length - 1].message_id),
        });
    } catch (e) {
        console.error("message list failed:", e.message);
        res.status(503).json({ message: "Could not load the messages. Try again shortly." });
    }
});

// ── POST /api/v1/conversations/:id/messages ──────────────────────────────
// Send.
//
// client_nonce IS WHAT MAKES A RETRY SAFE. The front end sends optimistically
// and the connection can drop between the insert and the answer, so resending
// is the obvious thing to do and would double-post. The nonce is unique per
// composed message; the database refuses the second insert and this answers
// the retry with the message already stored. One message, however many times
// the network lost the reply.
byConversation.post("/", sendLimiter, async (req, res) => {
    try {
        const conversation = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!conversation) return res.status(404).json({ message: CONV_NOT_FOUND });

        const rights = conv.can(conversation, req.actor);
        if (!rights.post) {
            return res.status(403).json({
                message: conversation.archived_time
                    ? "This conversation is archived."
                    : "You cannot post here. Join the channel first.",
            });
        }

        // THE FILES, BEFORE ANYTHING IS WRITTEN. Read first because a
        // message with no words is allowed when it has a file, and refused
        // when it has not.
        const askedFiles = Array.isArray(req.body?.attachment_ids)
            ? [...new Set(
                req.body.attachment_ids
                    .map(Number)
                    .filter((n) => Number.isInteger(n) && n > 0)
              )].slice(0, attachments.ABSOLUTE_MAX_FILES)
            : [];

        let mine = [];
        if (askedFiles.length) {
            // CHECKED HERE TOO, not only at upload. The upload route counts
            // what is waiting, but a person with two tabs open could have
            // uploaded ten in each and sent twenty in one message. The
            // setting is about the message, so the message is where it has
            // to hold.
            const { maxFiles } = await attachments.limitsNow();
            if (askedFiles.length > maxFiles) {
                return res.status(400).json({ message: attachments.tooManyFiles(maxFiles) });
            }
            mine = await q(
                `SELECT attachment_id, mime_type FROM message_attachment
                  WHERE attachment_id IN (?)
                    AND conversation_id = ?
                    AND uploaded_by = ?
                    AND message_id IS NULL
                    AND claimed_time IS NULL
                    AND deleted_time IS NULL`,
                [askedFiles, conversation.conversation_id, conv.memberKeyOf(req.actor)]
            );
            if (mine.length !== askedFiles.length) {
                return res.status(409).json({
                    message: "One of those files is no longer waiting to be sent. Attach it again.",
                });
            }
        }

        const text = msg.plainText(req.body?.body ?? "");
        if (!text && !mine.length) return res.status(400).json({ message: "Type something first." });
        const limit = await msg.maxBody();
        if (text.length > limit) {
            return res.status(400).json({
                message: `That message is ${text.length} characters and the limit is ${limit}. Send it in two.`,
            });
        }

        // A thread reply. Two levels only, because the right panel draws two
        // and a third would have nowhere to go.
        let parentId = null;
        if (req.body?.parent_message_id) {
            const parent = await msg.loadMessage(req.body.parent_message_id, req.actor, req.teams);
            if (!parent || Number(parent.message.conversation_id) !== Number(conversation.conversation_id)) {
                return res.status(404).json({ message: "The message you are replying to is not here." });
            }
            if (parent.message.parent_message_id) {
                return res.status(400).json({ message: "Reply to the first message in the thread instead." });
            }
            if (parent.message.deleted_time) {
                return res.status(409).json({ message: "That message was deleted." });
            }
            parentId = Number(parent.message.message_id);
        }

        const me = conv.splitMemberKey(conv.memberKeyOf(req.actor));
        if (!me) return res.status(401).json({ message: "Not signed in." });

        const nonce = String(req.body?.client_nonce || "").trim().slice(0, 40) || null;
        const senderType = me.member_type === "employee" ? "employee" : "client_user";

        let id = null;
        try {
            const made = await q(
                `INSERT INTO message
                      (conversation_id, sender_type, sender_emp_id, sender_client_user_id,
                       kind, body_html, body_text, parent_message_id, client_nonce,
                       attachment_count)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    conversation.conversation_id, senderType, me.emp_id, me.client_user_id,
                    // A message carrying files is a file message, which is
                    // what the sidebar preview and the files view read.
                    // Words with it do not change that.
                    mine.length ? "file" : "text",
                    text ? msg.renderBody(text) : "", text, parentId, nonce,
                    mine.length,
                ]
            );
            id = Number(made.insertId);
        } catch (err) {
            if (err && err.code === "ER_DUP_ENTRY" && nonce) {
                // The retry. Answer with the message that is already stored,
                // as though the first attempt's reply had arrived.
                const already = await q(
                    `SELECT message_id FROM message
                      WHERE conversation_id = ? AND sender_key = ? AND client_nonce = ?
                      LIMIT 1`,
                    [conversation.conversation_id, conv.memberKeyOf(req.actor), nonce]
                );
                if (already[0]) {
                    const same = await msg.loadMessage(already[0].message_id, req.actor, req.teams);
                    return res.status(200).json({
                        message: present(same.message, req.actor),
                        duplicate: true,
                    });
                }
            }
            throw err;
        }

        // CLAIMING THE FILES. The four conditions are repeated here rather
        // than trusted from the read above, because between the two a
        // second tab may have sent the same file. The UPDATE's own row
        // count is the answer: anything short of all of them and the
        // message is taken back out, so a person never sees a message that
        // is missing one of the files they attached to it.
        if (mine.length) {
            const claimed = await q(
                `UPDATE message_attachment
                    SET message_id = ?, claimed_time = NOW(3)
                  WHERE attachment_id IN (?)
                    AND conversation_id = ?
                    AND uploaded_by = ?
                    AND message_id IS NULL
                    AND claimed_time IS NULL
                    AND deleted_time IS NULL`,
                [
                    id, mine.map((a) => Number(a.attachment_id)),
                    conversation.conversation_id, conv.memberKeyOf(req.actor),
                ]
            );
            if (Number(claimed.affectedRows) !== mine.length) {
                await q(`DELETE FROM message WHERE message_id = ?`, [id]);
                return res.status(409).json({
                    message: "One of those files was sent already. Check the conversation.",
                });
            }
        }

        await writeMentions(id, conversation.conversation_id, req.body?.mentions, text);

        // The sidebar's order and its "last spoken in" line. A reply does not
        // move a conversation to the top: the F1 screens keep thread activity
        // in the thread, and a busy thread would otherwise keep a room at the
        // top for everybody who is not in it.
        if (!parentId) {
            await q(
                `UPDATE conversation
                    SET last_message_id = ?, last_message_time = NOW(3)
                  WHERE conversation_id = ?`,
                [id, conversation.conversation_id]
            );
        } else {
            await q(
                `UPDATE message
                    SET reply_count = reply_count + 1, last_reply_time = NOW(3)
                  WHERE message_id = ?`,
                [parentId]
            );
        }

        const stored = await msg.loadMessage(id, req.actor, req.teams);
        await decorate([stored.message], req.actor);
        const body = present(stored.message, req.actor);

        // The ack carries the stored id, which is the sequence number the
        // sender reconciles their optimistic copy against.
        bus.toMembers(await msg.audienceOf(conversation.conversation_id), "message:new", {
            conversation_id: Number(conversation.conversation_id),
            message_id: id,
            parent_message_id: parentId,
        });

        res.status(201).json({ message: body });
    } catch (e) {
        console.error("message send failed:", e.message);
        res.status(503).json({ message: "Could not send that. Try again shortly." });
    }
});

// ── GET /api/v1/conversations/:id/messages/pins ──────────────────────────
// The pinned strip under the chat header.
//
// A LIST, AT LAST. The pin and unpin routes have existed since R3 and there
// was nowhere to read the result: a person could pin a message and then only
// find it by scrolling back to it, which is the opposite of what pinning is
// for. Sir's answer of 25 December is a strip under the header, so this is
// what fills it.
//
// SCOPED THE SAME WAY EVERY OTHER MESSAGE ROUTE IS: the conversation is
// loaded through loadConversation, and a conversation outside this person's
// teams answers "not found" rather than "not allowed". The pins are then the
// pins of THAT conversation, so there is no second place where scope could
// be got wrong.
//
// NEWEST FIRST, and capped. A room where somebody has pinned forty things
// is a room with a strip, not a room with a second message list.
byConversation.get("/pins", async (req, res) => {
    try {
        const conversation = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!conversation) return res.status(404).json({ message: CONV_NOT_FOUND });

        const rows = await q(
            `SELECT m.message_id, m.conversation_id, m.sender_type, m.sender_key,
                    m.kind, m.body_html, m.body_text, m.parent_message_id,
                    m.reply_count, m.attachment_count, m.forwarded_from_id, m.ticket_id,
                    m.client_nonce, m.created_time, m.edited_time, m.deleted_time,
                    p.pinned_by, p.pinned_time
               FROM message_pin p
               JOIN message m ON m.message_id = p.message_id
              WHERE p.conversation_id = ?
                AND p.unpinned_time IS NULL
                AND m.deleted_time IS NULL
              ORDER BY p.pinned_time DESC
              LIMIT 20`,
            [conversation.conversation_id]
        );
        if (!rows.length) return res.json({ pins: [] });

        const decorated = await decorate(rows, req.actor);
        const nameOf = await namerFor(rows.map((r) => r.pinned_by));

        res.json({
            pins: decorated.map((row, i) => ({
                ...present(row, req.actor),
                pinned_by_name: nameOf(rows[i].pinned_by),
                pinned_time: rows[i].pinned_time,
            })),
        });
    } catch (e) {
        console.error("pin list failed:", e.message);
        res.status(503).json({ message: "Could not load the pinned messages." });
    }
});

// ── POST /api/v1/conversations/:id/messages/read ─────────────────────────
// Move this person's read pointer. One row per person per conversation, not
// one per message: see the note on message_receipt in handover 012.
//
// It only ever moves FORWARD. A late request from a tab that was behind must
// not drag the pointer back and make read messages unread again.
byConversation.post("/read", async (req, res) => {
    try {
        const conversation = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!conversation) return res.status(404).json({ message: CONV_NOT_FOUND });
        if (!conversation.conv_member_id) {
            return res.status(409).json({ message: "Join this channel first." });
        }

        const upto = Number(req.body?.last_message_id);
        if (!Number.isInteger(upto) || upto <= 0) {
            return res.status(400).json({ message: "Say which message you have read up to." });
        }

        await q(
            `UPDATE conversation_member
                SET last_read_message_id = ?, last_read_time = NOW(3)
              WHERE conv_member_id = ?
                AND (last_read_message_id IS NULL OR last_read_message_id < ?)`,
            [upto, conversation.conv_member_id, upto]
        );

        // Everybody in the room is told, so the "Seen by" line under their
        // own messages catches up without anybody refreshing. It carries a
        // member key and a message id and no text, which is all a read
        // marker ever needs to be.
        bus.toMembers(
            await msg.audienceOf(conversation.conversation_id),
            "conversation:read",
            {
                conversation_id: Number(conversation.conversation_id),
                member_key: conv.memberKeyOf(req.actor),
                last_read_message_id: upto,
            }
        );

        res.json({ last_read_message_id: upto });
    } catch (e) {
        console.error("mark read failed:", e.message);
        res.status(503).json({ message: "Could not save that. Try again shortly." });
    }
});

// ============================================================================
//  ROUTER TWO: one message
// ============================================================================

const byMessage = express.Router();
byMessage.use(verifyJWT);

// ── GET /api/v1/messages/saved ───────────────────────────────────────────
// The Saved tab in the Ctrl K panel.
//
// REGISTERED BEFORE THE /:id MIDDLEWARE BELOW, and it has to be. That
// middleware loads a message by id for every path under this router, so a
// route declared after it would arrive here as a request for a message
// called "saved" and answer "not found" for ever. Express matches in the
// order things are declared, so the order here is the behaviour.
//
// PRIVATE TO ONE PERSON. Nobody else can see what somebody saved, which is
// why the only key in the WHERE is their own.
//
// AND STILL INSIDE THE WALL. A saved message whose conversation this person
// has since left, or been removed from, is NOT returned: the list is built
// from the conversations they may read today, not from what they could read
// when they saved it. That is the one thing this route could get wrong, and
// it is the reason the conversation list is read first.
byMessage.get("/saved", async (req, res) => {
    try {
        const me = conv.memberKeyOf(req.actor);
        const rooms = await conv.listConversations(req.actor, req.teams);
        if (!rooms.length) return res.json({ saved: [] });

        const allowed = rooms.map((r) => Number(r.conversation_id));
        const rows = await q(
            `SELECT m.message_id, m.conversation_id, m.sender_type, m.sender_key,
                    m.kind, m.body_html, m.body_text, m.parent_message_id,
                    m.reply_count, m.attachment_count, m.forwarded_from_id, m.ticket_id,
                    m.client_nonce, m.created_time, m.edited_time, m.deleted_time,
                    s.created_time AS saved_at, s.note
               FROM message_saved s
               JOIN message m ON m.message_id = s.message_id
              WHERE s.member_key = ?
                AND m.conversation_id IN (?)
                AND m.deleted_time IS NULL
              ORDER BY s.created_time DESC
              LIMIT 50`,
            [me, allowed]
        );
        if (!rows.length) return res.json({ saved: [] });

        const byRoom = new Map(rooms.map((r) => [Number(r.conversation_id), r]));
        const decorated = await decorate(rows, req.actor);

        res.json({
            saved: decorated.map((row, i) => {
                const room = byRoom.get(Number(row.conversation_id));
                return {
                    ...present(row, req.actor),
                    conversation_name: room ? room.name : null,
                    conversation_kind: room ? room.kind : null,
                    saved_time: rows[i].saved_at,
                    note: rows[i].note || "",
                };
            }),
        });
    } catch (e) {
        console.error("saved list failed:", e.message);
        res.status(503).json({ message: "Could not load your saved messages." });
    }
});

// Every route below needs the same two rows, so they are loaded once here
// and a route that forgot to check scope cannot exist.
byMessage.use("/:id", async (req, res, next) => {
    try {
        const found = await msg.loadMessage(req.params.id, req.actor, req.teams);
        if (!found) return res.status(404).json({ message: NOT_FOUND });
        req.message = found.message;
        req.conversation = found.conversation;
        next();
    } catch (e) {
        console.error("message load failed:", e.message);
        res.status(503).json({ message: "Could not load that message. Try again shortly." });
    }
});

// ── GET /:id ─────────────────────────────────────────────────────────────
// One message, for a copied link.
byMessage.get("/:id", async (req, res) => {
    try {
        const rows = await decorate([req.message], req.actor);
        await seenCounts(rows, req.actor, req.conversation.conversation_id);
        res.json({
            message: present(rows[0], req.actor),
            conversation_id: Number(req.conversation.conversation_id),
        });
    } catch (e) {
        console.error("message read failed:", e.message);
        res.status(503).json({ message: "Could not load that message. Try again shortly." });
    }
});

// ── GET /:id/replies ─────────────────────────────────────────────────────
byMessage.get("/:id/replies", async (req, res) => {
    try {
        const rows = await q(
            `SELECT m.message_id, m.conversation_id, m.sender_type, m.sender_key,
                    m.kind, m.body_html, m.body_text, m.parent_message_id,
                    m.reply_count, m.attachment_count, m.forwarded_from_id,
                    m.client_nonce, m.created_time, m.edited_time, m.deleted_time
               FROM message m
              WHERE m.parent_message_id = ?
              ORDER BY m.message_id ASC
              LIMIT 500`,
            [req.message.message_id]
        );
        await decorate(rows, req.actor);
        res.json({ replies: rows.map((r) => present(r, req.actor)) });
    } catch (e) {
        console.error("thread read failed:", e.message);
        res.status(503).json({ message: "Could not load the thread. Try again shortly." });
    }
});

// ── PATCH /:id ───────────────────────────────────────────────────────────
// Edit. Your own message, inside the window the Settings screen sets, and
// never in an archived conversation.
//
// NOBODY ELSE CAN EDIT A MESSAGE. Not an admin, not the owner of the group,
// not the person who set the window. An edited message still says the sender
// said it, so somebody else editing it would be putting words in their mouth.
// Deleting is the admin power, and it leaves a tombstone and an audit row.
byMessage.patch("/:id", sendLimiter, async (req, res) => {
    try {
        if (req.message.deleted_time) {
            return res.status(409).json({ message: "That message was deleted." });
        }
        if (req.message.sender_key !== conv.memberKeyOf(req.actor)) {
            return res.status(403).json({ message: "You can only edit your own messages." });
        }
        if (req.conversation.archived_time) {
            return res.status(403).json({ message: "This conversation is archived." });
        }

        const hours = Number(await getSetting("message_edit_window_hours"));
        if (!Number.isFinite(hours) || hours <= 0) {
            return res.status(403).json({ message: "Editing messages is switched off." });
        }

        const age = Date.now() - new Date(req.message.created_time).getTime();
        if (age > hours * 60 * 60 * 1000) {
            return res.status(403).json({
                message: `Messages can be edited for ${hours} hours after sending, and that one is older.`,
            });
        }

        const text = msg.plainText(req.body?.body ?? "");
        if (!text) return res.status(400).json({ message: "An edited message still needs something in it." });
        const limit = await msg.maxBody();
        if (text.length > limit) {
            return res.status(400).json({
                message: `That message is ${text.length} characters and the limit is ${limit}.`,
            });
        }

        await q(
            `UPDATE message
                SET body_html = ?, body_text = ?, edited_time = NOW(3)
              WHERE message_id = ? AND deleted_time IS NULL`,
            [msg.renderBody(text), text, req.message.message_id]
        );

        // Mentions are rewritten, because an edit can add or drop one and a
        // badge for a name no longer in the message is a badge that lies.
        await q(`DELETE FROM message_mention WHERE message_id = ?`, [req.message.message_id]);
        await writeMentions(req.message.message_id, req.conversation.conversation_id, req.body?.mentions, text);

        const after = await msg.loadMessage(req.message.message_id, req.actor, req.teams);
        bus.toMembers(await msg.audienceOf(req.conversation.conversation_id), "message:updated", {
            conversation_id: Number(req.conversation.conversation_id),
            message_id: Number(req.message.message_id),
        });

        res.json({ message: present(after.message, req.actor) });
    } catch (e) {
        console.error("message edit failed:", e.message);
        res.status(503).json({ message: "Could not save that edit. Try again shortly." });
    }
});

// ── DELETE /:id ──────────────────────────────────────────────────────────
// Soft, always. "This message was deleted" has to be drawable, the thread has
// to keep its shape, and the trail has to stay honest.
//
// deleted_by records WHO, which is not always the sender. Somebody retracting
// their own message and an admin removing somebody else's are two different
// events and must be told apart afterwards. The second one writes an audit
// row as well, carrying ids and a reason and never the message.
byMessage.delete("/:id", sendLimiter, async (req, res) => {
    try {
        if (req.message.deleted_time) return res.json({ deleted: true });

        const me = conv.memberKeyOf(req.actor);
        const mine = req.message.sender_key === me;
        // The always-in list is not the test here: an admin tier is. Deleting
        // one message is not the same power as sitting in every room.
        const isAdmin = req.actor.kind === "employee" && req.actor.role === "admin";

        if (mine) {
            if ((await getSetting("allow_delete_own")) !== "1") {
                return res.status(403).json({
                    message: "Deleting your own messages is switched off for dChat.",
                });
            }
        } else if (!isAdmin) {
            return res.status(403).json({ message: "You can only delete your own messages." });
        }

        await q(
            `UPDATE message
                SET deleted_time = NOW(3), deleted_by = ?
              WHERE message_id = ? AND deleted_time IS NULL`,
            [me, req.message.message_id]
        );

        // THE FILES GO WITH IT. A deleted message keeps its place and loses
        // its content, and its files are its content. The row is marked
        // deleted and the bytes are removed, so the tombstone cannot be
        // used to open what the message was carrying. The name goes too: a
        // file name is sensitive and there is nothing left to need it for.
        try {
            const files = await q(
                `SELECT attachment_id, storage_key FROM message_attachment
                  WHERE message_id = ? AND deleted_time IS NULL`,
                [req.message.message_id]
            );
            for (const file of files) {
                await fileStore.remove(file.storage_key).catch(() => {});
                await q(
                    `UPDATE message_attachment
                        SET deleted_time = NOW(3), original_name = ''
                      WHERE attachment_id = ?`,
                    [file.attachment_id]
                );
            }
        } catch (err) {
            // The message is deleted either way. A file left behind is for
            // the sweeper to find, not a reason to tell somebody their
            // delete failed when it did not.
            console.error("attachment cleanup after delete failed:", err.code || "error");
        }

        if (!mine) {
            await audit(req, {
                action: "message_deleted",
                entity_id: req.message.message_id,
                client_id: req.conversation.client_id,
                team_id: req.conversation.team_id,
                // Ids and a reason. No body, no file name, no sender name.
                detail: {
                    conversation_id: Number(req.conversation.conversation_id),
                    sender_key: req.message.sender_key,
                    reason: String(req.body?.reason || "").slice(0, 200) || null,
                },
            });
        }

        bus.toMembers(await msg.audienceOf(req.conversation.conversation_id), "message:deleted", {
            conversation_id: Number(req.conversation.conversation_id),
            message_id: Number(req.message.message_id),
        });

        res.json({ deleted: true, by_admin: !mine });
    } catch (e) {
        console.error("message delete failed:", e.message);
        res.status(503).json({ message: "Could not delete that. Try again shortly." });
    }
});

// ── Reactions ────────────────────────────────────────────────────────────
// One row per person per emoji per message. Removing one deletes the row: a
// reaction has no history worth keeping, and an undo flag would double the
// rows on the busiest small table in the schema.
byMessage.post("/:id/reactions", sendLimiter, async (req, res) => {
    try {
        if (req.message.deleted_time) {
            return res.status(409).json({ message: "That message was deleted." });
        }
        if (!conv.can(req.conversation, req.actor).post) {
            return res.status(403).json({ message: "You cannot react here." });
        }

        // Short, so a column meant for one emoji cannot be used to store a
        // sentence, and matched against a visible-character count rather than
        // a length in bytes.
        const emoji = String(req.body?.emoji || "").trim();
        if (!emoji || [...emoji].length > 4) {
            return res.status(400).json({ message: "Pick one emoji." });
        }

        const me = conv.splitMemberKey(conv.memberKeyOf(req.actor));
        const existing = await q(
            `SELECT reaction_id FROM message_reaction
              WHERE message_id = ? AND member_key = ? AND emoji = ? LIMIT 1`,
            [req.message.message_id, conv.memberKeyOf(req.actor), emoji]
        );

        if (existing[0]) {
            await q(`DELETE FROM message_reaction WHERE reaction_id = ?`, [existing[0].reaction_id]);
        } else {
            await q(
                `INSERT INTO message_reaction
                      (message_id, member_type, emp_id, client_user_id, emoji)
                 VALUES (?, ?, ?, ?, ?)`,
                [req.message.message_id, me.member_type, me.emp_id, me.client_user_id, emoji]
            );
        }

        bus.toMembers(await msg.audienceOf(req.conversation.conversation_id), "message:updated", {
            conversation_id: Number(req.conversation.conversation_id),
            message_id: Number(req.message.message_id),
        });

        res.json({ reacted: !existing[0] });
    } catch (e) {
        console.error("reaction failed:", e.message);
        res.status(503).json({ message: "Could not save that reaction. Try again shortly." });
    }
});

// ── Pins ─────────────────────────────────────────────────────────────────
// A pin belongs to the conversation rather than to one person, so one row
// however many people see it, and unpinning is soft: who pinned a thing and
// who took it down is worth keeping.
byMessage.post("/:id/pin", sendLimiter, async (req, res) => {
    try {
        if (req.message.deleted_time) {
            return res.status(409).json({ message: "That message was deleted." });
        }
        if (!req.conversation.conv_member_id) {
            return res.status(403).json({ message: "Join this channel first." });
        }

        await q(
            `INSERT INTO message_pin (message_id, conversation_id, pinned_by)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE unpinned_time = NULL, unpinned_by = NULL,
                                     pinned_by = VALUES(pinned_by),
                                     pinned_time = CURRENT_TIMESTAMP(3)`,
            [req.message.message_id, req.conversation.conversation_id, conv.memberKeyOf(req.actor)]
        );

        bus.toMembers(await msg.audienceOf(req.conversation.conversation_id), "message:updated", {
            conversation_id: Number(req.conversation.conversation_id),
            message_id: Number(req.message.message_id),
        });
        res.json({ pinned: true });
    } catch (e) {
        console.error("pin failed:", e.message);
        res.status(503).json({ message: "Could not pin that. Try again shortly." });
    }
});

byMessage.delete("/:id/pin", sendLimiter, async (req, res) => {
    try {
        if (!req.conversation.conv_member_id) {
            return res.status(403).json({ message: "Join this channel first." });
        }
        await q(
            `UPDATE message_pin
                SET unpinned_time = NOW(3), unpinned_by = ?
              WHERE message_id = ? AND unpinned_time IS NULL`,
            [conv.memberKeyOf(req.actor), req.message.message_id]
        );
        bus.toMembers(await msg.audienceOf(req.conversation.conversation_id), "message:updated", {
            conversation_id: Number(req.conversation.conversation_id),
            message_id: Number(req.message.message_id),
        });
        res.json({ pinned: false });
    } catch (e) {
        console.error("unpin failed:", e.message);
        res.status(503).json({ message: "Could not unpin that. Try again shortly." });
    }
});

// ── Saved messages ───────────────────────────────────────────────────────
// Private to one person. Nobody else can see what somebody saved and no
// screen exposes it, which is why unsaving deletes the row rather than
// leaving a trail of what they privately marked and then unmarked.
byMessage.post("/:id/save", async (req, res) => {
    try {
        const me = conv.splitMemberKey(conv.memberKeyOf(req.actor));
        await q(
            `INSERT IGNORE INTO message_saved
                  (message_id, member_type, emp_id, client_user_id, note)
             VALUES (?, ?, ?, ?, ?)`,
            [
                req.message.message_id, me.member_type, me.emp_id, me.client_user_id,
                String(req.body?.note || "").slice(0, 255) || null,
            ]
        );
        res.json({ saved: true });
    } catch (e) {
        console.error("save failed:", e.message);
        res.status(503).json({ message: "Could not save that. Try again shortly." });
    }
});

byMessage.delete("/:id/save", async (req, res) => {
    try {
        await q(
            `DELETE FROM message_saved WHERE message_id = ? AND member_key = ?`,
            [req.message.message_id, conv.memberKeyOf(req.actor)]
        );
        res.json({ saved: false });
    } catch (e) {
        console.error("unsave failed:", e.message);
        res.status(503).json({ message: "Could not remove that. Try again shortly." });
    }
});

// ── POST /:id/forward ────────────────────────────────────────────────────
// Copy a message into another conversation.
//
// THE SCOPE IS CHECKED TWICE, and this is the route where that matters most.
// Reading the message is one check; being allowed to post into the
// destination is a second, separate one. Forwarding is the obvious way to
// carry something across the team wall, so the destination is loaded through
// exactly the same door as everything else rather than trusted as an id.
//
// The text is copied; the attachments are NOT, because a file lives behind a
// permission check tied to where it was posted and copying the row would be
// a second place that check would have to be right. Flagged rather than
// silently half-done: forwarding a message that had files forwards its words.
byMessage.post("/:id/forward", sendLimiter, async (req, res) => {
    try {
        if (req.message.deleted_time) {
            return res.status(409).json({ message: "That message was deleted." });
        }

        const target = await conv.loadConversation(req.body?.conversation_id, req.actor, req.teams);
        if (!target) return res.status(404).json({ message: CONV_NOT_FOUND });
        if (!conv.can(target, req.actor).post) {
            return res.status(403).json({ message: "You cannot post in that conversation." });
        }

        const me = conv.splitMemberKey(conv.memberKeyOf(req.actor));
        const made = await q(
            `INSERT INTO message
                  (conversation_id, sender_type, sender_emp_id, sender_client_user_id,
                   kind, body_html, body_text, forwarded_from_id)
             VALUES (?, ?, ?, ?, 'text', ?, ?, ?)`,
            [
                target.conversation_id,
                me.member_type === "employee" ? "employee" : "client_user",
                me.emp_id, me.client_user_id,
                req.message.body_html, req.message.body_text,
                req.message.message_id,
            ]
        );

        await q(
            `UPDATE conversation SET last_message_id = ?, last_message_time = NOW(3)
              WHERE conversation_id = ?`,
            [made.insertId, target.conversation_id]
        );

        bus.toMembers(await msg.audienceOf(target.conversation_id), "message:new", {
            conversation_id: Number(target.conversation_id),
            message_id: Number(made.insertId),
            parent_message_id: null,
        });

        res.status(201).json({ message_id: Number(made.insertId), conversation_id: Number(target.conversation_id) });
    } catch (e) {
        console.error("forward failed:", e.message);
        res.status(503).json({ message: "Could not forward that. Try again shortly." });
    }
});

// ── POST /:id/seen ───────────────────────────────────────────────────────
// The "seen by" line on a group message, and "played" on a voice note.
// Deliberate, not automatic: see the note on message_receipt in handover 012
// for why this is not one row per message per reader.
byMessage.post("/:id/seen", async (req, res) => {
    try {
        if (!req.conversation.conv_member_id) {
            return res.status(409).json({ message: "Join this channel first." });
        }
        const me = conv.splitMemberKey(conv.memberKeyOf(req.actor));
        const played = Boolean(req.body?.played);

        await q(
            `INSERT INTO message_receipt
                  (message_id, member_type, emp_id, client_user_id, read_time, played_time)
             VALUES (?, ?, ?, ?, NOW(3), ?)
             ON DUPLICATE KEY UPDATE
                   read_time = IFNULL(read_time, NOW(3)),
                   played_time = IFNULL(played_time, VALUES(played_time))`,
            [req.message.message_id, me.member_type, me.emp_id, me.client_user_id, played ? new Date() : null]
        );
        res.json({ seen: true });
    } catch (e) {
        console.error("receipt failed:", e.message);
        res.status(503).json({ message: "Could not record that. Try again shortly." });
    }
});

module.exports = { byConversation, byMessage };
