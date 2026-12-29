// ============================================================================
//  THE ISOLATION TESTS. The gate on phase 1.
//
//  Two separate promises, proved separately because they are two different
//  doors to the same room:
//
//    MEMBER ISOLATION. A person sees the teams they are in and nothing
//    else. Proved against utils/teams.js, which is the one answer the REST
//    routes and the socket gateway both read.
//
//    SUB ADMIN SCOPE ISOLATION. A Sub Admin can administer only the clients
//    and teams in their admin_scope rows, and one with no rows administers
//    nothing. Proved by calling the real setup routes and reading the
//    answers.
//
//  WHY THIS FILE HAS A FAKE DATABASE, WHEN THE OTHERS POINT AT A DEAD HOST.
//  An unreachable host proves the ORDER of checks and can never prove a
//  DECISION, because a decision needs a row. That exact gap once let a bug
//  through: 83 green tests while the setup gate refused every admin alive.
//  These tests are about decisions, so they need rows, and the project rule
//  is that nothing here touches a real database. So the connection pool is
//  replaced, before anything requires it, by one that answers from fixtures
//  held in this file. No MySQL is contacted and no SQL file is run.
//
//  WHAT THE FAKE DOES AND DOES NOT PROVE. It answers the queries the routes
//  send, from a small world of two clients. It does not prove the SQL is
//  valid MySQL; routes.test.js and the schema do that from the other side.
//  What it proves is the thing no other test can: given real rows, who gets
//  told what.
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
process.env.DCHAT_SETUP_KEY = "test-key-cccccccccccccccccccccccccccccccc";
process.env.NODE_ENV = "test";

// ── The small world ──────────────────────────────────────────────────────
//  Two clients that must never see each other. Everything below is TEST_
//  data invented here; no real company, person or address appears.

const CLIENTS = [
    { client_id: 1, depr_client_id: null, name: "TEST Alpha", short_code: "TALPHA", status: "active", created_time: "2026-12-01T00:00:00.000Z" },
    { client_id: 2, depr_client_id: null, name: "TEST Beta", short_code: "TBETA", status: "active", created_time: "2026-12-01T00:00:00.000Z" },
];

const TEAMS = [
    { team_id: 11, client_id: 1, name: "Alpha Team One", lead_emp_id: null, status: "active", deleted_time: null },
    { team_id: 12, client_id: 1, name: "Alpha Team Two", lead_emp_id: null, status: "archived", deleted_time: null },
    { team_id: 21, client_id: 2, name: "Beta Team One", lead_emp_id: null, status: "active", deleted_time: null },
];

const CLIENT_USERS = [
    { client_user_id: 101, client_id: 1, email: "one@test-alpha.invalid", first_name: "TEST", last_name: "AlphaOne", status: "active" },
    { client_user_id: 201, client_id: 2, email: "one@test-beta.invalid", first_name: "TEST", last_name: "BetaOne", status: "active" },
];

const MEMBERS = [
    { team_member_id: 1, team_id: 11, member_type: "client_user", emp_id: null, client_user_id: 101, can_invite: 0, auto_added: 0, removed_time: null },
    { team_member_id: 2, team_id: 21, member_type: "client_user", emp_id: null, client_user_id: 201, can_invite: 0, auto_added: 0, removed_time: null },
    { team_member_id: 3, team_id: 12, member_type: "client_user", emp_id: null, client_user_id: 101, can_invite: 0, auto_added: 0, removed_time: null },
    { team_member_id: 4, team_id: 11, member_type: "employee", emp_id: "TEST_EMP1", client_user_id: null, can_invite: 0, auto_added: 0, removed_time: null },
    { team_member_id: 5, team_id: 21, member_type: "employee", emp_id: "TEST_EMP2", client_user_id: null, can_invite: 0, auto_added: 0, removed_time: "2026-12-10 10:00:00.000" },
];

// SUB1 is granted the whole of client 1. SUB2 is granted ONE team inside
// client 2 and nothing else. SUB3 is granted nothing at all.
const SCOPES = [
    { scope_id: 1, emp_id: "TEST_SUB1", client_id: 1, team_id: null, removed_time: null },
    { scope_id: 2, emp_id: "TEST_SUB2", client_id: null, team_id: 21, removed_time: null },
];

const INVITES = [
    { invite_id: 501, team_id: 11, email: "new@test-alpha.invalid", invited_by: "TEST_ADMIN", status: "sent", expires_at: "2099-01-01 00:00:00", created_time: "2026-12-17 10:00:00.000", joined_time: null },
    { invite_id: 502, team_id: 21, email: "new@test-beta.invalid", invited_by: "TEST_ADMIN", status: "sent", expires_at: "2099-01-01 00:00:00", created_time: "2026-12-17 11:00:00.000", joined_time: null },
];

const BLOCKS = [
    { block_id: 601, client_id: 1, email: "bad@test-alpha.invalid", reason: null, blocked_by: "TEST_ADMIN", blocked_time: "2026-12-17 09:00:00.000", unblocked_time: null },
    { block_id: 602, client_id: 2, email: "bad@test-beta.invalid", reason: null, blocked_by: "TEST_ADMIN", blocked_time: "2026-12-17 09:00:00.000", unblocked_time: null },
];

const DOMAINS = [
    { domain_id: 1, client_id: 1, domain: "test-alpha.invalid", is_primary: 1, removed_time: null },
    { domain_id: 2, client_id: 2, domain: "test-beta.invalid", is_primary: 1, removed_time: null },
];

// Everything written during a test, so a test can prove a write happened
// AND prove one did not.
const WRITES = [];

// ── The fake pool ────────────────────────────────────────────────────────
//  Matched on what the query is about rather than parsed. Any query this
//  does not recognise throws loudly, so a route quietly reading something
//  new cannot slip past by getting an empty answer back.

function answer(sql, params) {
    const s = sql.replace(/\s+/g, " ").trim();
    const first = (p) => (Array.isArray(p) ? p : [p]);

    if (/^INSERT|^UPDATE|^DELETE/i.test(s)) {
        WRITES.push({ sql: s, params });
        return { insertId: 9999, affectedRows: 1 };
    }

    if (/FROM admin_scope/.test(s) && /SELECT client_id, team_id/.test(s)) {
        return SCOPES.filter((r) => r.emp_id === params[0] && !r.removed_time)
            .map((r) => ({ client_id: r.client_id, team_id: r.team_id }));
    }
    if (/FROM admin_scope/.test(s) && /SELECT scope_id/.test(s)) {
        return SCOPES.filter((r) => r.emp_id === params[0] && Number(r.client_id) === Number(params[1]) && !r.removed_time);
    }
    if (/SELECT DISTINCT client_id FROM team/.test(s)) {
        const ids = first(params[0]).map(Number);
        return [...new Set(TEAMS.filter((t) => ids.includes(t.team_id)).map((t) => t.client_id))]
            .map((client_id) => ({ client_id }));
    }

    if (/FROM client\b/.test(s) && /WHERE client_id = \?/.test(s)) {
        return CLIENTS.filter((c) => c.client_id === Number(params[0]));
    }
    if (/FROM client c/.test(s) && /SELECT c.client_id/.test(s)) {
        // The client list, already filtered by the route's own scope list.
        const ids = params.length ? first(params[0]).map(Number) : null;
        return CLIENTS.filter((c) => !ids || ids.includes(c.client_id))
            .map((c) => ({ ...c, domains: null, client_users: 0, aligned_staff: 0 }));
    }

    if (/FROM team t JOIN client c/.test(s) && /WHERE t.team_id = \?/.test(s)) {
        const t = TEAMS.find((x) => x.team_id === Number(params[0]) && !x.deleted_time);
        if (!t) return [];
        const c = CLIENTS.find((x) => x.client_id === t.client_id);
        return [{ ...t, client_name: c.name }];
    }
    if (/FROM team t JOIN client c/.test(s)) {
        // The team list. The route has already turned the caller's scope
        // into id lists; this applies them exactly as MySQL would.
        let rows = TEAMS.filter((t) => !t.deleted_time);
        if (/t.client_id = \?/.test(s)) {
            rows = rows.filter((t) => t.client_id === Number(params[0]));
        } else if (/t.client_id IN \(\?\)/.test(s)) {
            const clients = first(params[0]).map(Number);
            const teams = first(params[1]).map(Number);
            rows = rows.filter((t) => clients.includes(t.client_id) || teams.includes(t.team_id));
        }
        return rows.map((t) => ({
            ...t,
            client_name: CLIENTS.find((c) => c.client_id === t.client_id).name,
            members: 0, pending_invites: 0,
            created_time: "2026-12-01T00:00:00.000Z",
        }));
    }

    if (/FROM team_member tm LEFT JOIN client_user/.test(s) && /tm.team_id = \?/.test(s)) {
        return MEMBERS.filter((m) => m.team_id === Number(params[0]) && !m.removed_time)
            .map((m) => {
                const u = CLIENT_USERS.find((x) => x.client_user_id === m.client_user_id);
                return {
                    ...m,
                    client_email: u ? u.email : null,
                    first_name: u ? u.first_name : null,
                    last_name: u ? u.last_name : null,
                    client_status: u ? u.status : null,
                    added_time: "2026-12-01 00:00:00.000",
                };
            });
    }
    if (/FROM team_member tm LEFT JOIN client_user/.test(s)) {
        return MEMBERS.filter((m) => m.team_member_id === Number(params[0]) && !m.removed_time)
            .map((m) => {
                const u = CLIENT_USERS.find((x) => x.client_user_id === m.client_user_id);
                return { ...m, email: u ? u.email : null, first_name: u ? u.first_name : null, last_name: u ? u.last_name : null };
            });
    }
    if (/SELECT tm.member_key, t.name/.test(s)) {
        return [];                       // "other teams" for the member list
    }
    if (/SELECT team_member_id, team_id, member_type/.test(s)) {
        return MEMBERS.filter((m) => m.team_member_id === Number(params[0]) && !m.removed_time);
    }
    if (/SELECT member_type, emp_id, client_user_id FROM team_member/.test(s)) {
        return MEMBERS.filter((m) => m.team_id === Number(params[0]) && !m.removed_time);
    }
    // utils/teams.js: which teams is this principal in.
    if (/SELECT tm.team_id FROM team_member tm JOIN team t/.test(s)) {
        const kind = params[0];
        const id = params[1];
        return MEMBERS.filter((m) => {
            if (m.removed_time) return false;
            if (m.member_type !== kind) return false;
            const t = TEAMS.find((x) => x.team_id === m.team_id);
            if (!t || t.deleted_time || t.status !== "active") return false;
            return kind === "employee" ? m.emp_id === id : Number(m.client_user_id) === Number(id);
        }).map((m) => ({ team_id: m.team_id }));
    }

    // ── Invites and Access reads PEOPLE now, not invite rows ─────────
    //
    //  One list of everybody who can get in: every client user, with their
    //  teams, their latest invite and whether their address is blocked. The
    //  branches below are the shape of those reads.
    if (/FROM client_user u JOIN client c/.test(s) && /WHERE u.client_user_id = \?/.test(s)) {
        return CLIENT_USERS.filter((u) => u.client_user_id === Number(params[0]))
            .map((u) => ({
                ...u,
                client_name: CLIENTS.find((c) => c.client_id === u.client_id).name,
                depr_client_id: null,
            }));
    }
    if (/FROM client_user u JOIN client c/.test(s)) {
        return CLIENT_USERS.map((u) => ({
            ...u,
            has_password: 1,
            last_login_time: null,
            created_time: "2026-12-01 00:00:00.000",
            created_by: "TEST_ADMIN",
            client_name: CLIENTS.find((c) => c.client_id === u.client_id).name,
        }));
    }
    // Every live membership, once, for both sides of that list.
    if (/FROM team_member tm JOIN team t/.test(s) && /JOIN client c/.test(s)) {
        let rows = MEMBERS.filter((m) => !m.removed_time);
        if (/tm.client_user_id = \?/.test(s)) {
            rows = rows.filter((m) => m.member_type === "client_user"
                && Number(m.client_user_id) === Number(params[0]));
        }
        return rows
            .map((m) => {
                const t = TEAMS.find((x) => x.team_id === m.team_id);
                if (!t || t.deleted_time || t.status !== "active") return null;
                const c = CLIENTS.find((x) => x.client_id === t.client_id);
                return {
                    ...m,
                    team_id: t.team_id,
                    name: t.name,
                    team_name: t.name,
                    status: t.status,
                    client_id: c.client_id,
                    client_name: c.name,
                };
            })
            .filter(Boolean);
    }
    if (/FROM person_presence/.test(s)) return [];
    if (/FROM staff_invite/.test(s)) return [];
    if (/SELECT client_id, name FROM client/.test(s)) {
        return CLIENTS.map((c) => ({ client_id: c.client_id, name: c.name }));
    }

    if (/FROM client_user/.test(s) && /WHERE client_user_id = \?/.test(s)) {
        return CLIENT_USERS.filter((u) => u.client_user_id === Number(params[0]));
    }
    if (/FROM client_user/.test(s) && /WHERE client_id = \?/.test(s)) {
        return CLIENT_USERS.filter((u) => u.client_id === Number(params[0]))
            .map((u) => ({ ...u, has_password: 1, last_login_time: null, created_time: "2026-12-01 00:00:00.000" }));
    }
    if (/FROM client_user/.test(s) && /WHERE email = \?/.test(s)) {
        return CLIENT_USERS.filter((u) => u.email === params[0]);
    }

    if (/FROM client_domain/.test(s)) {
        return DOMAINS.filter((d) => Number(d.client_id) === Number(params[0]) && !d.removed_time);
    }
    if (/FROM blocked_email b JOIN client c/.test(s)) {
        let rows = BLOCKS.filter((b) => !b.unblocked_time);
        if (/b.block_id = \?/.test(s)) rows = rows.filter((b) => b.block_id === Number(params[0]));
        else if (/b.client_id = \?/.test(s)) rows = rows.filter((b) => b.client_id === Number(params[0]));
        else if (/b.client_id IN \(\?\)/.test(s)) {
            const ids = first(params[0]).map(Number);
            rows = rows.filter((b) => ids.includes(b.client_id));
        }
        return rows.map((b) => ({ ...b, client_name: CLIENTS.find((c) => c.client_id === b.client_id).name }));
    }
    if (/FROM blocked_email/.test(s)) {
        return BLOCKS.filter((b) => Number(b.client_id) === Number(params[0]) && b.email === params[1] && !b.unblocked_time);
    }

    // Handover 033 made the invite carry its own client and the team
    // optional, so the real queries now join client directly and reach the
    // team with a LEFT JOIN. The fake follows: an invite's client is its own
    // column, falling back to the team's for the fixtures written before.
    if (/FROM client_invite ci/.test(s)) {
        const clientOf = (i) => (
            i.client_id !== undefined && i.client_id !== null
                ? Number(i.client_id)
                : Number(TEAMS.find((t) => t.team_id === i.team_id).client_id)
        );
        let rows = INVITES.slice();
        if (/c.client_id = \?/.test(s)) {
            const want = Number(params[0]);
            rows = rows.filter((i) => clientOf(i) === want);
        } else if (/c.client_id IN \(\?\)/.test(s)) {
            const clients = first(params[0]).map(Number);
            const teams = first(params[1]).map(Number);
            rows = rows.filter((i) => clients.includes(clientOf(i)) || teams.includes(Number(i.team_id)));
        }
        if (/ci.invite_id = \?/.test(s)) rows = rows.filter((i) => i.invite_id === Number(params[0]));
        return rows.map((i) => {
            const t = TEAMS.find((x) => x.team_id === i.team_id) || null;
            const c = CLIENTS.find((x) => x.client_id === clientOf(i));
            return {
                ...i, past_due: 0, expired: 0,
                team_name: t ? t.name : null,
                team_status: t ? t.status : null,
                client_id: c.client_id, client_name: c.name,
            };
        });
    }
    if (/COUNT\(\*\) AS n FROM client_invite/.test(s)) return [{ n: 0 }];
    if (/COUNT\(\*\) AS n FROM team_member/.test(s)) return [{ n: 0 }];

    // Rooms. This fake has none, which is the honest answer for a team
    // nobody has given one: the sync finds no rooms and stops, and
    // ensureTeamChat is left to make the team's chat. The isolation tests
    // are about who may reach which team, and a room does not change that
    // answer, so the INSERT that would make one simply reports an id.
    if (/FROM conversation/.test(s)) return [];
    if (/INSERT INTO conversation_member/.test(s)) return { affectedRows: 0 };
    if (/INSERT INTO conversation/.test(s)) return { insertId: 9001, affectedRows: 1 };
    if (/UPDATE conversation/.test(s)) return { affectedRows: 0 };

    if (/FROM admin_page_visit/.test(s)) return [];
    if (/FROM setting/.test(s)) return [];
    if (/FROM setup_history/.test(s)) return [];

    // The sign-out stamp, from handover 040. Nobody in this world has
    // signed out, so it answers the way an empty table does.
    if (/FROM staff_signout/.test(s)) return [];

    throw new Error(`the fake database was asked something it does not know: ${s.slice(0, 160)}`);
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
    TEST_SUB1: { kind: "employee", emp_id: "TEST_SUB1", name: "TEST SubOne", email: "sub1@example.invalid", role: "subadmin", has_app_access: true },
    TEST_SUB2: { kind: "employee", emp_id: "TEST_SUB2", name: "TEST SubTwo", email: "sub2@example.invalid", role: "subadmin", has_app_access: true },
    TEST_SUB3: { kind: "employee", emp_id: "TEST_SUB3", name: "TEST SubThree", email: "sub3@example.invalid", role: "subadmin", has_app_access: true },
    TEST_EMP1: { kind: "employee", emp_id: "TEST_EMP1", name: "TEST EmpOne", email: "emp1@example.invalid", role: "user", has_app_access: true },
    TEST_EMP2: { kind: "employee", emp_id: "TEST_EMP2", name: "TEST EmpTwo", email: "emp2@example.invalid", role: "user", has_app_access: true },
    // On the active employee list, dChat switch still off. Mappable, with a
    // warning; never admitted to a session.
    TEST_EMP3: { kind: "employee", emp_id: "TEST_EMP3", name: "TEST EmpThree", email: "emp3@example.invalid", role: "user", has_app_access: false },
};

// Both fakes are put in the module cache BEFORE the routes are required, so
// the routes load the fakes without knowing anything about this file.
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
    setupActor: async (emp_id) => {
        const p = PEOPLE[emp_id];
        if (!p || !["admin", "subadmin"].includes(p.role)) return null;
        return { ...p, tier: p.role };
    },
    // employeeForSetup and listLiveEmployees answer "has dChat today", so
    // they leave out anybody without the switch. The mapping pair answers
    // "is on the payroll" and includes them.
    employeeForSetup: async (emp_id) => {
        const p = PEOPLE[emp_id];
        return p && p.has_app_access ? p : null;
    },
    employeeForMapping: async (emp_id) => PEOPLE[emp_id] || null,
    listLiveEmployees: async () => Object.values(PEOPLE).filter((p) => p.has_app_access),
    listActiveEmployees: async () => Object.values(PEOPLE),
    // "Is this address a colleague's?" Asked before every invite. The fake
    // people have addresses at test-dolluz.invalid, so an invite to a
    // client's own domain is never mistaken for one of them.
    employeeWithEmail: async (email) => {
        const want = String(email || "").trim().toLowerCase();
        const hit = Object.values(PEOPLE).find((p) => String(p.email || "").toLowerCase() === want);
        return hit ? { emp_id: hit.emp_id, name: hit.name, email: hit.email } : null;
    },
    // The domains Dolluz employees use, which is how the Dolluz client row
    // is recognised. None of the fake clients share one.
    employeeEmailDomains: async () => ["test-dolluz.invalid"],
});
// The mailer would try to reach SendGrid or write a file; neither belongs
// in a test about who may see what.
preload(path.join("..", "..", "..", "src", "backend_routes", "utils", "mailer"), {
    sendTemplate: async () => ({ queued: true }),
    TEMPLATES: {},
});

const express = require("express");
const setup = require("../../../src/backend_routes/Setup_server");
const { teamIdsFor } = require("../../../src/backend_routes/utils/teams");

const KEY = process.env.DCHAT_SETUP_KEY;

async function withSetup(fn) {
    const app = express();
    app.use(express.json());
    app.use("/api/v1/setup", setup);
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
        return await fn(`http://127.0.0.1:${server.address().port}/api/v1/setup`);
    } finally {
        await new Promise((r) => server.close(r));
    }
}

const as = (base, who, method, pathname, body) =>
    fetch(`${base}${pathname}`, {
        method,
        headers: {
            "x-admin-key": KEY,
            "x-admin-emp-id": who,
            ...(body ? { "content-type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

// ── Member isolation ─────────────────────────────────────────────────────

test("a client user is in their own team and in no other", async () => {
    const alpha = await teamIdsFor({ kind: "client", id: 101 });
    const beta = await teamIdsFor({ kind: "client", id: 201 });

    assert.deepEqual(alpha, [11], "the Alpha person should be in team 11 only");
    assert.deepEqual(beta, [21], "the Beta person should be in team 21 only");
    assert.ok(!alpha.includes(21), "a client user reached another client's team");
    assert.ok(!beta.includes(11), "a client user reached another client's team");
});

test("an archived team is out, not merely labelled", async () => {
    // Person 101 has a live membership row in team 12 as well. Team 12 is
    // archived, so it must not appear. If it did, archiving a team would do
    // nothing until everybody happened to reconnect.
    const rows = MEMBERS.filter((m) => m.client_user_id === 101 && !m.removed_time).map((m) => m.team_id);
    assert.deepEqual(rows.sort(), [11, 12], "the fixture no longer covers the archived case");
    assert.deepEqual(await teamIdsFor({ kind: "client", id: 101 }), [11]);
});

test("a removed member keeps nothing", async () => {
    assert.deepEqual(await teamIdsFor({ kind: "employee", id: "TEST_EMP1" }), [11]);
    // TEST_EMP2's row carries a removed_time.
    assert.deepEqual(await teamIdsFor({ kind: "employee", id: "TEST_EMP2" }), []);
});

test("somebody with no membership at all gets an empty list, never everything", async () => {
    assert.deepEqual(await teamIdsFor({ kind: "employee", id: "TEST_NOBODY" }), []);
    assert.deepEqual(await teamIdsFor({ kind: "client", id: 99999 }), []);
    assert.deepEqual(await teamIdsFor(null), []);
    assert.deepEqual(await teamIdsFor({ kind: "employee" }), []);
});

// ── Sub Admin scope isolation ────────────────────────────────────────────

test("an Admin sees both clients and every team", async () => {
    await withSetup(async (base) => {
        const clients = await as(base, "TEST_ADMIN", "GET", "/clients");
        assert.equal(clients.status, 200);
        assert.deepEqual(clients.body.clients.map((c) => c.name).sort(), ["TEST Alpha", "TEST Beta"]);

        const teams = await as(base, "TEST_ADMIN", "GET", "/teams");
        assert.equal(teams.status, 200);
        assert.deepEqual(teams.body.teams.map((t) => t.team_id).sort(), [11, 12, 21]);
    });
});

test("a Sub Admin scoped to one client sees that client and nothing beside it", async () => {
    await withSetup(async (base) => {
        const clients = await as(base, "TEST_SUB1", "GET", "/clients");
        assert.equal(clients.status, 200);
        assert.deepEqual(clients.body.clients.map((c) => c.name), ["TEST Alpha"]);

        const teams = await as(base, "TEST_SUB1", "GET", "/teams");
        assert.deepEqual(teams.body.teams.map((t) => t.team_id).sort(), [11, 12]);
        assert.ok(!teams.body.teams.some((t) => t.team_id === 21), "a Sub Admin saw another client's team");
    });
});

test("every way of naming another client's thing answers Not found, not Forbidden", async () => {
    // Identical to a thing that does not exist. A Sub Admin must not be able
    // to map the estate by watching which refusals differ.
    const tries = [
        ["GET", "/clients/2"],
        ["PATCH", "/clients/2", { name: "renamed" }],
        ["GET", "/clients/2/users"],
        ["POST", "/clients/2/domains", { domain: "test-beta2.invalid" }],
        ["GET", "/teams?client_id=2"],
        ["PATCH", "/teams/21", { name: "renamed" }],
        ["DELETE", "/teams/21"],
        ["GET", "/teams/21/members"],
        ["POST", "/teams/21/members", { member_type: "client_user", client_user_id: 201 }],
        ["PATCH", "/teams/21/members/2", { can_invite: 1 }],
        ["DELETE", "/teams/21/members/2"],
        ["GET", "/teams/21/candidates"],
        ["POST", "/invites", { team_id: 21, email: "x@test-beta.invalid" }],
        ["POST", "/invites/502/resend"],
        ["POST", "/invites/502/revoke"],
        ["POST", "/invites/502/block"],
        ["POST", "/blocks", { client_id: 2, email: "x@test-beta.invalid" }],
        ["POST", "/blocks/602/unblock"],
        ["PATCH", "/users/201", { status: "deactivated" }],
    ];

    await withSetup(async (base) => {
        for (const [method, pathname, body] of tries) {
            const r = await as(base, "TEST_SUB1", method, pathname, body);
            assert.equal(r.status, 404, `${method} ${pathname} answered ${r.status}, not 404`);
            assert.equal(r.body.message, "Not found.", `${method} ${pathname} said "${r.body.message}"`);
        }
    });
});

test("nothing was written while a Sub Admin was being refused", async () => {
    // The refusals above are only worth something if the write really did
    // not happen. Every statement the fake saw is recorded, so this can be
    // checked rather than assumed.
    WRITES.length = 0;
    await withSetup(async (base) => {
        await as(base, "TEST_SUB1", "PATCH", "/teams/21", { name: "renamed" });
        await as(base, "TEST_SUB1", "DELETE", "/teams/21/members/2");
        await as(base, "TEST_SUB1", "POST", "/invites", { team_id: 21, email: "x@test-beta.invalid" });
        await as(base, "TEST_SUB1", "POST", "/blocks/602/unblock");
    });
    assert.deepEqual(WRITES, [], `a refused call still wrote: ${WRITES.map((w) => w.sql.slice(0, 60)).join(" | ")}`);
});

test("a Sub Admin granted one team gets that team, and not the rest of its client", async () => {
    await withSetup(async (base) => {
        const teams = await as(base, "TEST_SUB2", "GET", "/teams");
        assert.equal(teams.status, 200);
        assert.deepEqual(teams.body.teams.map((t) => t.team_id), [21]);

        // Reading the client's name is allowed, so the screen does not say
        // "unknown" above the one team they do administer.
        const members = await as(base, "TEST_SUB2", "GET", "/teams/21/members");
        assert.equal(members.status, 200);
        assert.equal(members.body.team.client_name, "TEST Beta");

        // Alpha is still none of their business.
        const other = await as(base, "TEST_SUB2", "GET", "/teams/11/members");
        assert.equal(other.status, 404);
    });
});

test("a team grant does not let a Sub Admin make more teams in that client", async () => {
    // scopeFor lets a team grant imply its client for READING. Without a
    // second check, that implication would also let TEST_SUB2 create team
    // after team inside a client nobody granted them.
    WRITES.length = 0;
    await withSetup(async (base) => {
        const r = await as(base, "TEST_SUB2", "POST", "/teams", { client_id: 2, name: "A team of my own" });
        assert.equal(r.status, 404);
        assert.equal(r.body.message, "Not found.");
    });
    assert.deepEqual(WRITES, [], "a team was created by somebody granted only a team");
});

test("a Sub Admin granted nothing at all administers nothing", async () => {
    await withSetup(async (base) => {
        const clients = await as(base, "TEST_SUB3", "GET", "/clients");
        assert.equal(clients.status, 200);
        assert.deepEqual(clients.body.clients, [], "a Sub Admin with no grants saw a client");

        const teams = await as(base, "TEST_SUB3", "GET", "/teams");
        assert.deepEqual(teams.body.teams, [], "a Sub Admin with no grants saw a team");

        const access = await as(base, "TEST_SUB3", "GET", "/invites");
        assert.deepEqual(access.body.people, [], "a Sub Admin with no grants saw a person");
        assert.deepEqual(access.body.blocks, [], "a Sub Admin with no grants saw a blocked address");
        assert.equal(access.body.sees_dolluz, false, "a Sub Admin was shown the Dolluz side");

        for (const [method, pathname] of [["GET", "/clients/1"], ["GET", "/teams/11/members"], ["GET", "/clients/2"]]) {
            const r = await as(base, "TEST_SUB3", method, pathname);
            assert.equal(r.status, 404, `${method} ${pathname} answered ${r.status}`);
        }
    });
});

test("Invites and Access is scoped the same way the team list is", async () => {
    // The page lists PEOPLE now. A Sub Admin granted client 1 sees client
    // 1's people and client 1's blocked addresses, and has no idea client 2
    // has either. The Dolluz side is not theirs to see at all: an employee
    // belongs to no client, so no grant can reach one.
    await withSetup(async (base) => {
        const mine = await as(base, "TEST_SUB1", "GET", "/invites");
        assert.equal(mine.status, 200);
        assert.deepEqual(mine.body.people.map((p) => p.email), ["one@test-alpha.invalid"]);
        assert.deepEqual(mine.body.blocks.map((b) => b.email), ["bad@test-alpha.invalid"]);
        assert.equal(mine.body.sees_dolluz, false);
        assert.deepEqual(mine.body.clients.map((c) => c.name), ["TEST Alpha"],
            "a Sub Admin's client filter offered somebody else's client");

        const all = await as(base, "TEST_ADMIN", "GET", "/invites");
        assert.deepEqual(
            all.body.people.filter((p) => p.side === "client").map((p) => p.email).sort(),
            ["one@test-alpha.invalid", "one@test-beta.invalid"]
        );
        assert.equal(all.body.sees_dolluz, true, "an Admin was not shown the Dolluz side");
    });
});

test("a client user cannot be put into another client's team", async () => {
    // The one mistake that would break every other promise at once: an
    // Admin, who may touch both clients, adding Beta's person to Alpha's
    // team. Allowed by scope, refused by the rule.
    WRITES.length = 0;
    await withSetup(async (base) => {
        const r = await as(base, "TEST_ADMIN", "POST", "/teams/11/members",
            { member_type: "client_user", client_user_id: 201 });
        assert.equal(r.status, 400);
        assert.match(r.body.message, /belongs to another client/);
    });
    assert.deepEqual(WRITES, [], "a cross-client membership was written");
});

test("an invite can only go to an address at the client's own domain", async () => {
    WRITES.length = 0;
    await withSetup(async (base) => {
        const wrong = await as(base, "TEST_ADMIN", "POST", "/invites",
            { team_id: 11, email: "someone@test-beta.invalid" });
        assert.equal(wrong.status, 400);
        assert.match(wrong.body.message, /Only addresses at test-alpha\.invalid/);
    });
    assert.deepEqual(WRITES, [], "an out-of-domain invite was written anyway");
});

test("a blocked address cannot be invited", async () => {
    WRITES.length = 0;
    await withSetup(async (base) => {
        const r = await as(base, "TEST_ADMIN", "POST", "/invites",
            { team_id: 11, email: "bad@test-alpha.invalid" });
        assert.equal(r.status, 400);
        assert.match(r.body.message, /blocked/i);
    });
    assert.deepEqual(WRITES, [], "a blocked address was invited anyway");
});

test("blocking ends the sessions as well as the invite", async () => {
    // Three writes make a block: the blocked_email row, the account being
    // switched off with sessions_revoked_at stamped, and the outstanding
    // invites being closed. A block that did only the first would stop the
    // next sign-in and leave the open tab working.
    WRITES.length = 0;
    await withSetup(async (base) => {
        const r = await as(base, "TEST_ADMIN", "POST", "/invites/501/block", { reason: "test" });
        assert.equal(r.status, 200);
    });
    const joined = WRITES.map((w) => w.sql).join(" ;; ");
    assert.match(joined, /INSERT INTO blocked_email/, "nothing was blocked");
    assert.match(joined, /UPDATE client_user[\s\S]*sessions_revoked_at = NOW\(3\)/, "the sessions were left open");
    assert.match(joined, /UPDATE client_invite SET status = 'blocked'/, "the invite was left live");
});

test("the invite token is stored as a hash and never in the clear", async () => {
    WRITES.length = 0;
    await withSetup(async (base) => {
        const r = await as(base, "TEST_ADMIN", "POST", "/invites",
            { team_id: 11, email: "fresh@test-alpha.invalid" });
        assert.equal(r.status, 201);
    });
    const insert = WRITES.find((w) => /INSERT INTO client_invite/.test(w.sql));
    assert.ok(insert, "no invite was written");
    // Found by its shape, not by counting places along the row. Handover
    // 033 put client_id at the front of this INSERT and moved every
    // parameter after it, and a test pinned to position 3 then read the
    // inviter's employee id and called it a hash.
    const hash = (insert.params || []).find((v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v));
    assert.ok(hash, "the token column does not hold a sha256 hash");
    // And exactly one of them looks like that, or "the hash" is ambiguous.
    assert.equal(
        (insert.params || []).filter((v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v)).length,
        1,
        "more than one parameter looks like a hash"
    );
    // Nothing anywhere in the written statements may carry a usable token.
    for (const w of WRITES) {
        for (const p of w.params || []) {
            if (typeof p !== "string") continue;
            assert.ok(!/^[A-Za-z0-9_-]{40,}$/.test(p) || p === hash,
                `something token-shaped was written: ${p.slice(0, 12)}...`);
        }
    }
});

// ── The dChat switch is a gate, not a filter on the picker ───────────────

test("an employee without dChat access can be mapped, and is flagged both ways", async () => {
    await withSetup(async (base) => {
        const list = await as(base, "TEST_ADMIN", "GET", "/teams/11/candidates");
        assert.equal(list.status, 200);

        const names = list.body.employees.map((e) => e.emp_id);
        assert.ok(names.includes("TEST_EMP3"),
            "the picker hid an active employee because dChat was switched off, which is what made it look empty");

        const off = list.body.employees.find((e) => e.emp_id === "TEST_EMP3");
        const on = list.body.employees.find((e) => e.emp_id === "TEST_EMP1");
        assert.equal(off.has_dchat_access, false, "the screen cannot warn about what it is not told");
        assert.equal(on.has_dchat_access, true);

        // Mapping them is allowed. Nothing here grants access: the row waits
        // for Access Center, and the answer says so for the warning.
        WRITES.length = 0;
        const added = await as(base, "TEST_ADMIN", "POST", "/teams/11/members", {
            member_type: "employee", emp_id: "TEST_EMP3",
        });
        assert.equal(added.status, 201, added.body.message);
        assert.equal(added.body.no_dchat_access, true);

        const member = WRITES.find((w) => /INSERT INTO team_member/.test(w.sql));
        assert.ok(member, "no member row was written");
        // Nothing in that write touches an access column.
        assert.ok(!/app_dChat/i.test(member.sql), "the mapping tried to grant dChat access");

        // And the trail says the state it was made in, so a later reader
        // does not take silence for a check somebody did.
        const trail = WRITES.find((w) => /INSERT INTO setup_history/.test(w.sql));
        assert.ok(trail, "the mapping was not recorded");
        assert.ok(
            trail.params.some((v) => typeof v === "string" && /no dChat access yet/.test(v)),
            "the trail does not record that the person had no dChat access"
        );
    });
});

test("a made-up employee id is still refused", async () => {
    await withSetup(async (base) => {
        WRITES.length = 0;
        const r = await as(base, "TEST_ADMIN", "POST", "/teams/11/members", {
            member_type: "employee", emp_id: "TEST_GHOST",
        });
        assert.equal(r.status, 400);
        assert.equal(WRITES.length, 0, "a member row was written for somebody who does not exist");
    });
});
