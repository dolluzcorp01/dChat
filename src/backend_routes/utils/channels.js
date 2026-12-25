// ============================================================================
//  CHANNELS: BORN IN dADMIN, FILLED BY THE WORKSPACE.
//
//  WHY THIS FILE EXISTS. Sir's screens are full of channels - the chat list
//  on F1 page 2, the Shared in column on page 4, the search results on page
//  7, the workspace cards and the Create workspace form on F2 page 6, the
//  audit log on F2 page 7, "Who can create channels" on F2 page 9 - and in
//  all of it there is not one control anywhere that lets a person make one.
//  The New chat dialog on F1 page 3 has two tabs, Direct message and Group.
//
//  Read together those say something simple: a channel is part of the
//  WORKSPACE, not something a user runs. So it is created where workspaces
//  are created, in dAdmin, and the question of who is in it has one answer -
//  everybody who is in the workspace.
//
//  THAT ANSWER IS KEPT TRUE RATHER THAN SET ONCE. Workspace membership
//  changes: people are added, people are removed, the Include leadership
//  switch goes off and on. Every one of those has to reach the channels, or
//  a channel slowly drifts into being a list of who was in the workspace
//  last Tuesday. So there is one function, syncChannelMembers, every one of
//  those paths calls it, and it is written to be safe to call twice.
//
//  IT REMOVES AS WELL AS ADDS, and that half is the one that matters for
//  privacy. Somebody taken off a workspace is taken out of its channels in
//  the same breath. The conversation scope in utils/conversations.js would
//  stop them reading it anyway - a channel is only ever reached through its
//  team - but leaving a live membership row behind would mean the people in
//  the room still saw them listed, and a member list that is wrong about who
//  is in a client's room is not a cosmetic problem.
//
//  NOTHING IS DELETED, EVER. A removal sets removed_time, the row stays for
//  the record, and re-adding the person clears it again. That is how every
//  other membership in dChat works and a channel is not the place to invent
//  a second way.
// ============================================================================

const getDBConnection = require("../../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// The two the Create workspace form ticks for you, exactly as F2 page 6
// draws them: "# general" and "# daily-updates", both already on.
//
// The hash is DECORATION. It is how a channel is written on every screen and
// it is not part of the name: the stored name is "general", and the chat list
// draws the hash in front of it. Storing it would put it in search results,
// in exports and in the middle of "# # general" the first time somebody typed
// one in by hand.
const STARTER_CHANNELS = Object.freeze(["general", "daily-updates"]);

// A channel name as the screens write it: lower case, words joined by
// hyphens, no hash. "Daily Updates" and "# daily updates" both arrive here
// and both come out "daily-updates", so two people adding the same channel
// from two spellings collide and the second is refused, which is the answer
// they wanted.
function cleanChannelName(value) {
    const text = String(value == null ? "" : value)
        .replace(/^#+/, "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "");
    return text.slice(0, 60) || null;
}

// Every live channel of a workspace, oldest first, which is the order they
// were created in and so the order the starter two keep.
async function listChannels(teamId) {
    return q(
        `SELECT conversation_id, name, topic, archived_time, created_time
           FROM conversation
          WHERE team_id = ? AND kind = 'channel' AND deleted_time IS NULL
          ORDER BY conversation_id ASC`,
        [Number(teamId)]
    );
}

// How many live, unarchived channels each workspace has, as a Map keyed by
// team id. The number on the workspace card on F2 page 6.
//
// One query for the whole list rather than one per card: the Teams page draws
// every workspace of a client at once.
async function channelCounts(teamIds) {
    const ids = (Array.isArray(teamIds) ? teamIds : [])
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0);
    const out = new Map(ids.map((id) => [id, 0]));
    if (!ids.length) return out;

    const rows = await q(
        `SELECT team_id, COUNT(*) AS n
           FROM conversation
          WHERE team_id IN (?) AND kind = 'channel'
            AND deleted_time IS NULL AND archived_time IS NULL
          GROUP BY team_id`,
        [ids]
    );
    for (const r of rows) out.set(Number(r.team_id), Number(r.n));
    return out;
}

// ── The one function that keeps a channel honest ─────────────────────────
//
// Makes the membership of every live channel in a workspace match the
// workspace's own live membership, and answers with what it changed.
//
// CALLED AFTER ANYTHING THAT MOVES A MEMBERSHIP: adding somebody to a
// workspace, removing them, the Include leadership switch in either
// direction, and creating a channel. Safe to call when nothing has changed,
// which is why every one of those can call it without first working out
// whether it needs to.
//
// Writes nothing it does not have to. Both statements are driven by a NOT
// EXISTS against the other table, so a workspace already in step is two
// reads and no writes.
async function syncChannelMembers(teamId, actingKey = null) {
    const id = Number(teamId);
    if (!Number.isInteger(id) || id <= 0) return { added: 0, removed: 0 };

    const channels = await q(
        `SELECT conversation_id FROM conversation
          WHERE team_id = ? AND kind = 'channel' AND deleted_time IS NULL`,
        [id]
    );
    if (!channels.length) return { added: 0, removed: 0 };
    const convIds = channels.map((c) => Number(c.conversation_id));

    // ── Everybody in the workspace who is not yet in one of its channels ──
    //
    // The INSERT ... SELECT builds one row per missing pair, joining the
    // workspace's live members to its channels. member_type, emp_id and
    // client_user_id are copied straight across; member_key is generated
    // from them by the table and is never written here.
    //
    // ON DUPLICATE KEY is the re-add: somebody who was removed and is back
    // has a row already, and it is cleared rather than a second one made.
    // The unique key on (conversation_id, member_key) is what makes that
    // work, and it is why the removed row could be left in place safely.
    const added = await q(
        `INSERT INTO conversation_member
                (conversation_id, member_type, emp_id, client_user_id, added_by)
         SELECT c.conversation_id, tm.member_type, tm.emp_id, tm.client_user_id, ?
           FROM conversation c
           JOIN team_member tm
             ON tm.team_id = c.team_id
            AND tm.removed_time IS NULL
          WHERE c.conversation_id IN (?)
         ON DUPLICATE KEY UPDATE
                removed_time = NULL,
                removed_by   = NULL`,
        [actingKey, convIds]
    );

    // ── And everybody in a channel who is no longer in the workspace ──────
    //
    // The other half, and the one that carries the privacy promise. A person
    // taken off the workspace leaves its channels at the same moment.
    const removed = await q(
        `UPDATE conversation_member cm
            JOIN conversation c ON c.conversation_id = cm.conversation_id
            SET cm.removed_time = NOW(3), cm.removed_by = ?
          WHERE cm.conversation_id IN (?)
            AND cm.removed_time IS NULL
            AND NOT EXISTS (
                    SELECT 1 FROM team_member tm
                     WHERE tm.team_id = c.team_id
                       AND tm.removed_time IS NULL
                       AND tm.member_key = cm.member_key)`,
        [actingKey, convIds]
    );

    return {
        // affectedRows counts an ON DUPLICATE KEY update as two, so this is
        // a report rather than an exact number of people, and the caller
        // only ever uses it to decide whether anything happened at all.
        added: added.affectedRows || 0,
        removed: removed.affectedRows || 0,
    };
}

// ── Making one ───────────────────────────────────────────────────────────
//
// Answers { ok: true, conversation_id, name } or { ok: false, message }, so
// the caller can put the message on the screen rather than guess at one. A
// starter channel that clashes is not an error worth stopping a workspace
// being created over, which is why this reports instead of throwing.
async function createChannel(teamId, rawName, actingKey) {
    const id = Number(teamId);
    const name = cleanChannelName(rawName);
    if (!Number.isInteger(id) || id <= 0) return { ok: false, message: "That is not a workspace." };
    if (!name) return { ok: false, message: "Give the channel a name." };

    // Two channels with the same name in one workspace is a thing people ask
    // about rather than a thing they want. Checked here rather than with a
    // unique key, because the table also holds groups and DMs, which have no
    // name and must not be constrained by one.
    const clash = await q(
        `SELECT conversation_id FROM conversation
          WHERE team_id = ? AND kind = 'channel' AND name = ? AND deleted_time IS NULL
          LIMIT 1`,
        [id, name]
    );
    if (clash.length) {
        return { ok: false, message: `This workspace already has a channel called #${name}.` };
    }

    const made = await q(
        `INSERT INTO conversation (team_id, kind, name, is_private, created_by)
         VALUES (?, 'channel', ?, 0, ?)`,
        [id, name, actingKey]
    );

    // Everybody in the workspace, at once. A channel that started empty and
    // filled up on the next member change would read as broken for however
    // long that took.
    await syncChannelMembers(id, actingKey);

    return { ok: true, conversation_id: Number(made.insertId), name };
}

// ── Taking one away ──────────────────────────────────────────────────────
//
// Archive, not delete. CLAUDE.md: anything that can be created can be
// removed, and a channel named by mistake with no way to undo it is exactly
// the dead end that rule is about. Archiving keeps every message, takes the
// room out of the workspace card's count and leaves it read-only, which is
// what archiving means everywhere else in dChat.
async function archiveChannel(teamId, conversationId, actingKey) {
    const done = await q(
        `UPDATE conversation
            SET archived_time = NOW(3), archived_by = ?
          WHERE conversation_id = ? AND team_id = ? AND kind = 'channel'
            AND deleted_time IS NULL AND archived_time IS NULL`,
        [actingKey, Number(conversationId), Number(teamId)]
    );
    return (done.affectedRows || 0) > 0;
}

module.exports = {
    STARTER_CHANNELS,
    cleanChannelName,
    listChannels,
    channelCounts,
    syncChannelMembers,
    createChannel,
    archiveChannel,
};
