// ============================================================================
//  ESCALATIONS: who may see one, who may act on one, and what never leaves
//  the building.
//
//  THE DATABASE IS A FAKE AND THE DIRECTORY IS A FAKE. What is real is the
//  route file, the wall it builds and the SQL it sends. Every query the
//  routes make is captured, so the tests can assert the thing that actually
//  matters - that a client's query carries their own member key and their
//  own team list, and that an employee's carries theirs - rather than
//  asserting a row count the fake decided.
//
//  The same reasoning as the setup isolation suite: the fake pool is the
//  only way to decide "may THIS person see THAT escalation" without a
//  dadmin employee to be. It is not a substitute for the real database and
//  does not pretend to be one.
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
process.env.JWT_SECRET = "staff-secret-cccccccccccccccccccccccccccc";
process.env.CLIENT_JWT_SECRET = "client-secret-dddddddddddddddddddddddddd";
process.env.DCHAT_SETUP_KEY = "test-key-cccccccccccccccccccccccccccccccc";

const ROOT = path.join(__dirname, "..", "..", "..");
const SOURCE = fs.readFileSync(
    path.join(ROOT, "src", "backend_routes", "Escalations_server.js"),
    "utf8"
);
const SCHEMA = fs.readFileSync(
    path.join(ROOT, "sql", "handover", "017_dchat_escalations.sql"),
    "utf8"
);

// ── The world ────────────────────────────────────────────────────────────
// Two clients that must never see each other. Everything is TEST_.

const ESCALATIONS = [
    // Raised by the Alpha client in a room they are in.
    {
        escalation_id: 1, team_id: 11, conversation_id: 101, message_id: 5001,
        title: "TEST alpha thing", urgency: "normal", status: "open",
        raised_by_type: "client_user", raised_by_emp_id: null, raised_by_client_user_id: 101,
        raised_by_key: "c:101", owner_emp_id: null, raised_time: "2026-12-19 09:00:00.000",
        acknowledged_time: null, resolved_time: null, resolution_note: null, deleted_time: null,
    },
    // Raised by an Alpha employee in a room the Alpha client is NOT in.
    {
        escalation_id: 2, team_id: 11, conversation_id: 102, message_id: null,
        title: "TEST alpha staff thing", urgency: "urgent", status: "acknowledged",
        raised_by_type: "employee", raised_by_emp_id: "TEST_EMP1", raised_by_client_user_id: null,
        raised_by_key: "e:TEST_EMP1", owner_emp_id: null, raised_time: "2026-12-19 08:00:00.000",
        acknowledged_time: "2026-12-19 08:40:00.000", resolved_time: null,
        resolution_note: null, deleted_time: null,
    },
    // Beta. Nobody from Alpha may ever see this one.
    {
        escalation_id: 3, team_id: 21, conversation_id: 201, message_id: null,
        title: "TEST beta thing", urgency: "normal", status: "open",
        raised_by_type: "client_user", raised_by_emp_id: null, raised_by_client_user_id: 201,
        raised_by_key: "c:201", owner_emp_id: null, raised_time: "2026-12-19 07:00:00.000",
        acknowledged_time: null, resolved_time: null, resolution_note: null, deleted_time: null,
    },
];

const TEAMS = {
    11: { team_id: 11, name: "Alpha Team One", client_id: 1, client_name: "TEST Alpha" },
    21: { team_id: 21, name: "Beta Team One", client_id: 2, client_name: "TEST Beta" },
};

// Who is in which conversation. The Alpha client is in 101 only.
const CONV_MEMBERS = {
    101: ["c:101", "e:TEST_EMP1"],
    102: ["e:TEST_EMP1", "e:TEST_EMP2"],
    201: ["c:201", "e:TEST_EMP2"],
};

const SCOPES = [
    { emp_id: "TEST_SUB1", client_id: 1, team_id: null },   // all of Alpha
    { emp_id: "TEST_SUB2", client_id: null, team_id: 21 },  // one Beta team
    // TEST_SUB3 has nothing at all.
];

// Every query the routes send, so the tests can read the wall rather than
// infer it from a row count.
let QUERIES = [];
const sent = (fragment) => QUERIES.filter((x) => x.sql.includes(fragment));

function answer(sql, params) {
    const s = sql.replace(/\s+/g, " ").trim();
    QUERIES.push({ sql: s, params });

    if (/^INSERT|^UPDATE|^DELETE/i.test(s)) return { insertId: 4242, affectedRows: 1 };

    if (/FROM admin_scope/.test(s)) {
        return SCOPES.filter((r) => r.emp_id === params[0])
            .map((r) => ({ client_id: r.client_id, team_id: r.team_id }));
    }
    if (/SELECT DISTINCT client_id FROM team/.test(s)) {
        const ids = (Array.isArray(params[0]) ? params[0] : [params[0]]).map(Number);
        return [...new Set(Object.values(TEAMS).filter((t) => ids.includes(t.team_id)).map((t) => t.client_id))]
            .map((client_id) => ({ client_id }));
    }

    // The escalation list and the single read. The fake applies the same
    // rules the SQL describes, by reading the parameters the route bound.
    if (/FROM escalation e JOIN team t/.test(s) && /GROUP BY e.status/.test(s)) {
        const rows = visible(s, params);
        const by = {};
        for (const r of rows) by[r.status] = (by[r.status] || 0) + 1;
        return Object.entries(by).map(([status, n]) => ({ status, n }));
    }
    if (/FROM escalation e JOIN team t/.test(s)) {
        return visible(s, params).map(decorate);
    }

    if (/FROM escalation_event/.test(s)) return [];
    if (/FROM escalation_message em/.test(s)) return [];
    if (/FROM escalation_note/.test(s)) return [];
    if (/FROM conversation_member/.test(s)) return [];
    if (/FROM client_user/.test(s)) return [];
    if (/FROM setting/.test(s)) return [];

    throw new Error(`the fake pool was asked something it does not know: ${s.slice(0, 140)}`);
}

// Works out which escalations a query would return, from the parameters the
// route bound rather than from who the test thinks is asking. That is the
// point: if the route forgot the member key, the fake cannot invent it.
function visible(s, params) {
    let rows = ESCALATIONS.filter((e) => !e.deleted_time);
    const flat = params.map((p) => p);
    let at = 0;

    const single = /e.escalation_id = \?/.test(s);
    if (single) {
        rows = rows.filter((e) => e.escalation_id === Number(flat[at]));
        at += 1;
    }

    if (/e.team_id IN \(\?\)/.test(s)) {
        const teams = (Array.isArray(flat[at]) ? flat[at] : [flat[at]]).map(Number);
        rows = rows.filter((e) => teams.includes(e.team_id));
        at += 1;
    }
    if (/t.client_id IN \(\?\)/.test(s)) {
        const clients = (Array.isArray(flat[at]) ? flat[at] : [flat[at]]).map(Number);
        rows = rows.filter((e) => clients.includes(TEAMS[e.team_id].client_id));
        at += 1;
    }
    if (/e.raised_by_key = \?/.test(s)) {
        const me = flat[at];
        const inConv = flat[at + 1];
        at += 2;
        rows = rows.filter((e) =>
            e.raised_by_key === me
            || (CONV_MEMBERS[e.conversation_id] || []).includes(inConv));
    }
    if (/e.status = \?/.test(s)) {
        rows = rows.filter((e) => e.status === flat[at]);
        at += 1;
    }
    return rows;
}

const decorate = (e) => ({
    ...e,
    team_name: TEAMS[e.team_id].name,
    client_id: TEAMS[e.team_id].client_id,
    client_name: TEAMS[e.team_id].client_name,
    conversation_kind: "channel",
    conversation_name: "test-room",
});

const fakePool = {
    query(sql, params, done) {
        const cb = typeof params === "function" ? params : done;
        const args = typeof params === "function" ? [] : params;
        setImmediate(() => {
            try { cb(null, answer(sql, args)); } catch (e) { cb(e); }
        });
    },
};

// ── The fake directory and the stubbed gate ──────────────────────────────

const PEOPLE = {
    TEST_ADMIN: { kind: "employee", emp_id: "TEST_ADMIN", name: "TEST Admin", email: "admin@example.invalid", role: "admin" },
    TEST_SUB1: { kind: "employee", emp_id: "TEST_SUB1", name: "TEST SubOne", email: "sub1@example.invalid", role: "subadmin" },
    TEST_SUB2: { kind: "employee", emp_id: "TEST_SUB2", name: "TEST SubTwo", email: "sub2@example.invalid", role: "subadmin" },
    TEST_SUB3: { kind: "employee", emp_id: "TEST_SUB3", name: "TEST SubThree", email: "sub3@example.invalid", role: "subadmin" },
    TEST_EMP1: { kind: "employee", emp_id: "TEST_EMP1", name: "TEST EmpOne", email: "emp1@example.invalid", role: "user" },
    TEST_EMP2: { kind: "employee", emp_id: "TEST_EMP2", name: "TEST EmpTwo", email: "emp2@example.invalid", role: "user" },
};

const CLIENT_ACTOR = {
    kind: "client", client_user_id: 101, client_id: 1,
    name: "TEST AlphaOne", first_name: "TEST", email: "one@test-alpha.invalid", role: null,
};

// Who the next request is from. Set by `as` below.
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

// The gate is proved by its own suite. Here it is stubbed so the routes can
// be driven without a directory, and the stub does the ONE thing the routes
// depend on: it sets req.actor and req.teams and nothing else.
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
    sendTemplate: async () => ({ ok: true }),
    TEMPLATES: {},
});

const express = require("express");
const escalations = require("../../../src/backend_routes/Escalations_server");

async function withApp(fn) {
    const app = express();
    app.use(express.json());
    app.use("/api/v1/escalations", escalations);
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
        return await fn(`http://127.0.0.1:${server.address().port}/api/v1/escalations`);
    } finally {
        await new Promise((r) => server.close(r));
    }
}

const WHO = {
    admin: { actor: PEOPLE.TEST_ADMIN, teams: [11] },
    sub1: { actor: PEOPLE.TEST_SUB1, teams: [11] },
    sub2: { actor: PEOPLE.TEST_SUB2, teams: [21] },
    sub3: { actor: PEOPLE.TEST_SUB3, teams: [] },
    emp1: { actor: PEOPLE.TEST_EMP1, teams: [11] },
    client: { actor: CLIENT_ACTOR, teams: [11] },
    clientNoTeams: { actor: CLIENT_ACTOR, teams: [] },
};

async function as(base, who, method, pathname, body) {
    CALLER = WHO[who];
    QUERIES = [];
    const r = await fetch(`${base}${pathname}`, {
        method,
        headers: body ? { "content-type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json().catch(() => ({})) };
}

// ── Who sees what ────────────────────────────────────────────────────────

test("an Admin sees every escalation, in both clients", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "GET", "/");
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.escalations.map((e) => e.escalation_id).sort(), [1, 2, 3]);
        assert.equal(r.body.can.administer, true);
    });
});

test("a Sub Admin sees only their granted client, and never the other one", async () => {
    await withApp(async (base) => {
        const r = await as(base, "sub1", "GET", "/");
        const ids = r.body.escalations.map((e) => e.escalation_id).sort();
        assert.deepEqual(ids, [1, 2]);
        assert.ok(!ids.includes(3), "a Sub Admin granted Alpha must never see a Beta escalation");
    });
});

test("a Sub Admin granted one team sees that team and nothing else", async () => {
    await withApp(async (base) => {
        const r = await as(base, "sub2", "GET", "/");
        assert.deepEqual(r.body.escalations.map((e) => e.escalation_id), [3]);
    });
});

test("a Sub Admin granted nothing sees nothing, not everything", async () => {
    await withApp(async (base) => {
        const r = await as(base, "sub3", "GET", "/");
        assert.deepEqual(r.body.escalations, []);
        assert.equal(r.body.counts.all, 0);
        assert.equal(QUERIES.filter((x) => x.sql.includes("FROM escalation")).length, 0,
            "with nothing granted the route must not even ask");
    });
});

test("an employee sees their own teams and no further", async () => {
    await withApp(async (base) => {
        const r = await as(base, "emp1", "GET", "/");
        assert.deepEqual(r.body.escalations.map((e) => e.escalation_id).sort(), [1, 2]);
        assert.equal(r.body.can.administer, false);
    });
});

test("A CLIENT SEES THEIRS AND THE ROOMS THEY ARE IN, AND NOTHING ELSE", async () => {
    await withApp(async (base) => {
        const r = await as(base, "client", "GET", "/");
        const ids = r.body.escalations.map((e) => e.escalation_id);
        assert.deepEqual(ids, [1], "the client raised 1 and is in its room");
        assert.ok(!ids.includes(2), "2 is in their team but in a room they are not in");
        assert.ok(!ids.includes(3), "3 is another client's and must never appear");
    });
});

test("the client's query carries their own key and their own team list", async () => {
    await withApp(async (base) => {
        await as(base, "client", "GET", "/");
        const list = sent("FROM escalation e JOIN team t")[0];
        assert.ok(/e.team_id IN \(\?\)/.test(list.sql), "the team wall must be in the SQL");
        assert.ok(/e.raised_by_key = \?/.test(list.sql), "the client narrowing must be in the SQL");
        assert.deepEqual(list.params[0], [11]);
        assert.equal(list.params[1], "c:101");
        assert.equal(list.params[2], "c:101");
    });
});

test("a client in no teams is asked nothing of the database", async () => {
    await withApp(async (base) => {
        const r = await as(base, "clientNoTeams", "GET", "/");
        assert.deepEqual(r.body.escalations, []);
        assert.equal(QUERIES.filter((x) => x.sql.includes("FROM escalation")).length, 0);
    });
});

test("asking for another client's escalation by id is a 404, not a refusal", async () => {
    await withApp(async (base) => {
        const r = await as(base, "client", "GET", "/3");
        assert.equal(r.status, 404, "a 403 would say the escalation exists");
    });
});

test("an escalation in your team but not your room is also a 404 for a client", async () => {
    await withApp(async (base) => {
        const r = await as(base, "client", "GET", "/2");
        assert.equal(r.status, 404);
    });
});

// ── Who may act ──────────────────────────────────────────────────────────

test("a client cannot acknowledge, and is not told the route exists", async () => {
    await withApp(async (base) => {
        const r = await as(base, "client", "POST", "/1/acknowledge", {});
        assert.equal(r.status, 404);
    });
});

test("an employee who is not an admin is refused, and is told why", async () => {
    await withApp(async (base) => {
        for (const [path, body] of [
            ["/1/acknowledge", {}],
            ["/1/owner", { owner_emp_id: "TEST_EMP2" }],
            ["/1/resolve", { resolution_note: "done" }],
            ["/1/reopen", {}],
            ["/1/notes", { body: "a note" }],
        ]) {
            const r = await as(base, "emp1", "POST", path, body);
            assert.equal(r.status, 403, `${path} must be admin only`);
            assert.match(r.body.message, /admin/i);
        }
    });
});

test("resolving without saying what was done is refused", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "POST", "/1/resolve", { resolution_note: "  " });
        assert.equal(r.status, 400);
        assert.match(r.body.message, /Say what was done/);
    });
});

test("acknowledging something already acknowledged is refused rather than silently redone", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "POST", "/2/acknowledge", {});
        assert.equal(r.status, 400);
    });
});

test("a client never receives the internal notes, even on their own escalation", async () => {
    await withApp(async (base) => {
        const r = await as(base, "client", "GET", "/1");
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.notes, [], "the notes list must be empty for a client");
        assert.equal(r.body.can.note, false);
        assert.equal(
            QUERIES.filter((x) => x.sql.includes("FROM escalation_note")).length, 0,
            "the notes must not even be read for a client"
        );
    });
});

test("a client is never handed an employee id", async () => {
    await withApp(async (base) => {
        const r = await as(base, "client", "GET", "/1");
        const text = JSON.stringify(r.body);
        assert.ok(!text.includes("owner_emp_id"), "no employee id field for a client");
        assert.ok(!text.includes("example.invalid"), "no email address for a client");
    });
});

test("raising one from the page checks the team against this request's own list", async () => {
    await withApp(async (base) => {
        const r = await as(base, "client", "POST", "/", { title: "TEST new", team_id: 21 });
        assert.equal(r.status, 400, "a team the caller is not in must be refused");
        assert.match(r.body.message, /which team/i);
    });
});

test("raising one with no words is refused", async () => {
    await withApp(async (base) => {
        const r = await as(base, "client", "POST", "/", { title: "   ", team_id: 11 });
        assert.equal(r.status, 400);
    });
});

test("nobody can sign in to this router without a session", async () => {
    await withApp(async (base) => {
        CALLER = null;
        const r = await fetch(`${base}/`).then(async (x) => ({ status: x.status }));
        assert.equal(r.status, 401);
    });
});

// ── Properties of the file and of the schema ─────────────────────────────

test("the escalation email carries no title, no team and no client", () => {
    const mailer = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "utils", "mailer.js"), "utf8"
    );
    const template = mailer.slice(mailer.indexOf("escalation_raised:"), mailer.indexOf("client_invite:"));
    for (const forbidden of ["title", "clientName", "teamName", "body", "message"]) {
        assert.ok(
            !new RegExp(`\\$\\{${forbidden}`).test(template),
            `the escalation email interpolates "${forbidden}", which CLAUDE.md forbids`
        );
    }
    // And the route never passes one in.
    const call = SOURCE.slice(SOURCE.indexOf('template: "escalation_raised"'), SOURCE.indexOf('template: "escalation_raised"') + 400);
    assert.ok(!/title/.test(call), "the route must not pass the title to the mailer");
});

test("no title, note or resolution is ever logged", () => {
    const lines = SOURCE.match(/console\.(log|error|warn)\([^;]*\)/g) || [];
    assert.ok(lines.length > 0);
    for (const line of lines) {
        for (const forbidden of ["title", "note", "body", "resolution"]) {
            assert.ok(
                !new RegExp(`\\$\\{[^}]*${forbidden}`, "i").test(line),
                `a log line interpolates "${forbidden}": ${line}`
            );
        }
    }
});

test("every query is parameterized: no request value is pasted into SQL", () => {
    const queries = SOURCE.match(/q\(\s*`[^`]*`/g) || [];
    assert.ok(queries.length > 10, "there are queries in this file and this test reads them");
    for (const query of queries) {
        // ${wall.sql} is the one interpolation, and it is a constant built
        // in this file from literals. Anything else would be a value.
        const interpolations = query.match(/\$\{[^}]*\}/g) || [];
        for (const one of interpolations) {
            assert.ok(
                /wall\.sql|extra\.join|extra\.length/.test(one),
                `a query interpolates a value instead of binding it: ${one}`
            );
        }
    }
});

test("the wall is built in one place and every read goes through it", () => {
    // Exactly one function builds it, and nothing else selects from the
    // escalation table without calling load() or visibility() first.
    assert.equal((SOURCE.match(/async function visibility\(/g) || []).length, 1);
    const reads = SOURCE.match(/FROM escalation e/g) || [];
    const walls = SOURCE.match(/\$\{wall\.sql\}/g) || [];
    assert.equal(reads.length, walls.length,
        "every select from the escalation table must carry the wall");
});

test("the schema refuses a status that disagrees with its timestamps", () => {
    assert.match(SCHEMA, /ck_escalation_stamps/);
    assert.match(SCHEMA, /`status` = 'resolved'\s+AND `resolved_time` IS NOT NULL/);
});

test("the timeline is append only in the database, not just in the code", () => {
    assert.match(SCHEMA, /trg_escalation_event_no_update/);
    assert.match(SCHEMA, /trg_escalation_event_no_delete/);
    assert.match(SCHEMA, /BEFORE UPDATE ON `escalation_event`/);
    assert.match(SCHEMA, /BEFORE DELETE ON `escalation_event`/);
});

test("the schema is safe to run twice", () => {
    const creates = SCHEMA.match(/CREATE TABLE (IF NOT EXISTS )?`/g) || [];
    assert.ok(creates.length > 0);
    for (const c of creates) {
        assert.match(c, /IF NOT EXISTS/, "a CREATE TABLE without IF NOT EXISTS is not safe twice");
    }
    for (const trigger of SCHEMA.match(/CREATE TRIGGER `(\w+)`/g) || []) {
        const name = trigger.match(/`(\w+)`/)[1];
        assert.ok(SCHEMA.includes(`DROP TRIGGER IF EXISTS \`${name}\``),
            `${name} is created but never dropped first`);
    }
    assert.ok(!/INSERT INTO `setting`(?! \(`client_id`)/.test(SCHEMA));
    assert.match(SCHEMA, /INSERT IGNORE INTO `setting`/);
});

test("no message text is copied into the escalation tables", () => {
    // The message is pointed at, never copied. A body column here would be
    // a second place message text lives, with a second retention rule.
    const linkTable = SCHEMA.slice(SCHEMA.indexOf("CREATE TABLE IF NOT EXISTS `escalation_message`"));
    assert.ok(!/body_text|body_html/.test(linkTable.slice(0, 900)));
});

test("the settings contract was honoured: the two escalation keys came out of the marker", () => {
    const settings = fs.readFileSync(
        path.join(ROOT, "src", "backend_routes", "utils", "settings.js"), "utf8"
    );
    const { NOT_YET_IN_FORCE, DEFAULTS } = require("../../../src/backend_routes/utils/settings");
    assert.ok(!NOT_YET_IN_FORCE.has("escalation_alerts_to"));
    assert.ok(!NOT_YET_IN_FORCE.has("escalation_email_copy"));
    assert.ok(!NOT_YET_IN_FORCE.has("escalation_always_notify"));
    assert.ok(Object.prototype.hasOwnProperty.call(DEFAULTS, "escalation_always_notify"));
    // And the route really does read them, which is what taking the marker
    // off is a promise about.
    assert.match(SOURCE, /getSetting\("escalation_alerts_to"\)/);
    assert.match(SOURCE, /getSetting\("escalation_email_copy"\)/);
    assert.ok(settings.includes("escalation_always_notify"));
});
