// ============================================================================
//  CONVERSATION ISOLATION. The gate on the first half of phase 2.
//
//  THE PROMISE BEING TESTED, in CLAUDE.md's own words: a client must never
//  read, search, download, call or receive events from another team. Phase 1
//  proved it for teams. This file proves it for the rooms inside them, BEFORE
//  the first message is written, because a wall built after the thing it is
//  meant to contain is a wall somebody has to remember to go back for.
//
//  FOUR WAYS IN, AND ALL FOUR ARE SHUT:
//    - another team's public channel, which is public and still not theirs
//    - their own team's private channel they were not put in
//    - another team's private chat
//    - naming somebody outside the team in a request, to pull them in
//
//  THE FAKE DATABASE, same approach and same reason as the phase 1 isolation
//  test: an unreachable host proves the ORDER of checks and can never prove a
//  DECISION, because a decision needs rows. The pool is replaced before the
//  routes are required. No MySQL is contacted. The real-database half of this
//  lives in isolation.dbtest.js and neither replaces the other.
//
//  WHY THE CLIENT HALF IS TESTED THROUGH THE HELPER AND NOT THROUGH HTTP.
//  Client sign-in is a later step: principalFromCookies only ever produces an
//  employee, so there is no client cookie to send yet and will not be until
//  that step lands. The rule itself lives in utils/conversations.js, which is
//  what both the routes and the sockets ask, so it is tested there directly
//  with a client actor. When client sign-in arrives, the HTTP cases below
//  should be run again as a client. That is written down rather than left to
//  be noticed.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const Module = require("node:module");

process.env.DB_HOST = "dchat-test-no-such-host.invalid";
process.env.DB_NAME = "dchat";
process.env.DB_USER = "dchat_app_test";
process.env.DB_PASSWORD = "not-a-real-password";
process.env.DCHAT_SETUP_KEY = "test-key-dddddddddddddddddddddddddddddddd";
process.env.JWT_SECRET = "test-jwt-secret-eeeeeeeeeeeeeeeeeeeeeeee";
process.env.NODE_ENV = "test";

// ── The small world ──────────────────────────────────────────────────────
//  Two clients that must never see each other, the same shape phase 1 used.
//  Everything is TEST_ data invented here: no real company, person or
//  address appears, and no message text appears anywhere in this file.

const CLIENTS = [
    { client_id: 1, name: "TEST Alpha", short_code: "TALPHA", deleted_time: null },
    { client_id: 2, name: "TEST Beta", short_code: "TBETA", deleted_time: null },
];

const TEAMS = [
    { team_id: 11, client_id: 1, name: "Alpha One", status: "active", deleted_time: null },
    { team_id: 21, client_id: 2, name: "Beta One", status: "active", deleted_time: null },
];

const CLIENT_USERS = [
    { client_user_id: 101, client_id: 1, first_name: "TEST", last_name: "AlphaOne", email: "one@test-alpha.invalid", status: "active", deleted_time: null },
    { client_user_id: 201, client_id: 2, first_name: "TEST", last_name: "BetaOne", email: "one@test-beta.invalid", status: "active", deleted_time: null },
];

// Team membership. TEST_ADMIN is in both teams, the way an admin is.
const TEAM_MEMBERS = [
    { team_member_id: 1, team_id: 11, member_type: "employee", emp_id: "TEST_EMP1", client_user_id: null, auto_added: 0, can_invite: 0, removed_time: null },
    { team_member_id: 2, team_id: 11, member_type: "employee", emp_id: "TEST_ADMIN", client_user_id: null, auto_added: 1, can_invite: 0, removed_time: null },
    { team_member_id: 3, team_id: 11, member_type: "client_user", emp_id: null, client_user_id: 101, auto_added: 0, can_invite: 0, removed_time: null },
    { team_member_id: 7, team_id: 11, member_type: "employee", emp_id: "TEST_ADMIN2", client_user_id: null, auto_added: 0, can_invite: 0, removed_time: null },
    { team_member_id: 8, team_id: 11, member_type: "employee", emp_id: "TEST_MGR", client_user_id: null, auto_added: 0, can_invite: 0, removed_time: null },
    { team_member_id: 4, team_id: 21, member_type: "employee", emp_id: "TEST_EMP2", client_user_id: null, auto_added: 0, can_invite: 0, removed_time: null },
    { team_member_id: 5, team_id: 21, member_type: "employee", emp_id: "TEST_ADMIN", client_user_id: null, auto_added: 1, can_invite: 0, removed_time: null },
    { team_member_id: 6, team_id: 21, member_type: "client_user", emp_id: null, client_user_id: 201, auto_added: 0, can_invite: 0, removed_time: null },
];

const CONVERSATIONS = [
    { conversation_id: 1001, team_id: 11, kind: "channel", name: "alpha-general", topic: null, is_private: 0, dm_key: null, created_by: "e:TEST_EMP1", archived_time: null, deleted_time: null, last_message_id: null, last_message_time: null },
    { conversation_id: 1002, team_id: 11, kind: "channel", name: "alpha-escalations", topic: null, is_private: 1, dm_key: null, created_by: "e:TEST_EMP1", archived_time: null, deleted_time: null, last_message_id: null, last_message_time: null },
    { conversation_id: 1003, team_id: 11, kind: "dm", name: null, topic: null, is_private: 1, dm_key: "c:101|e:TEST_EMP1", created_by: "e:TEST_EMP1", archived_time: null, deleted_time: null, last_message_id: null, last_message_time: null },
    { conversation_id: 2001, team_id: 21, kind: "channel", name: "beta-general", topic: null, is_private: 0, dm_key: null, created_by: "e:TEST_EMP2", archived_time: null, deleted_time: null, last_message_id: null, last_message_time: null },
    { conversation_id: 2002, team_id: 21, kind: "dm", name: null, topic: null, is_private: 1, dm_key: "c:201|e:TEST_EMP2", created_by: "e:TEST_EMP2", archived_time: null, deleted_time: null, last_message_id: null, last_message_time: null },
];

const CONV_MEMBERS = [
    { conv_member_id: 1, conversation_id: 1001, member_key: "e:TEST_EMP1", member_type: "employee", emp_id: "TEST_EMP1", client_user_id: null, role: "owner", auto_added: 0, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", last_read_message_id: null, removed_time: null },
    { conv_member_id: 2, conversation_id: 1001, member_key: "e:TEST_ADMIN", member_type: "employee", emp_id: "TEST_ADMIN", client_user_id: null, role: "member", auto_added: 1, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", last_read_message_id: null, removed_time: null },
    { conv_member_id: 3, conversation_id: 1002, member_key: "e:TEST_EMP1", member_type: "employee", emp_id: "TEST_EMP1", client_user_id: null, role: "owner", auto_added: 0, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", last_read_message_id: null, removed_time: null },
    { conv_member_id: 4, conversation_id: 1003, member_key: "e:TEST_EMP1", member_type: "employee", emp_id: "TEST_EMP1", client_user_id: null, role: "member", auto_added: 0, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", last_read_message_id: null, removed_time: null },
    { conv_member_id: 5, conversation_id: 1003, member_key: "c:101", member_type: "client_user", emp_id: null, client_user_id: 101, role: "member", auto_added: 0, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", last_read_message_id: null, removed_time: null },
    { conv_member_id: 6, conversation_id: 2001, member_key: "e:TEST_EMP2", member_type: "employee", emp_id: "TEST_EMP2", client_user_id: null, role: "owner", auto_added: 0, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", last_read_message_id: null, removed_time: null },
    { conv_member_id: 7, conversation_id: 2002, member_key: "e:TEST_EMP2", member_type: "employee", emp_id: "TEST_EMP2", client_user_id: null, role: "member", auto_added: 0, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", last_read_message_id: null, removed_time: null },
    { conv_member_id: 8, conversation_id: 2002, member_key: "c:201", member_type: "client_user", emp_id: null, client_user_id: 201, role: "member", auto_added: 0, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", last_read_message_id: null, removed_time: null },
];

// Messages, for the unread count on the Chats rail icon. Two from
// somebody else in the Alpha public channel, one of the viewer's own
// which must never count as unread to them, one in the Alpha DM, and two
// in Beta that an Alpha reader must never be counted.
//
// No message text anywhere: a body_text column would put words in a test
// file, and the count does not read one.
const MESSAGES = [
    { message_id: 1, conversation_id: 1001, sender_key: "e:TEST_EMP1", deleted_time: null },
    { message_id: 2, conversation_id: 1001, sender_key: "e:TEST_EMP1", deleted_time: null },
    { message_id: 3, conversation_id: 1001, sender_key: "e:TEST_ADMIN", deleted_time: null },
    { message_id: 4, conversation_id: 1003, sender_key: "e:TEST_EMP1", deleted_time: null },
    { message_id: 5, conversation_id: 1003, sender_key: "e:TEST_EMP1", deleted_time: "2026-12-20 09:00:00" },
    { message_id: 6, conversation_id: 2001, sender_key: "e:TEST_EMP2", deleted_time: null },
    { message_id: 7, conversation_id: 2002, sender_key: "e:TEST_EMP2", deleted_time: null },
];

// Live escalations, for the marker on a row and the Escalated chip. One in
// the Alpha client's own DM, one resolved in the Alpha public channel, and
// one in Beta that nobody from Alpha may ever count.
const ESCALATIONS = [
    { escalation_id: 1, conversation_id: 1003, status: "open", deleted_time: null },
    { escalation_id: 2, conversation_id: 1003, status: "acknowledged", deleted_time: null },
    { escalation_id: 3, conversation_id: 1001, status: "resolved", deleted_time: null },
    { escalation_id: 4, conversation_id: 1001, status: "open", deleted_time: "2026-12-19 10:00:00" },
    { escalation_id: 5, conversation_id: 2001, status: "open", deleted_time: null },
];

// The settings this world has. Only the ones a test steers are here;
// everything else falls back to the defaults in utils/settings.js, which is
// what a real database with no row for a key does too.
//
// always_in_every_team is the one that matters in this file. Its real
// default names one person; here it names the test admin, so the tests are
// about the RULE rather than about one employee id.
const SETTINGS = { always_in_every_team: "TEST_ADMIN" };

// Everything written during a test, so a test can prove a write happened AND
// prove one did not.
const WRITES = [];
let nextId = 5000;

// ── The fake pool ────────────────────────────────────────────────────────
//  Matched on what the query is about rather than parsed. Anything it does
//  not recognise throws loudly, so a route quietly reading something new
//  cannot slip past by getting an empty answer back.

function answer(sql, params) {
    const s = sql.replace(/\s+/g, " ").trim();
    const list = (p) => (Array.isArray(p) ? p.map(Number) : [Number(p)]);

    if (/^INSERT|^UPDATE|^DELETE/i.test(s)) {
        WRITES.push({ sql: s, params });

        // The inserts have to take effect, or a second call in the same test
        // would not see what the first one did and an idempotent DM could
        // never be proved.
        if (/^INSERT INTO conversation \(/i.test(s)) {
            const id = ++nextId;
            CONVERSATIONS.push({
                conversation_id: id,
                team_id: Number(params[0]),
                kind: /'dm'/.test(s) ? "dm" : params[1],
                name: /'dm'/.test(s) ? null : (params[2] ?? null),
                topic: null,
                is_private: /'dm'/.test(s) ? 1 : Number(params[4] ?? 0),
                dm_key: /'dm'/.test(s) ? params[1] : null,
                created_by: /'dm'/.test(s) ? params[2] : params[5],
                archived_time: null, deleted_time: null,
                last_message_id: null, last_message_time: null,
            });
            return { insertId: id, affectedRows: 1 };
        }
        if (/^INSERT INTO conversation_member/i.test(s)) {
            const [conversation_id, member_type, emp_id, client_user_id, role, auto_added] = params;
            const member_key = member_type === "employee" ? `e:${emp_id}` : `c:${client_user_id}`;
            const already = CONV_MEMBERS.find(
                (m) => Number(m.conversation_id) === Number(conversation_id) && m.member_key === member_key
            );
            if (already) {
                already.removed_time = null;
                already.role = role;
                already.auto_added = Number(auto_added);
            } else {
                CONV_MEMBERS.push({
                    conv_member_id: ++nextId,
                    conversation_id: Number(conversation_id),
                    member_key, member_type,
                    emp_id: emp_id ?? null,
                    client_user_id: client_user_id ?? null,
                    role, auto_added: Number(auto_added),
                    is_starred: 0, muted_until: null, sort_order: 0,
                    notify_pref: "all", last_read_message_id: null, removed_time: null,
                });
            }
            return { insertId: nextId, affectedRows: 1 };
        }
        if (/^UPDATE conversation_member SET removed_time/i.test(s)) {
            const row = CONV_MEMBERS.find(
                (m) => Number(m.conversation_id) === Number(params[1]) && m.member_key === params[2]
            );
            if (row) row.removed_time = "2026-12-18 12:00:00.000";
            return { affectedRows: row ? 1 : 0 };
        }
        if (/^UPDATE conversation SET/i.test(s)) {
            const id = Number(params[params.length - 1]);
            const row = CONVERSATIONS.find((c) => Number(c.conversation_id) === id);
            if (row) {
                if (/archived_time = NOW/.test(s)) row.archived_time = "2026-12-18 12:00:00.000";
                if (/archived_time = NULL/.test(s)) row.archived_time = null;
                if (/name = \?/.test(s)) row.name = params[0];
            }
            return { affectedRows: row ? 1 : 0 };
        }
        if (/^UPDATE conversation_member SET/i.test(s)) {
            const row = CONV_MEMBERS.find((m) => Number(m.conv_member_id) === Number(params[params.length - 1]));
            if (row && /is_starred = \?/.test(s)) row.is_starred = Number(params[0]);
            return { affectedRows: row ? 1 : 0 };
        }
        return { insertId: ++nextId, affectedRows: 1 };
    }

    // ── utils/conversations.loadConversation ─────────────────────────────
    if (/FROM conversation c JOIN team t/.test(s) && /c.conversation_id = \?/.test(s)) {
        const [key, id, teams] = params;
        const c = CONVERSATIONS.find(
            (x) => Number(x.conversation_id) === Number(id) && !x.deleted_time
        );
        if (!c || !list(teams).includes(Number(c.team_id))) return [];
        const t = TEAMS.find((x) => Number(x.team_id) === Number(c.team_id));
        const cm = CONV_MEMBERS.find(
            (m) => Number(m.conversation_id) === Number(c.conversation_id) &&
                   m.member_key === key && !m.removed_time
        );
        return [{ ...c, team_name: t.name, client_id: t.client_id, ...(cm || {}),
                  conv_member_id: cm ? cm.conv_member_id : null,
                  conversation_id: c.conversation_id, team_id: c.team_id }];
    }

    // ── utils/conversations.countUnread ──────────────────────────────────
    //  The derived table behind the badge on the Chats icon. Worked out
    //  here the same way the database works it out: for every room this
    //  person may see, how many live messages somebody ELSE sent after
    //  their read pointer.
    if (/SELECT COUNT\(\*\) AS chats/.test(s)) {
        const key = params[0];
        const teams = list(params[2]);
        let chats = 0;
        let messages = 0;
        for (const c of CONVERSATIONS) {
            if (c.deleted_time) continue;
            if (!teams.includes(Number(c.team_id))) continue;
            const cm = CONV_MEMBERS.find(
                (m) => Number(m.conversation_id) === Number(c.conversation_id) &&
                       m.member_key === key && !m.removed_time
            );
            const visible = cm || (c.kind === "channel" && !c.is_private);
            if (!visible) continue;
            const since = cm && cm.last_read_message_id ? Number(cm.last_read_message_id) : 0;
            const n = MESSAGES.filter(
                (m) => Number(m.conversation_id) === Number(c.conversation_id) &&
                       !m.deleted_time &&
                       m.sender_key !== key &&
                       Number(m.message_id) > since
            ).length;
            if (n > 0) { chats += 1; messages += n; }
        }
        return [{ chats, messages }];
    }

    // ── utils/conversations.listConversations ────────────────────────────
    if (/FROM conversation c JOIN team t/.test(s)) {
        const key = params[0];
        const teams = list(params[2]);
        return CONVERSATIONS
            .filter((c) => !c.deleted_time && teams.includes(Number(c.team_id)))
            .map((c) => {
                const cm = CONV_MEMBERS.find(
                    (m) => Number(m.conversation_id) === Number(c.conversation_id) &&
                           m.member_key === key && !m.removed_time
                );
                const t = TEAMS.find((x) => Number(x.team_id) === Number(c.team_id));
                return { ...c, team_name: t.name, client_id: t.client_id,
                         ...(cm || {}), conv_member_id: cm ? cm.conv_member_id : null,
                         conversation_id: c.conversation_id, team_id: c.team_id,
                         member_count: CONV_MEMBERS.filter(
                             (m) => Number(m.conversation_id) === Number(c.conversation_id) && !m.removed_time
                         ).length,
                         unread: 0 };
            })
            // The WHERE clause: a membership, or a public channel.
            .filter((r) => r.conv_member_id || (r.kind === "channel" && !r.is_private));
    }

    if (/FROM conversation\b/.test(s) && /dm_key = \?/.test(s)) {
        return CONVERSATIONS.filter(
            (c) => Number(c.team_id) === Number(params[0]) && c.dm_key === params[1] && !c.deleted_time
        ).map((c) => ({ conversation_id: c.conversation_id }));
    }
    if (/FROM conversation\b/.test(s) && /kind = 'channel' AND name = \?/.test(s)) {
        return CONVERSATIONS.filter(
            (c) => Number(c.team_id) === Number(params[0]) && c.kind === "channel" &&
                   c.name === params[1] && !c.deleted_time &&
                   (params[2] === undefined || Number(c.conversation_id) !== Number(params[2]))
        ).map((c) => ({ conversation_id: c.conversation_id }));
    }

    // utils/person_pref.prefsFor. Nobody in these fixtures has set
    // anything, which is the ordinary case and the one the defaults cover.
    if (/FROM person_pref\b/.test(s)) return [];

    if (/FROM conversation_member\b/.test(s) && /SELECT member_key, member_type/.test(s)) {
        return CONV_MEMBERS.filter(
            (m) => Number(m.conversation_id) === Number(params[0]) && !m.removed_time
        );
    }

    // utils/conversations.memberKeysOfMany, which the sidebar uses to name a
    // DM after the other person.
    if (/FROM conversation_member\b/.test(s) && /SELECT conversation_id, member_key/.test(s)) {
        const ids = list(params[0]).map(Number);
        return CONV_MEMBERS.filter(
            (m) => ids.includes(Number(m.conversation_id)) && !m.removed_time
        );
    }

    // ── Team membership ──────────────────────────────────────────────────
    if (/FROM team_member tm JOIN team t/.test(s) && /tm.member_key = \?/.test(s)) {
        return TEAM_MEMBERS.filter((m) => {
            if (m.removed_time) return false;
            if (Number(m.team_id) !== Number(params[0])) return false;
            const key = m.member_type === "employee" ? `e:${m.emp_id}` : `c:${m.client_user_id}`;
            if (key !== params[1]) return false;
            const t = TEAMS.find((x) => Number(x.team_id) === Number(m.team_id));
            return t && !t.deleted_time && t.status === "active";
        }).map((m) => ({ team_member_id: m.team_member_id }));
    }
    // utils/teams.js: which teams is this principal in.
    if (/SELECT tm.team_id FROM team_member tm JOIN team t/.test(s)) {
        const [kind, id] = params;
        return TEAM_MEMBERS.filter((m) => {
            if (m.removed_time) return false;
            if (m.member_type !== kind) return false;
            const t = TEAMS.find((x) => Number(x.team_id) === Number(m.team_id));
            if (!t || t.deleted_time || t.status !== "active") return false;
            return kind === "employee" ? m.emp_id === id : Number(m.client_user_id) === Number(id);
        }).map((m) => ({ team_id: m.team_id }));
    }
    if (/SELECT emp_id FROM team_member/.test(s)) {
        return TEAM_MEMBERS.filter(
            (m) => Number(m.team_id) === Number(params[0]) &&
                   m.member_type === "employee" && !m.removed_time
        ).map((m) => ({ emp_id: m.emp_id }));
    }
    if (/FROM team_member tm LEFT JOIN client_user/.test(s)) {
        return TEAM_MEMBERS.filter(
            (m) => Number(m.team_id) === Number(params[0]) && !m.removed_time
        ).map((m) => {
            const u = CLIENT_USERS.find((x) => Number(x.client_user_id) === Number(m.client_user_id));
            return {
                ...m,
                member_key: m.member_type === "employee" ? `e:${m.emp_id}` : `c:${m.client_user_id}`,
                first_name: u ? u.first_name : null,
                last_name: u ? u.last_name : null,
                client_email: u ? u.email : null,
                client_status: u ? u.status : null,
            };
        });
    }

    if (/FROM team t JOIN client c/.test(s)) {
        const ids = list(params[0]);
        return TEAMS.filter((t) => ids.includes(Number(t.team_id)) && !t.deleted_time && t.status === "active")
            .map((t) => {
                const c = CLIENTS.find((x) => Number(x.client_id) === Number(t.client_id));
                return { ...t, client_name: c.name, short_code: c.short_code };
            });
    }

    if (/FROM client_user/.test(s) && /client_user_id IN \(\?\)/.test(s)) {
        const ids = list(params[0]);
        return CLIENT_USERS.filter((u) => ids.includes(Number(u.client_user_id)) && !u.deleted_time);
    }

    if (/FROM setting/.test(s)) {
        const key = params[0];
        return key in SETTINGS ? [{ setting_value: String(SETTINGS[key]) }] : [];
    }
    if (/FROM login_session_revoke/.test(s)) return [];

    // The escalation marker count on the chat list.
    if (/FROM escalation/.test(s) && /GROUP BY conversation_id/.test(s)) {
        const ids = list(params[0]);
        const by = new Map();
        for (const e of ESCALATIONS) {
            if (e.deleted_time) continue;
            if (!["open", "acknowledged"].includes(e.status)) continue;
            if (!ids.includes(Number(e.conversation_id))) continue;
            by.set(e.conversation_id, (by.get(e.conversation_id) || 0) + 1);
        }
        return [...by].map(([conversation_id, n]) => ({ conversation_id, n }));
    }

    throw new Error(`the fake database was asked something it does not know: ${s.slice(0, 180)}`);
}

const fakePool = {
    query(sql, params, cb) {
        const callback = typeof params === "function" ? params : cb;
        const values = typeof params === "function" ? [] : params;
        setImmediate(() => {
            try {
                callback(null, answer(sql, values));
            } catch (e) {
                callback(e);
            }
        });
    },
};

// ── The fake directory ───────────────────────────────────────────────────

const PEOPLE = {
    TEST_ADMIN: { kind: "employee", emp_id: "TEST_ADMIN", name: "TEST Admin", email: "admin@example.invalid", role: "admin", has_app_access: true },
    TEST_EMP1: { kind: "employee", emp_id: "TEST_EMP1", name: "TEST EmpOne", email: "emp1@example.invalid", role: "user", has_app_access: true },
    TEST_EMP2: { kind: "employee", emp_id: "TEST_EMP2", name: "TEST EmpTwo", email: "emp2@example.invalid", role: "user", has_app_access: true },
    // A second real dAdmin Admin who is NOT on the always-in list. This is
    // the person the old behaviour would have put into every room.
    TEST_ADMIN2: { kind: "employee", emp_id: "TEST_ADMIN2", name: "TEST AdminTwo", email: "admin2@example.invalid", role: "admin", has_app_access: true },
    // A manager who IS on the list in one test, to prove the list cannot
    // widen access past the Admin tier.
    TEST_MGR: { kind: "employee", emp_id: "TEST_MGR", name: "TEST Manager", email: "mgr@example.invalid", role: "manager", has_app_access: true },
};

function preload(request, exports) {
    const resolved = require.resolve(request);
    const mod = new Module(resolved, null);
    mod.filename = resolved;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[resolved] = mod;
}

preload(path.join("..", "..", "..", "config", "db"), () => fakePool);
preload(path.join("..", "..", "auth", "dadmin"), {
    APP_KEY: "dChat",
    liveEmployee: async (emp_id) => PEOPLE[emp_id] || null,
    revokedAtSeconds: async () => null,
    listLiveEmployees: async () => Object.values(PEOPLE),
    listActiveEmployees: async () => Object.values(PEOPLE),
});

const express = require("express");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");

const conversations = require("../../../src/backend_routes/Conversations_server");
const workspaces = require("../../../src/backend_routes/Workspaces_server");
const conv = require("../../../src/backend_routes/utils/conversations");
const { parseList } = require("../../../src/backend_routes/utils/always_in");
const { clearSettingCache } = require("../../../src/backend_routes/utils/settings");

// ── The harness ──────────────────────────────────────────────────────────

async function withServer(fn) {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api/v1/conversations", conversations);
    app.use("/api/v1/workspaces", workspaces);

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}/api/v1`;
    try {
        return await fn(base);
    } finally {
        await new Promise((r) => server.close(r));
    }
}

const tokenFor = (emp_id) => jwt.sign({ emp_id }, process.env.JWT_SECRET, { expiresIn: "7d" });

const as = (base, emp_id) => (method, pathname, body) =>
    fetch(`${base}${pathname}`, {
        method,
        headers: {
            cookie: `dChat_token=${tokenFor(emp_id)}`,
            ...(body ? { "content-type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

// The two client actors, for the helper-level tests. These are the shape
// verifyJWT will build once client sign-in exists.
const ALPHA_CLIENT = { kind: "client", client_user_id: 101, client_id: 1, role: null };
const BETA_CLIENT = { kind: "client", client_user_id: 201, client_id: 2, role: null };

// ── A client sees their own team and nothing else ────────────────────────

test("a client's conversation list holds their own rooms only", async () => {
    const rows = await conv.listConversations(ALPHA_CLIENT, [11]);
    const ids = rows.map((r) => Number(r.conversation_id)).sort((a, b) => a - b);

    // The public channel in their team, and their own DM. Not the private
    // channel they were never put in, and nothing from team 21 at all.
    assert.deepEqual(ids, [1001, 1003]);
    assert.ok(!ids.includes(1002), "a client saw a private channel they are not in");
    assert.ok(!ids.includes(2001), "a client saw another team's channel");
    assert.ok(!ids.includes(2002), "a client saw another team's private chat");
});

test("a client cannot open another team's public channel", async () => {
    assert.equal(await conv.loadConversation(2001, ALPHA_CLIENT, [11]), null);
    // And not by claiming the other team either: the team list is the one
    // verifyJWT read, so claiming 21 is not something a request can do. This
    // asserts the helper obeys the list it is given, which is what the route
    // passes.
    assert.notEqual(await conv.loadConversation(2001, BETA_CLIENT, [21]), null);
});

test("a client cannot open a private channel in their own team", async () => {
    assert.equal(await conv.loadConversation(1002, ALPHA_CLIENT, [11]), null);
});

test("a client cannot open the other client's private chat", async () => {
    assert.equal(await conv.loadConversation(2002, ALPHA_CLIENT, [11]), null);
    assert.equal(await conv.loadConversation(1003, BETA_CLIENT, [21]), null);
});

test("somebody in no teams has no conversations at all", async () => {
    assert.deepEqual(await conv.listConversations(ALPHA_CLIENT, []), []);
    assert.equal(await conv.loadConversation(1001, ALPHA_CLIENT, []), null);
});

test("a client may open their own DM and their own team's public channel", async () => {
    assert.notEqual(await conv.loadConversation(1003, ALPHA_CLIENT, [11]), null);
    assert.notEqual(await conv.loadConversation(1001, ALPHA_CLIENT, [11]), null);
});

// ── What a client may do, once they are in ───────────────────────────────

test("a client cannot run a channel, and can leave one", () => {
    const row = { kind: "channel", is_private: 0, conv_member_id: 7, role: "member", archived_time: null };
    const rights = conv.can(row, ALPHA_CLIENT);
    assert.equal(rights.post, true);
    assert.equal(rights.rename, false, "a client could rename a channel");
    assert.equal(rights.manageMembers, false, "a client could change who is in a channel");
    assert.equal(rights.archive, false, "a client could archive a channel");
    assert.equal(rights.leave, true);
});

test("a DM cannot be renamed, archived, left, or have members changed, by anybody", () => {
    const row = { kind: "dm", is_private: 1, conv_member_id: 4, role: "member", archived_time: null };
    for (const actor of [ALPHA_CLIENT, PEOPLE.TEST_ADMIN]) {
        const rights = conv.can(row, actor);
        assert.equal(rights.rename, false);
        assert.equal(rights.archive, false);
        assert.equal(rights.manageMembers, false);
        assert.equal(rights.leave, false);
        assert.equal(rights.post, true);
    }
});

test("nothing can be posted into an archived conversation", () => {
    for (const kind of ["channel", "group", "dm"]) {
        const row = { kind, is_private: 1, conv_member_id: 1, role: "owner", archived_time: "2026-12-18" };
        assert.equal(conv.can(row, PEOPLE.TEST_EMP1).post, false, `${kind} accepted a post while archived`);
    }
});

// ── The same wall, through the HTTP routes ───────────────────────────────

test("an employee cannot open a conversation in a team they are not in", async () => {
    const r = await withServer(async (base) => as(base, "TEST_EMP1")("GET", "/conversations/2001"));
    assert.equal(r.status, 404);
    assert.equal(r.body.message, "Conversation not found.");
});

test("an employee cannot open a private conversation they are not in", async () => {
    // EMP2 is in team 21 and 1003 is a DM in team 11: wrong team AND private.
    const r = await withServer(async (base) => as(base, "TEST_EMP2")("GET", "/conversations/1003"));
    assert.equal(r.status, 404);
});

test("the conversation list is scoped to the caller, not to the request", async () => {
    const [one, two] = await withServer(async (base) => [
        await as(base, "TEST_EMP1")("GET", "/conversations"),
        await as(base, "TEST_EMP2")("GET", "/conversations"),
    ]);

    const ids = (r) => r.body.conversations.map((c) => c.conversation_id).sort((a, b) => a - b);
    assert.deepEqual(ids(one), [1001, 1002, 1003]);
    assert.deepEqual(ids(two), [2001, 2002]);
});

test("an admin in both teams sees both, and is marked as always in", async () => {
    const r = await withServer(async (base) => as(base, "TEST_ADMIN")("GET", "/conversations"));
    const ids = r.body.conversations.map((c) => c.conversation_id).sort((a, b) => a - b);
    // Both public channels, plus the private channel only through
    // membership: 1002 has no admin row, so an admin does NOT get it by
    // being an admin. Access comes from a row, never from a tier.
    assert.deepEqual(ids, [1001, 2001]);
});

test("no route answers anything without a signed-in caller", async () => {
    const paths = [
        ["GET", "/conversations"],
        ["POST", "/conversations"],
        ["GET", "/conversations/1001"],
        ["PATCH", "/conversations/1001"],
        ["POST", "/conversations/1001/archive"],
        ["POST", "/conversations/1001/unarchive"],
        ["POST", "/conversations/1001/members"],
        ["DELETE", "/conversations/1001/members/e:TEST_EMP2"],
        ["POST", "/conversations/1001/leave"],
        ["PATCH", "/conversations/1001/prefs"],
        ["POST", "/conversations/1001/join"],
        ["GET", "/workspaces"],
        ["GET", "/workspaces/11/members"],
    ];

    const results = await withServer(async (base) => {
        const out = [];
        for (const [method, pathname] of paths) {
            const r = await fetch(`${base}${pathname}`, {
                method,
                headers: method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" },
                body: method === "GET" || method === "DELETE" ? undefined : "{}",
            });
            out.push([method, pathname, r.status]);
        }
        return out;
    });

    for (const [method, pathname, status] of results) {
        assert.equal(status, 401, `${method} ${pathname} answered ${status}, not 401`);
    }
});

// ── Creating ─────────────────────────────────────────────────────────────

test("a conversation cannot be created in a team the caller is not in", async () => {
    const before = WRITES.length;
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/conversations", {
            team_id: 21, kind: "channel", name: "sneaky",
        })
    );
    assert.equal(r.status, 404);
    assert.equal(r.body.message, "Team not found.");
    assert.equal(WRITES.length, before, "a refused create still wrote to the database");
});

test("somebody outside the team cannot be named into a conversation", async () => {
    const before = WRITES.length;
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/conversations", {
            team_id: 11, kind: "group", members: ["e:TEST_EMP2"],
        })
    );
    assert.equal(r.status, 400);
    assert.match(r.body.message, /has to be in the team first/);
    assert.equal(WRITES.length, before, "a refused create still wrote to the database");
});

test("two channels in one team cannot share a name", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/conversations", {
            team_id: 11, kind: "channel", name: "alpha-general",
        })
    );
    assert.equal(r.status, 409);
});

// R3b TURNED THIS ONE AROUND, and it is worth saying why rather than
// quietly editing the ids. A channel used to be created with the always-in
// list already in it. Sir's rule is now that ONLY dAdmin-made teams add
// leadership, and that groups and channels created inside dChat never add
// anybody: a channel somebody makes in dChat is a room they chose to make,
// and putting a third person into it without being asked is the same act R5
// stopped for groups.
test("a channel is created with nobody in it but the person who made it", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/conversations", {
            team_id: 11, kind: "channel", name: "alpha-new-channel",
        })
    );
    assert.equal(r.status, 201);
    const id = r.body.conversation.conversation_id;

    const members = await conv.memberKeysOf(id);
    const keys = members.map((m) => m.member_key).sort();
    assert.deepEqual(keys, ["e:TEST_EMP1"],
        "something put somebody into a channel that nobody asked for");
    assert.equal(members.find((m) => m.member_key === "e:TEST_EMP1").role, "owner");
});

// ── Always in: the named list, not the whole Admin tier ──────────────────
//  This is the behaviour the first cut of phase 2 got wrong. Every dAdmin
//  Admin was put into every channel and group, which meant a promotion
//  granted for an unrelated reason would have silently added somebody to
//  every client conversation in the suite. These four tests are the fence
//  around the fix.

test("no dAdmin Admin is put in a new channel, named on the always-in list or not", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/conversations", {
            team_id: 11, kind: "channel", name: "alpha-named-only",
        })
    );
    assert.equal(r.status, 201);

    const keys = (await conv.memberKeysOf(r.body.conversation.conversation_id))
        .map((m) => m.member_key).sort();

    assert.deepEqual(keys, ["e:TEST_EMP1"]);
    assert.ok(!keys.includes("e:TEST_ADMIN"),
        "the always-in list still reaches into a channel made in dChat");
    assert.ok(!keys.includes("e:TEST_ADMIN2"),
        "an Admin who is not even on the always-in list was added anyway");
});

// R5 turned this one around and R3b widened it to channels as well. See the
// note above the channel test: a group chat used to follow the same
// always-in list, and now neither shape follows it at all.
test("a group chat adds nobody automatically, and neither does a channel", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/conversations", {
            team_id: 11, kind: "group", members: ["c:101"],
        })
    );
    assert.equal(r.status, 201);

    const keys = (await conv.memberKeysOf(r.body.conversation.conversation_id))
        .map((m) => m.member_key).sort();
    assert.deepEqual(keys, ["c:101", "e:TEST_EMP1"]);
    assert.ok(!keys.includes("e:TEST_ADMIN"),
        "the always-in list reached into a group chat");
});

test("whatever the always-in list says, a conversation made in dChat ignores it", async () => {
    // The list still exists and still governs TEAMS, where dAdmin applies it
    // behind a switch that says what it does. What this test pins is that a
    // room created from inside dChat reads it for nothing at all, so neither
    // an Admin on the list nor a Manager wrongly typed onto it gets in.
    const was = SETTINGS.always_in_every_team;
    SETTINGS.always_in_every_team = "TEST_MGR, TEST_ADMIN";
    clearSettingCache();
    try {
        const r = await withServer(async (base) =>
            as(base, "TEST_EMP1")("POST", "/conversations", {
                team_id: 11, kind: "channel", name: "alpha-manager-named",
            })
        );
        const keys = (await conv.memberKeysOf(r.body.conversation.conversation_id))
            .map((m) => m.member_key).sort();

        assert.deepEqual(keys, ["e:TEST_EMP1"]);
        assert.ok(!keys.includes("e:TEST_ADMIN"));
        assert.ok(!keys.includes("e:TEST_MGR"),
            "the always-in setting widened access past the Admin tier");
    } finally {
        SETTINGS.always_in_every_team = was;
        clearSettingCache();
    }
});

test("an empty list puts nobody in, and an id not in the team stays out", async () => {
    const was = SETTINGS.always_in_every_team;

    SETTINGS.always_in_every_team = "";
    clearSettingCache();
    try {
        const r = await withServer(async (base) =>
            as(base, "TEST_EMP1")("POST", "/conversations", {
                team_id: 11, kind: "channel", name: "alpha-nobody-always-in",
            })
        );
        const keys = (await conv.memberKeysOf(r.body.conversation.conversation_id))
            .map((m) => m.member_key);
        assert.deepEqual(keys, ["e:TEST_EMP1"], "an empty always-in list still added somebody");
    } finally {
        SETTINGS.always_in_every_team = was;
        clearSettingCache();
    }

    // TEST_EMP2 is an employee but is in team 21, not 11. Even if the list
    // named them, a channel in team 11 must not pull them in: creating a
    // channel is not a way to widen a team.
    SETTINGS.always_in_every_team = "TEST_EMP2";
    clearSettingCache();
    try {
        const r = await withServer(async (base) =>
            as(base, "TEST_EMP1")("POST", "/conversations", {
                team_id: 11, kind: "channel", name: "alpha-outsider-named",
            })
        );
        const keys = (await conv.memberKeysOf(r.body.conversation.conversation_id))
            .map((m) => m.member_key);
        assert.deepEqual(keys, ["e:TEST_EMP1"],
            "somebody outside the team was pulled into one of its channels");
    } finally {
        SETTINGS.always_in_every_team = was;
        clearSettingCache();
    }
});

test("the always-in list is read the way people type it", () => {
    // Commas, spaces, repeats and case. A list that disagreed with itself
    // would be a bug nobody could see on the screen.
    assert.deepEqual(parseList("DZIND002"), ["DZIND002"]);
    assert.deepEqual(parseList(" dzind002 , DZIND002 "), ["DZIND002"]);
    assert.deepEqual(parseList("a, b;c d"), ["A", "B", "C", "D"]);
    assert.deepEqual(parseList(""), []);
    assert.deepEqual(parseList(null), []);
});

test("a private chat is never joined by the always-in list", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/conversations", {
            team_id: 11, kind: "dm", members: ["c:101"],
        })
    );
    const keys = (await conv.memberKeysOf(r.body.conversation.conversation_id))
        .map((m) => m.member_key).sort();

    // Two people, and the admin is not one of them. There is no longer
    // any flow that lets an admin read a DM: the private chat review was
    // removed in phase 5, so this is now the whole of the rule.
    assert.deepEqual(keys, ["c:101", "e:TEST_EMP1"]);
    assert.ok(!keys.includes("e:TEST_ADMIN"), "an admin was put inside a private chat");
});

test("asking for the same DM twice gives the same conversation", async () => {
    const r = await withServer(async (base) => {
        const mine = as(base, "TEST_EMP1");
        const first = await mine("POST", "/conversations", {
            team_id: 11, kind: "dm", members: ["c:101"],
        });
        const second = await mine("POST", "/conversations", {
            team_id: 11, kind: "dm", members: ["c:101"],
        });
        return { first, second };
    });

    // 1003 already exists between these two, so the first call finds it
    // rather than making a second one.
    assert.equal(r.first.body.conversation.conversation_id, 1003);
    assert.equal(r.second.body.conversation.conversation_id, 1003);
    assert.equal(r.first.status, 200, "an existing DM was reported as newly created");
});

test("a DM is between exactly two people", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/conversations", {
            team_id: 11, kind: "dm", members: ["c:101", "e:TEST_ADMIN"],
        })
    );
    assert.equal(r.status, 400);
});

// ── Membership ───────────────────────────────────────────────────────────

// R3b TURNED THIS ONE AROUND TOO. Removing an auto-added member from a
// channel used to be refused, because the rule would have put them straight
// back and the removal would have read as a bug twice. Nothing puts them
// back any more, so the removal sticks and is allowed, which is what
// "anything a user can create they can undo" has always meant. The flag on
// an old row is now a record of how somebody got in and nothing else.
test("an admin who was auto-added long ago can now be taken out by hand", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("DELETE", "/conversations/1001/members/e:TEST_ADMIN")
    );
    assert.equal(r.status, 200);
    assert.equal(r.body.removed, "e:TEST_ADMIN");
});

test("taking yourself out is leaving, and it says so", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("DELETE", "/conversations/1001/members/e:TEST_EMP1")
    );
    assert.equal(r.status, 400);
    assert.match(r.body.message, /leave the conversation/);
});

test("a DM cannot be left", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/conversations/1003/leave")
    );
    assert.equal(r.status, 403);
    assert.match(r.body.message, /Mute it instead/);
});

test("a view cannot be saved for a channel nobody joined", async () => {
    // EMP2 is in team 21, so 2001 is readable and unjoined for them.
    const r = await withServer(async (base) => {
        const them = as(base, "TEST_EMP2");
        await them("POST", "/conversations/2001/leave");          // now not a member
        return them("PATCH", "/conversations/2001/prefs", { is_starred: true });
    });
    assert.equal(r.status, 409);
    assert.match(r.body.message, /Join this channel first/);
});

// ── Workspaces ───────────────────────────────────────────────────────────

test("the workspace list is the caller's teams and no others", async () => {
    const [one, two] = await withServer(async (base) => [
        await as(base, "TEST_EMP1")("GET", "/workspaces"),
        await as(base, "TEST_ADMIN")("GET", "/workspaces"),
    ]);
    assert.deepEqual(one.body.workspaces.map((w) => w.team_id), [11]);
    assert.deepEqual(two.body.workspaces.map((w) => w.team_id).sort((a, b) => a - b), [11, 21]);
});

test("the people in a team cannot be listed by somebody outside it", async () => {
    const r = await withServer(async (base) => as(base, "TEST_EMP1")("GET", "/workspaces/21/members"));
    assert.equal(r.status, 404);
    assert.equal(r.body.message, "Workspace not found.");
});

test("a staff member sees ids and emails in a member list", async () => {
    const r = await withServer(async (base) => as(base, "TEST_EMP1")("GET", "/workspaces/11/members"));
    assert.equal(r.status, 200);
    const mine = r.body.members.find((m) => m.member_key === "e:TEST_EMP1");
    assert.equal(mine.is_me, true);
    assert.ok(mine.email, "staff could not see an employee email in their own team");
    // Dolluz first, then clients.
    assert.equal(r.body.members[0].side, "Dolluz");
    assert.equal(r.body.members[r.body.members.length - 1].side, "Client");
});

// ── The rule that nothing here is pasted into SQL ─────────────────────────

test("no request value is ever pasted into a statement", () => {
    const fs = require("node:fs");
    for (const file of ["Conversations_server.js", "Workspaces_server.js", "utils/conversations.js"]) {
        const source = fs.readFileSync(
            path.join(__dirname, "..", "..", "..", "src", "backend_routes", file), "utf8"
        );
        // A template literal that IS a statement may interpolate only a list
        // of column names the file itself built, never a value from the
        // request. Matching on the SQL keywords rather than on any backtick
        // string is the difference between catching an injection and
        // catching a member key being built in JavaScript, which is fine.
        const literals = source.match(/`[^`]*`/gs) || [];
        const bad = literals.filter((lit) =>
            /\b(SELECT|INSERT|UPDATE|DELETE)\b/.test(lit) &&
            /\$\{[^}]*req\.[^}]*\}/.test(lit)
        );
        assert.deepEqual(bad, [], `${file} interpolates a request value into a statement`);
    }
});

// ── What a sidebar row says ──────────────────────────────────────────────
//
//  The line under a chat's name is the most glanced-at text in dChat, and
//  for a message that is nothing but files there are no words to show. It
//  must say something true and short, and it must never say a file name:
//  a name in this business can carry a client or a condition.

const { previewOf } = conversations;

const lastMessage = (over) => ({
    last_message_id: 90,
    last_kind: "text",
    last_body_text: null,
    last_attachment_count: 0,
    last_deleted_time: null,
    ...over,
});

test("a message of two files says how many", () => {
    const line = previewOf(
        lastMessage({ last_kind: "file", last_attachment_count: 2 }),
        [{ mime_type: "application/pdf", original_name: "Quarter report.pdf" },
         { mime_type: "image/png", original_name: "scan.png" }]
    );
    assert.deepEqual(line, { kind: "file", text: "Sent 2 files" });
});

test("a message of one file names it, with what the tile needs to draw it", () => {
    const line = previewOf(
        lastMessage({ last_kind: "file", last_attachment_count: 1 }),
        [{ mime_type: "application/pdf", original_name: "Quarter report.pdf" }]
    );
    assert.equal(line.kind, "file");
    assert.equal(line.text, "Quarter report.pdf");
    assert.deepEqual(line.file, {
        name: "Quarter report.pdf",
        mime_type: "application/pdf",
        is_image: 0,
    });
});

test("a picture is named too, and is marked as a picture", () => {
    const line = previewOf(
        lastMessage({ last_kind: "file", last_attachment_count: 1 }),
        [{ mime_type: "image/jpeg", original_name: "holiday.jpg" }]
    );
    assert.equal(line.text, "holiday.jpg");
    assert.equal(line.file.is_image, 1);
});

// THE RULE CHANGED ON 19 DECEMBER, deliberately, and this test is the
// record of how far.
//
// The old rule was that a file name never reaches the sidebar at all,
// because a name in this business can carry a patient. Pavithran asked
// for the name, as the F1 screens draw it, and the reasoning is that the
// sidebar is behind the team wall and only ever lists rooms this person
// is already in, while "PDF" told them nothing about which of today's
// four documents had arrived.
//
// WHAT DID NOT CHANGE: a name still never goes in an email, a log, an
// audit row or an escalation timeline. Those leave the building. This
// test pins the boundary so the next person to read the old comment
// knows which half of it still stands.
test("the server never spells out a file type: that is the browser's one table", () => {
    const line = previewOf(
        lastMessage({ last_kind: "file", last_attachment_count: 1 }),
        [{ mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
           original_name: "Budget 2026.xlsx" }]
    );
    // Not "XLSX", which is what the sidebar used to say while the chat
    // said "XLS" for the very same file.
    assert.ok(!/XLSX|XLS\b/.test(line.text), `the server is labelling types again: ${line.text}`);
    assert.equal(line.text, "Budget 2026.xlsx");
});

test("several files are still only a count, with no name among them", () => {
    const line = previewOf(
        lastMessage({ last_kind: "file", last_attachment_count: 3 }),
        [{ mime_type: "application/pdf", original_name: "Priya Sharma discharge summary.pdf" },
         { mime_type: "application/pdf", original_name: "b.pdf" },
         { mime_type: "application/pdf", original_name: "c.pdf" }]
    );
    assert.deepEqual(line, { kind: "file", text: "Sent 3 files" });
    assert.equal(line.file, undefined);
});

test("a message with words still shows the words, not the attachment", () => {
    const line = previewOf(
        lastMessage({ last_kind: "file", last_attachment_count: 1, last_body_text: "here it is" }),
        [{ mime_type: "application/pdf", original_name: "Priya Sharma discharge summary.pdf" }]
    );
    assert.ok(!/Priya|Sharma|\.pdf/i.test(line.text), `leaked: ${line.text}`);
});

test("a deleted message says so rather than naming what was attached", () => {
    const line = previewOf(
        lastMessage({ last_kind: "file", last_attachment_count: 1, last_deleted_time: "2026-12-19 10:00:00" }),
        [{ mime_type: "application/pdf", original_name: "Priya Sharma discharge summary.pdf" }]
    );
    assert.deepEqual(line, { kind: "deleted", text: "Message deleted" });
});

// ── The escalated marker on a chat row: GONE ───────────────────────────
//
// Four tests used to pin the per room escalation count: that it counted
// open and acknowledged, that it never counted a room outside the wall,
// that its ids came from the wall and never from the request, and that
// every row carried the field so the chip could add it up.
//
// R2 removed the count with the Escalated chip and the marker it fed. An
// escalation is raised on its own page now and does not belong to a chat,
// so there is no per room number to be right or wrong about.
//
// What replaces them is one test that the field is really gone. A count
// still being computed and sent for nobody would be a query per page load
// and a field the next person builds something on.

test("no conversation row carries a per room escalation count any more", async () => {
    const r = await withServer(async (base) => as(base, "TEST_EMP1")("GET", "/conversations"));
    assert.equal(r.status, 200);
    assert.ok(r.body.conversations.length > 0, "no rows came back to check");
    for (const c of r.body.conversations) {
        assert.ok(!("open_escalations" in c),
            `conversation ${c.conversation_id} still carries open_escalations`);
    }
});

test("the list route no longer queries the escalation table at all", () => {
    // Not just unsent: not asked for. The query was one SELECT per page
    // load, and a page load is the single most frequent thing this app
    // does.
    const source = require("node:fs").readFileSync(
        path.join(__dirname, "..", "..", "..", "src", "backend_routes", "Conversations_server.js"),
        "utf8"
    );
    assert.ok(!/FROM escalation\b/.test(source),
        "Conversations_server.js still reads the escalation table");
    assert.ok(!/liveEscalations/.test(source));
});

// ── The badge on the Chats icon ──────────────────────────────────────────
//  It is a number on a rail, which makes it look harmless, and it is the
//  same wall as everything else: a count that included another client's
//  room would tell an Alpha reader that something is happening at Beta.

test("the unread count holds this person's rooms only", async () => {
    await withServer(async (base) => {
        const call = as(base, "TEST_ADMIN");
        const { status, body } = await call("GET", "/conversations/unread");

        assert.equal(status, 200);
        // The Alpha public channel, where somebody else sent two, and the
        // Beta public channel, which this admin is not a member of but may
        // read because it is public and they are in that team. Their own
        // message in the Alpha channel is not counted against them.
        //
        // A PUBLIC CHANNEL NOBODY JOINED COUNTS, and that is deliberate:
        // it is exactly what the sidebar row shows, and a rail that
        // disagreed with the rows under it would be the same bug one level
        // up.
        assert.equal(body.chats, 2);
        assert.equal(body.messages, 3);
    });
});

test("a reader's own messages are never unread to them", async () => {
    await withServer(async (base) => {
        const call = as(base, "TEST_EMP1");
        const { body } = await call("GET", "/conversations/unread");

        // Everything TEST_EMP1 can see in team 11 was sent by TEST_EMP1,
        // apart from one from the admin in the public channel.
        assert.equal(body.chats, 1);
        assert.equal(body.messages, 1);
    });
});

test("a client is never counted another team's unread", async () => {
    const alpha = await conv.countUnread(ALPHA_CLIENT, [11]);
    const beta = await conv.countUnread(BETA_CLIENT, [21]);

    // Alpha's client has the public channel (three messages, none theirs)
    // and their own DM (one live, one deleted).
    assert.equal(alpha.chats, 2);
    assert.equal(alpha.messages, 4);

    // Beta's own, and not one message of Alpha's in it.
    assert.equal(beta.chats, 2);
    assert.equal(beta.messages, 2);
});

test("nobody gets a count without being signed in", async () => {
    await withServer(async (base) => {
        const r = await fetch(`${base}/conversations/unread`);
        assert.equal(r.status, 401);
    });
});

test("/unread is not read as a conversation id", async () => {
    // Express matches in order. If GET /unread were declared below GET
    // /:id, this would come back as "conversation not found" instead of a
    // count, and the badge would be permanently empty.
    await withServer(async (base) => {
        const { status, body } = await as(base, "TEST_ADMIN")("GET", "/conversations/unread");
        assert.equal(status, 200);
        assert.equal(typeof body.chats, "number");
        assert.equal(body.conversation, undefined);
    });
});
