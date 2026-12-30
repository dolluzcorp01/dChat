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

    // memberKeysOfMany, for the "raised it from your chat with X" sentence.
    // Answered properly rather than with an empty list, because an empty
    // list is exactly the bug that wording is fixing.
    if (/SELECT conversation_id, member_key, member_type, emp_id, client_user_id FROM conversation_member/.test(s)) {
        const ids = (Array.isArray(params[0]) ? params[0] : [params[0]]).map(Number);
        const out = [];
        for (const id of ids) {
            for (const key of CONV_MEMBERS[id] || []) {
                const [kind, who] = key.split(":");
                out.push({
                    conversation_id: id,
                    member_key: key,
                    member_type: kind === "c" ? "client_user" : "employee",
                    emp_id: kind === "e" ? who : null,
                    client_user_id: kind === "c" ? Number(who) : null,
                });
            }
        }
        return out;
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
        // With a scope, because the scope is read first now: a general
        // escalation is the one shape that may arrive with no team at all,
        // so the server has to know which shape it is before it can judge
        // the team. This one names a team, and a team it is not in.
        const r = await as(base, "client", "POST", "/",
            { title: "TEST new", team_id: 21, scope: "team" });
        assert.equal(r.status, 400, "a team the caller is not in must be refused");
        assert.match(r.body.message, /which team/i);

        // AND A GENERAL ONE NEEDS NO TEAM. The form stops asking for one
        // the moment General is chosen, so a body without it is the
        // ordinary case and not an error.
        const general = await as(base, "client", "POST", "/",
            { title: "TEST general", scope: "general" });
        assert.notEqual(general.status, 400,
            `a general escalation was refused: ${JSON.stringify(general.body)}`);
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

test("ONE MOMENT SENDS MAIL: an escalation being raised, and nothing else", () => {
    // Pavithran, 29 December. Acknowledge, owner, urgency, resolve and
    // reopen each move every open screen through the socket, and a mail
    // per step is how a person learns to ignore the first one.
    const calls = SOURCE.match(/email: (true|false)/g) || [];
    assert.equal(calls.filter((c) => c === "email: true").length, 1,
        "more than one escalation route sends mail");
    assert.ok(calls.length >= 5, "the other routes must say so, not leave it out");
    // The one that does is the raise, and it is still behind its setting.
    const raise = SOURCE.slice(SOURCE.indexOf('team: "escalation:new"'));
    assert.match(raise.slice(0, 200), /email: true/);
    assert.match(SOURCE, /escalation_email_copy/);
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
        // Interpolations are constants built in this file from literals.
        // Anything else would be a value, and a value is bound.
        // ${hideNotes ? ...} picks between two fixed strings and is
        // checked again, both branches, by the test below.
        const interpolations = query.match(/\$\{[^}]*\}/g) || [];
        for (const one of interpolations) {
            assert.ok(
                /wall\.sql|extra\.join|extra\.length|hideNotes \?/.test(one),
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

test("the settings contract was honoured: the escalation keys that are left are read, and the retired ones are gone", () => {
    const { NOT_YET_IN_FORCE, DEFAULTS } = require("../../../src/backend_routes/utils/settings");

    // What is left: whether an email goes out as well as the in-app event.
    assert.ok(!NOT_YET_IN_FORCE.has("escalation_email_copy"));
    assert.match(SOURCE, /getSetting\("escalation_email_copy"\)/);

    // RETIRED BY HANDOVER 024, and retired means gone from the code as well
    // as from the database. escalation_alerts_to chose who was told and
    // escalation_always_notify named who was told whatever else was set;
    // R3b answers both with dchat.escalation_recipient and its
    // "always included" flag. A key left in DEFAULTS would be a key the
    // Settings screen still offers and nothing reads, which is the exact
    // thing the contract above exists to prevent.
    for (const dead of ["escalation_alerts_to", "escalation_always_notify"]) {
        assert.ok(!Object.prototype.hasOwnProperty.call(DEFAULTS, dead),
            `${dead} is still a setting and nothing reads it`);
        assert.ok(!NOT_YET_IN_FORCE.has(dead));
        assert.ok(!new RegExp(`getSetting\\("${dead}"\\)`).test(SOURCE),
            `the escalation route still reads ${dead}`);
    }
});

test("nothing anywhere reads group_member_limit, and no handover brings it back", () => {
    // SIR OVERRULED THE SCREEN. F1 page 3 says "Up to 12 people per group";
    // his written instruction says there is no limit, and the written
    // instruction wins. The two reads were taken out when that was decided.
    //
    // Handover 007 seeds the row, and re-running 007 after the database was
    // emptied put a group_member_limit of 12 back into the table on
    // 29 December. That is harmless exactly as long as this stays true, so
    // it is worth a test rather than a memory: a seed row nobody reads is
    // untidy, a seed row something starts reading is a limit nobody asked
    // for, appearing out of a cleanup.
    const root = path.join(__dirname, "..", "..", "..");
    const look = [
        "src/backend_routes",
        "src/chat",
        "src/people",
        "src/tickets",
        "server",
    ];

    const guilty = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (entry.name === "__tests__" || entry.name === "node_modules") continue;
                walk(full);
            } else if (entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")) {
                const src = fs.readFileSync(full, "utf8");
                // settings.js itself holds the default and the label, which
                // is where they belong; what matters is that nobody ASKS.
                if (/getSetting\(\s*["'`]group_member_limit/.test(src)
                    || /settingsFor\([^)]*group_member_limit/.test(src)) {
                    guilty.push(path.relative(root, full));
                }
            }
        }
    };
    for (const where of look) walk(path.join(root, where));

    assert.deepEqual(guilty, [],
        `a group member limit is being read again, in: ${guilty.join(", ")}. `
        + "There is no limit on a group. Take the read out rather than the test.");
});

// ── Where it was raised, in enough pieces to make a true sentence ────────
//
// The screen used to say "You raised it in Team meeting" for an escalation
// raised inside a one to one chat. Wrong on both halves: it was raised in a
// chat, not in a team, and a team name on its own does not say whose team.
// These pin the pieces the screen builds the sentence from.

test("the raiser is left out of who else is in the chat, and so is the reader", async () => {
    await withApp(async (base) => {
        // Escalation 1 came from room 101, whose members are the Alpha
        // client (who raised it) and TEST EmpOne. Read by the client: the
        // only name left is the employee's.
        const mine = await as(base, "client", "GET", "/1");
        assert.equal(mine.status, 200);
        assert.equal(mine.body.escalation.conversation_with, "TEST EmpOne");
        assert.equal(mine.body.escalation.in_conversation, true);
        assert.equal(mine.body.escalation.raised_by_me, true);
    });
});

test("the reader who is the other half of the chat is not named back to themselves", async () => {
    await withApp(async (base) => {
        // Same escalation, read by the employee in that room. The raiser is
        // the client, and the only other member is the reader, so there is
        // nobody left to name and the screen says "from your chat".
        const theirs = await as(base, "emp1", "GET", "/1");
        assert.equal(theirs.status, 200);
        assert.equal(theirs.body.escalation.conversation_with, null);
        assert.equal(theirs.body.escalation.in_conversation, true);
        assert.equal(theirs.body.escalation.raised_by_me, false);
    });
});

test("an admin outside the chat is told who is in it, and that they are not", async () => {
    await withApp(async (base) => {
        // Escalation 2 came from room 102: EmpOne, who raised it, and
        // EmpTwo. The admin is in neither, so EmpTwo is the name left.
        const r = await as(base, "admin", "GET", "/2");
        assert.equal(r.status, 200);
        assert.equal(r.body.escalation.conversation_with, "TEST EmpTwo");
        assert.equal(r.body.escalation.in_conversation, false);
    });
});

test("a page of escalations reads the chat members in one query, not one each", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "GET", "/");
        assert.equal(r.status, 200);

        const asked = sent("FROM conversation_member WHERE conversation_id IN");
        assert.equal(asked.length, 1, "one query per row, not one per page");
        // And only the rooms that actually exist on the page. An escalation
        // raised from the form has no conversation and must not put a null
        // into that list.
        const ids = asked[0].params[0];
        assert.deepEqual([...ids].sort((a, b) => a - b), [101, 102, 201]);
        assert.ok(ids.every((id) => Number.isInteger(id)),
            "a row with no chat put something that is not an id into the lookup");
    });
});

// ── Acknowledging takes it ───────────────────────────────────────────────

test("acknowledging makes the person who did it the owner", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "POST", "/1/acknowledge");
        assert.equal(r.status, 200);

        const update = sent("UPDATE escalation SET status = 'acknowledged'")[0];
        assert.ok(update, "the acknowledgement did not update the escalation");
        assert.match(update.sql, /owner_emp_id = IFNULL\(owner_emp_id, \?\)/,
            "acknowledging left the owner as nobody");
        assert.match(update.sql, /owner_set_time = IFNULL\(owner_set_time, NOW\(3\)\)/);
    });
});

test("an owner set deliberately is not overwritten by whoever acknowledges", async () => {
    // IFNULL, not an assignment. Proved from the SQL rather than from a
    // fake's row, because the fake does not implement IFNULL and the
    // database is the thing being relied on here.
    const ack = SOURCE.slice(SOURCE.indexOf('router.post("/:id/acknowledge"'));
    const update = ack.slice(ack.indexOf("UPDATE escalation"), ack.indexOf("WHERE escalation_id"));
    assert.ok(!/owner_emp_id = \?/.test(update),
        "acknowledging assigns the owner outright and would take one off somebody");
});

test("taking it on is written to the timeline, not done silently", async () => {
    await withApp(async (base) => {
        await as(base, "admin", "POST", "/1/acknowledge");
        const events = sent("INSERT INTO escalation_event");
        const kinds = events.map((e) => e.params[1]);
        assert.ok(kinds.includes("acknowledged"), "no acknowledgement event");
        assert.ok(kinds.includes("owner_set"), "the owner changed with nothing in the timeline");

        const owner = events.find((e) => e.params[1] === "owner_set");
        const detail = JSON.parse(owner.params[4]);
        assert.equal(detail.owner, "TEST_ADMIN");
        assert.equal(detail.with_acknowledgement, true);
    });
});

// ── The toast ────────────────────────────────────────────────────────────

test("the socket payload carries the reference and nothing anybody typed", () => {
    // The toast pops up over whatever is on screen, in whatever room that
    // screen is in. Same rule as the email: the reference, not the title.
    const start = SOURCE.indexOf("const payload = {");
    const payload = SOURCE.slice(start, SOURCE.indexOf("};", start));
    assert.ok(!/title/.test(payload), "the socket payload carries the title");
    assert.ok(!/resolution/.test(payload), "the socket payload carries the resolution");
    assert.match(payload, /reference:/);
    assert.match(payload, /raised_by_key:/,
        "without the raiser, a toast pops at the person who just raised it");
});

// ── A client must not even learn that an internal note exists ───────────
//
// The note BODIES were kept from clients from the start, and the test
// above proves it. The timeline line was not: "Pavithran V V added an
// internal note" appeared on the client's own card on 21 December, which
// tells them exactly the thing the frozen F2 screen says they must never
// be told.

test("a client's timeline carries no sign that an internal note was written", async () => {
    await withApp(async (base) => {
        await as(base, "client", "GET", "/1");
        const read = sent("FROM escalation_event")[0];
        assert.ok(read, "the timeline was not read at all");
        assert.match(read.sql, /kind <> 'note_added'/,
            "a client's timeline query would return the note events");
    });
});

test("an employee's timeline still holds the note events", async () => {
    await withApp(async (base) => {
        await as(base, "emp1", "GET", "/1");
        const read = sent("FROM escalation_event")[0];
        assert.ok(!/note_added/.test(read.sql),
            "the note events were filtered out of an employee's own timeline");
    });
});

test("the filter is on who is asking, never on anything in the request", () => {
    const at = SOURCE.indexOf("const hideNotes");
    assert.ok(at > 0, "the filter is gone");
    const line = SOURCE.slice(at, SOURCE.indexOf("\n", at));
    assert.match(line, /req\.actor\.kind/);
    assert.ok(!/req\.(body|query|params)/.test(line),
        "the timeline filter reads something the caller can set");
});

test("the one conditional fragment in a query is two fixed strings, not a value", () => {
    const at = SOURCE.indexOf("${hideNotes ?");
    assert.ok(at > 0, "the fragment is gone, so this guard is stale");
    const fragment = SOURCE.slice(at, SOURCE.indexOf("}", at) + 1);
    // Both arms are quoted literals. No variable, no concatenation.
    assert.match(fragment, /\$\{hideNotes \? "[^"$]*" : ""\}/,
        `the conditional SQL fragment is not two plain literals: ${fragment}`);
});
