// ============================================================================
//  CONVERSATIONS. Channels, group chats and one to one DMs.
//
//  Mounted at /api/v1/conversations, behind verifyJWT, so every request here
//  already has a live actor and the team list read for THIS request. No route
//  in this file reads a team id, a conversation id or a member key from the
//  request and believes it: every one of them is checked against that list by
//  utils/conversations, which is the only place the rule lives.
//
//  WHAT A 404 MEANS HERE. "Not found" covers three things that must be
//  indistinguishable from outside: it does not exist, it is in a team you are
//  not in, and it is private and you are not in it. A 403 on the third would
//  confirm a private chat exists and would be a slower way of leaking the same
//  thing. See the header of utils/conversations.js.
//
//  ONE PIECE OF MESSAGE TEXT IS READ HERE AND NOWHERE ELSE IN THIS FILE: the
//  last line of each conversation, for the sidebar preview the frozen F1
//  screen shows. It is never logged, and it is not sent at all to somebody
//  who has turned "Hide message previews" on. Everything else here reads ids
//  and counts.
// ============================================================================

const express = require("express");
const { rateLimit } = require("express-rate-limit");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const dadmin = require("../../server/auth/dadmin");
const bus = require("../../server/realtime/bus");
const { getSetting } = require("./utils/settings");
const { alwaysInEmployees } = require("./utils/always_in");
const conv = require("./utils/conversations");
const { prefsFor } = require("./utils/person_pref");
const presence = require("../../server/realtime/presence");
const lastSeen = require("./utils/last_seen");

const router = express.Router();

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// Creating rooms is not something anybody does in bulk. This is a ceiling on
// a script, not on a person: a hundred a minute is far more than the busiest
// real use and far less than a loop.
const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 100,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { message: "Too many changes. Please slow down." },
});

router.use(verifyJWT);

const NOT_FOUND = "Conversation not found.";

// ── Small helpers ────────────────────────────────────────────────────────

const trim = (v, max) => String(v === undefined || v === null ? "" : v).trim().slice(0, max);

// A channel name people can tell apart. Slack's rules without the slug: no
// leading or trailing space, no newlines, something in it.
function cleanName(value) {
    const name = trim(value, 120).replace(/\s+/g, " ");
    return name.length >= 1 ? name : null;
}

// What the browser is allowed to know about a conversation. Built here rather
// than returning the row, so a column added to the table later is not served
// to everybody by accident.
function present(row, actor) {
    const rights = conv.can(row, actor);
    return {
        conversation_id: Number(row.conversation_id),
        team_id: Number(row.team_id),
        team_name: row.team_name,
        kind: row.kind,
        name: row.name,
        topic: row.topic,
        is_private: Boolean(row.is_private),
        is_member: Boolean(row.conv_member_id),
        my_role: row.role || null,
        is_starred: Boolean(row.is_starred),
        muted_until: row.muted_until,
        notify_pref: row.notify_pref || "all",
        sort_order: row.sort_order === undefined ? 0 : Number(row.sort_order),
        last_read_message_id: row.last_read_message_id === null || row.last_read_message_id === undefined
            ? null : Number(row.last_read_message_id),
        last_message_id: row.last_message_id === null ? null : Number(row.last_message_id),
        last_message_time: row.last_message_time,
        member_count: row.member_count === undefined ? undefined : Number(row.member_count),
        unread: row.unread === undefined ? undefined : Number(row.unread),
        archived: Boolean(row.archived_time),
        created_by: row.created_by,
        created_time: row.created_time,
        can: rights,
    };
}

// Everybody who should hear about a change to this conversation. Read from
// the database, never from the request.
const audienceOf = (conversationId) =>
    conv.memberKeysOf(conversationId).then((rows) => rows.map((r) => r.member_key));

// The people who are in every channel and every group chat without anybody
// adding them. NEVER IN A DM: a one to one chat is between its two people
// and nobody else, with no exception at all. There used to be one, the
// private chat review, and phase 5 removed it.
//
// NAMED IN A SETTING, NOT THE WHOLE ADMIN TIER. See utils/always_in.js.
//
// AND STILL ONLY PEOPLE WHO ARE ALREADY IN THE TEAM. This adds nobody to the
// team: if somebody on the always-in list has not been mapped to this team,
// they are not put into its rooms either. Otherwise creating a channel would
// be a way to widen a team, which is the one thing every check in this file
// exists to stop.
async function autoAddKeys(teamId, excludeKey) {
    const named = await alwaysInEmployees();
    if (!named.length) return [];

    const rows = await q(
        `SELECT emp_id FROM team_member
          WHERE team_id = ? AND member_type = 'employee' AND removed_time IS NULL`,
        [Number(teamId)]
    );
    if (!rows.length) return [];

    const inTeam = new Set(rows.map((r) => r.emp_id));

    return named
        .filter((id) => inTeam.has(id))
        .map((id) => `e:${id}`)
        .filter((key) => key !== excludeKey);
}

// One membership row. Re-adding somebody who was removed clears the removal
// rather than inserting a second row, which is what the unique key on
// (conversation_id, member_key) requires and what "they are back" means.
async function addMember(conversationId, memberKey, { role = "member", autoAdded = false, addedBy }) {
    const parts = conv.splitMemberKey(memberKey);
    if (!parts) return false;

    await q(
        `INSERT INTO conversation_member
              (conversation_id, member_type, emp_id, client_user_id, role,
               auto_added, added_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
               removed_time = NULL,
               removed_by   = NULL,
               role         = VALUES(role),
               auto_added   = VALUES(auto_added),
               added_by     = VALUES(added_by),
               added_time   = CURRENT_TIMESTAMP(3)`,
        [
            Number(conversationId), parts.member_type, parts.emp_id, parts.client_user_id,
            role, autoAdded ? 1 : 0, addedBy,
        ]
    );
    return true;
}

// ── Names, for a set of member rows ──────────────────────────────────────
// Two directories, each through its own module, resolved once for a whole
// page rather than once per row. Returns a Map of member_key to a name and
// a side, which is everything the sidebar and a member list draw.
//
// A NAME IS NEVER BLANK. Somebody deactivated in dAdmin drops out of the
// employee list but their rows stay, and a chat row with no name on it is
// unusable. They get their id, which is at least true.
async function namesFor(memberRows) {
    const rows = Array.isArray(memberRows) ? memberRows : [];
    const empIds = [...new Set(rows.filter((r) => r.member_type === "employee").map((r) => r.emp_id))];
    const userIds = [...new Set(rows
        .filter((r) => r.member_type === "client_user")
        .map((r) => Number(r.client_user_id)))];

    const [staff, users] = await Promise.all([
        empIds.length ? dadmin.listActiveEmployees() : Promise.resolve([]),
        userIds.length
            ? q(`SELECT client_user_id, first_name, last_name, email
                   FROM client_user
                  WHERE client_user_id IN (?) AND deleted_time IS NULL`, [userIds])
            : Promise.resolve([]),
    ]);

    const byEmp = new Map(staff.map((p) => [p.emp_id, p]));
    const byUser = new Map(users.map((u) => [Number(u.client_user_id), u]));

    const out = new Map();
    for (const row of rows) {
        if (out.has(row.member_key)) continue;
        if (row.member_type === "employee") {
            const person = byEmp.get(row.emp_id);
            out.set(row.member_key, { name: person ? person.name : row.emp_id, side: "Dolluz" });
        } else {
            const user = byUser.get(Number(row.client_user_id));
            const name = user
                ? (`${user.first_name || ""} ${user.last_name || ""}`.trim() || user.email)
                : `Client user ${row.client_user_id}`;
            out.set(row.member_key, { name, side: "Client" });
        }
    }
    return out;
}

// ── The one line under a conversation's name in the sidebar ──────────────
// WHAT IT IS NOT: the stored HTML. The preview is plain text, one line,
// clipped. Putting rendered markup in a sidebar row would mean a link in a
// message becomes a link in the list, and a long bold run becomes a shouting
// row, neither of which anybody asked for.
//
// A DELETED MESSAGE STILL HAS A PREVIEW, and it says it was deleted. The
// alternative is a row whose last line is from an hour ago, which reads as
// nothing having happened since.
const PREVIEW_MAX = 140;

// What ONE file is, for a row in the sidebar.
//
// THE NAME IS NOW SHOWN, which reverses an earlier decision in this file.
// It said a file name in this business can carry a client or a condition
// and the sidebar is the most glanced-at surface in the app. That is
// still true, and it is why a name never goes in an email or a log. But
// the sidebar is behind the team wall, it only ever shows rooms this
// person is already in, and "XLSX" told them nothing about which of
// today's four spreadsheets had arrived. Pavithran asked for the name on
// 19 December and the F1 screens show it.
//
// THE TYPE IS NOT SPELLED OUT HERE. The browser draws the same tile it
// draws everywhere else, from the one table in src/files/fileType.js, so
// the sidebar and the message cannot call the same file two things, as
// they did: "XLSX" here and "XLS" in the chat.
function oneFilePreview(file) {
    if (!file) return { kind: "file", text: "Sent a file" };
    return {
        kind: "file",
        // The text is the fallback, and it is what a screen reader and
        // the notification title use.
        text: String(file.original_name || "Sent a file"),
        file: {
            name: String(file.original_name || ""),
            mime_type: String(file.mime_type || ""),
            is_image: String(file.mime_type || "").startsWith("image/") ? 1 : 0,
        },
    };
}

function previewOf(row, files) {
    if (!row.last_message_id) return null;
    if (row.last_deleted_time) return { kind: "deleted", text: "Message deleted" };
    if (row.last_kind === "voice") return { kind: "voice", text: "Voice note" };

    // A MESSAGE WITH WORDS SHOWS ITS WORDS, even when it carries files:
    // what somebody wrote is more use in a sidebar than what they
    // attached. Only a message that is nothing but files is described by
    // its files.
    if (!row.last_body_text && (row.last_kind === "file" || row.last_attachment_count)) {
        const n = Number(row.last_attachment_count || 0);
        if (n > 1) return { kind: "file", text: `Sent ${n} files` };
        return oneFilePreview(files && files[0]);
    }

    const text = String(row.last_body_text || "")
        .replace(/```[\s\S]*?```/g, " code ")   // a code block is not a preview
        .replace(/\s+/g, " ")
        .trim();
    if (!text) return null;
    return {
        kind: "text",
        text: text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX - 1)}\u2026` : text,
    };
}

// ── GET / ────────────────────────────────────────────────────────────────
// The sidebar. Everything this person may see, across every team they are in,
// in the order the sidebar draws it: starred first, then their own drag
// order, then most recently spoken in.
//
// It carries three things the bare rows do not, because the F1 sidebar draws
// all three and a second request per row would be a hundred requests:
//
//   members   who is in each chat, so a DM can be named after the other
//             person and a row can draw a face and a dot
//   preview   the last line, unless this person has turned previews off
//   presence  online or away, for the people in those lists and nobody else
router.get("/", async (req, res) => {
    try {
        const rows = await conv.listConversations(req.actor, req.teams);
        if (!rows.length) return res.json({ conversations: [], presence: {} });

        const me = conv.memberKeyOf(req.actor);
        const memberMap = await conv.memberKeysOfMany(rows.map((r) => r.conversation_id));

        // Everybody named anywhere on this page: the members of every room,
        // plus whoever spoke last in one, who may since have left it.
        const all = [...memberMap.values()].flat();
        for (const row of rows) {
            if (!row.last_sender_key) continue;
            if (all.some((m) => m.member_key === row.last_sender_key)) continue;
            const parts = conv.splitMemberKey(row.last_sender_key);
            if (parts) all.push({ member_key: row.last_sender_key, ...parts });
        }

        const [names, prefs] = await Promise.all([
            namesFor(all),
            prefsFor(me),
        ]);

        // The files on the last message of each row, but ONLY where that
        // message has no words: those are the only rows whose preview is
        // built from a file. One query for the page, and nothing at all
        // when no row needs it.
        const wordless = rows
            .filter((r) => r.last_message_id && !r.last_body_text && Number(r.last_attachment_count || 0) > 0)
            .map((r) => Number(r.last_message_id));

        const filesByMessage = new Map();
        if (wordless.length) {
            try {
                const found = await q(
                    `SELECT message_id, mime_type, original_name
                       FROM message_attachment
                      WHERE message_id IN (?) AND deleted_time IS NULL
                      ORDER BY attachment_id ASC`,
                    [wordless]
                );
                for (const f of found) {
                    const key = Number(f.message_id);
                    if (!filesByMessage.has(key)) filesByMessage.set(key, []);
                    filesByMessage.get(key).push(f);
                }
            } catch (e) {
                // A sidebar that says "Sent a file" is worse than one that
                // says "Photo" and better than one that does not load.
                console.error("preview file lookup failed:", e.code || e.message);
            }
        }

        // ── Which rooms have a live escalation ───────────────────────
        // One query for the page. The ids are the ones listConversations
        // already pulled through the wall, so this counts nothing nobody
        // may see. Open AND acknowledged both count: an escalation somebody
        // has picked up is still the reason to look at that chat first, and
        // a marker that disappears the moment an admin acknowledges would
        // tell the client it had gone away.
        const liveEscalations = new Map();
        try {
            const found = await q(
                `SELECT conversation_id, COUNT(*) AS n
                   FROM escalation
                  WHERE conversation_id IN (?)
                    AND deleted_time IS NULL
                    AND status IN ('open', 'acknowledged')
                  GROUP BY conversation_id`,
                [rows.map((r) => Number(r.conversation_id))]
            );
            for (const e of found) liveEscalations.set(Number(e.conversation_id), Number(e.n));
        } catch (e) {
            // A list without markers is a list. A list that does not load
            // is not.
            console.error("escalation markers could not be counted:", e.code || e.message);
        }

        const conversations = rows.map((row) => {
            const id = Number(row.conversation_id);
            const members = (memberMap.get(id) || []).map((m) => ({
                member_key: m.member_key,
                name: (names.get(m.member_key) || {}).name || m.member_key,
                side: (names.get(m.member_key) || {}).side || "Dolluz",
                is_me: m.member_key === me,
            }));

            const preview = prefs.hide_previews
                ? null
                : previewOf(row, filesByMessage.get(Number(row.last_message_id)));
            const who = row.last_sender_key
                ? {
                    member_key: row.last_sender_key,
                    name: (names.get(row.last_sender_key) || {}).name || row.last_sender_key,
                    is_me: row.last_sender_key === me,
                }
                : null;

            return {
                ...present(row, req.actor),
                members,
                // Sent even when the preview is hidden, because the row
                // still shows the time and "You:" tells somebody whether
                // they are waiting on a reply.
                last_sender: who,
                preview,
                // A count, not a flag, so the row can say "2" when two
                // things in the same chat are waiting on somebody.
                open_escalations: liveEscalations.get(id) || 0,
            };
        });

        res.json({
            conversations,
            presence: presence.statusFor([...new Set([...names.keys()])]),
            previews_hidden: Boolean(prefs.hide_previews),
        });
    } catch (e) {
        console.error("conversations list failed:", e.message);
        res.status(503).json({ message: "Could not load your conversations. Try again shortly." });
    }
});

// ── POST / ───────────────────────────────────────────────────────────────
// Create a channel, a group chat or a DM.
//
// A DM IS IDEMPOTENT AND THE OTHER TWO ARE NOT. Asking for a DM that already
// exists returns the existing one rather than refusing, because "message this
// person" is a thing the front end does every time somebody is clicked and
// there is only ever one DM between two people in a team. The unique key on
// (team_id, dm_key) is what makes that true even when both of them click at
// the same moment: the loser of the race reads the winner's row back.
router.post("/", writeLimiter, async (req, res) => {
    const teamId = Number(req.body?.team_id);
    const kind = trim(req.body?.kind, 10);
    const wantPrivate = Boolean(req.body?.is_private);
    const asked = Array.isArray(req.body?.members) ? req.body.members : [];

    if (!["channel", "group", "dm"].includes(kind)) {
        return res.status(400).json({ message: "Choose a channel, a group chat or a direct message." });
    }
    if (!Number.isInteger(teamId) || !req.teams.includes(teamId)) {
        // Same answer as a team that does not exist. A team id is a thing
        // somebody can count upwards through.
        return res.status(404).json({ message: "Team not found." });
    }

    const me = conv.memberKeyOf(req.actor);
    if (!me) return res.status(401).json({ message: "Not signed in." });

    // Clients do not run channels. See the rule in utils/conversations.js.
    if (kind === "channel" && req.actor.kind !== "employee") {
        return res.status(403).json({ message: "Only Dolluz staff can create a channel." });
    }

    try {
        // Everybody named has to already be in the team. This is the check
        // that stops a request naming somebody outside the wall from putting
        // them inside one of its rooms.
        const invited = [...new Set(asked.map((k) => trim(k, 40)))].filter((k) => k && k !== me);
        for (const key of invited) {
            if (!conv.splitMemberKey(key)) {
                return res.status(400).json({ message: "One of the people named is not valid." });
            }
            if (!(await conv.isTeamMember(teamId, key))) {
                return res.status(400).json({ message: "Everybody in a conversation has to be in the team first." });
            }
        }

        // ── DM ───────────────────────────────────────────────────────────
        if (kind === "dm") {
            if (invited.length !== 1) {
                return res.status(400).json({ message: "A direct message is between two people." });
            }
            const dmKey = conv.dmKeyFor(me, invited[0]);
            if (!dmKey) return res.status(400).json({ message: "A direct message is between two people." });

            const existing = await q(
                `SELECT conversation_id FROM conversation
                  WHERE team_id = ? AND dm_key = ? AND deleted_time IS NULL
                  LIMIT 1`,
                [teamId, dmKey]
            );

            let id = existing[0] ? Number(existing[0].conversation_id) : null;
            if (!id) {
                try {
                    const made = await q(
                        `INSERT INTO conversation (team_id, kind, is_private, dm_key, created_by)
                         VALUES (?, 'dm', 1, ?, ?)`,
                        [teamId, dmKey, me]
                    );
                    id = Number(made.insertId);
                } catch (err) {
                    // Both of them clicked at once. The unique key refused the
                    // second insert, which is exactly what it is for, so read
                    // back the one that won rather than failing the loser.
                    if (err && err.code === "ER_DUP_ENTRY") {
                        const again = await q(
                            `SELECT conversation_id FROM conversation
                              WHERE team_id = ? AND dm_key = ? LIMIT 1`,
                            [teamId, dmKey]
                        );
                        id = again[0] ? Number(again[0].conversation_id) : null;
                    }
                    if (!id) throw err;
                }
                // Both people, both as plain members. A DM has no owner.
                await addMember(id, me, { addedBy: me });
                await addMember(id, invited[0], { addedBy: me });
            }

            const row = await conv.loadConversation(id, req.actor, req.teams);
            if (!row) return res.status(404).json({ message: NOT_FOUND });
            bus.toMembers(await audienceOf(id), "conversation:new", { conversation_id: id });
            return res.status(existing[0] ? 200 : 201).json({ conversation: present(row, req.actor) });
        }

        // ── Channel and group ────────────────────────────────────────────
        let name = null;
        if (kind === "channel") {
            name = cleanName(req.body?.name);
            if (!name) return res.status(400).json({ message: "Give the channel a name." });

            // Two channels with the same name in one team is a thing people
            // ask about rather than a thing they want. Checked here rather
            // than by a unique key, because the table also holds groups and
            // DMs, which have no name and must not be constrained by one.
            const clash = await q(
                `SELECT conversation_id FROM conversation
                  WHERE team_id = ? AND kind = 'channel' AND name = ?
                    AND deleted_time IS NULL
                  LIMIT 1`,
                [teamId, name]
            );
            if (clash.length) {
                return res.status(409).json({ message: "A channel with that name already exists in this team." });
            }
        } else {
            // A group may be named, and usually is not. Its name on screen is
            // whoever is in it.
            name = req.body?.name ? cleanName(req.body.name) : null;
            if (invited.length < 1) {
                return res.status(400).json({ message: "Pick at least one person for the group." });
            }
        }

        const extras = await autoAddKeys(teamId, me);
        const everyone = [...new Set([me, ...invited, ...extras])];

        // The limit counts everybody in the room, employees and client users
        // alike, which is what the setting's own comment promises.
        if (kind === "group") {
            const limit = Number(await getSetting("group_member_limit")) || 12;
            if (everyone.length > limit) {
                return res.status(400).json({
                    message: `A group chat holds up to ${limit} people, and this one would have ${everyone.length}.`,
                });
            }
        }

        const made = await q(
            `INSERT INTO conversation (team_id, kind, name, topic, is_private, created_by)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
                teamId, kind, name, trim(req.body?.topic, 255) || null,
                kind === "group" ? 1 : (wantPrivate ? 1 : 0),
                me,
            ]
        );
        const id = Number(made.insertId);

        await addMember(id, me, { role: "owner", addedBy: me });
        for (const key of invited) await addMember(id, key, { addedBy: me });
        for (const key of extras) await addMember(id, key, { autoAdded: true, addedBy: "SYSTEM" });

        const row = await conv.loadConversation(id, req.actor, req.teams);

        // A public channel is news to the whole team. Anything else is news
        // only to the people in it.
        if (kind === "channel" && !row.is_private) {
            bus.toTeam(teamId, "conversation:new", { conversation_id: id, team_id: teamId });
        } else {
            bus.toMembers(await audienceOf(id), "conversation:new", { conversation_id: id, team_id: teamId });
        }

        res.status(201).json({ conversation: present(row, req.actor) });
    } catch (e) {
        console.error("conversation create failed:", e.message);
        res.status(503).json({ message: "Could not create that conversation. Try again shortly." });
    }
});

// ── GET /unread ──────────────────────────────────────────────────────────
// The badge on the Chats icon in the rail, and the count in the tab title.
//
// It is ABOVE /:id on purpose. Express matches in order, so a route added
// below would never be reached: "unread" would be read as a conversation id.
//
// The front end asks again on every message event rather than adding one
// to a number it is holding, for the same reason the escalation badge does:
// a tab that counted its own events drifts the first time one is missed in
// a reconnect, and a quietly wrong number on a rail is worse than none.
router.get("/unread", async (req, res) => {
    try {
        const counts = await conv.countUnread(req.actor, req.teams);
        res.json(counts);
    } catch (e) {
        console.error("unread count failed:", e.message);
        // A rail with no badge, and nothing said on screen: "could not
        // count your chats" is noise on a page nobody asked it on.
        res.status(503).json({ message: "Could not count your unread chats." });
    }
});

// ── GET /:id ─────────────────────────────────────────────────────────────
// One conversation and who is in it. The member list is the answer to "who
// can see what I say here", so it is shown to everybody who may read the
// conversation, including clients: a client who cannot see who is in the room
// cannot judge what to put in it.
router.get("/:id", async (req, res) => {
    try {
        const row = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!row) return res.status(404).json({ message: NOT_FOUND });

        const members = await conv.memberKeysOf(row.conversation_id);

        // Names come from the two directories, each through its own module.
        const empIds = members.filter((m) => m.member_type === "employee").map((m) => m.emp_id);
        const userIds = members.filter((m) => m.member_type === "client_user").map((m) => m.client_user_id);

        const staff = empIds.length ? await dadmin.listActiveEmployees() : [];
        const byEmp = new Map(staff.map((p) => [p.emp_id, p]));

        const users = userIds.length
            ? await q(
                `SELECT client_user_id, first_name, last_name, email, status
                   FROM client_user
                  WHERE client_user_id IN (?) AND deleted_time IS NULL`,
                [userIds]
            )
            : [];
        const byUser = new Map(users.map((u) => [Number(u.client_user_id), u]));

        // WHEN SOMEBODY WAS LAST SEEN, IN A ONE TO ONE CHAT ONLY. The
        // header of a DM says "Online" or "Last seen 14:32", the way every
        // chat app does, and the other person is somebody this person is
        // already in a team and a private chat with. In a group or a
        // channel it is not asked for and not sent: "last seen" beside
        // twelve names is a staff monitoring screen, which the F1 note says
        // is admin-only and this is not.
        const seen = row.kind === "dm"
            ? await lastSeen.forKeys(members.map((m) => m.member_key))
            : {};

        res.json({
            conversation: present(row, req.actor),
            // Online or away for the people in THIS room, and nobody else.
            // Asked for by key, so it cannot become a list of who is at
            // their desk across the company.
            presence: presence.statusFor(members.map((m) => m.member_key)),
            last_seen: seen,
            members: members.map((m) => {
                if (m.member_type === "employee") {
                    const p = byEmp.get(m.emp_id);
                    return {
                        member_key: m.member_key, kind: "employee", id: m.emp_id,
                        name: p ? p.name : m.emp_id, role: m.role,
                        auto_added: Boolean(m.auto_added), side: "Dolluz",
                    };
                }
                const u = byUser.get(Number(m.client_user_id));
                const name = u ? `${u.first_name || ""} ${u.last_name || ""}`.trim() || u.email : "";
                return {
                    member_key: m.member_key, kind: "client", id: Number(m.client_user_id),
                    name, role: m.role, auto_added: Boolean(m.auto_added), side: "Client",
                };
            }),
        });
    } catch (e) {
        console.error("conversation read failed:", e.message);
        res.status(503).json({ message: "Could not load that conversation. Try again shortly." });
    }
});

// ── PATCH /:id ───────────────────────────────────────────────────────────
// Rename, or change the topic.
router.patch("/:id", writeLimiter, async (req, res) => {
    try {
        const row = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!row) return res.status(404).json({ message: NOT_FOUND });

        const rights = conv.can(row, req.actor);
        if (!rights.rename) {
            return res.status(403).json({
                message: row.kind === "dm"
                    ? "A direct message cannot be renamed."
                    : "You cannot rename this conversation.",
            });
        }

        const sets = [];
        const params = [];

        if (req.body?.name !== undefined) {
            const name = cleanName(req.body.name);
            if (row.kind === "channel" && !name) {
                return res.status(400).json({ message: "Give the channel a name." });
            }
            if (name && row.kind === "channel") {
                const clash = await q(
                    `SELECT conversation_id FROM conversation
                      WHERE team_id = ? AND kind = 'channel' AND name = ?
                        AND conversation_id <> ? AND deleted_time IS NULL
                      LIMIT 1`,
                    [row.team_id, name, row.conversation_id]
                );
                if (clash.length) {
                    return res.status(409).json({ message: "A channel with that name already exists in this team." });
                }
            }
            sets.push("name = ?");
            params.push(name);
        }

        if (req.body?.topic !== undefined) {
            sets.push("topic = ?");
            params.push(trim(req.body.topic, 255) || null);
        }

        if (!sets.length) return res.status(400).json({ message: "Nothing to change." });

        await q(
            `UPDATE conversation SET ${sets.join(", ")}, updated_by = ?
              WHERE conversation_id = ?`,
            [...params, conv.memberKeyOf(req.actor), row.conversation_id]
        );

        const after = await conv.loadConversation(row.conversation_id, req.actor, req.teams);
        bus.toMembers(await audienceOf(row.conversation_id), "conversation:updated", {
            conversation_id: Number(row.conversation_id),
        });
        res.json({ conversation: present(after, req.actor) });
    } catch (e) {
        console.error("conversation update failed:", e.message);
        res.status(503).json({ message: "Could not save that change. Try again shortly." });
    }
});

// ── POST /:id/archive and /:id/unarchive ─────────────────────────────────
// Archived, never deleted. A conversation with history in it is a record, and
// CLAUDE.md asks that anything a person can create they can also put away.
// Putting it away is reversible, which is why there are two routes and not a
// toggle: a toggle on a slow connection archives twice and nobody can tell.
for (const [path, archiving] of [["/:id/archive", true], ["/:id/unarchive", false]]) {
    router.post(path, writeLimiter, async (req, res) => {
        try {
            const row = await conv.loadConversation(req.params.id, req.actor, req.teams);
            if (!row) return res.status(404).json({ message: NOT_FOUND });

            if (!conv.can(row, req.actor).archive) {
                return res.status(403).json({
                    message: row.kind === "dm"
                        ? "A direct message cannot be archived. Mute it instead."
                        : "You cannot archive this conversation.",
                });
            }

            await q(
                archiving
                    ? `UPDATE conversation SET archived_time = NOW(3), archived_by = ?, updated_by = ?
                        WHERE conversation_id = ? AND archived_time IS NULL`
                    : `UPDATE conversation SET archived_time = NULL, archived_by = NULL, updated_by = ?
                        WHERE conversation_id = ?`,
                archiving
                    ? [conv.memberKeyOf(req.actor), conv.memberKeyOf(req.actor), row.conversation_id]
                    : [conv.memberKeyOf(req.actor), row.conversation_id]
            );

            const after = await conv.loadConversation(row.conversation_id, req.actor, req.teams);
            bus.toMembers(await audienceOf(row.conversation_id), "conversation:updated", {
                conversation_id: Number(row.conversation_id),
            });
            res.json({ conversation: present(after, req.actor) });
        } catch (e) {
            console.error("conversation archive failed:", e.message);
            res.status(503).json({ message: "Could not save that change. Try again shortly." });
        }
    });
}

// ── POST /:id/members ────────────────────────────────────────────────────
router.post("/:id/members", writeLimiter, async (req, res) => {
    try {
        const row = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!row) return res.status(404).json({ message: NOT_FOUND });

        if (!conv.can(row, req.actor).manageMembers) {
            return res.status(403).json({
                message: row.kind === "dm"
                    ? "A direct message is between two people. Start a group chat instead."
                    : "You cannot change who is in this conversation.",
            });
        }

        const asked = Array.isArray(req.body?.members) ? req.body.members : [];
        const keys = [...new Set(asked.map((k) => trim(k, 40)))].filter(Boolean);
        if (!keys.length) return res.status(400).json({ message: "Pick somebody to add." });

        for (const key of keys) {
            if (!conv.splitMemberKey(key)) {
                return res.status(400).json({ message: "One of the people named is not valid." });
            }
            // The team wall again, for the person being added rather than the
            // person asking. This is the line that stops a conversation being
            // used as a door into a team.
            if (!(await conv.isTeamMember(row.team_id, key))) {
                return res.status(400).json({ message: "Everybody in a conversation has to be in the team first." });
            }
        }

        if (row.kind === "group") {
            const already = await conv.memberKeysOf(row.conversation_id);
            const after = new Set([...already.map((m) => m.member_key), ...keys]);
            const limit = Number(await getSetting("group_member_limit")) || 12;
            if (after.size > limit) {
                return res.status(400).json({
                    message: `A group chat holds up to ${limit} people, and this one would have ${after.size}.`,
                });
            }
        }

        for (const key of keys) {
            await addMember(row.conversation_id, key, { addedBy: conv.memberKeyOf(req.actor) });
        }

        const audience = await audienceOf(row.conversation_id);
        bus.toMembers(audience, "conversation:updated", { conversation_id: Number(row.conversation_id) });
        res.json({ added: keys.length, members: audience });
    } catch (e) {
        console.error("conversation add member failed:", e.message);
        res.status(503).json({ message: "Could not add them. Try again shortly." });
    }
});

// ── DELETE /:id/members/:key ─────────────────────────────────────────────
// Removal is soft: removed_time is set and the row stays, so "X was removed"
// can be drawn and so re-adding somebody clears the removal rather than
// making a second row.
router.delete("/:id/members/:key", writeLimiter, async (req, res) => {
    try {
        const row = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!row) return res.status(404).json({ message: NOT_FOUND });

        if (!conv.can(row, req.actor).manageMembers) {
            return res.status(403).json({ message: "You cannot change who is in this conversation." });
        }

        const key = trim(req.params.key, 40);
        if (!conv.splitMemberKey(key)) {
            return res.status(400).json({ message: "That person is not valid." });
        }
        if (key === conv.memberKeyOf(req.actor)) {
            return res.status(400).json({ message: "To take yourself out, leave the conversation." });
        }

        const members = await conv.memberKeysOf(row.conversation_id);
        const target = members.find((m) => m.member_key === key);
        if (!target) return res.status(404).json({ message: "They are not in this conversation." });

        // An admin who is in by the rule cannot be taken out by hand, the way
        // the frozen screen says "Always in" for a team. Removing them would
        // last until the next time the rule was applied and would read as a
        // bug both times.
        if (target.auto_added) {
            return res.status(409).json({
                message: "Dolluz admins are in every channel and group chat and cannot be removed here.",
            });
        }

        await q(
            `UPDATE conversation_member
                SET removed_time = NOW(3), removed_by = ?
              WHERE conversation_id = ? AND member_key = ? AND removed_time IS NULL`,
            [conv.memberKeyOf(req.actor), row.conversation_id, key]
        );

        // The person removed is told too, so their sidebar drops it rather
        // than keeping a room they can no longer open.
        bus.toMembers([...(await audienceOf(row.conversation_id)), key], "conversation:updated", {
            conversation_id: Number(row.conversation_id),
        });
        res.json({ removed: key });
    } catch (e) {
        console.error("conversation remove member failed:", e.message);
        res.status(503).json({ message: "Could not remove them. Try again shortly." });
    }
});

// ── POST /:id/leave ──────────────────────────────────────────────────────
router.post("/:id/leave", writeLimiter, async (req, res) => {
    try {
        const row = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!row) return res.status(404).json({ message: NOT_FOUND });

        if (!conv.can(row, req.actor).leave) {
            return res.status(403).json({
                message: row.kind === "dm"
                    ? "A direct message cannot be left. Mute it instead."
                    : "You are not in this conversation.",
            });
        }

        const me = conv.memberKeyOf(req.actor);
        const members = await conv.memberKeysOf(row.conversation_id);
        const mine = members.find((m) => m.member_key === me);

        if (mine && mine.auto_added) {
            return res.status(409).json({
                message: "You are in this conversation as a Dolluz admin and cannot leave it.",
            });
        }

        // The last owner of a group leaving would leave nobody able to manage
        // it. Said rather than silently handed on, because who runs a group
        // chat is the owner's decision to make.
        if (row.kind === "group" && mine && mine.role === "owner") {
            const others = members.filter((m) => m.member_key !== me);
            if (others.length) {
                const owners = others.filter((m) => m.role === "owner");
                if (!owners.length) {
                    return res.status(409).json({
                        message: "Make somebody else an owner before you leave, or archive the group.",
                    });
                }
            }
        }

        await q(
            `UPDATE conversation_member
                SET removed_time = NOW(3), removed_by = ?
              WHERE conversation_id = ? AND member_key = ? AND removed_time IS NULL`,
            [me, row.conversation_id, me]
        );

        bus.toMembers([...(await audienceOf(row.conversation_id)), me], "conversation:updated", {
            conversation_id: Number(row.conversation_id),
        });
        res.json({ left: true });
    } catch (e) {
        console.error("conversation leave failed:", e.message);
        res.status(503).json({ message: "Could not leave. Try again shortly." });
    }
});

// ── PATCH /:id/prefs ─────────────────────────────────────────────────────
// One person's own view: starred, muted, where it sits in their sidebar, and
// what it notifies them about. Nobody else is affected and nobody else is
// told, which is why this route emits nothing.
//
// Only a member has a view to change. Somebody reading a public channel they
// have not joined has no row to put it in, and starring would silently do
// nothing, so it says so instead.
router.patch("/:id/prefs", writeLimiter, async (req, res) => {
    try {
        const row = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!row) return res.status(404).json({ message: NOT_FOUND });
        if (!row.conv_member_id) {
            return res.status(409).json({ message: "Join this channel first." });
        }

        const sets = [];
        const params = [];

        if (req.body?.is_starred !== undefined) {
            sets.push("is_starred = ?");
            params.push(req.body.is_starred ? 1 : 0);
        }
        if (req.body?.notify_pref !== undefined) {
            const pref = trim(req.body.notify_pref, 10);
            if (!["all", "mentions", "none"].includes(pref)) {
                return res.status(400).json({ message: "Choose all messages, mentions only, or nothing." });
            }
            sets.push("notify_pref = ?");
            params.push(pref);
        }
        if (req.body?.sort_order !== undefined) {
            const order = Number(req.body.sort_order);
            if (!Number.isInteger(order)) {
                return res.status(400).json({ message: "That position is not valid." });
            }
            sets.push("sort_order = ?");
            params.push(order);
        }
        if (req.body?.mute_minutes !== undefined) {
            const minutes = Number(req.body.mute_minutes);
            if (!Number.isFinite(minutes) || minutes < 0) {
                return res.status(400).json({ message: "That mute length is not valid." });
            }
            // 0 means unmute, said in one number rather than a second field.
            if (minutes === 0) {
                sets.push("muted_until = NULL");
            } else {
                sets.push("muted_until = DATE_ADD(NOW(3), INTERVAL ? MINUTE)");
                params.push(Math.min(Math.round(minutes), 60 * 24 * 365));
            }
        }

        if (!sets.length) return res.status(400).json({ message: "Nothing to change." });

        await q(
            `UPDATE conversation_member SET ${sets.join(", ")}
              WHERE conv_member_id = ?`,
            [...params, row.conv_member_id]
        );

        const after = await conv.loadConversation(row.conversation_id, req.actor, req.teams);
        res.json({ conversation: present(after, req.actor) });
    } catch (e) {
        console.error("conversation prefs failed:", e.message);
        res.status(503).json({ message: "Could not save that change. Try again shortly." });
    }
});

// ── POST /:id/join ───────────────────────────────────────────────────────
// A public channel is readable by the team; joining is what puts it in
// somebody's sidebar and gives them a row to keep their own view in.
router.post("/:id/join", writeLimiter, async (req, res) => {
    try {
        const row = await conv.loadConversation(req.params.id, req.actor, req.teams);
        if (!row) return res.status(404).json({ message: NOT_FOUND });
        if (row.conv_member_id) return res.json({ joined: true });

        // loadConversation only returns a non-member row for a public
        // channel, so this is the only case that can reach here. Said out
        // loud anyway, because that is a property of another file.
        if (row.kind !== "channel" || row.is_private) {
            return res.status(403).json({ message: "You cannot join this conversation." });
        }

        const me = conv.memberKeyOf(req.actor);
        await addMember(row.conversation_id, me, { addedBy: me });

        bus.toMembers(await audienceOf(row.conversation_id), "conversation:updated", {
            conversation_id: Number(row.conversation_id),
        });

        const after = await conv.loadConversation(row.conversation_id, req.actor, req.teams);
        res.status(201).json({ conversation: present(after, req.actor) });
    } catch (e) {
        console.error("conversation join failed:", e.message);
        res.status(503).json({ message: "Could not join. Try again shortly." });
    }
});

// previewOf is exported so the wording of a sidebar line can be tested
// without standing up a conversation list: what a row says when a message
// is nothing but files is a rule, and rules deserve their own test.
module.exports = router;
module.exports.previewOf = previewOf;
