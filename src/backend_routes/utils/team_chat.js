// ============================================================================
//  ONE TEAM CHAT PER TEAM.
//
//  WHAT REPLACED WHAT. dChat used to have channels: rooms made in dAdmin
//  from F2 page 6's "Starter channels", # general and # daily-updates on
//  every new workspace. Pavithran tested that and decided against it on 28
//  December. Two rooms nobody asked for, both empty, is not a workspace
//  talking to itself - it is two things to ignore. In their place there is
//  exactly ONE room per team, and it is the team:
//
//    - it carries the team's own name, so "Team meeting" in dAdmin is
//      "Team meeting" in the chat list
//    - everybody in the team is in it, always, and only them
//    - nobody can leave it, rename it or run it from inside dChat
//    - renaming the team renames it; archiving the team makes it read-only
//
//  WHY IT IS A GROUP AND NOT A CHANNEL. A channel is a thing with a hash in
//  front of it that a workspace may have many of. There is one of these and
//  it is the team, so it is a group: a private room with a name and a
//  member list. The one marker it carries is is_team_chat, and that single
//  column is what every rule below reads. The old channels are left exactly
//  where they are - a room somebody has spoken in is history, not clutter -
//  and they are still kept in step by the same sync.
//
//  KEPT TRUE RATHER THAN SET ONCE. Team membership moves: people are added
//  and removed in Teams and Mapping, and the Include leadership switch goes
//  off and on. Every one of those paths calls syncRoomMembers, and it is
//  written to be safe to call when nothing has changed, so none of them has
//  to work out first whether it needs to.
//
//  THE REMOVING HALF IS THE ONE THAT MATTERS. Somebody taken off a team is
//  taken out of its rooms in the same breath. The conversation scope in
//  utils/conversations.js would stop them reading it anyway - a team room is
//  only ever reached through its team - but a member list that is wrong
//  about who is in a client's room is not a cosmetic problem.
//
//  NOTHING IS DELETED, EVER. A removal sets removed_time, the row stays for
//  the record, and re-adding the person clears it again. That is how every
//  other membership in dChat works.
// ============================================================================

const getDBConnection = require("../../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// A team chat's name is the team's name, trimmed to what the column holds.
// Nothing else is done to it: unlike a channel name there is no lower
// casing and no hyphenating, because this is a team's name as somebody
// typed it in dAdmin and it has to read the same in both places.
function teamChatName(name) {
    return String(name == null ? "" : name).trim().slice(0, 120) || "Team chat";
}

// The team's own room, or null. Reads the marker, never the name: a team
// renamed between two calls is still the same room.
async function findTeamChat(teamId) {
    const rows = await q(
        `SELECT conversation_id, name, archived_time
           FROM conversation
          WHERE team_id = ? AND is_team_chat = 1 AND deleted_time IS NULL
          LIMIT 1`,
        [Number(teamId)]
    );
    return rows[0] || null;
}

// ── The one function that keeps a team's rooms honest ────────────────────
//
// Makes the membership of every live room in a team match the team's own
// live membership, and answers with what it changed.
//
// EVERY ROOM, not only the team chat: the channels that already exist are
// kept in step too, so the rooms people have history in do not drift into
// being a list of who was in the team last Tuesday.
//
// Writes nothing it does not have to. Both statements are driven by a NOT
// EXISTS against the other table, so a team already in step is two reads
// and no writes.
async function syncRoomMembers(teamId, actingKey = null) {
    const id = Number(teamId);
    if (!Number.isInteger(id) || id <= 0) return { added: 0, removed: 0 };

    const rooms = await q(
        `SELECT conversation_id FROM conversation
          WHERE team_id = ? AND deleted_time IS NULL
            AND (is_team_chat = 1 OR kind = 'channel')`,
        [id]
    );
    if (!rooms.length) return { added: 0, removed: 0 };
    const convIds = rooms.map((c) => Number(c.conversation_id));

    // ── Everybody in the team who is not yet in one of its rooms ─────────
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

    // ── And everybody in a room who is no longer in the team ─────────────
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

// ── The whole of it, in one call ─────────────────────────────────────────
//
// Makes the team's room if it has none, renames it if the team was renamed,
// closes it if the team was archived, opens it again if the team came back,
// and then puts the right people in it.
//
// SAFE TO CALL ANY NUMBER OF TIMES, and it is called from every path that
// touches a team: created, renamed, archived, reopened, somebody added,
// somebody removed, the leadership switch either way. One call at the end
// of each of those is the whole contract.
//
// IT REPORTS RATHER THAN THROWS on a room it could not create, for the same
// reason the starter channels used to: a team half created because of a
// room would be a worse outcome than a team whose room arrives a moment
// later, on the next call.
async function ensureTeamChat(team, actingKey = null) {
    const id = Number(team && (team.team_id || team.id));
    if (!Number.isInteger(id) || id <= 0) return { ok: false, message: "That is not a team." };

    const wanted = teamChatName(team.name);
    const archived = String(team.status || "active") === "archived";

    let room = await findTeamChat(id);
    let created = false;

    if (!room) {
        try {
            const made = await q(
                `INSERT INTO conversation
                        (team_id, kind, name, is_private, is_team_chat, created_by)
                 VALUES (?, 'group', ?, 1, 1, ?)`,
                [id, wanted, actingKey]
            );
            room = { conversation_id: Number(made.insertId), name: wanted, archived_time: null };
            created = true;
        } catch (e) {
            // Two calls at once: the unique key on the team's own chat lets
            // exactly one of them win, and the loser reads the winner's row
            // rather than reporting a failure nobody caused.
            room = await findTeamChat(id);
            if (!room) {
                console.error("team chat: could not create the room for team", id, e.message);
                return { ok: false, message: "The team chat could not be created." };
            }
        }
    }

    // The name follows the team. A rename in dAdmin that left the chat list
    // saying the old name would be a bug people reported as "my team chat
    // disappeared".
    if (room.name !== wanted) {
        await q(
            `UPDATE conversation SET name = ?, updated_by = ? WHERE conversation_id = ?`,
            [wanted, actingKey, room.conversation_id]
        );
        room.name = wanted;
    }

    // Archived team, read-only room. Everything in it stays readable: an
    // archived conversation is closed, not hidden.
    if (archived && !room.archived_time) {
        await q(
            `UPDATE conversation SET archived_time = NOW(3), archived_by = ?
              WHERE conversation_id = ? AND archived_time IS NULL`,
            [actingKey, room.conversation_id]
        );
    }
    if (!archived && room.archived_time) {
        await q(
            `UPDATE conversation SET archived_time = NULL, archived_by = NULL, updated_by = ?
              WHERE conversation_id = ?`,
            [actingKey, room.conversation_id]
        );
    }

    const moved = await syncRoomMembers(id, actingKey);

    return {
        ok: true,
        conversation_id: Number(room.conversation_id),
        name: wanted,
        created,
        ...moved,
    };
}

module.exports = {
    teamChatName,
    findTeamChat,
    syncRoomMembers,
    ensureTeamChat,
};
