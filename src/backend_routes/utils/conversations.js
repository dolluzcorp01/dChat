// ============================================================================
//  WHICH CONVERSATIONS A PERSON MAY TOUCH, AND WHAT THEY MAY DO IN ONE.
//
//  The second half of the answer utils/teams.js starts. teams.js says which
//  teams somebody is in; this says which conversations inside those teams are
//  theirs, and it is the only place that decides it. Every route and every
//  socket event asks this rather than writing its own WHERE clause, for the
//  same reason teams.js exists: one place to get it right instead of forty.
//
//  THE SCOPE IS ALWAYS TWO CONDITIONS, NEVER ONE.
//    1. the conversation is in a team this person is in, right now
//    2. and either they are a live member of it, or it is a public channel
//       inside that team
//  Dropping either one is a different bug. Without the first, being added to
//  a conversation would outlive being removed from the team. Without the
//  second, a private chat would be readable by anybody in the team.
//
//  THE TEAM LIST IS NEVER TAKEN FROM THE CALLER. It arrives as req.teams,
//  which verifyJWT read from the database on this request, or from
//  socket.data.teams, which the sweep keeps inside the one minute promise.
//  A conversation id from the request is checked against that list; a team
//  id from the request is checked against it too. Nothing here trusts a
//  number it was handed.
//
//  NOT FOUND, NOT FORBIDDEN. A conversation outside somebody's scope answers
//  404 and says "not found", whether it is in another team, private, or does
//  not exist at all. A 403 on a private chat would confirm that it exists and
//  who is in it, which is a slower way of leaking the same thing. The three
//  cases are indistinguishable from outside, on purpose.
// ============================================================================

const getDBConnection = require("../../../config/db");

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// ── Keys ─────────────────────────────────────────────────────────────────
// The same 'e:' and 'c:' prefixes the generated columns in the schema build,
// written here in JavaScript so the two agree. They have to: member_key is
// what the unique keys are on, and a key built differently in code would
// insert a duplicate row rather than be refused.
function memberKeyOf(actor) {
    if (!actor) return null;
    if (actor.kind === "client") {
        return actor.client_user_id ? `c:${actor.client_user_id}` : null;
    }
    return actor.emp_id ? `e:${actor.emp_id}` : null;
}

// The shape utils/teams.js wants, from the shape verifyJWT produced.
function principalOf(actor) {
    if (!actor) return null;
    return actor.kind === "client"
        ? { kind: "client", id: actor.client_user_id }
        : { kind: "employee", id: actor.emp_id };
}

// "e:DOL101" back into the two columns the tables keep it in. Used when a
// request names somebody; the key itself is never written to a column.
function splitMemberKey(key) {
    if (typeof key !== "string") return null;
    if (key.startsWith("e:")) {
        const emp_id = key.slice(2);
        if (!emp_id || emp_id.length > 20) return null;
        return { member_type: "employee", emp_id, client_user_id: null };
    }
    if (key.startsWith("c:")) {
        const id = Number(key.slice(2));
        if (!Number.isInteger(id) || id <= 0) return null;
        return { member_type: "client_user", emp_id: null, client_user_id: id };
    }
    return null;
}

// Two people, one DM, whoever opens it first. Sorted and joined, matching
// what the comment on conversation.dm_key promises. Sorted is the whole
// point: unsorted, the two of them pressing message at the same moment get
// two conversations and each sees half the history.
function dmKeyFor(keyA, keyB) {
    if (!keyA || !keyB || keyA === keyB) return null;
    return [keyA, keyB].sort().join("|");
}

// ── The decision, with no database in it ─────────────────────────────────
// Kept separate from the query so it can be tested against row shapes
// directly, and so the rule can be read in one screen. row is a conversation
// joined to this person's membership of it, as loadConversation builds it.
function mayRead(row) {
    if (!row) return false;
    if (row.deleted_time) return false;
    // A live membership is the ordinary way in.
    if (row.conv_member_id) return true;
    // A public channel is open to the team it is in. The caller has already
    // established that the team is one of this person's.
    return row.kind === "channel" && !row.is_private;
}

// What somebody may DO, once mayRead has said they are in.
//
// THE SHAPE OF THE RULE, because it is a decision and not an obvious one:
//
//   Channels are run by Dolluz, not by clients. v6 says membership of a
//   client workspace is managed by admins; a client user who could add
//   people to a channel could widen who hears an escalation, which is
//   exactly the thing the team wall is for. So creating, renaming,
//   archiving, and adding or removing members in a channel is employees
//   only. Clients read, write and leave.
//
//   Groups are run by whoever started them, in the shape everybody already
//   knows from WhatsApp. CLAUDE.md: anything a user can create, they can
//   edit, remove or cancel. A client can start a group with people in their
//   own team, and the person who started it is its admin.
//
//   From R3b the group rights are FOUR and not one:
//     add a member      any member, because the person added still has to
//                       be in the team and introducing somebody your own
//                       team already contains is not a widening
//     remove a member   the admin only
//     rename it         the admin only
//     leave             anybody, and when the admin leaves the oldest
//                       remaining member becomes the admin, so a group is
//                       never left with nobody who can run it
//
//   DMs are run by nobody. There is no membership to manage, no name to
//   change and no leaving: a DM with history is not a thing to make
//   disappear, and muting is what somebody actually wants when they ask.
function can(row, actor) {
    const employee = actor && actor.kind === "employee";
    const member = Boolean(row && row.conv_member_id);
    const owner = member && row.role === "owner";
    const archived = Boolean(row && row.archived_time);

    switch (row && row.kind) {
        case "channel":
            return {
                post: member || !row.is_private ? !archived : false,
                rename: employee && member && !archived,
                archive: employee && member,
                manageMembers: employee && member && !archived,
                addMembers: employee && member && !archived,
                leave: member,
            };
        case "group":
            return {
                post: member && !archived,
                rename: owner && !archived,
                archive: owner,
                // Taking somebody OUT, and renaming, is the admin's. Putting
                // somebody IN is any member's: see addMembers below.
                manageMembers: owner && !archived,
                // R3b, BIG 2, and the one right a group splits in two.
                //
                // WHATSAPP'S SHAPE, which is the one everybody already knows:
                // whoever made the group runs it, any member may bring
                // somebody in, only the admin may put somebody out or rename
                // it, and anybody may leave.
                //
                // "Any member may add" is safe here and would not be in a
                // channel, because the person being added still has to be in
                // the team: that check is in the route and it is what stops a
                // conversation being used as a door into a team. The widest
                // thing a member can do is introduce somebody their own team
                // already contains.
                addMembers: member && !archived,
                leave: member,
            };
        case "dm":
            return {
                post: member && !archived,
                rename: false,
                archive: false,
                manageMembers: false,
                addMembers: false,
                leave: false,
            };
        default:
            return {
                post: false, rename: false, archive: false,
                manageMembers: false, addMembers: false, leave: false,
            };
    }
}

// ── The one query ────────────────────────────────────────────────────────
// One conversation, with this person's membership of it, or null. The team
// list is applied in SQL rather than checked afterwards, so a conversation
// outside it never comes back to be mishandled by a later line.
//
// Returns null rather than throwing for an empty team list. Somebody in no
// teams has no conversations, and an empty IN () is a syntax error, so the
// guard is here rather than in every caller.
async function loadConversation(conversationId, actor, teams) {
    const id = Number(conversationId);
    if (!Number.isInteger(id) || id <= 0) return null;
    if (!Array.isArray(teams) || teams.length === 0) return null;

    const key = memberKeyOf(actor);
    if (!key) return null;

    const rows = await q(
        `SELECT c.conversation_id, c.team_id, c.kind, c.name, c.topic,
                c.is_private, c.dm_key, c.created_by, c.created_time,
                c.archived_time, c.deleted_time,
                c.last_message_id, c.last_message_time,
                t.name AS team_name, t.client_id,
                cm.conv_member_id, cm.role, cm.notify_pref, cm.is_starred,
                cm.muted_until, cm.sort_order, cm.last_read_message_id
           FROM conversation c
           JOIN team t ON t.team_id = c.team_id
           LEFT JOIN conversation_member cm
                  ON cm.conversation_id = c.conversation_id
                 AND cm.member_key = ?
                 AND cm.removed_time IS NULL
          WHERE c.conversation_id = ?
            AND c.deleted_time IS NULL
            AND c.team_id IN (?)
          LIMIT 1`,
        [key, id, teams]
    );

    const row = rows[0];
    return mayRead(row) ? row : null;
}

// Every conversation this person may see, across all their teams. The
// sidebar reads this and nothing else.
//
// The unread count leaves out the reader's own messages, because a count
// that included them would make every person unread to themselves the moment
// they spoke.
//
// IT DOES READ ONE BODY PER CONVERSATION, which an earlier version of this
// function deliberately did not. The sidebar in the frozen F1 screen shows
// the last line of each chat, and a sidebar without it is a list of names
// with no way to tell which one needs you. The privacy that was being
// protected is kept by the person, not by the query: "Hide message previews"
// stops the preview being SENT, in the route above this one. See
// utils/person_pref.js.
async function listConversations(actor, teams) {
    if (!Array.isArray(teams) || teams.length === 0) return [];
    const key = memberKeyOf(actor);
    if (!key) return [];

    return q(
        `SELECT c.conversation_id, c.team_id, c.kind, c.name, c.topic,
                c.is_private, c.created_by, c.created_time,
                c.archived_time, c.last_message_id, c.last_message_time,
                t.name AS team_name, t.client_id,
                cm.conv_member_id, cm.role, cm.notify_pref, cm.is_starred,
                cm.muted_until, cm.sort_order, cm.last_read_message_id,
                (SELECT COUNT(*)
                   FROM conversation_member x
                  WHERE x.conversation_id = c.conversation_id
                    AND x.removed_time IS NULL) AS member_count,
                (SELECT COUNT(*)
                   FROM message m
                  WHERE m.conversation_id = c.conversation_id
                    AND m.deleted_time IS NULL
                    AND m.sender_key <> ?
                    AND m.message_id > IFNULL(cm.last_read_message_id, 0)) AS unread,
                lm.sender_key   AS last_sender_key,
                lm.kind         AS last_kind,
                lm.body_text    AS last_body_text,
                lm.attachment_count AS last_attachment_count,
                lm.deleted_time AS last_deleted_time
           FROM conversation c
           JOIN team t ON t.team_id = c.team_id
           LEFT JOIN message lm ON lm.message_id = c.last_message_id
           LEFT JOIN conversation_member cm
                  ON cm.conversation_id = c.conversation_id
                 AND cm.member_key = ?
                 AND cm.removed_time IS NULL
          WHERE c.deleted_time IS NULL
            AND c.team_id IN (?)
            AND (cm.conv_member_id IS NOT NULL
                 OR (c.kind = 'channel' AND c.is_private = 0))
          ORDER BY cm.is_starred DESC, cm.sort_order ASC,
                   c.last_message_time DESC, c.conversation_id DESC`,
        [key, key, teams]
    );
}

// ── HOW MANY CHATS ARE WAITING ───────────────────────────────────────────
// The number on the Chats icon in the rail, and the number in the browser
// tab title. Two figures: how many rooms hold something unread, which is
// what the badge shows, and how many messages that is in total.
//
// IT COUNTS WHAT THE SIDEBAR COUNTS, deliberately: the same rooms, the same
// "newer than my read pointer and not mine" rule. A rail that disagreed
// with the rows underneath it would be worse than no rail badge at all,
// which is the bug this was written for.
//
// One query, no rows returned: the counting happens in the database rather
// than by fetching every conversation and adding up in Node, because this
// runs on every new message in every open tab.
async function countUnread(actor, teams) {
    const empty = { chats: 0, messages: 0 };
    if (!Array.isArray(teams) || teams.length === 0) return empty;
    const key = memberKeyOf(actor);
    if (!key) return empty;

    const rows = await q(
        `SELECT COUNT(*) AS chats, IFNULL(SUM(n.unread), 0) AS messages
           FROM (
                SELECT (SELECT COUNT(*)
                          FROM message m
                         WHERE m.conversation_id = c.conversation_id
                           AND m.deleted_time IS NULL
                           AND m.sender_key <> ?
                           AND m.message_id > IFNULL(cm.last_read_message_id, 0)) AS unread
                  FROM conversation c
                  LEFT JOIN conversation_member cm
                         ON cm.conversation_id = c.conversation_id
                        AND cm.member_key = ?
                        AND cm.removed_time IS NULL
                 WHERE c.deleted_time IS NULL
                   AND c.team_id IN (?)
                   AND (cm.conv_member_id IS NOT NULL
                        OR (c.kind = 'channel' AND c.is_private = 0))
           ) AS n
          WHERE n.unread > 0`,
        [key, key, teams]
    );

    const row = rows[0] || {};
    return {
        chats: Number(row.chats) || 0,
        messages: Number(row.messages) || 0,
    };
}

// The live members of a conversation, as keys. Used to work out who an event
// goes to and to count a group against its limit.
// The live members of many conversations at once, for the sidebar: a DM is
// named after the other person, and a row cannot draw a face or a dot
// without knowing whose it is. One query for the page rather than one per
// row.
//
// IT DOES NO SCOPING OF ITS OWN. The ids come from listConversations, which
// has already applied the wall, and handing it an id from a request instead
// would read the membership of a conversation nobody checked.
async function memberKeysOfMany(conversationIds) {
    const ids = (Array.isArray(conversationIds) ? conversationIds : [])
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0);
    if (!ids.length) return new Map();

    const rows = await q(
        `SELECT conversation_id, member_key, member_type, emp_id, client_user_id
           FROM conversation_member
          WHERE conversation_id IN (?) AND removed_time IS NULL`,
        [ids]
    );

    const out = new Map(ids.map((id) => [id, []]));
    for (const row of rows) {
        const list = out.get(Number(row.conversation_id));
        if (list) list.push(row);
    }
    return out;
}

// OLDEST FIRST, AND THAT ORDER IS LOAD-BEARING. R3b: when the admin of a
// group leaves, the oldest remaining member becomes the admin, and this list
// is where "oldest" is read from. Without an ORDER BY the rows come back in
// whatever order the storage engine happens to give, which is usually
// insertion order and is not a promise - so the one place it matters would
// have been right until the day it quietly was not.
//
// added_time first and conv_member_id second, because two people added in
// the same statement share a timestamp to the millisecond and the id is then
// the only thing that still says who came first.
async function memberKeysOf(conversationId) {
    const rows = await q(
        `SELECT member_key, member_type, emp_id, client_user_id, role, auto_added
           FROM conversation_member
          WHERE conversation_id = ? AND removed_time IS NULL
          ORDER BY added_time, conv_member_id`,
        [Number(conversationId)]
    );
    return rows;
}

// Is this person a live member of this team? Asked before anybody is added
// to a conversation, so somebody outside the team cannot be put inside one
// of its rooms by naming them in a request.
//
// It reads team_member rather than trusting the caller's own team list,
// because the person being ADDED is not the person asking.
async function isTeamMember(teamId, memberKey) {
    const parts = splitMemberKey(memberKey);
    if (!parts) return false;

    const rows = await q(
        `SELECT tm.team_member_id
           FROM team_member tm
           JOIN team t ON t.team_id = tm.team_id
          WHERE tm.team_id = ?
            AND tm.member_key = ?
            AND tm.removed_time IS NULL
            AND t.deleted_time IS NULL
            AND t.status = 'active'
          LIMIT 1`,
        [Number(teamId), memberKey]
    );
    return rows.length > 0;
}

module.exports = {
    memberKeyOf,
    principalOf,
    splitMemberKey,
    dmKeyFor,
    mayRead,
    can,
    loadConversation,
    listConversations,
    countUnread,
    memberKeysOf,
    memberKeysOfMany,
    isTeamMember,
};
