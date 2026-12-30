// ============================================================================
//  MESSAGES: the wall, and the rules about your own words.
//
//  TWO DIFFERENT PROMISES ARE TESTED HERE AND THEY SHOULD NOT BE CONFUSED.
//
//  1. THE WALL. A message id is a number somebody can count upwards through,
//     so "read message 1" is the cheapest attack in the app. Every route that
//     takes a message id gets from the id to the row through one door, and
//     that door goes through the conversation. The tests try the id of a
//     message in another team directly, which is the thing that must answer
//     "not found" rather than content.
//
//  2. YOUR OWN WORDS. Nobody can edit somebody else's message, including an
//     admin, because an edited message still says its sender said it.
//     Deleting is the admin power and it leaves a tombstone and an audit row.
//     The edit window and the delete switch are settings, and both are read
//     for real here rather than assumed.
//
//  The fake database is the same approach as the other two isolation suites
//  and for the same reason: decisions need rows. No MySQL is contacted.
//
//  NO REAL MESSAGE, PERSON OR CLIENT APPEARS, and nothing here is logged.
//  The bodies below are deliberately dull.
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
process.env.DCHAT_SETUP_KEY = "test-key-ffffffffffffffffffffffffffffffff";
process.env.JWT_SECRET = "test-jwt-secret-gggggggggggggggggggggggg";
process.env.NODE_ENV = "test";

// ── The small world ──────────────────────────────────────────────────────

const TEAMS = [
    { team_id: 11, client_id: 1, name: "Alpha One", status: "active", deleted_time: null },
    { team_id: 21, client_id: 2, name: "Beta One", status: "active", deleted_time: null },
];

const TEAM_MEMBERS = [
    { team_id: 11, member_type: "employee", emp_id: "TEST_EMP1", client_user_id: null, removed_time: null },
    { team_id: 11, member_type: "employee", emp_id: "TEST_ADMIN", client_user_id: null, removed_time: null },
    { team_id: 11, member_type: "client_user", emp_id: null, client_user_id: 101, removed_time: null },
    { team_id: 21, member_type: "employee", emp_id: "TEST_EMP2", client_user_id: null, removed_time: null },
];

const CONVERSATIONS = [
    { conversation_id: 1001, team_id: 11, kind: "channel", name: "alpha-general", is_private: 0, dm_key: null, archived_time: null, deleted_time: null, last_message_id: null, last_message_time: null, created_by: "e:TEST_EMP1" },
    { conversation_id: 1009, team_id: 11, kind: "channel", name: "alpha-closed", is_private: 0, dm_key: null, archived_time: "2026-12-01 09:00:00.000", deleted_time: null, last_message_id: null, last_message_time: null, created_by: "e:TEST_EMP1" },
    { conversation_id: 2001, team_id: 21, kind: "channel", name: "beta-general", is_private: 0, dm_key: null, archived_time: null, deleted_time: null, last_message_id: null, last_message_time: null, created_by: "e:TEST_EMP2" },
];

const CONV_MEMBERS = [
    { conv_member_id: 1, conversation_id: 1001, member_key: "e:TEST_EMP1", member_type: "employee", emp_id: "TEST_EMP1", client_user_id: null, role: "owner", auto_added: 0, last_read_message_id: null, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", removed_time: null },
    { conv_member_id: 2, conversation_id: 1001, member_key: "e:TEST_ADMIN", member_type: "employee", emp_id: "TEST_ADMIN", client_user_id: null, role: "member", auto_added: 1, last_read_message_id: null, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", removed_time: null },
    { conv_member_id: 3, conversation_id: 1001, member_key: "c:101", member_type: "client_user", emp_id: null, client_user_id: 101, role: "member", auto_added: 0, last_read_message_id: null, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", removed_time: null },
    { conv_member_id: 4, conversation_id: 1009, member_key: "e:TEST_EMP1", member_type: "employee", emp_id: "TEST_EMP1", client_user_id: null, role: "owner", auto_added: 0, last_read_message_id: null, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", removed_time: null },
    { conv_member_id: 5, conversation_id: 2001, member_key: "e:TEST_EMP2", member_type: "employee", emp_id: "TEST_EMP2", client_user_id: null, role: "owner", auto_added: 0, last_read_message_id: null, is_starred: 0, muted_until: null, sort_order: 0, notify_pref: "all", removed_time: null },
];

const hoursAgo = (n) => {
    const d = new Date(Date.now() - n * 60 * 60 * 1000);
    return d.toISOString().slice(0, 19).replace("T", " ") + ".000";
};

const MESSAGES = [
    // In team 11, by EMP1, recent.
    { message_id: 7001, conversation_id: 1001, sender_type: "employee", sender_emp_id: "TEST_EMP1", sender_client_user_id: null, sender_key: "e:TEST_EMP1", kind: "text", body_html: "<p>one</p>", body_text: "one", parent_message_id: null, reply_count: 0, attachment_count: 0, forwarded_from_id: null, client_nonce: null, created_time: hoursAgo(1), edited_time: null, deleted_time: null, deleted_by: null },
    // By EMP1 but old, for the edit window.
    { message_id: 7002, conversation_id: 1001, sender_type: "employee", sender_emp_id: "TEST_EMP1", sender_client_user_id: null, sender_key: "e:TEST_EMP1", kind: "text", body_html: "<p>old</p>", body_text: "old", parent_message_id: null, reply_count: 0, attachment_count: 0, forwarded_from_id: null, client_nonce: null, created_time: hoursAgo(100), edited_time: null, deleted_time: null, deleted_by: null },
    // By the client, for the "not your words" tests.
    { message_id: 7003, conversation_id: 1001, sender_type: "client_user", sender_emp_id: null, sender_client_user_id: 101, sender_key: "c:101", kind: "text", body_html: "<p>theirs</p>", body_text: "theirs", parent_message_id: null, reply_count: 0, attachment_count: 0, forwarded_from_id: null, client_nonce: null, created_time: hoursAgo(1), edited_time: null, deleted_time: null, deleted_by: null },
    // A reply, so replying to a reply can be refused.
    { message_id: 7004, conversation_id: 1001, sender_type: "employee", sender_emp_id: "TEST_EMP1", sender_client_user_id: null, sender_key: "e:TEST_EMP1", kind: "text", body_html: "<p>reply</p>", body_text: "reply", parent_message_id: 7001, reply_count: 0, attachment_count: 0, forwarded_from_id: null, client_nonce: null, created_time: hoursAgo(1), edited_time: null, deleted_time: null, deleted_by: null },
    // FOR SEARCH, and touched by nothing else. The other tests edit and
    // delete the messages above them, so a search test written against one
    // of those passes or fails depending on what ran first.
    { message_id: 7005, conversation_id: 1001, sender_type: "employee", sender_emp_id: "TEST_EMP1", sender_client_user_id: null, sender_key: "e:TEST_EMP1", kind: "text", body_html: "<p>pelican manifest</p>", body_text: "pelican manifest", parent_message_id: null, reply_count: 0, attachment_count: 0, forwarded_from_id: null, client_nonce: null, created_time: hoursAgo(2), edited_time: null, deleted_time: null, deleted_by: null },
    // THE SAME RARE WORD, IN THE OTHER TEAM. This is what makes the search
    // wall test mean something: the word exists, and it still must not be
    // found by somebody in team 11.
    { message_id: 9002, conversation_id: 2001, sender_type: "employee", sender_emp_id: "TEST_EMP2", sender_client_user_id: null, sender_key: "e:TEST_EMP2", kind: "text", body_html: "<p>pelican in another team</p>", body_text: "pelican in another team", parent_message_id: null, reply_count: 0, attachment_count: 0, forwarded_from_id: null, client_nonce: null, created_time: hoursAgo(2), edited_time: null, deleted_time: null, deleted_by: null },
    // TWO SHORT WORDS, which the FULLTEXT index does not hold at all. The
    // search for these goes down the LIKE path instead.
    { message_id: 7006, conversation_id: 1001, sender_type: "employee", sender_emp_id: "TEST_EMP2", sender_client_user_id: null, sender_key: "e:TEST_EMP2", kind: "text", body_html: "<p>hi pa</p>", body_text: "hi pa", parent_message_id: null, reply_count: 0, attachment_count: 0, forwarded_from_id: null, client_nonce: null, created_time: hoursAgo(3), edited_time: null, deleted_time: null, deleted_by: null },
    // THE SAME SHORT WORDS IN THE OTHER TEAM. The LIKE fallback is a table
    // scan, so this is the row that proves the scan still happens inside
    // the wall and not around it.
    { message_id: 9003, conversation_id: 2001, sender_type: "employee", sender_emp_id: "TEST_EMP2", sender_client_user_id: null, sender_key: "e:TEST_EMP2", kind: "text", body_html: "<p>hi pa over here</p>", body_text: "hi pa over here", parent_message_id: null, reply_count: 0, attachment_count: 0, forwarded_from_id: null, client_nonce: null, created_time: hoursAgo(3), edited_time: null, deleted_time: null, deleted_by: null },
    // IN THE OTHER TEAM. The one nobody in team 11 may reach by id.
    { message_id: 9001, conversation_id: 2001, sender_type: "employee", sender_emp_id: "TEST_EMP2", sender_client_user_id: null, sender_key: "e:TEST_EMP2", kind: "text", body_html: "<p>beta</p>", body_text: "beta", parent_message_id: null, reply_count: 0, attachment_count: 0, forwarded_from_id: null, client_nonce: null, created_time: hoursAgo(1), edited_time: null, deleted_time: null, deleted_by: null },
];

const REACTIONS = [];
const MENTIONS = [];
const PINS = [];
const SAVES = [];
const RECEIPTS = [];
const AUDIT = [];

const SETTINGS = {
    always_in_every_team: "TEST_ADMIN",
    message_edit_window_hours: "24",
    allow_delete_own: "1",
};

const WRITES = [];
let nextId = 20000;

// ── The fake pool ────────────────────────────────────────────────────────

function answer(sql, params) {
    const s = sql.replace(/\s+/g, " ").trim();
    const list = (p) => (Array.isArray(p) ? p.map(Number) : [Number(p)]);

    if (/^INSERT|^UPDATE|^DELETE/i.test(s)) {
        WRITES.push({ sql: s, params });

        if (/^INSERT INTO message \(/i.test(s) || /^INSERT INTO message\b/i.test(s)) {
            const [conversation_id, sender_type, sender_emp_id, sender_client_user_id] = params;
            // THE TWO INSERTS DO NOT HAVE THE SAME PARAMETERS. Forwarding
            // passes the kind as a literal and ends with the id it was
            // forwarded from; sending passes the kind as a parameter
            // (because a message carrying a file is a file message) and
            // ends with the attachment count. Counting the columns in the
            // statement is what keeps this fake honest when either one
            // gains a column.
            const forwarding = /forwarded_from_id/.test(s);
            const at = forwarding ? 4 : 5;
            const body_html = params[at];
            const body_text = params[at + 1];
            const nonce = forwarding ? null : (params[at + 3] ?? null);
            const kind = forwarding ? "text" : String(params[4] || "text");
            const fileCount = forwarding ? 0 : Number(params[at + 4] || 0);

            if (nonce) {
                const clash = MESSAGES.find(
                    (m) => Number(m.conversation_id) === Number(conversation_id) &&
                           m.client_nonce === nonce
                );
                if (clash) {
                    const err = new Error("duplicate");
                    err.code = "ER_DUP_ENTRY";
                    throw err;
                }
            }

            const id = ++nextId;
            MESSAGES.push({
                message_id: id,
                conversation_id: Number(conversation_id),
                sender_type,
                sender_emp_id: sender_emp_id ?? null,
                sender_client_user_id: sender_client_user_id ?? null,
                sender_key: sender_type === "employee" ? `e:${sender_emp_id}` : `c:${sender_client_user_id}`,
                kind, body_html, body_text,
                parent_message_id: forwarding ? null : (params[at + 2] ?? null),
                reply_count: 0, attachment_count: fileCount,
                forwarded_from_id: forwarding ? Number(params[6]) : null,
                client_nonce: nonce,
                created_time: hoursAgo(0), edited_time: null,
                deleted_time: null, deleted_by: null,
            });
            return { insertId: id, affectedRows: 1 };
        }

        if (/^UPDATE message SET body_html/i.test(s)) {
            const row = MESSAGES.find((m) => Number(m.message_id) === Number(params[2]));
            if (row && !row.deleted_time) {
                row.body_html = params[0];
                row.body_text = params[1];
                row.edited_time = hoursAgo(0);
            }
            return { affectedRows: row ? 1 : 0 };
        }
        if (/^UPDATE message SET deleted_time/i.test(s)) {
            const row = MESSAGES.find((m) => Number(m.message_id) === Number(params[1]));
            if (row && !row.deleted_time) {
                row.deleted_time = hoursAgo(0);
                row.deleted_by = params[0];
            }
            return { affectedRows: row ? 1 : 0 };
        }
        if (/^UPDATE message SET reply_count/i.test(s)) {
            const row = MESSAGES.find((m) => Number(m.message_id) === Number(params[0]));
            if (row) row.reply_count += 1;
            return { affectedRows: 1 };
        }
        if (/^UPDATE conversation SET last_message_id/i.test(s)) {
            const row = CONVERSATIONS.find((c) => Number(c.conversation_id) === Number(params[1]));
            if (row) { row.last_message_id = Number(params[0]); row.last_message_time = hoursAgo(0); }
            return { affectedRows: 1 };
        }
        if (/^UPDATE conversation_member SET last_read_message_id/i.test(s)) {
            const row = CONV_MEMBERS.find((m) => Number(m.conv_member_id) === Number(params[1]));
            // The forward-only condition, applied the way MySQL would.
            if (row && (row.last_read_message_id === null || row.last_read_message_id < Number(params[2]))) {
                row.last_read_message_id = Number(params[0]);
                return { affectedRows: 1 };
            }
            return { affectedRows: 0 };
        }
        if (/^INSERT (IGNORE )?INTO message_mention/i.test(s)) {
            // A person mention carries 'person' as a LITERAL in the statement,
            // so its parameters are (message_id, member_type, emp_id,
            // client_user_id). A @channel or @here mention passes the type as
            // a parameter instead. Reading the literal is how the two are told
            // apart, and getting it wrong here is what this comment is for.
            const person = /'person'/.test(s);
            MENTIONS.push({
                message_id: Number(params[0]),
                mention_key: person
                    ? (params[1] === "employee" ? `e:${params[2]}` : `c:${params[3]}`)
                    : `@${params[1]}`,
            });
            return { insertId: ++nextId, affectedRows: 1 };
        }
        if (/^DELETE FROM message_mention/i.test(s)) {
            for (let i = MENTIONS.length - 1; i >= 0; i -= 1) {
                if (Number(MENTIONS[i].message_id) === Number(params[0])) MENTIONS.splice(i, 1);
            }
            return { affectedRows: 1 };
        }
        if (/^INSERT INTO message_reaction/i.test(s)) {
            REACTIONS.push({
                reaction_id: ++nextId,
                message_id: Number(params[0]),
                member_key: params[1] === "employee" ? `e:${params[2]}` : `c:${params[3]}`,
                emoji: params[4],
            });
            return { insertId: nextId, affectedRows: 1 };
        }
        if (/^DELETE FROM message_reaction/i.test(s)) {
            const i = REACTIONS.findIndex((r) => Number(r.reaction_id) === Number(params[0]));
            if (i >= 0) REACTIONS.splice(i, 1);
            return { affectedRows: 1 };
        }
        if (/^INSERT INTO message_pin/i.test(s)) {
            PINS.push({ message_id: Number(params[0]), conversation_id: Number(params[1]), unpinned_time: null });
            return { insertId: ++nextId, affectedRows: 1 };
        }
        if (/^UPDATE message_pin/i.test(s)) {
            for (const p of PINS) if (Number(p.message_id) === Number(params[1])) p.unpinned_time = hoursAgo(0);
            return { affectedRows: 1 };
        }
        if (/^INSERT (IGNORE )?INTO message_saved/i.test(s)) {
            SAVES.push({
                message_id: Number(params[0]),
                member_key: params[1] === "employee" ? `e:${params[2]}` : `c:${params[3]}`,
            });
            return { insertId: ++nextId, affectedRows: 1 };
        }
        if (/^DELETE FROM message_saved/i.test(s)) {
            const i = SAVES.findIndex(
                (r) => Number(r.message_id) === Number(params[0]) && r.member_key === params[1]
            );
            if (i >= 0) SAVES.splice(i, 1);
            return { affectedRows: 1 };
        }
        if (/^INSERT INTO message_receipt/i.test(s)) {
            RECEIPTS.push({ message_id: Number(params[0]) });
            return { insertId: ++nextId, affectedRows: 1 };
        }
        if (/^INSERT INTO audit_log/i.test(s)) {
            // The columns are the shared writer's, in its order:
            // actor_type, actor_id, action, entity_type, entity_id,
            // client_id, team_id, detail, ip, user_agent. Everything
            // that writes an audit row goes through it now, including
            // this one, so the mapping is read from there.
            AUDIT.push({
                actor_type: params[0], actor_id: params[1], action: params[2],
                entity_type: params[3], entity_id: params[4],
                client_id: params[5], team_id: params[6],
                detail: params[7],
            });
            return { insertId: ++nextId, affectedRows: 1 };
        }
        return { insertId: ++nextId, affectedRows: 1 };
    }

    // ── Conversations ────────────────────────────────────────────────────
    if (/FROM conversation c JOIN team t/.test(s) && /c.conversation_id = \?/.test(s)) {
        const [key, id, teams] = params;
        const c = CONVERSATIONS.find((x) => Number(x.conversation_id) === Number(id) && !x.deleted_time);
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
    // Messages_server.seenCounts: every other member's read pointer, for
    // the "Seen by N" line under your own messages.
    if (/FROM conversation_member\b/.test(s) && /SELECT member_key, last_read_message_id/.test(s)) {
        return CONV_MEMBERS.filter(
            (m) => Number(m.conversation_id) === Number(params[0]) &&
                   !m.removed_time && m.member_key !== params[1]
        ).map((m) => ({ member_key: m.member_key, last_read_message_id: m.last_read_message_id || null }));
    }

    // utils/conversations.listConversations. The search route asks for it
    // first and searches inside the answer, so the fake has to be able to
    // give it or the wall cannot be tested at all.
    if (/FROM conversation c/.test(s) && /JOIN team t/.test(s) && /LEFT JOIN conversation_member/.test(s) && !/c\.conversation_id = \?/.test(s)) {
        const key = params[0];
        // key (unread), key (the membership join), then the team scope. The
        // Tasks and Mentions chips are a separate query now.
        const teams = list(params[2]).map(Number);
        return CONVERSATIONS
            .filter((c) => !c.deleted_time && teams.includes(Number(c.team_id)))
            .map((c) => {
                const cm = CONV_MEMBERS.find(
                    (m) => Number(m.conversation_id) === Number(c.conversation_id) &&
                           m.member_key === key && !m.removed_time
                );
                const t = TEAMS.find((x) => Number(x.team_id) === Number(c.team_id));
                return {
                    ...c, ...(cm || {}),
                    conversation_id: c.conversation_id, team_id: c.team_id,
                    team_name: t ? t.name : "", client_id: t ? t.client_id : null,
                    conv_member_id: cm ? cm.conv_member_id : null,
                    member_count: 0, unread: 0,
                };
            })
            .filter((r) => r.conv_member_id || (r.kind === "channel" && !r.is_private));
    }

    // Client user names, for a search hit whose sender is a client.
    if (/FROM client_user\b/.test(s)) {
        const ids = list(params[0]).map(Number);
        return [{ client_user_id: 101, first_name: "TEST", last_name: "Client", email: "client@example.invalid" }]
            .filter((u) => ids.includes(u.client_user_id));
    }

    // Search_server: MATCH ... AGAINST in boolean mode. The fake cannot
    // index anything, so it does what the index would do for these
    // fixtures: every word in the query has to appear in the text, and the
    // conversation has to be one of the ids the route already narrowed to.
    if (/MATCH\(m\.body_text\)/.test(s)) {
        const words = String(params[0] || "")
            .split(/\s+/)
            .map((w) => w.replace(/[+*]/g, "").toLowerCase())
            .filter(Boolean);
        const ids = list(params[1]).map(Number);
        return MESSAGES
            .filter((m) => ids.includes(Number(m.conversation_id)) && !m.deleted_time)
            .filter((m) => words.every((w) => String(m.body_text || "").toLowerCase().includes(w)))
            .map((m) => ({ ...m, score: 1 }));
    }

    // Search_server: the LIKE fallback, taken when a word is too short for
    // the index. Same wall, same "every word must appear", no score.
    if (/FROM message m/.test(s) && /body_text LIKE \? ESCAPE/.test(s)) {
        const ids = list(params[0]).map(Number);
        const terms = params.slice(1).map((t) =>
            String(t).replace(/^%|%$/g, "").replace(/\\(.)/g, "$1").toLowerCase()
        );
        return MESSAGES
            .filter((m) => ids.includes(Number(m.conversation_id)) && !m.deleted_time)
            .filter((m) => terms.every((t) => String(m.body_text || "").toLowerCase().includes(t)))
            .sort((a, b) => Number(b.message_id) - Number(a.message_id));
    }

    // utils/person_pref.prefsFor. Nobody in these fixtures has set
    // anything, which is the ordinary case and the one the defaults cover.
    if (/FROM person_pref\b/.test(s)) return [];

    if (/FROM conversation_member\b/.test(s) && /SELECT member_key, member_type/.test(s)) {
        return CONV_MEMBERS.filter(
            (m) => Number(m.conversation_id) === Number(params[0]) && !m.removed_time
        );
    }

    // ── Messages ─────────────────────────────────────────────────────────
    if (/FROM message m/.test(s) && /m.message_id = \?/.test(s)) {
        return MESSAGES.filter((m) => Number(m.message_id) === Number(params[0]));
    }
    if (/FROM message m/.test(s) && /m.parent_message_id = \?/.test(s)) {
        return MESSAGES.filter((m) => Number(m.parent_message_id) === Number(params[0]));
    }
    if (/FROM message m/.test(s) && /m.conversation_id = \?/.test(s)) {
        let rows = MESSAGES.filter(
            (m) => Number(m.conversation_id) === Number(params[0]) && m.parent_message_id === null
        );
        // The three cursors the route uses. Honoured here rather than
        // ignored, because "around" is two queries either side of one id
        // and a fake that returned everything to both would hide a
        // duplicate the real database could not produce.
        if (/m\.message_id < \?/.test(s)) rows = rows.filter((m) => Number(m.message_id) < Number(params[1]));
        if (/m\.message_id <= \?/.test(s)) rows = rows.filter((m) => Number(m.message_id) <= Number(params[1]));
        if (/m\.message_id > \?/.test(s)) rows = rows.filter((m) => Number(m.message_id) > Number(params[1]));

        rows = /ORDER BY m\.message_id ASC/.test(s)
            ? rows.sort((a, b) => a.message_id - b.message_id)
            : rows.sort((a, b) => b.message_id - a.message_id);

        const limit = /LIMIT (\d+)/.exec(s);
        return limit ? rows.slice(0, Number(limit[1])) : rows;
    }
    if (/SELECT message_id FROM message\b/.test(s) && /client_nonce = \?/.test(s)) {
        return MESSAGES.filter(
            (m) => Number(m.conversation_id) === Number(params[0]) &&
                   m.sender_key === params[1] && m.client_nonce === params[2]
        ).map((m) => ({ message_id: m.message_id }));
    }

    if (/FROM message_reaction/.test(s) && /SELECT reaction_id/.test(s)) {
        return REACTIONS.filter(
            (r) => Number(r.message_id) === Number(params[0]) &&
                   r.member_key === params[1] && r.emoji === params[2]
        );
    }
    if (/FROM message_reaction/.test(s)) {
        const ids = list(params[0]);
        return REACTIONS.filter((r) => ids.includes(Number(r.message_id)));
    }
    if (/FROM message_pin/.test(s)) {
        const ids = list(params[0]);
        return PINS.filter((p) => ids.includes(Number(p.message_id)) && !p.unpinned_time);
    }
    if (/FROM message_saved/.test(s)) {
        const ids = list(params[0]);
        return SAVES.filter((r) => ids.includes(Number(r.message_id)) && r.member_key === params[1]);
    }
    // Messages_server.decorate asks for the files on a page of messages.
    // Nothing in this suite attaches one, so the honest answer is none; the
    // attachment rules have their own suite with real bytes behind them.
    if (/FROM message_attachment/.test(s)) return [];

    if (/FROM message_mention/.test(s)) {
        const ids = list(params[0]);
        return MENTIONS.filter((m) => ids.includes(Number(m.message_id)));
    }

    // ── Teams ────────────────────────────────────────────────────────────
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
    if (/FROM team_member tm JOIN team t/.test(s)) return [];
    if (/SELECT emp_id FROM team_member/.test(s)) {
        return TEAM_MEMBERS.filter(
            (m) => Number(m.team_id) === Number(params[0]) && m.member_type === "employee" && !m.removed_time
        ).map((m) => ({ emp_id: m.emp_id }));
    }

    if (/FROM setting/.test(s)) {
        const key = params[0];
        return key in SETTINGS ? [{ setting_value: String(SETTINGS[key]) }] : [];
    }
    if (/FROM login_session_revoke/.test(s)) return [];
    // The sign-out stamp, from handover 040. Nobody in this world has
    // signed out, so it answers the way an empty table does.
    if (/FROM staff_signout/.test(s)) return [];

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

const PEOPLE = {
    TEST_ADMIN: { kind: "employee", emp_id: "TEST_ADMIN", name: "TEST Admin", email: "admin@example.invalid", role: "admin", has_app_access: true },
    TEST_EMP1: { kind: "employee", emp_id: "TEST_EMP1", name: "TEST EmpOne", email: "emp1@example.invalid", role: "user", has_app_access: true },
    TEST_EMP2: { kind: "employee", emp_id: "TEST_EMP2", name: "TEST EmpTwo", email: "emp2@example.invalid", role: "user", has_app_access: true },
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

const messages = require("../../../src/backend_routes/Messages_server");
const search = require("../../../src/backend_routes/Search_server");
const { clearSettingCache } = require("../../../src/backend_routes/utils/settings");

async function withServer(fn) {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api/v1/conversations/:id/messages", messages.byConversation);
    app.use("/api/v1/messages", messages.byMessage);
    app.use("/api/v1/search", search);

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

// ── The wall ─────────────────────────────────────────────────────────────

test("a message in another team cannot be read by its id", async () => {
    const r = await withServer(async (base) => as(base, "TEST_EMP1")("GET", "/messages/9001"));
    assert.equal(r.status, 404);
    assert.equal(r.body.message, "Message not found.");
    assert.ok(!JSON.stringify(r.body).includes("beta"), "a message body leaked in the refusal");
});

test("every single-message route refuses an id from another team", async () => {
    const calls = [
        ["GET", "/messages/9001"],
        ["GET", "/messages/9001/replies"],
        ["PATCH", "/messages/9001"],
        ["DELETE", "/messages/9001"],
        ["POST", "/messages/9001/reactions"],
        ["POST", "/messages/9001/pin"],
        ["DELETE", "/messages/9001/pin"],
        ["POST", "/messages/9001/save"],
        ["DELETE", "/messages/9001/save"],
        ["POST", "/messages/9001/forward"],
        ["POST", "/messages/9001/seen"],
    ];
    const results = await withServer(async (base) => {
        const mine = as(base, "TEST_EMP1");
        const out = [];
        for (const [method, pathname] of calls) {
            out.push([method, pathname, await mine(method, pathname, method === "GET" ? undefined : {})]);
        }
        return out;
    });
    for (const [method, pathname, r] of results) {
        assert.equal(r.status, 404, `${method} ${pathname} answered ${r.status}, not 404`);
    }
});

test("messages cannot be listed or sent in another team's conversation", async () => {
    const r = await withServer(async (base) => {
        const mine = as(base, "TEST_EMP1");
        return {
            list: await mine("GET", "/conversations/2001/messages"),
            send: await mine("POST", "/conversations/2001/messages", { body: "hello" }),
        };
    });
    assert.equal(r.list.status, 404);
    assert.equal(r.send.status, 404);
});

test("forwarding cannot carry a message across the team wall", async () => {
    const before = MESSAGES.length;
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/messages/7001/forward", { conversation_id: 2001 })
    );
    assert.equal(r.status, 404);
    assert.equal(MESSAGES.length, before, "a refused forward still wrote a message");
});

test("no message route answers without a signed-in caller", async () => {
    const calls = [
        ["GET", "/conversations/1001/messages"],
        ["POST", "/conversations/1001/messages"],
        ["POST", "/conversations/1001/messages/read"],
        ["GET", "/messages/7001"],
        ["PATCH", "/messages/7001"],
        ["DELETE", "/messages/7001"],
        ["POST", "/messages/7001/reactions"],
        ["POST", "/messages/7001/forward"],
    ];
    const results = await withServer(async (base) => {
        const out = [];
        for (const [method, pathname] of calls) {
            const r = await fetch(`${base}${pathname}`, {
                method,
                headers: method === "GET" ? {} : { "content-type": "application/json" },
                body: method === "GET" ? undefined : "{}",
            });
            out.push([method, pathname, r.status]);
        }
        return out;
    });
    for (const [method, pathname, status] of results) {
        assert.equal(status, 401, `${method} ${pathname} answered ${status}, not 401`);
    }
});

// ── Sending ──────────────────────────────────────────────────────────────

test("a sent message stores the text and the generated HTML", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/conversations/1001/messages", {
            body: "**hello** <script>alert(1)</script>",
        })
    );
    assert.equal(r.status, 201);

    const stored = MESSAGES.find((m) => Number(m.message_id) === r.body.message.message_id);
    // The text is exactly what was typed.
    assert.equal(stored.body_text, "**hello** <script>alert(1)</script>");
    // The HTML is ours, and has no script in it.
    assert.match(stored.body_html, /<strong>hello<\/strong>/);
    assert.ok(!/<script/i.test(stored.body_html), "a script tag reached the database");
});

test("the same message sent twice lands once", async () => {
    const r = await withServer(async (base) => {
        const mine = as(base, "TEST_EMP1");
        const body = { body: "only once", client_nonce: "nonce-aaaa-1111" };
        return {
            first: await mine("POST", "/conversations/1001/messages", body),
            second: await mine("POST", "/conversations/1001/messages", body),
        };
    });

    assert.equal(r.first.status, 201);
    assert.equal(r.second.status, 200);
    assert.equal(r.second.body.duplicate, true);
    assert.equal(r.first.body.message.message_id, r.second.body.message.message_id);

    const landed = MESSAGES.filter((m) => m.body_text === "only once");
    assert.equal(landed.length, 1, "the retry posted a second copy");
});

test("an archived conversation takes no messages", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/conversations/1009/messages", { body: "too late" })
    );
    assert.equal(r.status, 403);
    assert.match(r.body.message, /archived/);
});

test("an empty message and an oversized one are both refused", async () => {
    const r = await withServer(async (base) => {
        const mine = as(base, "TEST_EMP1");
        return {
            empty: await mine("POST", "/conversations/1001/messages", { body: "   " }),
            huge: await mine("POST", "/conversations/1001/messages", { body: "a".repeat(9000) }),
        };
    });
    assert.equal(r.empty.status, 400);
    assert.equal(r.huge.status, 400);
    assert.match(r.huge.body.message, /8000/, "the limit is not stated in the refusal");
});

test("a reply to a reply is refused, because the panel draws two levels", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/conversations/1001/messages", {
            body: "deeper", parent_message_id: 7004,
        })
    );
    assert.equal(r.status, 400);
    assert.match(r.body.message, /first message in the thread/);
});

test("a mention of somebody outside the conversation is dropped", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/conversations/1001/messages", {
            body: "a word @channel", mentions: ["c:101", "e:TEST_EMP2"],
        })
    );
    const id = r.body.message.message_id;
    const written = MENTIONS.filter((m) => Number(m.message_id) === Number(id)).map((m) => m.mention_key).sort();

    // The client is in the conversation, so their mention is kept. EMP2 is in
    // the other team, so theirs is dropped rather than becoming a badge in
    // front of somebody who cannot open the message. @channel is read off the
    // text and carries no id.
    assert.deepEqual(written, ["@channel", "c:101"]);
});

// ── Your own words ───────────────────────────────────────────────────────

test("nobody can edit somebody else's message, not even an admin", async () => {
    const r = await withServer(async (base) => ({
        staff: await as(base, "TEST_EMP1")("PATCH", "/messages/7003", { body: "changed" }),
        admin: await as(base, "TEST_ADMIN")("PATCH", "/messages/7003", { body: "changed" }),
    }));
    assert.equal(r.staff.status, 403);
    assert.equal(r.admin.status, 403, "an admin could put words in somebody else's mouth");
    assert.equal(MESSAGES.find((m) => m.message_id === 7003).body_text, "theirs");
});

test("an edit inside the window works and is marked as edited", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("PATCH", "/messages/7001", { body: "one, corrected" })
    );
    assert.equal(r.status, 200);
    assert.equal(r.body.message.edited, true);
    assert.equal(MESSAGES.find((m) => m.message_id === 7001).body_text, "one, corrected");
});

test("an edit after the window is refused and says how long it was", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("PATCH", "/messages/7002", { body: "too late" })
    );
    assert.equal(r.status, 403);
    assert.match(r.body.message, /24 hours/);
    assert.equal(MESSAGES.find((m) => m.message_id === 7002).body_text, "old");
});

test("the edit window setting is read, not assumed", async () => {
    SETTINGS.message_edit_window_hours = "0";
    clearSettingCache();
    try {
        const r = await withServer(async (base) =>
            as(base, "TEST_EMP1")("PATCH", "/messages/7001", { body: "nope" })
        );
        assert.equal(r.status, 403);
        assert.match(r.body.message, /switched off/);
    } finally {
        SETTINGS.message_edit_window_hours = "24";
        clearSettingCache();
    }
});

test("the delete switch is read, not assumed", async () => {
    SETTINGS.allow_delete_own = "0";
    clearSettingCache();
    try {
        const r = await withServer(async (base) =>
            as(base, "TEST_EMP1")("DELETE", "/messages/7001")
        );
        assert.equal(r.status, 403);
        assert.match(r.body.message, /switched off/);
    } finally {
        SETTINGS.allow_delete_own = "1";
        clearSettingCache();
    }
});

test("an ordinary person cannot delete somebody else's message", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("DELETE", "/messages/7003")
    );
    assert.equal(r.status, 403);
    assert.equal(MESSAGES.find((m) => m.message_id === 7003).deleted_time, null);
});

test("an admin can delete somebody else's message, and it is audited", async () => {
    const before = AUDIT.length;
    const r = await withServer(async (base) =>
        as(base, "TEST_ADMIN")("DELETE", "/messages/7003", { reason: "escalation review" })
    );
    assert.equal(r.status, 200);
    assert.equal(r.body.by_admin, true);

    const row = MESSAGES.find((m) => m.message_id === 7003);
    assert.ok(row.deleted_time, "the message was not marked deleted");
    assert.equal(row.deleted_by, "e:TEST_ADMIN", "the deletion does not say who did it");

    assert.equal(AUDIT.length, before + 1, "an admin deletion wrote no audit row");
    const audited = AUDIT[AUDIT.length - 1];
    assert.equal(audited.actor_id, "e:TEST_ADMIN");
    // The audit row carries ids and a reason. It must never carry the words.
    assert.ok(!String(audited.detail).includes("theirs"), "the audit row carried the message text");
    assert.match(String(audited.detail), /escalation review/);
});

test("a deleted message keeps its place and loses its content", async () => {
    const r = await withServer(async (base) => as(base, "TEST_EMP1")("GET", "/messages/7003"));
    assert.equal(r.status, 200);
    assert.equal(r.body.message.deleted, true);
    assert.equal(r.body.message.body_html, null);
    assert.equal(r.body.message.body_text, null);
    assert.ok(!JSON.stringify(r.body).includes("theirs"), "a deleted message was still readable");
});

// ── Reading position ─────────────────────────────────────────────────────

test("the read pointer only ever moves forward", async () => {
    const r = await withServer(async (base) => {
        const mine = as(base, "TEST_EMP1");
        await mine("POST", "/conversations/1001/messages/read", { last_message_id: 7004 });
        const back = await mine("POST", "/conversations/1001/messages/read", { last_message_id: 7001 });
        return back;
    });
    assert.equal(r.status, 200);
    const row = CONV_MEMBERS.find((m) => m.conv_member_id === 1);
    assert.equal(Number(row.last_read_message_id), 7004, "a late request dragged the read pointer back");
});

test("an id the server cannot read is refused, and says what is missing", async () => {
    // THE OTHER HALF OF A REAL 400. The chat screen drew an optimistic copy
    // of a message being sent, with an id of "pending-<nonce>", and the read
    // marker sent that id. This is what came back, twice a send, into a log
    // nobody was reading: the screen swallows a failed read marker on
    // purpose. The screen was fixed; this pins the answer, because a route
    // that quietly accepted a word where an id belongs would move somebody's
    // read pointer to nowhere.
    const r = await withServer(async (base) => {
        const mine = as(base, "TEST_EMP1");
        return {
            pending: await mine("POST", "/conversations/1001/messages/read",
                { last_message_id: "pending-ab12cd" }),
            missing: await mine("POST", "/conversations/1001/messages/read", {}),
            zero: await mine("POST", "/conversations/1001/messages/read", { last_message_id: 0 }),
        };
    });

    for (const [which, answer] of Object.entries(r)) {
        assert.equal(answer.status, 400, `a ${which} id was not refused`);
        assert.match(answer.body.message, /which message you have read up to/i);
    }
});

// ── Reactions, pins and saves ────────────────────────────────────────────

test("a reaction toggles rather than stacking up", async () => {
    const r = await withServer(async (base) => {
        const mine = as(base, "TEST_EMP1");
        const on = await mine("POST", "/messages/7001/reactions", { emoji: "✅" });
        const off = await mine("POST", "/messages/7001/reactions", { emoji: "✅" });
        return { on, off };
    });
    assert.equal(r.on.body.reacted, true);
    assert.equal(r.off.body.reacted, false);
    assert.equal(REACTIONS.filter((x) => Number(x.message_id) === 7001).length, 0);
});

test("a reaction has to be one emoji, not a sentence", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("POST", "/messages/7001/reactions", { emoji: "this is not an emoji" })
    );
    assert.equal(r.status, 400);
});

test("a saved message is private to the person who saved it", async () => {
    await withServer(async (base) => as(base, "TEST_EMP1")("POST", "/messages/7001/save"));

    const r = await withServer(async (base) => ({
        mine: await as(base, "TEST_EMP1")("GET", "/messages/7001"),
        theirs: await as(base, "TEST_ADMIN")("GET", "/messages/7001"),
    }));

    assert.equal(r.mine.body.message.saved, true);
    assert.equal(r.theirs.body.message.saved, false, "one person's bookmark showed up for another");
});


// ── Search, which is the wall again in a different shape ─────────────────
//
// A search is the easiest place in a chat app to leak a message, because
// the natural way to write one is "search everything, then filter". These
// prove the other order: the conversations are narrowed first and the
// search runs inside them.

test("search never reaches a message in another team", async () => {
    // "pelican" is in BOTH teams. EMP1 is in team 11 only, so exactly one
    // of the two may come back, and it is not the other team's.
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("GET", "/search/messages?q=pelican")
    );
    assert.equal(r.status, 200);
    assert.equal(r.body.results.length, 1);
    assert.equal(r.body.results[0].message_id, 7005);
    assert.ok(
        !r.body.results.some((h) => h.conversation_id === 2001),
        "a message from another team came back in a search"
    );
});

test("search finds a message in a conversation you are in", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("GET", "/search/messages?q=manifest")
    );
    assert.equal(r.status, 200);
    assert.equal(r.body.results.length, 1);
    const hit = r.body.results[0];
    assert.equal(hit.message_id, 7005);
    assert.equal(hit.conversation_id, 1001);
    // A result carries the words, never the generated markup.
    assert.equal(hit.snippet, "pelican manifest");
    assert.ok(!/[<>]/.test(hit.snippet), "a search result carried markup");
});

test("a two letter word is searched for, not explained away", async () => {
    // "hi pa" is two words the FULLTEXT index does not contain. Before the
    // LIKE fallback this answered with an empty list and a note about
    // three letters, which is two answers and neither of them the message
    // that is plainly there.
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("GET", "/search/messages?q=" + encodeURIComponent("hi pa"))
    );
    assert.equal(r.status, 200);
    assert.equal(r.body.note, "", "a note was shown beside real results");
    assert.equal(r.body.results.length, 1);
    assert.equal(r.body.results[0].message_id, 7006);
    assert.equal(r.body.results[0].snippet, "hi pa");
});

test("the short word fallback searches inside the wall, not around it", async () => {
    // 9003 says "hi pa over here" and lives in team 21. The LIKE path is a
    // scan, so this is the one that could have gone wrong.
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("GET", "/search/messages?q=" + encodeURIComponent("hi pa"))
    );
    assert.equal(r.status, 200);
    assert.ok(
        !r.body.results.some((h) => h.conversation_id === 2001),
        "the short word fallback reached another team"
    );
});

test("a wildcard somebody types is a character, not a wildcard", async () => {
    // "%" is a short word, so it takes the LIKE path, where an unescaped
    // percent would match every message this person can read.
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("GET", "/search/messages?q=" + encodeURIComponent("%"))
    );
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.results, [], "a bare percent matched everything");
});

test("boolean operators somebody types are words, not instructions", async () => {
    // A query of nothing but operators must not become a query of
    // everything, which is what passing it straight to MATCH would do.
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("GET", "/search/messages?q=" + encodeURIComponent('+-*"()~'))
    );
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.results, []);
});

test("search needs a session like everything else", async () => {
    const r = await withServer(async (base) =>
        fetch(`${base}/search/messages?q=theirs`).then(async (x) => ({ status: x.status }))
    );
    assert.equal(r.status, 401);
});

// ── Opening a conversation at one message ────────────────────────────────

test("around returns a page centred on the message, in the right order", async () => {
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("GET", "/conversations/1001/messages?limit=10&around=7002")
    );
    assert.equal(r.status, 200);
    const ids = r.body.messages.map((m) => m.message_id);
    assert.ok(ids.includes(7002), "the message asked for was not in its own page");
    // Oldest first, like every other page this route returns, and no
    // replies in it.
    assert.deepEqual([...ids].sort((a, b) => a - b), ids, "the page came back out of order");
    assert.ok(!ids.includes(7004), "a thread reply was put in the main page");
});

test("around cannot be used to reach a message in another conversation", async () => {
    // 9001 is in team 12. Asking for it as a position inside 1001 is not an
    // error, and it is not a way in either: what comes back is 1001.
    const r = await withServer(async (base) =>
        as(base, "TEST_EMP1")("GET", "/conversations/1001/messages?around=9001")
    );
    assert.equal(r.status, 200);
    assert.ok(!r.body.messages.some((m) => m.message_id === 9001));
    assert.ok(r.body.messages.every((m) => m.conversation_id === 1001));
});
