// ============================================================================
//  THE COMMAND CENTRE: who may open it, what a Sub Admin's scope really
//  does, and the three promises the private chat review makes.
//
//  THE DATABASE IS A FAKE AND THE DIRECTORY IS A FAKE. What is real is the
//  route file: the refusals, the order they happen in, and the SQL it
//  sends. Every query is captured so the tests can read the scope out of
//  the parameters rather than trusting a row count the fake decided.
//
//  The important cases in here are the ones that are hard to get right
//  twice: a client gets a 404 and not a 403, a Sub Admin is not a super
//  admin however wide their scope, and a private chat cannot be read
//  without an OPEN escalation and a reason, in that order, with a session
//  row and an audit row written before a single message is returned.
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
    ["POST", "/dm-review"],
    ["POST", "/dm-review/7/open"],
    ["POST", "/dm-review/7/close"],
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

// ── The private chat review ──────────────────────────────────────────────

test("a Sub Admin cannot review a private chat, however wide their scope", async () => {
    await withApp(async (base) => {
        const r = await as(base, "sub1", "POST", "/dm-review", {
            conversation_id: 301, escalation_id: 1, reason: "checking the agreed date",
        });
        assert.equal(r.status, 404, "this is super admin only");
    });
});

test("no reason means no request, and nothing is read", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "POST", "/dm-review", {
            conversation_id: 301, escalation_id: 1, reason: "",
        });
        assert.equal(r.status, 400);
        assert.match(r.body.message, /reason/i);
        assert.equal(wrote("INSERT INTO dm_review_request").length, 0);
        assert.equal(QUERIES.filter((x) => x.sql.includes("FROM conversation c JOIN team t")).length, 0,
            "the reason is checked before the conversation is even looked up");
    });
});

test("a channel is not reviewable: there is no privacy to override", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "POST", "/dm-review", {
            conversation_id: 302, escalation_id: 1, reason: "checking the agreed date",
        });
        assert.equal(r.status, 400);
        assert.match(r.body.message, /one to one/i);
        assert.equal(wrote("INSERT INTO dm_review_request").length, 0);
    });
});

test("a resolved escalation does not open a private chat", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "POST", "/dm-review", {
            conversation_id: 301, escalation_id: 2, reason: "checking the agreed date",
        });
        assert.equal(r.status, 400);
        assert.match(r.body.message, /resolved/i);
        assert.equal(wrote("INSERT INTO dm_review_request").length, 0);
    });
});

test("an escalation in another team does not open this chat", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "POST", "/dm-review", {
            conversation_id: 301, escalation_id: 3, reason: "checking the agreed date",
        });
        assert.equal(r.status, 400);
        assert.match(r.body.message, /different team/i);
    });
});

test("a good request is stored with its reason, and the audit row carries it", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "POST", "/dm-review", {
            conversation_id: 301, escalation_id: 1, reason: "check what was agreed on the report date",
        });
        assert.equal(r.status, 201);
        const stored = wrote("INSERT INTO dm_review_request")[0];
        assert.ok(stored.params.includes("check what was agreed on the report date"));
        const logged = wrote("INSERT INTO audit_log")[0];
        assert.ok(logged, "the request is logged as well as stored");
        assert.match(String(logged.params.join(" ")), /dm_review_requested/);
    });
});

test("a pending request cannot be opened on a normal escalation, however long it waits", async () => {
    await withApp(async (base) => {
        await as(base, "admin", "POST", "/dm-review", {
            conversation_id: 301, escalation_id: 1, reason: "check what was agreed",
        });
        const r = await as(base, "admin", "POST", "/dm-review/7/open", {});
        assert.equal(r.status, 409);
        assert.match(r.body.message, /answer/i);
        assert.equal(wrote("INSERT INTO dm_review_session").length, 0,
            "nothing was opened, so nothing is recorded as opened");
    });
});

test("somebody else's request is not a door: the reason has to be yours", async () => {
    await withApp(async (base) => {
        await as(base, "admin", "POST", "/dm-review", {
            conversation_id: 301, escalation_id: 1, reason: "check what was agreed",
        });
        // A second super admin would be refused; here the same check is
        // driven with a different employee id on the same request.
        CALLER = { actor: { ...PEOPLE.TEST_ADMIN, emp_id: "TEST_OTHER" }, teams: [11] };
        WRITES = [];
        const r = await fetch(`${base}/dm-review/7/open`, {
            method: "POST", headers: { "content-type": "application/json" }, body: "{}",
        });
        const said = await r.json();
        assert.equal(r.status, 400);
        assert.match(said.message, /somebody else/i);
        assert.equal(wrote("INSERT INTO dm_review_session").length, 0);
    });
});

// ── Properties of the files and the schema ───────────────────────────────

test("the audit log never carries message text, a file name or a title", () => {
    // utils/audit.js is the only writer, and the only free text it takes is
    // a reason, which is the point of a reason.
    assert.ok(!/body_text|body_html|original_name/.test(AUDIT_SOURCE));
    // And no caller passes one in.
    const calls = SOURCE.match(/audit\.write\(req, \{[\s\S]*?\}\);/g) || [];
    assert.ok(calls.length >= 4, "there are audit calls in this file and this test reads them");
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

test("a review session and a chat export cannot be rewritten or deleted", () => {
    assert.match(SCHEMA, /trg_dm_review_session_no_delete/);
    assert.match(SCHEMA, /trg_dm_review_session_no_rewrite/);
    assert.match(SCHEMA, /trg_chat_export_no_update/);
    assert.match(SCHEMA, /trg_chat_export_no_delete/);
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

// ============================================================================
//  ASK FIRST: the two people in the chat decide, not the admin.
//
//  These are the promises the screen makes them. Both have to allow it.
//  One decline stops it. Nobody but an urgent escalation can go ahead
//  without an answer, and only after the wait, and it is called an
//  override in the record for ever. None of them is ever shown the reason.
// ============================================================================

async function askFor(base, { escalation = 1 } = {}) {
    return as(base, "admin", "POST", "/dm-review", {
        conversation_id: 301, escalation_id: escalation,
        reason: "check what was agreed on the report date",
    });
}

test("asking tells both people and the admin, and never the reason", async () => {
    ANSWERS = [];
    await withApp(async (base) => {
        const r = await askFor(base);
        assert.equal(r.status, 201);

        const said = TOLD.filter((t) => t.event === "dm_review:requested");
        assert.ok(said.length >= 2, "the two people and the admin are all told");

        const toThem = said.find((t) => t.keys.includes("c:101"));
        assert.ok(toThem, "the client in the chat was not told");
        assert.ok(toThem.keys.includes("e:TEST_EMP1"), "the employee in the chat was not told");

        for (const t of said) {
            const text = JSON.stringify(t.payload);
            assert.ok(!/report date/.test(text), `the reason was sent over the socket: ${text}`);
            assert.ok(!/reason/.test(text), `a reason field was sent over the socket: ${text}`);
        }
    });
});

test("one answer is not enough: it stays waiting, and says on whom", async () => {
    ANSWERS = [{ request_id: 7, member_key: "c:101", answer: "allow" }];
    await withApp(async (base) => {
        await askFor(base);
        const r = await as(base, "admin", "GET", "/dm-review/7");
        assert.equal(r.status, 200);
        assert.equal(r.body.review.state, "waiting");
        assert.equal(r.body.review.may_open, false);
        assert.equal(r.body.review.waiting_on.length, 1);
        assert.match(r.body.review.blocked_because, /Waiting for/);

        const open = await as(base, "admin", "POST", "/dm-review/7/open", {});
        assert.equal(open.status, 409);
        assert.equal(wrote("INSERT INTO dm_review_session").length, 0);
    });
});

test("both allow, and only then may it be opened", async () => {
    ANSWERS = [
        { request_id: 7, member_key: "c:101", answer: "allow" },
        { request_id: 7, member_key: "e:TEST_EMP1", answer: "allow" },
    ];
    await withApp(async (base) => {
        await askFor(base);
        const r = await as(base, "admin", "GET", "/dm-review/7");
        assert.equal(r.body.review.state, "allowed");
        assert.equal(r.body.review.may_open, true);
        assert.equal(r.body.review.blocked_because, "");

        const open = await as(base, "admin", "POST", "/dm-review/7/open", {});
        assert.equal(open.status, 200);
        assert.equal(open.body.readOnly, true);
        assert.equal(wrote("INSERT INTO dm_review_session").length, 1);
        // It closes itself: the row carries when.
        assert.match(wrote("INSERT INTO dm_review_session")[0].sql, /expires_time/);
        assert.match(wrote("INSERT INTO dm_review_session")[0].sql, /DATE_ADD\(NOW\(3\), INTERVAL \? MINUTE\)/);
        // And both people are told it is being read.
        assert.ok(TOLD.some((t) => t.event === "dm_review:opened" && t.keys.includes("c:101")));
    });
});

test("one decline stops it, and the screen says who and what to do instead", async () => {
    ANSWERS = [
        { request_id: 7, member_key: "c:101", answer: "allow" },
        { request_id: 7, member_key: "e:TEST_EMP1", answer: "decline" },
    ];
    await withApp(async (base) => {
        await askFor(base);
        const r = await as(base, "admin", "GET", "/dm-review/7");
        assert.equal(r.body.review.state, "declined");
        assert.equal(r.body.review.may_open, false);
        assert.equal(r.body.review.may_override, false);
        assert.match(r.body.review.blocked_because, /declined/);

        const open = await as(base, "admin", "POST", "/dm-review/7/open", {});
        assert.equal(open.status, 409);
        assert.equal(wrote("INSERT INTO dm_review_session").length, 0,
            "a declined chat was opened anyway");
    });
});

test("a normal escalation has no override, however long nobody answers", async () => {
    ANSWERS = [];
    await withApp(async (base) => {
        await askFor(base);
        const r = await as(base, "admin", "GET", "/dm-review/7");
        assert.equal(r.body.review.may_override, false);
        assert.match(r.body.review.blocked_because, /urgent/);
    });
});

test("the wait comes from Settings, so it can be two minutes locally", () => {
    assert.match(SOURCE, /getSetting\("private_chat_review_wait_minutes"\)/);
    assert.match(SOURCE, /getSetting\("private_chat_review_open_minutes"\)/);
    const DEFAULTS = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "utils", "settings.js"), "utf8");
    assert.match(DEFAULTS, /private_chat_review_wait_minutes/);
    assert.match(DEFAULTS, /private_chat_review_open_minutes/);
});

test("the override is its own word in the record, not an approval", () => {
    assert.match(SOURCE, /dm_review_overridden/);
    assert.match(SOURCE, /status = "opened_unanswered"/);
    assert.match(AUDIT_SOURCE, /dm_review_overridden/);
});

test("every step of a review is an action the audit log can name", () => {
    for (const action of [
        "dm_review_requested", "dm_review_answered", "dm_review_opened",
        "dm_review_closed", "dm_review_overridden",
    ]) {
        assert.match(AUDIT_SOURCE, new RegExp(action), `${action} has no words`);
    }
});

// ── The other side: the two people's own routes ──────────────────────────

test("the people's routes are scoped to the chat they are in, in SQL", () => {
    const REVIEW = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "Review_server.js"), "utf8");
    // Every read is fenced by membership of the conversation, bound as a
    // parameter, not filtered in JavaScript afterwards.
    assert.match(REVIEW, /FROM conversation_member cm/);
    assert.match(REVIEW, /cm\.member_key = \?/);
    assert.match(REVIEW, /removed_time IS NULL/);
    // The reason is never selected, so it cannot be sent by accident.
    assert.ok(!/r\.reason/.test(REVIEW), "the people's routes read the admin's reason");
    // And it is not an admin router: a client has to be able to answer.
    assert.ok(!/requireSuperAdmin/.test(REVIEW));
});

test("an answer cannot change a reading that has already happened", () => {
    const REVIEW = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "Review_server.js"), "utf8");
    assert.match(REVIEW, /FROM dm_review_session WHERE request_id = \?/);
    assert.match(REVIEW, /already been opened/);
});

test("a review that nobody closed closes itself, and the record says the clock did it", () => {
    const SWEEP = fs.readFileSync(
        path.join(ROOT, "server", "review", "expiry.js"), "utf8");
    assert.match(SWEEP, /ended_reason = 'expired'/);
    assert.match(SWEEP, /by: "timer"/);
    assert.match(SWEEP, /dm_review_closed/);
    assert.match(SWEEP, /expires_time <= NOW\(3\)/);
    // The server actually runs it.
    const SERVER = fs.readFileSync(path.join(ROOT, "server.js"), "utf8");
    assert.match(SERVER, /review\/expiry/);
});

// ============================================================================
//  ASKING LEAVES A RECORD THE ADMIN CAN SEE.
//
//  Sir asked to read a chat and the screen went blank: no request, no
//  state, nobody's answer, no way back to the Open button, and nothing at
//  all after a reload. These pin the list that fixes it, and the rule
//  underneath it: a request that could not be told to anybody is not left
//  lying in the table pretending it was asked.
// ============================================================================

test("your own requests come back after a reload, with what became of each", async () => {
    ANSWERS = [
        { request_id: 7, member_key: "c:101", answer: "allow" },
        { request_id: 7, member_key: "e:TEST_EMP1", answer: "allow" },
    ];
    SESSIONS = [];
    await withApp(async (base) => {
        await askFor(base);
        const r = await as(base, "admin", "GET", "/dm-review");
        assert.equal(r.status, 200);
        assert.equal(r.body.reviews.length, 1);

        const row = r.body.reviews[0];
        assert.equal(row.request_id, 7);
        assert.equal(row.word, "Allowed");
        assert.equal(row.may_open, true);
        assert.ok(row.asked_time, "the list does not say when it was asked");
        assert.equal(row.people.length, 2);
        // The admin's own reason, on the admin's own list.
        assert.match(row.reason, /report date/);
    });
});

test("the list is only your own requests, never another admin's", async () => {
    ANSWERS = [];
    SESSIONS = [];
    await withApp(async (base) => {
        await askFor(base);
        // The same request, read by a different super admin.
        CALLER = { actor: { ...PEOPLE.TEST_ADMIN, emp_id: "TEST_OTHER" }, teams: [11, 21] };
        const r = await fetch(`${base}/dm-review`);
        const said = await r.json();
        assert.equal(r.status, 200);
        assert.equal(said.reviews.length, 0, "another admin's request was listed");
    });
});

test("a chat being read now says Open, and says when it closes itself", async () => {
    ANSWERS = [
        { request_id: 7, member_key: "c:101", answer: "allow" },
        { request_id: 7, member_key: "e:TEST_EMP1", answer: "allow" },
    ];
    SESSIONS = [{
        request_id: 7, session_id: 31, opened_by: "TEST_ADMIN",
        opened_time: new Date(), ended_time: null, ended_reason: null,
        expires_time: new Date(Date.now() + 600000), messages_shown: 12, closes_in: 600,
    }];
    await withApp(async (base) => {
        await askFor(base);
        const r = await as(base, "admin", "GET", "/dm-review");
        const row = r.body.reviews[0];
        assert.equal(row.word, "Open");
        assert.equal(row.session.open_now, true);
        assert.ok(row.session.seconds_open_left > 0);
    });
});

test("one that ran out of time says Expired, not Closed", async () => {
    ANSWERS = [
        { request_id: 7, member_key: "c:101", answer: "allow" },
        { request_id: 7, member_key: "e:TEST_EMP1", answer: "allow" },
    ];
    SESSIONS = [{
        request_id: 7, session_id: 32, opened_by: "TEST_ADMIN",
        opened_time: new Date(Date.now() - 3600000),
        ended_time: new Date(Date.now() - 1800000), ended_reason: "expired",
        expires_time: new Date(Date.now() - 1800000), messages_shown: 5, closes_in: -1800,
    }];
    await withApp(async (base) => {
        await askFor(base);
        const r = await as(base, "admin", "GET", "/dm-review");
        assert.equal(r.body.reviews[0].word, "Expired");
        assert.equal(r.body.reviews[0].session.open_now, false);
    });
});

test("one the admin closed says Closed, with how much was read", async () => {
    ANSWERS = [
        { request_id: 7, member_key: "c:101", answer: "allow" },
        { request_id: 7, member_key: "e:TEST_EMP1", answer: "allow" },
    ];
    SESSIONS = [{
        request_id: 7, session_id: 33, opened_by: "TEST_ADMIN",
        opened_time: new Date(Date.now() - 600000),
        ended_time: new Date(), ended_reason: "closed",
        expires_time: new Date(Date.now() + 600000), messages_shown: 9, closes_in: 600,
    }];
    await withApp(async (base) => {
        await askFor(base);
        const r = await as(base, "admin", "GET", "/dm-review");
        assert.equal(r.body.reviews[0].word, "Closed");
        assert.equal(r.body.reviews[0].session.messages_shown, 9);
    });
});

test("a request that could not be told to anybody is not left behind", () => {
    // The real case: the consent table did not exist yet, the insert
    // succeeded and everything after it failed. The admin saw an error and
    // the two people were never told, but the row sat in the table looking
    // like a request that had been made.
    const block = SOURCE.slice(SOURCE.indexOf("INSERT INTO dm_review_request"));
    assert.match(block.slice(0, 1800), /DELETE FROM dm_review_request WHERE request_id = \?/);
    assert.match(block.slice(0, 1800), /catch \(e\)/);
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

// ============================================================================
//  A REVIEW READS THE ESCALATION, NOT THE WHOLE CHAT.
//
//  Sir opened a review for an escalation raised on the 21st and was shown
//  messages from the 18th belonging to a different escalation. Nobody
//  asked for those. The window now runs from a few days before the
//  escalation was raised to when it was resolved, and the dates are shown
//  on screen and written into the audit row.
// ============================================================================

test("only the days around the escalation are read, and the dates are recorded", async () => {
    ANSWERS = [
        { request_id: 7, member_key: "c:101", answer: "allow" },
        { request_id: 7, member_key: "e:TEST_EMP1", answer: "allow" },
    ];
    SESSIONS = [];
    await withApp(async (base) => {
        await askFor(base);
        const r = await as(base, "admin", "POST", "/dm-review/7/open", {});
        assert.equal(r.status, 200);

        // The read is fenced in SQL, with the dates bound as parameters.
        const read = QUERIES.find((x) => /FROM message m/.test(x.sql));
        assert.ok(read, "no message read to look at");
        assert.match(read.sql, /m\.created_time >= \? AND m\.created_time <= \?/);
        assert.equal(read.params.length, 3, "the window is not bound as parameters");
        const [, from, to] = read.params;
        assert.ok(from instanceof Date && to instanceof Date);
        assert.ok(from < to, "the window runs backwards");

        // Seven days by default, and the window ends no later than now.
        const days = Math.round((to - from) / 86400000);
        assert.ok(days >= 7 && days <= 8, `the window is ${days} days wide`);

        // And the screen is told, in the format every screen uses.
        assert.match(r.body.window.words, /^Showing \d{2}\/\d{2}\/\d{4} to \d{2}\/\d{2}\/\d{4}$/);

        // The audit row says what was shown.
        const logged = wrote("INSERT INTO audit_log")
            .map((w) => String(w.params.join(" ")))
            .find((x) => x.includes("dm_review_opened"));
        assert.ok(logged, "the opening was not logged");
        assert.match(logged, /"days_before":7/);
        assert.match(logged, /"from":"\d{2}\/\d{2}\/\d{4}"/);
        assert.match(logged, /"to":"\d{2}\/\d{2}\/\d{4}"/);
    });
});

test("how far back is a setting, and it cannot be pushed outside 1 to 30 days", () => {
    assert.match(SOURCE, /getSetting\("private_chat_review_days_before"\)/);
    assert.match(SOURCE, /Math\.min\(30, Math\.max\(1, Math\.round\(n\)\)\)/);
    const DEFAULTS = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "utils", "settings.js"), "utf8");
    assert.match(DEFAULTS, /private_chat_review_days_before: "7"/);
});

test("a message dChat wrote itself is signed dChat in the review, not system", () => {
    assert.match(SOURCE, /senderName/);
    assert.match(SOURCE, /startsWith\("system"\) \? "dChat"/);
});

// ── An escalation that is over ───────────────────────────────────────────

test("a resolved escalation cannot be read, whoever allowed what", async () => {
    ANSWERS = [
        { request_id: 7, member_key: "c:101", answer: "allow" },
        { request_id: 7, member_key: "e:TEST_EMP1", answer: "allow" },
    ];
    SESSIONS = [];
    await withApp(async (base) => {
        await askFor(base);
        // The escalation is resolved after the request was made.
        ESCALATIONS[1].status = "resolved";
        try {
            const got = await as(base, "admin", "GET", "/dm-review/7");
            assert.equal(got.body.review.may_open, false);
            assert.equal(got.body.review.escalation_over, "resolved");
            assert.match(got.body.review.blocked_because, /no longer be read/);

            const list = await as(base, "admin", "GET", "/dm-review");
            assert.equal(list.body.reviews[0].word, "Closed: escalation resolved");

            const open = await as(base, "admin", "POST", "/dm-review/7/open", {});
            assert.ok(open.status >= 400, "a resolved escalation opened a chat");
            assert.equal(wrote("INSERT INTO dm_review_session").length, 0);
        } finally {
            ESCALATIONS[1].status = "open";
        }
    });
});

test("resolving or withdrawing an escalation closes its reviews and says why", () => {
    const CLOSE = fs.readFileSync(
        path.join(ROOT, "server", "review", "close.js"), "utf8");
    assert.match(CLOSE, /ended_reason = 'closed'/);
    assert.match(CLOSE, /by: "escalation"/);
    assert.match(CLOSE, /dm_review:closed/);
    assert.match(CLOSE, /dm_review_closed/);
    // Nothing is deleted: what was asked and what was read both stay.
    assert.ok(!/DELETE FROM dm_review/.test(CLOSE));

    const ESC = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "Escalations_server.js"), "utf8");
    assert.match(ESC, /closeReviewsFor\(row\.escalation_id, "resolved", req\)/);
    assert.match(ESC, /closeReviewsFor\(row\.escalation_id, "withdrawn", req\)/);

    // And the two people stop being asked.
    const REVIEW = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "Review_server.js"), "utf8");
    assert.match(REVIEW, /escalation_gone/);
});

test("an answer may be changed until the chat is opened, and not after", () => {
    const REVIEW = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "Review_server.js"), "utf8");
    // The flag the band reads, and the refusal behind it. Both, because a
    // hidden button is a courtesy and the refusal is the rule.
    assert.match(REVIEW, /can_change/);
    assert.match(REVIEW, /everOpened/);
    assert.match(REVIEW, /already been opened/);
});
