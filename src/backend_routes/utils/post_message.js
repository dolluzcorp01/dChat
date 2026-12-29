// ============================================================================
//  PUTTING A MESSAGE IN A ROOM, from somewhere that is not the composer.
//
//  TWO THINGS NEED THIS AND NEITHER OF THEM IS A PERSON TYPING.
//
//    The task card. Assigning a task drops a small card into the direct
//    message between the two people, and a card is a message: it happened at
//    a moment, in a conversation, between those two. See handover 030.
//
//    Send later. A message written on Monday and held until Friday is not a
//    message until Friday, and on Friday something other than the composer
//    has to put it in the room. See handover 029 and server/scheduled.
//
//  WHY IT IS NOT THE SEND ROUTE. The send route in Messages_server.js is a
//  route: it reads a request, checks what the caller may do, counts their
//  files, enforces their character limit and answers them. None of that
//  applies to a sweeper at three in the morning, and none of it can be
//  skipped safely by passing a fake request. What IS shared is the three
//  things that make a message a message, and those three are here:
//
//    1. the row in `message`
//    2. the conversation's last_message_id, which is the sidebar's order
//       and its last line
//    3. the socket event, so every screen already open draws it
//
//  A CALLER THAT FORGOT ANY ONE OF THE THREE would leave a message that is
//  in the database and nowhere else: not in the sidebar, not on a screen,
//  and found only by scrolling back far enough. That is the bug this file
//  exists to make impossible, so there is one way to do it rather than one
//  per caller.
//
//  WHAT THIS DOES NOT DO, ON PURPOSE:
//
//    IT CHECKS NOTHING. No permission, no membership, no archive, no
//    character limit. Every caller has already decided; this writes. A
//    caller that has not decided is the caller that is wrong, and hiding
//    that behind a check here would mean two places deciding and neither
//    of them being the one that counts.
//
//    NO FILES, NO MENTIONS, NO THREAD REPLIES. A card has no words to
//    mention anybody in, and a held message is words only: see 029. A
//    caller that needs any of the three wants the send route.
//
//  IT CAN WRITE INSIDE SOMEBODY ELSE'S TRANSACTION. Pass `exec` and the two
//  writes go through that instead of the pool, which lets a caller make the
//  message and its own bookkeeping one atomic thing. Send later needs
//  exactly that: see server/scheduled/sweeper.js. The socket event is NOT
//  sent in that case, because a transaction can still roll back after it
//  and an event about a message that never existed cannot be taken back.
//  The caller calls announce() once it has committed.
// ============================================================================

const getDBConnection = require("../../../config/db");
const bus = require("../../../server/realtime/bus");
const conv = require("./conversations");
const msg = require("./messages");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// ── Put it in the room ───────────────────────────────────────────────────
//
//   conversationId  where it goes
//   senderKey       who said it, as a member key, or null for dChat itself
//   kind            'text' or 'system'
//   text            the words, or "" for a card, which has none
//   ticketId        the task a card is about. Null on anything else.
//
// Returns the new message id. Throws if the insert fails, because a caller
// that was told a message went out when it did not is worse than a caller
// that knows it failed.
async function post({
    conversationId, senderKey = null, kind = "text", text = "",
    ticketId = null,
    // The pool, unless a caller is in a transaction and hands us its own
    // connection. Same shape either way: (sql, params) => rows.
    exec = null,
}) {
    const run = exec || q;
    const id = Number(conversationId);
    if (!Number.isInteger(id) || id <= 0) {
        throw new Error("post_message: no conversation");
    }

    // A system message has no sender_key of its own: the generated column in
    // handover 012 gives it the literal 'system'. Anybody else is split into
    // the three columns the table actually holds.
    const who = senderKey ? conv.splitMemberKey(senderKey) : null;
    if (senderKey && !who) {
        throw new Error("post_message: that is not a member key");
    }

    const made = await run(
        `INSERT INTO message
              (conversation_id, sender_type, sender_emp_id, sender_client_user_id,
               kind, body_html, body_text, ticket_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            id,
            who ? (who.member_type === "employee" ? "employee" : "client_user") : "system",
            who ? who.emp_id : null,
            who ? who.client_user_id : null,
            kind,
            text ? msg.renderBody(text) : "",
            text || null,
            ticketId === null ? null : Number(ticketId),
        ]
    );
    const messageId = Number(made.insertId);

    // THE SIDEBAR'S ORDER AND ITS LAST LINE. A message that did not move
    // this would sit in a room that still claims nothing has happened in it
    // since last week.
    await run(
        `UPDATE conversation
            SET last_message_id = ?, last_message_time = NOW(3)
          WHERE conversation_id = ?`,
        [messageId, id]
    );

    // INSIDE A TRANSACTION, THE TELLING WAITS. Nothing is announced that a
    // rollback could still undo. The caller announces after it commits.
    if (exec) return messageId;

    // AND EVERY SCREEN ALREADY OPEN. The event carries ids only; each
    // browser reads the message back through the wall, as it does for an
    // ordinary message, so nothing here can send words to the wrong person.
    await announce(id, messageId);

    return messageId;
}

// ── Tell every screen already open ───────────────────────────────────────
//
// Split out so a caller that wrote inside a transaction can do it after the
// commit, which is the only moment the message is certainly real. The event
// carries ids only; each browser reads the message back through the wall.
async function announce(conversationId, messageId) {
    const id = Number(conversationId);
    try {
        bus.toMembers(await msg.audienceOf(id), "message:new", {
            conversation_id: id,
            message_id: Number(messageId),
            parent_message_id: null,
        });
    } catch (e) {
        // A socket that is not attached is not a reason to lose a message
        // that is already stored.
        console.error(`post_message: message ${messageId} did not reach the socket:`, e.message);
    }
}

module.exports = { post, announce };
