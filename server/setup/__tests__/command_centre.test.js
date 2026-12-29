// ============================================================================
//  THE COMMAND CENTRE: who may open it, and what a Sub Admin's scope
//  really does.
//
//  THE DATABASE IS A FAKE AND THE DIRECTORY IS A FAKE. What is real is the
//  route file: the refusals, the order they happen in, and the SQL it
//  sends. Every query is captured so the tests can read the scope out of
//  the parameters rather than trusting a row count the fake decided.
//
//  The important cases in here are the ones that are hard to get right
//  twice: a client gets a 404 and not a 403, a Sub Admin is not a super
//  admin however wide their scope, and no route anywhere hands anybody a
//  message out of a conversation they are not in.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

process.env.DB_HOST = "dchat-test-no-such-host.invalid";
process.env.DB_NAME = "dchat";
process.env.DB_USER = "dchat_app_test";
process.env.DB_PASSWORD = "not-a-real-password";
process.env.JWT_SECRET = "staff-secret-eeeeeeeeeeeeeeeeeeeeeeeeeeee";
process.env.CLIENT_JWT_SECRET = "client-secret-ffffffffffffffffffffffffff";
process.env.DCHAT_SETUP_KEY = "test-key-dddddddddddddddddddddddddddddddd";

const ROOT = path.join(__dirname, "..", "..", "..");
const SOURCE = fs.readFileSync(path.join(ROOT, "src", "backend_routes", "Admin_server.js"), "utf8");
const AUDIT_SOURCE = fs.readFileSync(path.join(ROOT, "src", "backend_routes", "utils", "audit.js"), "utf8");
const ROLLUP_SOURCE = fs.readFileSync(path.join(ROOT, "server", "realtime", "presence_day.js"), "utf8");
const SCHEMA = fs.readFileSync(path.join(ROOT, "sql", "handover", "018_dchat_command_centre.sql"), "utf8");

// ── The world ────────────────────────────────────────────────────────────

const CLIENTS = [
    { client_id: 1, name: "TEST Alpha" },
    { client_id: 2, name: "TEST Beta" },
];
const TEAMS = [
    { team_id: 11, client_id: 1, name: "Alpha Team One" },
    { team_id: 21, client_id: 2, name: "Beta Team One" },
];
const SCOPES = [
    { emp_id: "TEST_SUB1", client_id: 1, team_id: null },
    { emp_id: "TEST_SUB2", client_id: null, team_id: 21 },
];

// The DM under review, its escalation, and a channel that must never be
// reviewable at all.
const CONVERSATIONS = {
    301: { conversation_id: 301, kind: "dm", team_id: 11, client_id: 1 },
    302: { conversation_id: 302, kind: "channel", team_id: 11, client_id: 1 },
};
// Raised four days ago, so a seven day window reaches back past it.
const RAISED = new Date(Date.now() - 4 * 86400000);
const ESCALATIONS = {
    1: { escalation_id: 1, status: "open", team_id: 11, urgency: "normal", created_time: RAISED, resolved_time: null, deleted_time: null },
    2: { escalation_id: 2, status: "resolved", team_id: 11, urgency: "normal", created_time: RAISED, resolved_time: new Date(), deleted_time: null },
    3: { escalation_id: 3, status: "open", team_id: 21, urgency: "normal", created_time: RAISED, resolved_time: null, deleted_time: null },
};

let REQUESTS = {};
// Who is in the chat under review, and what each of them has answered.
// A one to one chat has two people, so a review has two answers, and
// "allowed" means both of them.
const MEMBERS = {
    301: [{ member_key: "e:TEST_EMP1" }, { member_key: "c:101" }],
    302: [{ member_key: "e:TEST_EMP1" }, { member_key: "e:TEST_EMP2" }],
};
let ANSWERS = [];
// A reading that has already happened, when a test wants one.
let SESSIONS = [];
let QUERIES = [];
let WRITES = [];
const wrote = (fragment) => WRITES.filter((w) => w.sql.includes(fragment));

function answer(sql, params) {
    const s = sql.replace(/\s+/g, " ").trim();
    QUERIES.push({ sql: s, params });

    if (/^INSERT|^UPDATE|^DELETE/i.test(s)) {
        WRITES.push({ sql: s, params });
        if (/INSERT INTO dm_review_answer/.test(s)) {
            ANSWERS = ANSWERS.filter(
                (a) => !(Number(a.request_id) === Number(params[0]) && a.member_key === params[1])
            );
            ANSWERS.push({ request_id: Number(params[0]), member_key: params[1], answer: params[2] });
            return { insertId: 1, affectedRows: 1 };
        }
        if (/INSERT INTO dm_review_request/.test(s)) {
            REQUESTS[7] = {
                request_id: 7, conversation_id: Number(params[0]), escalation_id: Number(params[1]),
                requested_by: params[2], reason: params[3], status: params[4], age_hours: 0,
            };
            return { insertId: 7, affectedRows: 1 };
        }
        return { insertId: 55, affectedRows: 1 };
    }

    if (/FROM admin_scope/.test(s)) {
        return SCOPES.filter((r) => r.emp_id === params[0])
            .map((r) => ({ client_id: r.client_id, team_id: r.team_id }));
    }
    if (/SELECT DISTINCT client_id FROM team/.test(s)) {
        const ids = (Array.isArray(params[0]) ? params[0] : [params[0]]).map(Number);
        return [...new Set(TEAMS.filter((t) => ids.includes(t.team_id)).map((t) => t.client_id))]
            .map((client_id) => ({ client_id }));
    }
    if (/SELECT t.team_id FROM team t/.test(s)) {
        return scoped(s, params).map((t) => ({ team_id: t.team_id }));
    }
    if (/FROM client c JOIN team t/.test(s)) {
        const teams = scoped(s, params);
        return CLIENTS
            .filter((c) => teams.some((t) => t.client_id === c.client_id))
            .map((c) => ({ ...c, teams: 1, open_escalations: 1 }));
    }
    if (/FROM team_member tm/.test(s)) return [];
    if (/FROM presence_day/.test(s)) return [];
    if (/FROM escalation e JOIN team t/.test(s) && /AVG\(/.test(s)) {
        return [{ minutes: 40, n: 2 }];
    }
    if (/FROM escalation e JOIN team t/.test(s)) return [];
    if (/FROM audit_log a/.test(s)) return [];

    if (/FROM conversation c JOIN team t/.test(s)) {
        const c = CONVERSATIONS[Number(params[0])];
        return c ? [c] : [];
    }
    if (/FROM escalation WHERE escalation_id/.test(s) || /FROM escalation\b/.test(s)) {
        const e = ESCALATIONS[Number(params[0])];
        return e ? [e] : [];
    }
    // The admin's own list asks for ids by who made the request.
    if (/FROM dm_review_request r/.test(s) && /r.requested_by = \?/.test(s)) {
        return Object.values(REQUESTS)
            .filter((r) => r.requested_by === params[0])
            .map((r) => ({ request_id: r.request_id }));
    }
    if (/FROM dm_review_request r/.test(s)) {
        const r = REQUESTS[Number(params[0])];
        if (!r) return [];
        const e = ESCALATIONS[r.escalation_id];
        const c = CONVERSATIONS[r.conversation_id];
        return [{
            ...r, escalation_status: e.status, urgency: e.urgency,
            team_id: c.team_id, client_id: c.client_id, created_time: new Date(),
        }];
    }
    if (/FROM dm_review_session/.test(s)) {
        return SESSIONS.filter((x) => Number(x.request_id) === Number(params[0]));
    }
    if (/FROM dm_review_answer/.test(s)) {
        return ANSWERS.filter((a) => Number(a.request_id) === Number(params[0]))
            .map((a) => ({ ...a, note: a.note || null, answered_time: new Date() }));
    }
    if (/FROM conversation_member/.test(s)) {
        // conv.memberKeysOf asks for one conversation's members.
        const forOne = MEMBERS[Number(params[0])];
        if (forOne) return forOne.map((m) => ({ ...m, conversation_id: Number(params[0]) }));
        return [];
    }
    if (/FROM message m/.test(s)) return [];
    if (/FROM message_attachment/.test(s)) return [];
    if (/FROM setting/.test(s)) return [];
    if (/FROM client_user/.test(s)) return [];

    throw new Error(`the fake pool was asked something it does not know: ${s.slice(0, 140)}`);
}

// Applies the scope fragment the route built, from the parameters it bound.
function scoped(s, params) {
    let rows = TEAMS;
    let at = 0;
    if (/t.team_id IN \(\?\)/.test(s)) {
        const teams = (Array.isArray(params[at]) ? params[at] : [params[at]]).map(Number);
        const clients = /t.client_id IN \(\?\)/.test(s)
            ? (Array.isArray(params[at + 1]) ? params[at + 1] : [params[at + 1]]).map(Number)
            : [];
        rows = rows.filter((t) => teams.includes(t.team_id) || clients.includes(t.client_id));
        at += /t.client_id IN \(\?\)/.test(s) ? 2 : 1;
    } else if (/t.client_id IN \(\?\)/.test(s)) {
        const clients = (Array.isArray(params[at]) ? params[at] : [params[at]]).map(Number);
        rows = rows.filter((t) => clients.includes(t.client_id));
        at += 1;
    }
    return rows;
}

const fakePool = {
    query(sql, params, done) {
        const cb = typeof params === "function" ? params : done;
        const args = typeof params === "function" ? [] : params;
        setImmediate(() => {
            try { cb(null, answer(sql, args)); } catch (e) { cb(e); }
        });
    },
};

const PEOPLE = {
    TEST_ADMIN: { kind: "employee", emp_id: "TEST_ADMIN", name: "TEST Admin", email: "a@x.invalid", role: "admin" },
    TEST_SUB1: { kind: "employee", emp_id: "TEST_SUB1", name: "TEST SubOne", email: "s1@x.invalid", role: "subadmin" },
    TEST_SUB2: { kind: "employee", emp_id: "TEST_SUB2", name: "TEST SubTwo", email: "s2@x.invalid", role: "subadmin" },
    TEST_SUB3: { kind: "employee", emp_id: "TEST_SUB3", name: "TEST SubThree", email: "s3@x.invalid", role: "subadmin" },
    TEST_EMP1: { kind: "employee", emp_id: "TEST_EMP1", name: "TEST EmpOne", email: "e1@x.invalid", role: "user" },
};
const CLIENT_ACTOR = {
    kind: "client", client_user_id: 101, client_id: 1, name: "TEST AlphaOne",
    first_name: "TEST", email: "one@test-alpha.invalid", role: null,
};

let CALLER = null;

function preload(request, exports) {
    const resolved = require.resolve(request);
    const mod = new Module(resolved, null);
    mod.filename = resolved;
    mod.loaded = true;
    mod.exports = exports;
    require.cache[resolved] = mod;
}

preload(path.join("..", "..", "..", "config", "db"), () => fakePool);
preload(path.join("..", "..", "..", "src", "backend_routes", "Login_server"), {
    verifyJWT: (req, res, next) => {
        if (!CALLER) return res.status(401).json({ message: "Not signed in." });
        req.actor = CALLER.actor;
        req.emp_id = CALLER.actor.emp_id;
        req.teams = CALLER.teams;
        next();
    },
});
preload(path.join("..", "..", "auth", "dadmin"), {
    APP_KEY: "dChat",
    listLiveEmployees: async () => Object.values(PEOPLE),
    listActiveEmployees: async () => Object.values(PEOPLE),
});
preload(path.join("..", "..", "..", "src", "backend_routes", "utils", "mailer"), {
    sendTemplate: async () => ({ ok: true }), TEMPLATES: {},
});
// Everything said over the socket, captured. What is NOT in it matters
// more than what is: the two people are never told the admin's reason.
let TOLD = [];
preload(path.join("..", "..", "realtime", "bus"), {
    set: () => {},
    toTeam: () => {},
    toMembers: (keys, event, payload) => TOLD.push({ keys, event, payload }),
    isAttached: () => true,
});

const audit = require("../../../src/backend_routes/utils/audit");
const express = require("express");
const admin = require("../../../src/backend_routes/Admin_server");

async function withApp(fn) {
    const app = express();
    app.use(express.json());
    app.use("/api/v1/admin", admin);
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
        return await fn(`http://127.0.0.1:${server.address().port}/api/v1/admin`);
    } finally {
        await new Promise((r) => server.close(r));
    }
}

const WHO = {
    admin: { actor: PEOPLE.TEST_ADMIN, teams: [11, 21] },
    sub1: { actor: PEOPLE.TEST_SUB1, teams: [11] },
    sub2: { actor: PEOPLE.TEST_SUB2, teams: [21] },
    sub3: { actor: PEOPLE.TEST_SUB3, teams: [] },
    emp1: { actor: PEOPLE.TEST_EMP1, teams: [11] },
    client: { actor: CLIENT_ACTOR, teams: [11] },
};

async function as(base, who, method, pathname, body) {
    CALLER = WHO[who];
    QUERIES = [];
    WRITES = [];
    TOLD = [];
    const r = await fetch(`${base}${pathname}`, {
        method,
        headers: body ? { "content-type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
    });
    const type = r.headers.get("content-type") || "";
    return {
        status: r.status,
        type,
        body: type.includes("json") ? await r.json().catch(() => ({})) : null,
        bytes: type.includes("json") ? 0 : (await r.arrayBuffer()).byteLength,
    };
}

// ── Who may open it at all ───────────────────────────────────────────────

const EVERY_ROUTE = [
    ["GET", "/overview"],
    ["GET", "/presence"],
    ["GET", "/presence.xlsx"],
    ["GET", "/audit"],
    ["GET", "/audit.xlsx"],
    ["POST", "/exports/chat"],
];

test("a client gets 404 on every command centre route, never 403", async () => {
    await withApp(async (base) => {
        for (const [method, pathname] of EVERY_ROUTE) {
            const r = await as(base, "client", method, pathname, method === "POST" ? {} : undefined);
            assert.equal(r.status, 404, `${method} ${pathname} must be invisible to a client`);
        }
    });
});

test("an employee who is not an admin gets 404 on every route", async () => {
    await withApp(async (base) => {
        for (const [method, pathname] of EVERY_ROUTE) {
            const r = await as(base, "emp1", method, pathname, method === "POST" ? {} : undefined);
            assert.equal(r.status, 404, `${method} ${pathname} must be invisible to an employee`);
        }
    });
});

test("nobody reaches it without a session", async () => {
    await withApp(async (base) => {
        CALLER = null;
        const r = await fetch(`${base}/overview`);
        assert.equal(r.status, 401);
    });
});

// ── Sub admin scope ──────────────────────────────────────────────────────

test("a Sub Admin sees only their granted client in the overview", async () => {
    await withApp(async (base) => {
        const r = await as(base, "sub1", "GET", "/overview");
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.clients.map((c) => c.name), ["TEST Alpha"]);
    });
});

test("a Sub Admin granted one team sees that team's client and no other", async () => {
    await withApp(async (base) => {
        const r = await as(base, "sub2", "GET", "/overview");
        assert.deepEqual(r.body.clients.map((c) => c.name), ["TEST Beta"]);
    });
});

test("a Sub Admin granted nothing sees nothing, and is told why", async () => {
    await withApp(async (base) => {
        const r = await as(base, "sub3", "GET", "/overview");
        assert.deepEqual(r.body.clients, []);
        assert.equal(QUERIES.filter((x) => x.sql.includes("FROM client c JOIN team t")).length, 0,
            "with nothing granted the route must not even ask");
    });
});

test("an Admin sees both clients", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "GET", "/overview");
        assert.deepEqual(r.body.clients.map((c) => c.name).sort(), ["TEST Alpha", "TEST Beta"]);
    });
});

test("the presence report is empty rather than unscoped for a Sub Admin with nothing", async () => {
    await withApp(async (base) => {
        const r = await as(base, "sub3", "GET", "/presence");
        assert.deepEqual(r.body.rows, []);
        assert.equal(QUERIES.filter((x) => x.sql.includes("FROM presence_day")).length, 0);
    });
});

test("a Sub Admin's audit query is always narrowed by team", async () => {
    await withApp(async (base) => {
        await as(base, "sub1", "GET", "/audit");
        const query = QUERIES.find((x) => x.sql.includes("FROM audit_log a"));
        assert.ok(query, "the audit log is read");
        assert.ok(/a.team_id IN \(\?\)/.test(query.sql),
            "a Sub Admin must never read an audit row outside their teams");
        assert.deepEqual(query.params[0], [11]);
    });
});

test("an Admin's audit query is not narrowed, which is the difference between the tiers", async () => {
    await withApp(async (base) => {
        await as(base, "admin", "GET", "/audit");
        const query = QUERIES.find((x) => x.sql.includes("FROM audit_log a"));
        assert.ok(!/a.team_id IN/.test(query.sql));
    });
});

// ── The exports ──────────────────────────────────────────────────────────

test("the presence export is a real workbook and is itself logged", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "GET", "/presence.xlsx");
        assert.equal(r.status, 200);
        assert.match(r.type, /spreadsheetml/);
        assert.ok(r.bytes > 500, "an xlsx is a zip and is never a few bytes");
        assert.equal(wrote("INSERT INTO audit_log").length, 1,
            "taking an export is itself a sensitive act and is recorded");
    });
});

test("the audit export is logged too, so exporting the log appears in the log", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "GET", "/audit.xlsx");
        assert.equal(r.status, 200);
        assert.equal(wrote("INSERT INTO audit_log").length, 1);
    });
});

test("a chat export without a reason is refused before anything is read", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "POST", "/exports/chat", { conversation_id: 301 });
        assert.equal(r.status, 400);
        assert.match(r.body.message, /why/i);
        assert.equal(QUERIES.filter((x) => x.sql.includes("FROM message m")).length, 0);
        assert.equal(wrote("INSERT INTO chat_export").length, 0);
    });
});

// ── The private chat review is gone ─────────────────────────────
//
// About forty tests used to live here and further down, proving that
// reading somebody else's one to one chat was hard to do by accident:
// both people had to allow it, one decline stopped it, only an urgent
// escalation could go ahead on silence, and every opening was recorded.
//
// Phase 5 removed the feature, so what is worth testing changed shape.
// Not "it is hard", but "there is no such thing". These four are what is
// left, and they are the ones that would fail if any of it crept back.
//
// The fake pool further up still knows how to answer a dm_review query.
// Those branches are dead and are left alone on purpose: they cost
// nothing, nothing reaches them, and the tests below say why.

const GONE_ROUTES = [
    ["POST", "/dm-review"],
    ["GET", "/dm-review"],
    ["GET", "/dm-review/7"],
    ["POST", "/dm-review/7/open"],
    ["POST", "/dm-review/7/close"],
    ["GET", "/dm-review/escalations"],
    ["GET", "/dm-review/escalations/8/chats"],
];

test("every private chat review address is gone, even for a super admin", async () => {
    await withApp(async (base) => {
        for (const [method, pathname] of GONE_ROUTES) {
            // A GET carries no body; a POST carries the one a real
            // request would have, so the 404 is the route being absent
            // and not the body being refused.
            const r = method === "GET"
                ? await as(base, "admin", method, pathname)
                : await as(base, "admin", method, pathname, {
                    conversation_id: 301, escalation_id: 1, reason: "check what was agreed",
                });
            assert.equal(r.status, 404, `${method} ${pathname} answered ${r.status}`);
        }
    });
});

test("asking for one of them writes nothing at all", async () => {
    // Checked after EVERY call, not once at the end: as() starts a fresh
    // write log per request, so a single assertion after the loop would
    // only ever look at the last one.
    await withApp(async (base) => {
        for (const [method, pathname] of GONE_ROUTES) {
            if (method === "GET") await as(base, "admin", method, pathname);
            else await as(base, "admin", method, pathname, {
                conversation_id: 301, escalation_id: 1, reason: "check what was agreed",
            });
            assert.equal(wrote("dm_review").length, 0, `${method} ${pathname} wrote a review row`);
            assert.equal(wrote("INSERT INTO audit_log").length, 0, `${method} ${pathname} wrote an audit row`);
        }
    });
});

test("the routes file names no review table and no review setting", () => {
    // The code was deleted, not commented out and not left behind a flag.
    // A query naming one of these tables could only be a leftover, and a
    // leftover that reads messages is the one leftover that matters.
    for (const name of ["dm_review_request", "dm_review_session", "dm_review_answer"]) {
        assert.ok(!SOURCE.includes(name), `Admin_server.js still names ${name}`);
    }
    for (const key of ["private_chat_review_mode", "private_chat_review_wait_minutes",
                       "private_chat_review_open_minutes", "private_chat_review_days_before",
                       "private_chat_urgent_hours"]) {
        assert.ok(!SOURCE.includes(key), `Admin_server.js still reads ${key}`);
    }
    // And the files that held the other half are not there to require.
    assert.ok(!fs.existsSync(path.join(ROOT, "src", "backend_routes", "Review_server.js")));
    assert.ok(!fs.existsSync(path.join(ROOT, "server", "review")));
});

test("the one way an admin reads a chat is the wall everybody else is behind", () => {
    // The chat export is kept, and this is why it is safe to keep: it
    // loads the conversation through the exporter's own membership and
    // refuses when they may not read it. There is no second path.
    assert.match(SOURCE, /conv\.loadConversation\(req\.body\?\.conversation_id, req\.actor, req\.teams\)/);
    assert.match(SOURCE, /conv\.mayRead\(room\)/);
});


// ── Properties of the files and the schema ───────────────────────────────

test("the audit log never carries message text, a file name or a title", () => {
    // utils/audit.js is the only writer, and the only free text it takes is
    // a reason, which is the point of a reason.
    assert.ok(!/body_text|body_html|original_name/.test(AUDIT_SOURCE));
    // And no caller passes one in.
    const calls = SOURCE.match(/audit\.write\(req, \{[\s\S]*?\}\);/g) || [];
    // Three today: the presence export, the audit export and the chat
    // export. It was four while the review wrote one of its own.
    assert.ok(calls.length >= 3, "there are audit calls in this file and this test reads them");
    for (const call of calls) {
        for (const forbidden of ["body", "title", "original_name", "message_text"]) {
            assert.ok(
                !new RegExp(`\\b${forbidden}\\b`).test(call),
                `an audit call carries "${forbidden}": ${call.slice(0, 120)}`
            );
        }
    }
});

test("the presence rollup refuses a client, in the code and in the database", () => {
    assert.match(ROLLUP_SOURCE, /startsWith\("e:"\)/);
    assert.match(ROLLUP_SOURCE, /if \(!isStaff\(memberKey\)\) return;/);
    assert.match(SCHEMA, /ck_presence_day_staff_only/);
    assert.match(SCHEMA, /CHECK \(`member_key` LIKE 'e:%'\)/);
});

test("there is no table of who was online when, anywhere in the handover files", () => {
    const dir = path.join(ROOT, "sql", "handover");
    for (const file of fs.readdirSync(dir)) {
        const sql = fs.readFileSync(path.join(dir, file), "utf8");
        assert.ok(
            !/CREATE TABLE IF NOT EXISTS `presence_(event|session|log)`/.test(sql),
            `${file} creates a presence event log, which this design deliberately does not have`
        );
    }
});

test("every query in the admin routes is parameterized", () => {
    const queries = SOURCE.match(/q\(\s*`[^`]*`/g) || [];
    assert.ok(queries.length > 8);
    for (const query of queries) {
        for (const one of query.match(/\$\{[^}]*\}/g) || []) {
            assert.ok(
                /wall\.sql|where\.join|where\.length/.test(one),
                `a query interpolates a value instead of binding it: ${one}`
            );
        }
    }
});

test("the chat export escapes everything it did not generate", () => {
    const start = SOURCE.indexOf("function buildExport(");
    const fn = SOURCE.slice(start, SOURCE.indexOf("\n}", start));
    // Every interpolation in the exported document is either escaped, or
    // body_html, which the server generated from stored text and which no
    // browser ever supplied. See the header of utils/messages.js.
    const spots = fn.match(/\$\{[^}]*\}/g) || [];
    assert.ok(spots.length > 6);
    for (const spot of spots) {
        assert.ok(
            /esc\(|r\.body_html|rows\.length|attached|lines|byMessage|Math\.round|from \?|to \?|\?/.test(spot),
            `the export interpolates something unescaped: ${spot}`
        );
    }
});

test("the export is never written to disk", () => {
    assert.ok(!/writeFile|createWriteStream/.test(SOURCE),
        "a folder of whole conversations on this server would sit outside every other protection");
    assert.match(SCHEMA, /THE EXPORT ITSELF IS NOT STORED/);
});

test("the schema is safe to run twice", () => {
    for (const c of SCHEMA.match(/CREATE TABLE (IF NOT EXISTS )?`/g) || []) {
        assert.match(c, /IF NOT EXISTS/);
    }
    for (const trigger of SCHEMA.match(/CREATE TRIGGER `(\w+)`/g) || []) {
        const name = trigger.match(/`(\w+)`/)[1];
        assert.ok(SCHEMA.includes(`DROP TRIGGER IF EXISTS \`${name}\``), `${name} is not dropped first`);
    }
});

test("a chat export cannot be rewritten or deleted", () => {
    // 018 built review triggers too. They went with their tables in 021,
    // and 018 is not edited: a handover file that has been run is history.
    assert.match(SCHEMA, /trg_chat_export_no_update/);
    assert.match(SCHEMA, /trg_chat_export_no_delete/);
});

test("021 takes the review away and leaves the audit log alone", () => {
    const drop = fs.readFileSync(
        path.join(ROOT, "sql", "handover", "021_dchat_drop_review.sql"), "utf8");

    // The three tables, children before parent, or MySQL refuses.
    for (const t of ["dm_review_answer", "dm_review_session", "dm_review_request"]) {
        assert.ok(drop.includes("DROP TABLE IF EXISTS `" + t + "`"), `021 does not drop ${t}`);
    }
    assert.ok(drop.indexOf("DROP TABLE IF EXISTS `dm_review_answer`")
            < drop.indexOf("DROP TABLE IF EXISTS `dm_review_request`"),
        "the child table has to go before the parent");

    // All five settings, named one by one rather than matched with LIKE.
    for (const key of ["private_chat_review_mode", "private_chat_review_wait_minutes",
                       "private_chat_review_open_minutes", "private_chat_review_days_before",
                       "private_chat_urgent_hours"]) {
        assert.ok(drop.includes(`'${key}'`), `021 does not delete ${key}`);
    }

    // THE THING THIS FILE MUST NOT DO. Those audit rows are the record of
    // somebody reading somebody else's messages, and they are kept.
    assert.ok(!/DELETE\s+FROM\s+`?audit_log`?/i.test(drop), "021 deletes audit rows");
    assert.ok(!/DROP TABLE[^;]*audit_log/i.test(drop), "021 drops the audit log");

    // And it leaves the export alone, which was never a way past anybody.
    assert.ok(!drop.includes("DROP TABLE IF EXISTS `chat_export`"));
    assert.ok(!drop.includes("DROP TRIGGER IF EXISTS `trg_chat_export"));
});

test("the command centre does not rebuild dAdmin's setup screens", () => {
    // Members, clients and settings are dAdmin's. A second copy here would
    // be two screens changing the same rows with two sets of rules.
    assert.ok(!/INSERT INTO team_member|UPDATE team_member|INSERT INTO client\b|UPDATE setting/.test(SOURCE));
    assert.match(SOURCE, /setupUrl/);
});

// ── The handover files run in one order and say so ───────────────────────

test("every handover file refuses to run out of order", () => {
    const dir = path.join(ROOT, "sql", "handover");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    assert.ok(files.length >= 18);
    for (const file of files) {
        const num = file.slice(0, 3);
        const sql = fs.readFileSync(path.join(dir, file), "utf8");
        const name = `zz_handover_check_${num}`;
        assert.ok(sql.includes(`CREATE PROCEDURE \`${name}\``), `${file} has no guard`);
        assert.ok(sql.includes(`CALL \`${name}\`()`), `${file} defines a guard and never calls it`);
        assert.ok(
            sql.lastIndexOf(`DROP PROCEDURE \`${name}\``) > sql.indexOf(`CALL \`${name}\`()`),
            `${file} leaves its guard procedure behind`
        );
        assert.match(sql, /SIGNAL SQLSTATE '45000'/);
        // The guard has to come before the first thing the file builds, or
        // it is a report rather than a stop.
        const guardAt = sql.indexOf(`CALL \`${name}\`()`);
        const buildAt = sql.search(/^(CREATE TABLE|ALTER TABLE|INSERT|GRANT|CREATE INDEX)/im);
        if (buildAt !== -1) {
            assert.ok(guardAt < buildAt, `${file} builds something before it checks`);
        }
    }
});

test("018 names the file that creates the table it was missing", () => {
    const sql = fs.readFileSync(path.join(ROOT, "sql", "handover", "018_dchat_command_centre.sql"), "utf8");
    assert.match(sql, /SELECT 'escalation' AS n/);
    assert.match(sql, /Run 012 and 017 first/);
    // And 017 is the file that really does create it.
    const seventeen = fs.readFileSync(path.join(ROOT, "sql", "handover", "017_dchat_escalations.sql"), "utf8");
    assert.match(seventeen, /CREATE TABLE IF NOT EXISTS `escalation`/);
});

// Every SQL file we ship, wherever it lives. sql/local holds the one
// cleanup script, which is not part of the build but still gets run by a
// person against a real database, so the same rules hold for it.
function everySqlFile() {
    const out = [];
    for (const folder of ["handover", "local"]) {
        const dir = path.join(ROOT, "sql", folder);
        if (!fs.existsSync(dir)) continue;
        for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql"))) {
            out.push([`${folder}/${file}`, fs.readFileSync(path.join(dir, file), "utf8")]);
        }
    }
    return out;
}

test("every DELETE and UPDATE turns safe update mode off and puts it back", () => {
    // Workbench runs with SQL_SAFE_UPDATES on and refuses any DELETE or
    // UPDATE whose WHERE does not use a key, with error 1175. Handover 021
    // hit it on 22 December and stopped halfway through, which is the worst
    // place for a file like that to stop. So every file that writes handles
    // the guard itself rather than asking the person running it to.
    //
    // RESTORED TO WHAT IT WAS, never to a plain 1. Somebody who had the
    // guard off on purpose must still have it off afterwards.
    for (const [file, sql] of everySqlFile()) {
        // ON DUPLICATE KEY UPDATE is part of an INSERT, not an UPDATE
        // statement, and safe update mode has nothing to say about it.
        // COMMENTS ARE NOT STATEMENTS. A file is allowed to TELL the person
        // running it to put the guard back by hand after a crash - the
        // cleanup script does exactly that in its first paragraph - and a
        // rule that read the prose would forbid the advice along with the
        // mistake it warns about.
        const bare = sql
            .replace(/^\s*--.*$/gm, " ")
            .replace(/ON DUPLICATE KEY UPDATE/gi, "ON DUPLICATE KEY ___");
        const writes = (bare.match(/^\s*(DELETE\s+FROM|UPDATE)\s/gim) || []).length;
        if (!writes) continue;

        assert.match(bare, /SET\s+@\w+\s*=\s*@@SQL_SAFE_UPDATES/i,
            `${file} writes but never saves @@SQL_SAFE_UPDATES`);
        assert.match(bare, /SET\s+SQL_SAFE_UPDATES\s*=\s*0/i,
            `${file} writes but never turns safe update mode off`);
        assert.match(bare, /SET\s+SQL_SAFE_UPDATES\s*=\s*@\w+/i,
            `${file} turns safe update mode off and never puts it back`);

        // Off as many times as it is put back, so no path leaves it off.
        const off = (bare.match(/SET\s+SQL_SAFE_UPDATES\s*=\s*0/gi) || []).length;
        const back = (bare.match(/SET\s+SQL_SAFE_UPDATES\s*=\s*@\w+/gi) || []).length;
        assert.equal(off, back,
            `${file} turns the guard off ${off} times and restores it ${back}`);

        // And never with a literal, which would switch it ON for somebody
        // who deliberately had it off.
        assert.ok(!/SET\s+SQL_SAFE_UPDATES\s*=\s*1\s*;/i.test(bare),
            `${file} sets SQL_SAFE_UPDATES = 1 instead of restoring what it found`);
    }
});

test("a message a person reads fits in what MySQL will show them", () => {
    // MESSAGE_TEXT is truncated at 128 characters, silently apart from a
    // warning nobody reads. The fixed part of each message must leave room
    // for the table names appended to it.
    for (const [file, sql] of everySqlFile()) {
        for (const quoted of sql.match(/MESSAGE_TEXT = CONCAT\('([^']*)'/g) || []) {
            const text = quoted.match(/CONCAT\('([^']*)'/)[1];
            assert.ok(text.length <= 90, `${file}: the stop message leaves no room for the table names`);
        }
    }
});

// ── The handover files have to survive Workbench ─────────────────────────

test("nothing in sql/local can be mistaken for a step in the build", (t) => {
    // The handover files are a numbered chain somebody runs in order.
    // A cleanup script that wandered into that chain would be run on
    // production by somebody following instructions, so it is kept out
    // of it by name and says what it is in its first lines.
    //
    // THE FOLDER IS NOT IN GIT, on purpose: it holds local scratch SQL
    // and nothing in it belongs in a public repo. So a fresh clone has
    // no folder to check, and says so rather than passing quietly: a
    // green tick on a check that never ran is how a rule rots.
    const dir = path.join(ROOT, "sql", "local");
    if (!fs.existsSync(dir)) {
        t.skip("no sql/local on this machine, which is the normal state of a fresh clone");
        return;
    }
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql"))) {
        assert.ok(
            !/^\d{3}_/.test(file),
            `sql/local/${file} is numbered like a handover file`
        );
        const head = fs.readFileSync(path.join(dir, file), "utf8").slice(0, 400);
        assert.match(head, /LOCAL ONLY/);
        assert.match(head, /NEVER RUN THIS ON PRODUCTION/);
    }
});

test("every CREATE PROCEDURE and CREATE TRIGGER sits inside a DELIMITER block", () => {
    // Workbench and the mysql command line both split a script on ";".
    // A routine body is full of them, so without DELIMITER the first
    // semicolon inside BEGIN ends the statement and the rest is nonsense.
    for (const [file, sql] of everySqlFile()) {
        const lines = sql.split(/\r?\n/);
        let delim = ";";
        const open = [];
        lines.forEach((line, i) => {
            const set = line.match(/^DELIMITER\s+(\S+)\s*$/);
            if (set) {
                delim = set[1];
                return;
            }
            if (/^\s*CREATE\s+(PROCEDURE|FUNCTION|TRIGGER|EVENT)\b/i.test(line)) {
                assert.notEqual(
                    delim, ";",
                    `${file} line ${i + 1}: a routine is declared while the delimiter is still ";"`
                );
                open.push(i + 1);
            }
        });
        assert.equal(delim, ";", `${file} ends without putting the delimiter back to ";"`);
        if (open.length) {
            assert.ok(
                /^DELIMITER\s+;\s*$/m.test(sql),
                `${file} opens a DELIMITER block and never closes it`
            );
        }
    }
});

test("no routine body signals a message MySQL will not accept", () => {
    // SIGNAL ... SET MESSAGE_TEXT takes a literal or a variable. A function
    // call there is a syntax error, which is how 017 failed on 19 December.
    const dir = path.join(ROOT, "sql", "handover");
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql"))) {
        const sql = fs.readFileSync(path.join(dir, file), "utf8");
        for (const found of sql.match(/MESSAGE_TEXT\s*=\s*[^;\n]+/g) || []) {
            assert.ok(
                /MESSAGE_TEXT\s*=\s*('[^']*'|[A-Za-z_@][\w@.]*)\s*$/.test(found.trim()),
                `${file}: MESSAGE_TEXT must be a literal or a variable, not ${found.trim()}`
            );
        }
    }
});

test("no stop message carries an unescaped apostrophe", () => {
    // The message ends up inside a SQL string literal, so "dAdmin's" there
    // closes the literal early and the file stops parsing.
    const dir = path.join(ROOT, "sql", "handover");
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql"))) {
        const sql = fs.readFileSync(path.join(dir, file), "utf8");
        for (const line of sql.split(/\r?\n/)) {
            if (!/SET msg = CONCAT\(|MESSAGE_TEXT\s*=\s*'/.test(line)) continue;
            const quotes = (line.match(/'/g) || []).length;
            assert.equal(quotes % 2, 0, `${file}: odd number of quotes in: ${line.trim()}`);
        }
    }
});

// ── Addresses, roles, and India time ─────────────────────────────────────

test("one machine is one address, however the connection arrived", () => {
    assert.equal(audit.plainAddress("::1"), "127.0.0.1");
    assert.equal(audit.plainAddress("0:0:0:0:0:0:0:1"), "127.0.0.1");
    assert.equal(audit.plainAddress("::ffff:127.0.0.1"), "127.0.0.1");
    assert.equal(audit.plainAddress("::ffff:10.0.0.4"), "10.0.0.4");
    assert.equal(audit.plainAddress("203.0.113.9"), "203.0.113.9");
    assert.equal(audit.plainAddress(""), null);
    assert.equal(audit.plainAddress(null), null);
    // Old rows are tidied on the way out as well, not only new ones.
    assert.match(SOURCE, /ip: audit\.plainAddress\(r\.ip\)/);
});

test("the presence report shows the dChat role, not the word Employee", () => {
    assert.ok(!/role: "Employee"/.test(SOURCE), "the role is still hardcoded");
    assert.match(SOURCE, /Sub Admin/);
    assert.match(SOURCE, /rolerFor/);
});