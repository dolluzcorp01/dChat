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

// ═════════════════════════════════════════════════════════════════════════
//  THE WORKSPACE WALL.
//
//  THE RULE, IN SIR'S WORDS: the workspace decides who can talk. Two people
//  who no longer share any workspace are out of its channels and groups, and
//  their one to one chat is hidden for both of them. Nothing is deleted: if
//  they share a workspace again, the chat comes back with its whole history.
//  Two people who still share another workspace keep the chat.
//
//  WHY A ROOM AND A CHAT ARE ASKED DIFFERENT QUESTIONS.
//
//  A channel or a group IS a thing inside one workspace. It is asked the
//  plain question: is its workspace one of mine, right now. Lose the
//  workspace and you lose its rooms, which is the whole point of a
//  workspace.
//
//  A one to one chat is between two people. It is filed under a workspace
//  only because the schema needs a team_id on every row, and that filing is
//  an accident of where the chat was started, not a fact about the chat. So
//  it is asked the real question instead: DO THE TWO OF US STILL SHARE A
//  LIVE WORKSPACE, ANY LIVE WORKSPACE. Not the one the row happens to name.
//
//  That difference is not a loophole, it is the rule working. On 24 December
//  the plain question was asked of a DM too, and switching "Include Dolluz
//  leadership" off took sir out of one workspace and took his chat with
//  Pavithran away with it, although the two of them still shared others. The
//  chat had nothing to do with that workspace. Asking where the row is filed
//  gave the wrong answer; asking whether they still share a workspace gives
//  the right one.
//
//  IT IS EXACTLY AS STRICT FOR A CLIENT. A client's whole presence in dChat
//  is the workspace they were invited into, so taking them off their only
//  workspace leaves them sharing nothing with anybody, and every chat they
//  had goes quiet in both directions at once. That is how a client is taken
//  out of dChat and it still works, because the test is about sharing a
//  workspace rather than about who is a client.
//
//  ARCHIVED AND DELETED DO NOT COUNT AS SHARING. A workspace nobody should
//  still be talking in cannot be the thing keeping a chat alive.
// ═════════════════════════════════════════════════════════════════════════

// "The other people in this chat and I still share a live workspace."
//
// team_member.member_key is a generated column, 'e:DZIND002' or 'c:41', the
// same key conversation_member keeps, so the two tables join directly and
// no key is ever built by hand here.
//
// Written for a one to one chat, where "the others" is one person. It is
// correct for more: it asks that EVERY other live member shares a workspace
// with the viewer, by looking for one who does not.
const SHARES_A_WORKSPACE = `NOT EXISTS (
                    SELECT 1
                      FROM conversation_member other
                     WHERE other.conversation_id = c.conversation_id
                       AND other.removed_time IS NULL
                       AND other.member_key <> ?
                       AND NOT EXISTS (
                            SELECT 1
                              FROM team_member mine
                              JOIN team_member theirs
                                ON theirs.team_id = mine.team_id
                               AND theirs.member_key = other.member_key
                               AND theirs.removed_time IS NULL
                              JOIN team shared
                                ON shared.team_id = mine.team_id
                               AND shared.deleted_time IS NULL
                               AND shared.status = 'active'
                             WHERE mine.member_key = ?
                               AND mine.removed_time IS NULL))`;

// A one to one chat is in scope when the viewer holds a live membership of
// it and still shares a workspace with the other person. Where the row is
// filed does not come into it.
const DM_DOOR = `(c.kind = 'dm'
                AND cm.conv_member_id IS NOT NULL
                AND ${SHARES_A_WORKSPACE})`;

// The WHERE fragment and the parameters that go with it, in the order the
// placeholders appear.
//
// An empty team list is not the end of the story, and an empty IN () is a
// syntax error either way, so the rooms half is left out entirely rather
// than handed an empty array. Somebody in no workspace at all then matches
// nothing: they share no workspace with anybody, so the chat half is false
// for every row too, which is the rule and not a special case.
function teamScope(teams, viewerKey) {
    const live = (Array.isArray(teams) ? teams : [])
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0);

    const dm = { sql: DM_DOOR, params: [viewerKey, viewerKey] };
    if (!live.length) return dm;

    return {
        sql: `((c.kind <> 'dm' AND c.team_id IN (?)) OR ${DM_DOOR})`,
        params: [live, ...dm.params],
    };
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
//   A CHANNEL IS THE WORKSPACE TALKING TO ITSELF, and from 25 December
//   nobody runs one from inside dChat. Sir's screens show channels
//   everywhere (F2 pages 6, 7, 9 and 10) and show no way at all for a user
//   to make one: the only place one is born is the Create workspace form in
//   dAdmin, with its Starter channels. So the rule is the simple one that
//   screen implies - everybody in the workspace is in every one of its
//   channels, automatically, and that is the whole of the membership
//   question.
//
//   Which means there is nothing left in here to grant. No creating, no
//   renaming, no archiving, no adding, no removing, and NO LEAVING: you are
//   in a channel because you are in the workspace, so leaving one would
//   last until the next time anybody looked. All of it lives in dAdmin,
//   where membership of the workspace is already decided. Everybody in the
//   workspace reads and writes.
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
    // ── THE TEAM CHAT, BEFORE ANYTHING ELSE ──────────────────────────────
    //
    // One room per team, named after the team, holding exactly the team.
    // It is stored as a group because that is what it is - a private room
    // with a name and a member list - but NOTHING about it is run from
    // inside dChat. Renaming it happens in dAdmin by renaming the team;
    // the member list is the team's; and there is no leaving, because you
    // are in it for as long as you are in the team and leaving would last
    // until the next time anybody looked.
    //
    // An archived team is a closed room: everything in it stays readable
    // and nobody can post. Checked here rather than left to archived_time
    // alone, so a team archived while the room's own flag has not caught
    // up is still read-only.
    if (row && Number(row.is_team_chat) === 1) {
        const live = Boolean(row.conv_member_id)
            && !row.archived_time
            && String(row.team_status || "active") !== "archived";
        return {
            post: live,
            rename: false,
            archive: false,
            manageMembers: false,
            addMembers: false,
            leave: false,
        };
    }

    // There used to be an `employee` flag here, and only the channel case
    // read it. A channel grants nothing now, so being staff no longer buys
    // anything a group or a DM does not already decide by membership.
    const member = Boolean(row && row.conv_member_id);
    const owner = member && row.role === "owner";
    const archived = Boolean(row && row.archived_time);

    switch (row && row.kind) {
        case "channel":
            return {
                post: member || !row.is_private ? !archived : false,
                // Every one of these is dAdmin's now. See the note above.
                rename: false,
                archive: false,
                manageMembers: false,
                addMembers: false,
                leave: false,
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

    const key = memberKeyOf(actor);
    if (!key) return null;

    // No early return for an empty team list any more: see teamScope. A
    // one to one chat is judged by whether the two of them still share a
    // workspace, so an empty list is an answer rather than a short circuit.
    const scope = teamScope(teams, key);

    const rows = await q(
        `SELECT c.conversation_id, c.team_id, c.kind, c.name, c.topic,
                c.is_private, c.is_team_chat, c.dm_key, c.created_by, c.created_time,
                c.archived_time, c.deleted_time,
                c.last_message_id, c.last_message_time,
                t.name AS team_name, t.client_id, t.status AS team_status,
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
            AND ${scope.sql}
          LIMIT 1`,
        [key, id, ...scope.params]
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
    const key = memberKeyOf(actor);
    if (!key) return [];

    const scope = teamScope(teams, key);

    return q(
        `SELECT c.conversation_id, c.team_id, c.kind, c.name, c.topic,
                c.is_private, c.is_team_chat, c.created_by, c.created_time,
                c.archived_time, c.last_message_id, c.last_message_time,
                t.name AS team_name, t.client_id, t.status AS team_status,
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
                -- THE TWO CHIPS, Tasks and Mentions, ARE NOT ASKED FOR
                -- HERE. They used to be, as two EXISTS in this SELECT, and
                -- that made the whole sidebar depend on them: one wrong
                -- column name in either and nobody could load a single
                -- chat. They are a second, separate question now; see
                -- chipsFor below.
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
            AND ${scope.sql}
            AND (cm.conv_member_id IS NOT NULL
                 OR (c.kind = 'channel' AND c.is_private = 0))
          ORDER BY cm.is_starred DESC, cm.sort_order ASC,
                   c.last_message_time DESC, c.conversation_id DESC`,
        // unread, then the membership join, then the scope.
        [key, key, ...scope.params]
    );
}

// ── THE TWO CHIPS, ASKED SEPARATELY ──────────────────────────────────────
// Which of these rooms hold a task card, and which of them named me.
//
// A SECOND QUESTION ON PURPOSE. These two feed the Tasks and Mentions
// chips above the chat list, and a chip is a convenience: nobody's work
// stops because one is wrong. The sidebar itself is not a convenience, and
// it must load even when this cannot be answered. So this never throws: it
// says what went wrong in the log and returns nothing, both chips go quiet,
// and every row still arrives.
//
// EXISTS AND NOT COUNT. Neither chip draws a number, so the database can
// stop at the first row it finds.
async function chipsFor(conversationIds, memberKey) {
    const out = new Map();
    const ids = [...new Set((conversationIds || []).map(Number).filter(Boolean))];
    if (!ids.length || !memberKey) return out;

    try {
        const rows = await q(
            `SELECT c.conversation_id,
                    EXISTS (SELECT 1
                              FROM message tc
                             WHERE tc.conversation_id = c.conversation_id
                               AND tc.ticket_id IS NOT NULL
                               AND tc.deleted_time IS NULL) AS has_task,
                    -- @channel and @here count: being named by a word that
                    -- means everybody is still being named. The mention rows
                    -- are written by the server from the message text, never
                    -- by the browser, so this cannot be gamed by typing an @.
                    EXISTS (SELECT 1
                              FROM message_mention mm
                              JOIN message mmg
                                ON mmg.message_id = mm.message_id
                               AND mmg.conversation_id = c.conversation_id
                               AND mmg.deleted_time IS NULL
                             WHERE mm.mention_key IN (?, '@channel', '@here')) AS mentions_me
               FROM conversation c
              WHERE c.conversation_id IN (?)`,
            [memberKey, ids]
        );
        for (const row of rows) {
            out.set(Number(row.conversation_id), {
                has_task: Boolean(Number(row.has_task)),
                mentions_me: Boolean(Number(row.mentions_me)),
            });
        }
    } catch (e) {
        // Quiet chips, a working list. The reason is logged because a chip
        // that silently never matches anything is worse than one that is
        // missing: nobody would think to look for it.
        console.error("chat list chips unavailable:", e.code || e.message);
        return new Map();
    }
    return out;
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
    const key = memberKeyOf(actor);
    if (!key) return empty;

    const scope = teamScope(teams, key);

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
                   AND ${scope.sql}
                   AND (cm.conv_member_id IS NOT NULL
                        OR (c.kind = 'channel' AND c.is_private = 0))
           ) AS n
          WHERE n.unread > 0`,
        [key, key, ...scope.params]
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
    chipsFor,
    teamScope,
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
