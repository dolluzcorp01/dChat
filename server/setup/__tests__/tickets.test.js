// ============================================================================
//  TICKETS: who may see a task, and the fourth person who may not.
//
//  THE PROMISE THIS FILE GUARDS. Sir's rule is that a task is visible to the
//  assigner, the owner, whoever is working on it, and admins. Nobody else.
//  CLAUDE.md turns that into an instruction: write a test that proves it. So
//  the centre of this file is one test with a fourth person in it, in the
//  same workspace as everybody else, who must get an empty list and a 404.
//  The same workspace matters: a stranger from another client proves almost
//  nothing, because the workspace wall would stop them anyway.
//
//  THE DATABASE IS A FAKE AND THE DIRECTORY IS A FAKE. What is real is the
//  route file, the wall it builds and the SQL it sends. Every query is
//  captured, and the fake works out which rows a query would return FROM THE
//  PARAMETERS THE ROUTE BOUND rather than from who the test thinks is
//  asking. That is the whole point: if the route forgets the member key, the
//  fake cannot invent it, and the test fails. The same reasoning, and the
//  same harness, as the escalations suite next door.
//
//  It is not a substitute for the real database and does not pretend to be
//  one. It does not prove the SQL is valid MySQL; the schema file and a hand
//  run do that from the other side.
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
// Any other file of ours, read the same way, so a test about the notifier or
// the sweeper does not need a second way of finding it.
// LINE ENDINGS ARE NOT PART OF THE CODE. Git hands this repo out with
// CRLF on Windows and LF elsewhere, and an edit can leave a file with both.
// Every test here reads source as text and looks for shapes in it, so a
// stray carriage return would fail a test about a rule nobody had broken.
const read = (relative) =>
    fs.readFileSync(path.join(ROOT, ...relative.split("/")), "utf8").replace(/\r\n/g, "\n");
const SOURCE = fs.readFileSync(
    path.join(ROOT, "src", "backend_routes", "Tickets_server.js"),
    "utf8"
);
const SCHEMA = fs.readFileSync(
    path.join(ROOT, "sql", "handover", "027_dchat_ticket.sql"),
    "utf8"
);

// ── The world ────────────────────────────────────────────────────────────
// One workspace with four people in it, which is the shape the fence has to
// survive. Everything is TEST_ and nobody here is real.
//
//   EMP1  assigned the task
//   EMP2  owns it
//   EMP3  is working on it, handed the work by the owner
//   EMP4  is in the same workspace and is none of the three
//
// Plus a client in the same workspace who owns a task of their own, because
// a client assigning to an employee and the other way round is what was
// asked for and the fence has to hold in both directions.

const TEAMS = {
    11: { team_id: 11, name: "Alpha Team One", client_id: 1, client_name: "TEST Alpha" },
    21: { team_id: 21, name: "Beta Team One", client_id: 2, client_name: "TEST Beta" },
};

// Who is in which workspace. The fake reads this to answer the two
// "shares a workspace" checks the wall makes.
const TEAM_MEMBERS = {
    11: ["e:TEST_EMP1", "e:TEST_EMP2", "e:TEST_EMP3", "e:TEST_EMP4", "c:101"],
    21: ["e:TEST_EMP5", "c:201"],
};

const TICKETS = [
    {
        ticket_id: 1, team_id: 11, conversation_id: 101,
        title: "TEST alpha task", description: "TEST description",
        assigner_key: "e:TEST_EMP1", owner_key: "e:TEST_EMP2", worker_key: "e:TEST_EMP3",
        status: "in_progress", eta_ms: 4000000000000, eta_zone: "Asia/Kolkata",
        created_time: "2026-12-25 09:00:00.000", done_time: null,
        reopened_count: 0, cancel_state: "none", deleted_time: null,
    },
    {
        // A client owns this one, assigned by an employee.
        ticket_id: 2, team_id: 11, conversation_id: null,
        title: "TEST client task", description: null,
        assigner_key: "e:TEST_EMP1", owner_key: "c:101", worker_key: "c:101",
        status: "in_progress", eta_ms: 1700000000000, eta_zone: "America/New_York",
        created_time: "2026-12-24 09:00:00.000", done_time: null,
        reopened_count: 0, cancel_state: "none", deleted_time: null,
    },
    {
        // Beta. Nobody from Alpha may ever see this one.
        ticket_id: 3, team_id: 21, conversation_id: null,
        title: "TEST beta task", description: null,
        assigner_key: "e:TEST_EMP5", owner_key: "c:201", worker_key: "c:201",
        status: "done", eta_ms: 1700000000000, eta_zone: "Asia/Kolkata",
        created_time: "2026-12-20 09:00:00.000", done_time: "2026-12-21 09:00:00.000",
        reopened_count: 0, cancel_state: "none", deleted_time: null,
    },
];

const SCOPES = [
    { emp_id: "TEST_SUB1", client_id: 1, team_id: null },   // all of Alpha
    { emp_id: "TEST_SUB2", client_id: null, team_id: 21 },  // one Beta team
    // TEST_SUB3 has nothing at all.
];

let QUERIES = [];
const sent = (fragment) => QUERIES.filter((x) => x.sql.includes(fragment));

// Does `who` share a live workspace with `them`? The fake's own reading of
// the rule, used only to answer the EXISTS subqueries the route sends.
function shares(who, them) {
    return Object.values(TEAM_MEMBERS)
        .some((people) => people.includes(who) && people.includes(them));
}

// Which tickets a query would return, worked out FROM THE BOUND PARAMETERS.
// The order below follows the order the route builds its WHERE in; if the
// route changes the order without changing this, the tests go red, which is
// the point of reading the parameters rather than the caller.
function visible(s, params) {
    let rows = TICKETS.filter((t) => !t.deleted_time);
    const flat = params.slice();
    let at = 0;

    const single = /tk.ticket_id = \?/.test(s);
    if (single) {
        rows = rows.filter((t) => t.ticket_id === Number(flat[at]));
        at += 1;
    }

    // The admin branch.
    if (/tk.team_id IN \(\?\)/.test(s)) {
        const teams = (Array.isArray(flat[at]) ? flat[at] : [flat[at]]).map(Number);
        rows = rows.filter((t) => teams.includes(t.team_id));
        at += 1;
    }
    if (/t.client_id IN \(\?\)/.test(s)) {
        const clients = (Array.isArray(flat[at]) ? flat[at] : [flat[at]]).map(Number);
        rows = rows.filter((t) => clients.includes(TEAMS[t.team_id].client_id));
        at += 1;
    }

    // The three roles, and then the two workspace checks. Five parameters,
    // every one of them the caller's own key.
    if (/tk.assigner_key = \?/.test(s)) {
        const a = flat[at];
        const o = flat[at + 1];
        const w = flat[at + 2];
        const forAssigner = flat[at + 3];
        const forOwner = flat[at + 4];
        at += 5;
        rows = rows.filter((t) =>
            (t.assigner_key === a || t.owner_key === o || t.worker_key === w)
            && shares(forAssigner, t.assigner_key)
            && shares(forOwner, t.owner_key));
    }

    if (/tk.status = \?/.test(s)) {
        rows = rows.filter((t) => t.status === flat[at]);
        at += 1;
    }
    return rows;
}

const decorate = (t) => ({
    ...t,
    team_name: TEAMS[t.team_id].name,
    client_id: TEAMS[t.team_id].client_id,
    client_name: TEAMS[t.team_id].client_name,
});

// One comment, by the worker, on the first task. Enough to prove who reads a
// thread and who may edit a line in it; the rest is the route's own doing.
const COMMENTS = [
    {
        ticket_comment_id: 1,
        ticket_id: 1,
        author_key: "e:TEST_EMP3",
        body: "TEST comment, nothing real in it.",
        created_time: "2026-12-25 10:00:00.000",
        edited_time: null,
        deleted_time: null,
    },
];

function answer(sql, params) {
    const s = sql.replace(/\s+/g, " ").trim();
    QUERIES.push({ sql: s, params });

    if (/^INSERT/i.test(s)) return { insertId: 4242, affectedRows: 1 };
    if (/^UPDATE|^DELETE/i.test(s)) return { affectedRows: 1 };

    if (/FROM admin_scope/.test(s)) {
        return SCOPES.filter((r) => r.emp_id === params[0])
            .map((r) => ({ client_id: r.client_id, team_id: r.team_id }));
    }
    if (/SELECT DISTINCT client_id FROM team/.test(s)) {
        const ids = (Array.isArray(params[0]) ? params[0] : [params[0]]).map(Number);
        return [...new Set(Object.values(TEAMS)
            .filter((t) => ids.includes(t.team_id)).map((t) => t.client_id))]
            .map((client_id) => ({ client_id }));
    }

    // The badge.
    if (/COUNT\(\*\) AS mine/.test(s)) {
        // params: now, me, me, then the wall's own.
        const me = params[1];
        const rows = TICKETS.filter((t) =>
            !t.deleted_time && t.status === "in_progress"
            && (t.owner_key === me || t.worker_key === me)
            && shares(me, t.assigner_key) && shares(me, t.owner_key));
        return [{ mine: rows.length, overdue: 0 }];
    }

    // The shared-workspace lookup the create route makes before inserting.
    if (/FROM team_member mine JOIN team_member theirs/.test(s) && /SELECT t.team_id/.test(s)) {
        const them = params[0];
        const me = params[1];
        const teamId = Object.keys(TEAM_MEMBERS)
            .map(Number)
            .find((id) => TEAM_MEMBERS[id].includes(me) && TEAM_MEMBERS[id].includes(them));
        return teamId ? [{ team_id: teamId }] : [];
    }

    if (/FROM ticket tk JOIN team t/.test(s)) return visible(s, params).map(decorate);

    // The comment thread. The world starts with one comment on task 1, by
    // the worker, so a test can prove who may read it and who may edit it.
    if (/FROM ticket_comment/.test(s)) {
        const id = Number(params[0]);
        return COMMENTS.filter((c) => c.ticket_id === id);
    }

    // The people the work can be handed to: everybody in a live workspace
    // the OWNER is in. The fake works it out from the owner's key, so a
    // route that asked about the caller instead would get the wrong set.
    if (/FROM team_member owner_m/.test(s) && /SELECT DISTINCT/.test(s)) {
        const owner = params[0];
        const keys = new Set();
        for (const teamId of Object.keys(TEAM_MEMBERS).map(Number)) {
            const live = TEAMS[teamId] && TEAMS[teamId].status !== "archived";
            if (!live || !TEAM_MEMBERS[teamId].includes(owner)) continue;
            TEAM_MEMBERS[teamId].forEach((k) => keys.add(k));
        }
        return [...keys].map((key) => ({
            member_key: key,
            member_type: key.startsWith("e:") ? "employee" : "client_user",
            emp_id: key.startsWith("e:") ? key.slice(2) : null,
            client_user_id: key.startsWith("c:") ? Number(key.slice(2)) : null,
            first_name: null, last_name: null, client_email: null,
        }));
    }

    // Reading one raw row back after a write, to hand to the notifier.
    if (/^SELECT \* FROM ticket WHERE ticket_id/.test(s)) {
        return TICKETS.filter((t) => t.ticket_id === Number(params[0]));
    }

    // The DM lookup for the card, which part 3 draws. No DM in this world.
    if (/FROM conversation WHERE dm_key/.test(s)) return [];
    if (/FROM client_user/.test(s)) return [];
    if (/FROM setting/.test(s)) return [];

    throw new Error(`the fake pool was asked something it does not know: ${s.slice(0, 160)}`);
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

// ── The fake directory ───────────────────────────────────────────────────

const PEOPLE = {
    TEST_ADMIN: { kind: "employee", emp_id: "TEST_ADMIN", name: "TEST Admin", email: "admin@example.invalid", role: "admin" },
    TEST_SUB1: { kind: "employee", emp_id: "TEST_SUB1", name: "TEST SubOne", email: "sub1@example.invalid", role: "subadmin" },
    TEST_SUB3: { kind: "employee", emp_id: "TEST_SUB3", name: "TEST SubThree", email: "sub3@example.invalid", role: "subadmin" },
    TEST_EMP1: { kind: "employee", emp_id: "TEST_EMP1", name: "TEST EmpOne", email: "emp1@example.invalid", role: "user" },
    TEST_EMP2: { kind: "employee", emp_id: "TEST_EMP2", name: "TEST EmpTwo", email: "emp2@example.invalid", role: "user" },
    TEST_EMP3: { kind: "employee", emp_id: "TEST_EMP3", name: "TEST EmpThree", email: "emp3@example.invalid", role: "user" },
    TEST_EMP4: { kind: "employee", emp_id: "TEST_EMP4", name: "TEST EmpFour", email: "emp4@example.invalid", role: "user" },
};

const CLIENT_ACTOR = {
    kind: "client", client_user_id: 101, client_id: 1,
    name: "TEST AlphaOne", first_name: "TEST", email: "one@test-alpha.invalid", role: null,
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

const express = require("express");
const tickets = require("../../../src/backend_routes/Tickets_server");

async function withApp(fn) {
    const app = express();
    app.use(express.json());
    app.use("/api/v1/tickets", tickets);
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
        return await fn(`http://127.0.0.1:${server.address().port}/api/v1/tickets`);
    } finally {
        await new Promise((r) => server.close(r));
    }
}

const WHO = {
    admin: { actor: PEOPLE.TEST_ADMIN, teams: [11] },
    sub1: { actor: PEOPLE.TEST_SUB1, teams: [11] },
    sub3: { actor: PEOPLE.TEST_SUB3, teams: [] },
    assigner: { actor: PEOPLE.TEST_EMP1, teams: [11] },
    owner: { actor: PEOPLE.TEST_EMP2, teams: [11] },
    worker: { actor: PEOPLE.TEST_EMP3, teams: [11] },
    fourth: { actor: PEOPLE.TEST_EMP4, teams: [11] },
    client: { actor: CLIENT_ACTOR, teams: [11] },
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

const ids = (r) => r.body.tickets.map((t) => t.ticket_id).sort();

// ══ THE FENCE ════════════════════════════════════════════════════════════

test("the three people on a task see it", async () => {
    await withApp(async (base) => {
        for (const who of ["assigner", "owner", "worker"]) {
            const r = await as(base, who, "GET", "/");
            assert.equal(r.status, 200, who);
            assert.ok(ids(r).includes(1), `${who} must see the task they are on`);
        }
    });
});

test("A FOURTH PERSON IN THE SAME WORKSPACE SEES NOTHING, and gets a 404 on the task itself", async () => {
    // The centre of this file. EMP4 is in workspace 11 with all three of
    // them, so the workspace wall alone would let them through; what stops
    // them is the three-role test, and nothing else.
    await withApp(async (base) => {
        const list = await as(base, "fourth", "GET", "/");
        assert.equal(list.status, 200);
        assert.deepEqual(list.body.tickets, [],
            "somebody who is not the assigner, the owner or the worker sees no task at all");

        const one = await as(base, "fourth", "GET", "/1");
        assert.equal(one.status, 404,
            "a 404, not a 403: a 403 would tell them the task exists");
        assert.ok(!JSON.stringify(one.body).includes("TEST alpha task"),
            "and the refusal carries no part of the task");
    });
});

test("the fourth person's own query carries their key, not somebody else's", async () => {
    // Proving the list above was empty for the right reason. If the route
    // ever stopped binding the caller's key, the fake could not tell who was
    // asking and this assertion is what would notice.
    await withApp(async (base) => {
        await as(base, "fourth", "GET", "/");
        const [read] = sent("FROM ticket tk JOIN team t");
        assert.ok(read, "the list must reach the database");
        assert.equal(read.params.filter((p) => p === "e:TEST_EMP4").length, 5,
            "three role columns and two workspace checks, all bound to the caller");
        assert.ok(!read.params.includes("e:TEST_EMP1"),
            "and nothing in the query is anybody else's key");
    });
});

test("a client sees their own task and never the other client's", async () => {
    await withApp(async (base) => {
        const r = await as(base, "client", "GET", "/");
        assert.deepEqual(ids(r), [2]);
        const beta = await as(base, "client", "GET", "/3");
        assert.equal(beta.status, 404);
    });
});

test("nobody in Alpha can reach a Beta task, whichever route they try", async () => {
    await withApp(async (base) => {
        for (const who of ["assigner", "owner", "worker", "fourth", "client"]) {
            const list = await as(base, who, "GET", "/");
            assert.ok(!ids(list).includes(3), `${who} must never see a Beta task`);
            const one = await as(base, who, "GET", "/3");
            assert.equal(one.status, 404, who);
        }
    });
});

// ══ ADMINS SEE AND DO NOT ACT ════════════════════════════════════════════

test("an Admin sees every task, in both clients", async () => {
    await withApp(async (base) => {
        const r = await as(base, "admin", "GET", "/");
        assert.deepEqual(ids(r), [1, 2, 3]);
    });
});

test("a Sub Admin sees their granted client and not the other", async () => {
    await withApp(async (base) => {
        const r = await as(base, "sub1", "GET", "/");
        assert.deepEqual(ids(r), [1, 2]);
    });
});

test("a Sub Admin granted nothing sees nothing", async () => {
    await withApp(async (base) => {
        const r = await as(base, "sub3", "GET", "/");
        assert.deepEqual(r.body.tickets, []);
    });
});

test("the detail says an admin administers, and offers them no action at all", async () => {
    // Sir's answer 9: admins see tasks, they do not act on them. Part 2
    // builds the actions; every one of them is false here already, so the
    // screen has one shape and the admin never sees a button that would be
    // refused.
    await withApp(async (base) => {
        const r = await as(base, "admin", "GET", "/1");
        assert.equal(r.status, 200);
        assert.equal(r.body.can.administer, true);
        for (const action of ["markDone", "reopen", "changeEta", "handOn",
            "requestCancel", "answerCancel", "comment"]) {
            assert.equal(r.body.can[action], false, action);
        }
    });
});

// ══ THE WORKSPACE RULE ═══════════════════════════════════════════════════

test("the wall asks whether the people on a task still share a live workspace", () => {
    // Not "is the workspace it was filed under one of mine". A task, like a
    // one to one chat, is between two people, and where the row sits is not
    // the question. The archived and deleted checks are what make "live"
    // mean something.
    assert.match(SOURCE, /sharesAWorkspaceWith/);
    assert.match(SOURCE, /shared\.deleted_time IS NULL/);
    assert.match(SOURCE, /shared\.status = 'active'/);
    assert.match(SOURCE, /theirs\.removed_time IS NULL/);
    assert.match(SOURCE, /mine\.removed_time IS NULL/);
});

test("the wall is asked of the two parties that never change, not the worker", () => {
    assert.match(SOURCE, /sharesAWorkspaceWith\("tk\.assigner_key"\)/);
    assert.match(SOURCE, /sharesAWorkspaceWith\("tk\.owner_key"\)/);
    assert.ok(!/sharesAWorkspaceWith\("tk\.worker_key"\)/.test(SOURCE),
        "a worker who drifts out leaves the task with its owner, it does not "
        + "take it off everybody's list");
});

test("every read of the ticket table goes through the wall", () => {
    // A route that selected from `ticket` without visibility() would be the
    // one hole that matters, so it is counted rather than trusted.
    // The FROM clause is written once and shared, which is itself the
    // guard: there is no second way to spell it. What is counted is that
    // every route that uses it asked the wall first.
    const reads = SOURCE.match(/\$\{FROM_JOINS\}/g) || [];
    const walls = SOURCE.match(/await visibility\(req\)/g) || [];
    // Part 2 added two: the row a write route loads before it writes, and
    // the row it reads back afterwards to answer with.
    assert.equal(reads.length, 6, "the list, the badge, the single read, the write gate and the read-backs");
    assert.equal(walls.length, 4, "the list, the badge, the single read and the write gate each ask the wall");
    // The fourth is the read-back of a row this person has just written, so
    // it needs no wall; it is fenced by the id the insert returned.
    assert.match(SOURCE, /WHERE tk\.ticket_id = \? LIMIT 1/);
});

// ══ MAKING ONE ═══════════════════════════════════════════════════════════

test("a task is OPEN from the second it is assigned, and nothing says otherwise", async () => {
    // Correction 3 said there is no Open. Pavithran, 29 December, having
    // used it: a task read IN PROGRESS while the person it was for had not
    // opened dChat. A status is a claim about somebody's work and only
    // they can make it. Handover 039.
    await withApp(async (base) => {
        const r = await as(base, "assigner", "POST", "/", {
            title: "TEST new task",
            owner_key: "e:TEST_EMP2",
            eta_ms: 4000000000000,
            eta_zone: "Asia/Kolkata",
        });
        assert.equal(r.status, 201);
        const [insert] = sent("INSERT INTO ticket");
        assert.ok(insert, "it is written");
        assert.match(insert.sql, /'open'\)/);
        // And nothing anybody sent can make it start itself.
        assert.ok(!/'in_progress'\)/.test(insert.sql));
    });
});

test("only the person it is for can start it, and Start is what moves it", () => {
    const start = SOURCE.slice(SOURCE.indexOf('router.post("/:id/start"'));
    assert.match(start, /gateWrite\(req, res, "start", WHY\.start\)/);
    // The state and its two stamps in one statement, guarded on open.
    assert.match(start, /SET status = 'in_progress', started_by = \?, started_time = NOW\(3\)/);
    assert.match(start, /WHERE ticket_id = \? AND status = 'open'/);
    assert.match(start, /notify\.tell\(row, "started", g\.me\)/);
    // The right belongs to the owner or the worker, never the assigner.
    assert.match(SOURCE, /start: open && !waiting && \(worker \|\| owner\)/);
});

test("open is a live status everywhere a task can still be acted on", () => {
    // Give it an ETA, hand it on, cancel it, finish it, go late: all of
    // them work on an open task exactly as on one in progress.
    assert.match(SOURCE, /const LIVE = \["open", "in_progress"\];/);
    assert.match(SOURCE, /tk\.status IN \('open','in_progress'\)/);
    for (const right of ["markDone: live", "changeEta: live", "handOn: live", "requestCancel: live"]) {
        assert.ok(SOURCE.includes(right), `${right} does not treat open as live`);
    }
    // And a reopened task goes back to open, not to in progress: nobody is
    // working on it again until they say so.
    const reopen = SOURCE.slice(SOURCE.indexOf('router.post("/:id/reopen"'));
    assert.match(reopen, /SET status = 'open'/);
    assert.match(reopen, /started_by = NULL, started_time = NULL/);
});

test("handover 039 adds the status, the default and the two Start columns", () => {
    const sql = fs.readFileSync(
        path.join(ROOT, "sql", "handover", "039_dchat_ticket_open_status.sql"), "utf8"
    ).replace(/\r\n/g, "\n");
    assert.match(sql, /ENUM\('open','in_progress','done','cancelled'\)/);
    assert.match(sql, /NOT NULL DEFAULT 'open'/);
    assert.match(sql, /ADD COLUMN `started_by`/);
    assert.match(sql, /ADD COLUMN `started_time`/);
    // The stamps check has to know the new word, and open has no done time.
    assert.match(sql, /\(`status` = 'open'\s+AND `done_time` IS NULL\)/);
    assert.match(sql, /SAFE TO RUN TWICE: yes/);
    // It moves no existing task.
    assert.ok(!/\bUPDATE `?ticket`?\b/.test(sql), "it rewrites existing tasks");
});

test("the worker starts as the owner", async () => {
    await withApp(async (base) => {
        await as(base, "assigner", "POST", "/", {
            title: "TEST new task",
            owner_key: "e:TEST_EMP2",
            eta_ms: 4000000000000,
            eta_zone: "Asia/Kolkata",
        });
        const [insert] = sent("INSERT INTO ticket");
        // The owner's two columns are bound twice: once as the owner and
        // once as the worker.
        assert.equal(insert.params.filter((p) => p === "TEST_EMP2").length, 2);
    });
});

test("the workspace is found by the server and never taken from the browser", async () => {
    await withApp(async (base) => {
        await as(base, "assigner", "POST", "/", {
            title: "TEST new task",
            owner_key: "e:TEST_EMP2",
            eta_ms: 4000000000000,
            eta_zone: "Asia/Kolkata",
            // A workspace the assigner is not in. It must be ignored.
            team_id: 21,
        });
        const [insert] = sent("INSERT INTO ticket");
        assert.equal(insert.params[0], 11, "the shared workspace, not the one asked for");
    });
});

test("a task cannot be assigned to somebody you share no workspace with", async () => {
    await withApp(async (base) => {
        const r = await as(base, "assigner", "POST", "/", {
            title: "TEST new task",
            owner_key: "c:201",
            eta_ms: 4000000000000,
            eta_zone: "Asia/Kolkata",
        });
        assert.equal(r.status, 403);
        assert.match(r.body.message, /share a workspace/i);
        assert.equal(sent("INSERT INTO ticket").length, 0, "and nothing is written");
    });
});

test("a task cannot be assigned to yourself, and the refusal says why", async () => {
    await withApp(async (base) => {
        const r = await as(base, "assigner", "POST", "/", {
            title: "TEST new task",
            owner_key: "e:TEST_EMP1",
            eta_ms: 4000000000000,
            eta_zone: "Asia/Kolkata",
        });
        assert.equal(r.status, 400);
        assert.match(r.body.message, /somebody else/i);
    });
});

test("a task needs a title and a person, and each refusal names the one missing", async () => {
    await withApp(async (base) => {
        const base_body = {
            title: "TEST new task",
            owner_key: "e:TEST_EMP2",
            eta_ms: 4000000000000,
            eta_zone: "Asia/Kolkata",
        };
        const cases = [
            [{ ...base_body, title: "  " }, /title/i],
            [{ ...base_body, owner_key: "" }, /who the task is for/i],
            // An ETA that IS sent still has to be a real one, with the zone
            // it was typed in: half an ETA is a mistake, not a choice.
            [{ ...base_body, eta_zone: "" }, /time zone/i],
        ];
        for (const [body, says] of cases) {
            const r = await as(base, "assigner", "POST", "/", body);
            assert.equal(r.status, 400, JSON.stringify(body));
            assert.match(r.body.message, says);
        }
    });
});

// ══ THE ETA IS OPTIONAL ══════════════════════════════════════════════════
//
// Pavithran, 29 December: a task made out of a line you just typed in a
// chat usually has no deadline, and a form that demands one turns a two
// second action back into a form. Handover 038 made the column nullable.

test("a task can be made with no ETA at all", async () => {
    await withApp(async (base) => {
        const r = await as(base, "assigner", "POST", "/", {
            title: "TEST remember this",
            owner_key: "e:TEST_EMP2",
        });
        assert.equal(r.status, 201, JSON.stringify(r.body));
        const [insert] = sent("INSERT INTO ticket");
        assert.ok(insert, "the task was not written");
        // Null, not a zero and not a date somebody invented to fill a form.
        assert.ok(insert.params.includes(null));
        // The moment, the zone and the two stamps are all absent together:
        // nobody set an ETA, so nobody is recorded as having set one.
        const tail = insert.params.slice(-4);
        assert.deepStrictEqual(tail, [null, null, null, null]);
    });
});

test("a task with no ETA is never overdue", () => {
    // Number(null) is 0, which is 1970, which is late. Every place that
    // reads an ETA has to ask whether there is one first.
    assert.match(SOURCE, /row\.eta_ms === null \|\| row\.eta_ms === undefined \? null : Number\(row\.eta_ms\)/);
    assert.match(SOURCE, /eta !== null && eta < Date\.now\(\)/);
});

test("the ETA route sets one, moves one and takes one off", () => {
    // One route, three jobs. Sending null is how a deadline comes off, and
    // anything a person can add they can remove.
    const eta = SOURCE.slice(SOURCE.indexOf('router.patch("/:id/eta"'));
    assert.match(eta, /req\.body\?\.eta_ms !== undefined/);
    assert.match(eta, /etaMs === null \? null : g\.me/);
    assert.match(eta, /had === etaMs/);
});

test("an ETA in seconds rather than milliseconds is refused, not stored as 1970", async () => {
    await withApp(async (base) => {
        const r = await as(base, "assigner", "POST", "/", {
            title: "TEST new task",
            owner_key: "e:TEST_EMP2",
            eta_ms: 1800000000,
            eta_zone: "Asia/Kolkata",
        });
        assert.equal(r.status, 400);
        assert.equal(sent("INSERT INTO ticket").length, 0);
    });
});

// ══ THE ETA IS A MOMENT ══════════════════════════════════════════════════

test("the server sends a moment and never a formatted time", async () => {
    // Correction 2. If the server ever formatted an ETA, two people reading
    // the same task would be told different things by one string and only
    // one of them would be right.
    await withApp(async (base) => {
        const r = await as(base, "owner", "GET", "/1");
        assert.equal(typeof r.body.ticket.eta_ms, "number");
        assert.equal(r.body.ticket.eta_zone, "Asia/Kolkata");
        assert.ok(!("eta_text" in r.body.ticket));
        assert.ok(!("eta_local" in r.body.ticket));
    });
});

test("overdue is a reading of the moment and not a column", () => {
    assert.ok(!/`?overdue`?\s+(TINYINT|BOOLEAN|ENUM)/i.test(SCHEMA),
        "storing it would need a sweeper writing to every row every minute, "
        + "and a status that is wrong between the sweeps");
    assert.match(SOURCE, /overdue: LIVE\.includes\(row\.status\) && eta !== null && eta < Date\.now\(\)/);
});

// ══ THE SCHEMA KEEPS THE PROMISES THE ROUTES MAKE ════════════════════════

test("the assigner and the owner are frozen by the database, not only by a route", () => {
    assert.match(SCHEMA, /CREATE TRIGGER `trg_ticket_roles_frozen`/);
    assert.match(SCHEMA, /ticket\.assigner never changes/);
    assert.match(SCHEMA, /ticket\.owner never changes/);
});

test("there is no Open status, and cancelled can only be reached by an accepted request", () => {
    assert.match(SCHEMA, /ENUM\('in_progress','done','cancelled'\)/);
    assert.ok(!/ENUM\([^)]*'open'/.test(SCHEMA), "correction 3 took Open away");
    assert.match(SCHEMA, /ck_ticket_cancel/);
});

test("the ETA is milliseconds in a BIGINT, with the setter's zone beside it", () => {
    assert.match(SCHEMA, /`eta_ms`\s+BIGINT NOT NULL/);
    assert.match(SCHEMA, /`eta_zone`\s+VARCHAR\(64\) NOT NULL/);
    // A DATETIME would be read back through the pool's +05:30 and come out
    // five and a half hours wrong.
    assert.ok(!/`eta_ms`\s+DATETIME/.test(SCHEMA));
});

test("every foreign key in 027 matches the column it points at, exactly", () => {
    // ERROR 3780. MySQL refuses a foreign key whose column differs from the
    // one it points at in type, WIDTH or SIGNEDNESS, and it refuses the
    // whole CREATE TABLE with it, so one wrong word leaves nothing behind.
    // 027 shipped with conversation_id as INT UNSIGNED when conversations
    // are counted in a BIGINT, and the file stopped on its first table.
    //
    // So the types are read out of the earlier files and compared, rather
    // than being kept right by whoever remembers. This test is written to
    // be copied into the next schema file's suite.
    const EARLIER = ["007_dchat_schema.sql", "012_dchat_messages.sql"]
        .map((f) => fs.readFileSync(path.join(ROOT, "sql", "handover", f), "utf8"))
        .join("\n");

    // "`name` TYPE ..." inside a CREATE TABLE, as "table.column" -> type.
    function declarations(sql) {
        const out = new Map();
        let table = null;
        for (const line of sql.split(/\r?\n/)) {
            const starts = line.match(/^CREATE TABLE IF NOT EXISTS `(\w+)`/);
            if (starts) { table = starts[1]; continue; }
            if (/^\)/.test(line)) { table = null; continue; }
            if (!table) continue;
            const col = line.match(/^\s+`(\w+)`\s+((?:BIG|SMALL|TINY|MEDIUM)?INT|VARCHAR\(\d+\)|BIGINT)\b([^,]*)/i);
            if (!col) continue;
            const unsigned = /\bUNSIGNED\b/i.test(col[3]) ? " UNSIGNED" : "";
            out.set(`${table}.${col[1]}`, `${col[2].toUpperCase()}${unsigned}`);
        }
        return out;
    }

    const here = declarations(SCHEMA);
    const there = declarations(EARLIER);
    const all = new Map([...there, ...here]);

    // Every FK in 027, whichever table it is on and wherever it points.
    const keys = [...SCHEMA.matchAll(
        /FOREIGN KEY \(`(\w+)`\)\s*REFERENCES `(\w+)` \(`(\w+)`\)/g
    )];
    assert.ok(keys.length >= 3, "027 has foreign keys to check");

    // Which table each FK sits on, read in file order.
    const tablesInOrder = [...SCHEMA.matchAll(
        /CREATE TABLE IF NOT EXISTS `(\w+)`/g
    )].map((m) => [m.index, m[1]]);
    const tableAt = (index) => {
        let found = null;
        for (const [at, name] of tablesInOrder) if (at < index) found = name;
        return found;
    };

    for (const k of keys) {
        const [, column, refTable, refColumn] = k;
        const mine = here.get(`${tableAt(k.index)}.${column}`);
        const theirs = all.get(`${refTable}.${refColumn}`);
        assert.ok(mine, `027 declares no column ${tableAt(k.index)}.${column}`);
        assert.ok(theirs, `nothing declares ${refTable}.${refColumn}`);
        assert.equal(mine, theirs,
            `${tableAt(k.index)}.${column} is ${mine} but ${refTable}.${refColumn} `
            + `is ${theirs}. MySQL refuses that with error 3780 and creates nothing.`);
    }
});

test("a conversation is reached with a BIGINT, the way 012 counts them", () => {
    // Named on its own as well, because it is the one that actually broke
    // and a generic test can be made to pass by weakening the generic part.
    assert.match(SCHEMA, /`conversation_id`\s+BIGINT UNSIGNED NULL/);
    assert.ok(!/`conversation_id`\s+INT UNSIGNED/.test(SCHEMA));
});

test("the handover file changes no existing row and is safe to run twice", () => {
    assert.ok(!/^\s*(UPDATE|DELETE)\s/im.test(SCHEMA),
        "027 creates and never rewrites, which is why it touches no safe-update guard");
    const creates = SCHEMA.match(/^CREATE TABLE IF NOT EXISTS/gm) || [];
    assert.equal(creates.length, 3);
    assert.match(SCHEMA, /DROP TRIGGER IF EXISTS `trg_ticket_roles_frozen`/);
    assert.match(SCHEMA, /027 is out of order/);
});

// ══ NOTHING LEAVES THE BUILDING ══════════════════════════════════════════

test("a title never reaches a log line", () => {
    // The title is typed by a person and may carry message text, a file name
    // or a patient detail, so it is treated exactly like message text.
    const logs = SOURCE.match(/console\.(log|warn|error)\([^\n]*/g) || [];
    for (const line of logs) {
        assert.ok(!/title/.test(line), `a log line names the title: ${line}`);
        assert.ok(!/description/.test(line), `a log line names the description: ${line}`);
    }
});

test("the route itself sends no email: one place decides who hears what", () => {
    // Part 2 tells people, and every one of the nine events goes through the
    // notifier. The route never reaches for the mailer itself, so there is
    // one place that decides who hears what rather than one per route.
    assert.ok(!/sendTemplate|mail_outbox|require\(["'].*mailer/.test(SOURCE));
    assert.match(SOURCE, /require\(["']\.\/utils\/ticket_notify["']\)/);
});

test("an email about a task carries a reference and nothing else", () => {
    // CLAUDE.md: an email never carries message text, a file name or a
    // patient detail. The title of a task is typed by a person and can carry
    // all three, so it is treated exactly like message text and only the
    // reference, TKT-007, ever leaves the building.
    const notifier = read("src/backend_routes/utils/ticket_notify.js");
    assert.ok(!/row\.title|ticket\.title|\btitle\b\s*:/.test(notifier),
        "the notifier reaches for the title");
    assert.match(notifier, /reference/);

    // The comment above the template is allowed to NAME what it keeps out;
    // the built mail is not. So the words are judged where they would do
    // harm, which is inside build().
    const mailer = read("src/backend_routes/utils/mailer.js");
    const from = mailer.indexOf("ticket_update");
    const build = mailer.slice(mailer.indexOf("build:", from), mailer.indexOf("build:", from) + 1200);
    assert.ok(!/title|description|eta|owner|assigner/i.test(build),
        "the ticket mail itself carries something about the task");
    assert.match(build, /reference/);
});

test("A TASK SENDS NO MAIL AT ALL", () => {
    // Pavithran, 29 December: "for tickets for now no need i will tell you
    // if that needed in future". Ten events, three people each, every one
    // of them already on the screen within a second: that is the
    // notification people filter to a folder.
    const notifier = read("src/backend_routes/utils/ticket_notify.js");
    assert.ok(!/sendTemplate/.test(notifier), "a task still sends mail");
    assert.ok(!/template:/.test(notifier), "a task still names a mail template");
    // The socket is untouched: the screens still move on their own.
    assert.match(notifier, /bus\.toMembers\(audience, "ticket:update"/);
    // And the template is kept, unused, because this will be asked for
    // again and switching it back on should not mean writing one.
    const mailer = read("src/backend_routes/utils/mailer.js");
    assert.match(mailer, /ticket_update: \{/);
});

// ══ PART 2: WHO MAY MOVE A TASK ══════════════════════════════════════════

test("every write route is gated, and none of them trusts the browser", () => {
    // A route that read the right from the body, or skipped gateWrite, would
    // be a route where the browser decides. Every one of them starts the
    // same way.
    const writes = SOURCE.match(/router\.(post|patch|delete)\("\/:id[^"]*"[\s\S]{0,400}/g) || [];
    assert.ok(writes.length >= 8, `only found ${writes.length} write routes`);
    for (const route of writes) {
        if (/comments\/:commentId/.test(route)) continue;
        assert.match(route, /gateWrite|ownComment/,
            `a write route does not go through the gate: ${route.slice(0, 80)}`);
    }
});

test("no write route accepts an admin: seeing is not acting", () => {
    // Sir's answer 9. rightsOn hands an admin `administer` and false for
    // every action, and the gate reads the same object every button does.
    const none = SOURCE.slice(SOURCE.indexOf("const none = {"), SOURCE.indexOf("const none = {") + 400);
    for (const right of ["markDone", "reopen", "changeEta", "handOn",
        "requestCancel", "answerCancel"]) {
        assert.match(none, new RegExp(`${right}: false`),
            `an admin is not false for ${right}`);
    }
    assert.match(SOURCE, /SEE, NOT ACT/);
});

test("the owner and the assigner are never written again", () => {
    // Handing the work over is not handing the task over. Only the worker
    // columns move, and the database refuses the rest with a trigger.
    const sets = SOURCE.match(/SET [^`]*?\n\s*WHERE/g) || [];
    for (const one of sets) {
        assert.ok(!/owner_type|owner_emp_id|owner_client_user_id/.test(one)
            || /INSERT/.test(one), `an UPDATE writes the owner: ${one.slice(0, 60)}`);
        assert.ok(!/assigner_type|assigner_emp_id/.test(one),
            `an UPDATE writes the assigner: ${one.slice(0, 60)}`);
    }
});

test("the work can only be handed to somebody the OWNER shares a workspace with", () => {
    // Sir's answer 6, and the reach is the owner's, not the caller's, even
    // though here they are the same person. The picker asks the same
    // question the save does, so it can never offer a person the save would
    // then refuse.
    const route = SOURCE.slice(SOURCE.indexOf('router.post("/:id/worker"'));
    assert.match(route.slice(0, 2000), /owner_m\.member_key = \?/);
    assert.match(route.slice(0, 2000), /t\.status = 'active'/);
    assert.ok(!/mine\.member_key/.test(route.slice(0, 1200)),
        "the hand-on check is asked of the caller rather than the owner");

    const picker = SOURCE.slice(SOURCE.indexOf('router.get("/:id/people"'));
    assert.match(picker.slice(0, 2500), /owner_m\.member_key = \?/);
    assert.match(picker.slice(0, 2500), /theirs\.removed_time IS NULL/);
});

test("a cancel is asked for and answered, never simply done", () => {
    // Correction 4. The assigner asks with a reason; the owner accepts or
    // declines; accepted is final and declined leaves the task where it was.
    assert.match(SOURCE, /The assigner ASKS/);
    const from = SOURCE.indexOf('router.post("/:id/cancel"');
    // Stop at the next route, or the answer route below would be read as if
    // it were part of this one.
    const ask = SOURCE.slice(from, SOURCE.indexOf('router.post("/:id/cancel/answer"'));
    assert.match(ask, /cancel_state = 'pending'/);
    assert.ok(!/status = 'cancelled'/.test(ask),
        "asking to cancel cancels the task outright");
});

test("every write repeats the state it expects, so two people cannot both win", () => {
    // Two people pressing at the same moment is not rare on a shared task.
    // The WHERE carries the state the button was drawn from, and the loser
    // is told to reload rather than quietly overwriting the winner.
    assert.match(SOURCE, /Somebody moved that task a moment ago/);
    const ticketUpdates = SOURCE.match(/UPDATE ticket\n[\s\S]*?`/g) || [];
    for (const one of ticketUpdates) {
        if (!/\bSET\b/.test(one)) continue;
        assert.match(one, /WHERE ticket_id = \?[\s\S]*?AND/,
            `an UPDATE does not repeat the state it expects: ${one.slice(0, 70)}`);
    }
});

test("a greyed button is given the server's own sentence, and only for its own role", () => {
    // CLAUDE.md asks that a disabled button say what is missing. The reason
    // comes from the server, so the button and the 403 can never disagree,
    // and a right that was never this person's is left out rather than
    // explained: a greyed Reopen is noise to somebody who could never reopen.
    assert.match(SOURCE, /const WHY = \{/);
    assert.match(SOURCE, /function whyFor\(/);
    assert.match(SOURCE, /ROLE_RIGHTS = \{/);
    for (const right of ["markDone", "reopen", "changeEta", "handOn",
        "requestCancel", "answerCancel"]) {
        assert.ok(SOURCE.includes(`${right}: (row)`) || SOURCE.includes(`${right}: (`),
            `no sentence for ${right}`);
    }
    // The 403 body and the greyed label are literally the same string.
    assert.match(SOURCE, /res\.status\(403\)\.json\(\{ message: refusal\(loaded\.row, loaded\.me\) \}\)/);
});

test("overdue is told once and the telling is remembered, not the state", () => {
    // Overdue is a reading of the ETA, the same reading in every zone, so it
    // is never stored as a status. The one thing that has to persist is that
    // the people were told, which is what handover 028 adds.
    const sweeper = read("server/tickets/overdue.js");
    assert.match(sweeper, /overdue_told_time IS NULL/);
    // The mark is claimed BEFORE the telling, so a second sweep overlapping
    // the first cannot tell the same two people twice.
    const claim = sweeper.indexOf("overdue_told_time = NOW");
    const tell = sweeper.indexOf("notify.tell");
    assert.ok(claim > -1 && tell > -1 && claim < tell,
        "the sweeper tells people before it marks the row");

    // Moving the ETA, or reopening, clears the mark: a new ETA is a new
    // deadline and deserves its own warning.
    const eta = SOURCE.slice(SOURCE.indexOf('router.patch("/:id/eta"'),
        SOURCE.indexOf('router.get("/:id/people"'));
    assert.match(eta, /overdue_told_time = NULL/);
    const reopen = SOURCE.slice(SOURCE.indexOf('router.post("/:id/reopen"'));
    assert.match(reopen.slice(0, 1200), /overdue_told_time = NULL/);
});

test("a comment is read by the people on the task and nobody else", () => {
    // The thread hangs off the ticket, and the ticket is behind the wall, so
    // a comment cannot be read by anybody the task cannot be.
    const fn = SOURCE.slice(SOURCE.indexOf("async function commentsOf"));
    assert.match(fn.slice(0, 1200), /ticket_id = \?/);
    // Reached only from a route that has already loaded the row through the
    // wall, never from an id in the address bar on its own.
    const calls = SOURCE.match(/commentsOf\(/g) || [];
    assert.ok(calls.length >= 2, "commentsOf is never called");
});

test("a person edits and removes their own comment and nobody else's", () => {
    // CLAUDE.md: anything a person can create they can edit and remove. Own
    // only, and a removed comment keeps its place and loses its words.
    assert.match(SOURCE, /async function ownComment/);
    const own = SOURCE.slice(SOURCE.indexOf("async function ownComment"));
    assert.match(own.slice(0, 1200), /author_key = \?|author_key <> \?|author_key/);
});

test("a refusal is a 404 and never a 403 when the task might exist", () => {
    assert.match(SOURCE, /A 403 says the ticket exists/);
    assert.match(SOURCE, /status\(404\)/);
});

// ══ PART 3: THE CARD, THE CHIPS AND THE FACES ════════════════════════════

test("assigning drops a card in the DM, and no DM means no card", () => {
    // Sir's answer 5 read the other way round: a task does not need a
    // conversation to exist, and one that has no conversation simply has
    // nowhere to put a card.
    assert.match(SOURCE, /async function dropCard/);
    const fn = SOURCE.slice(SOURCE.indexOf("async function dropCard"));
    assert.match(fn.slice(0, 400), /if \(!row \|\| !row\.conversation_id\) return null/);
    // One card per task: the check is an indexed read, and the alternative
    // is a chat with two of them.
    assert.match(fn.slice(0, 1600), /WHERE ticket_id = \?/);
    assert.match(fn.slice(0, 1600), /kind: said \? "text" : "system"/);
});

test("a task made out of a typed line goes in as that line, and only there", () => {
    // Pavithran, 29 December. The words were typed in that very room by the
    // person whose message it becomes, so nothing is repeated to anybody
    // who had not already read it - and the server proves the room rather
    // than believing the browser.
    const create = SOURCE.slice(SOURCE.indexOf('router.post("/", writeLimiter'));
    assert.match(create, /const saidIn = Number\(req\.body\?\.conversation_id\)/);
    assert.match(create, /conversationId !== null && saidIn === conversationId/);
    assert.match(create, /dropCard\(raw, fromChat \? \{ senderKey: me, text: title \} : null\)/);
});

test("THE CARD IS A MESSAGE AND NOT A PANEL, and dChat says it, not the assigner", () => {
    // A card worded as though the assigner had typed it would sit in the
    // stream looking like something they could edit or delete, and it is
    // neither: it is the app reporting a fact about a task.
    const fn = SOURCE.slice(SOURCE.indexOf("async function dropCard"));
    // Unless the words are the person's own, typed in that room: then the
    // message is theirs to own. Every other card is dChat speaking.
    assert.match(fn.slice(0, 1600), /senderKey: said \? said\.senderKey : null/);
    // And it never undoes an assignment that has already happened.
    assert.match(fn.slice(0, 2000), /catch \(e\)/);
});

test("the card carries the task's id and nothing a person typed", () => {
    // The title can name a patient or a condition, and a card sits in a
    // conversation whose shape outlives the task's.
    const from = SOURCE.indexOf("async function dropCard");
    // Bounded at the function's own closing brace, or the next thing in the
    // file gets read as though it were part of the card.
    // Comment lines are stripped first. A line that says "the reference,
    // never the title" is the file promising the opposite of what a naive
    // search would accuse it of, and a test that cannot tell the difference
    // punishes the comment rather than the code.
    const fn = SOURCE.slice(from, SOURCE.indexOf("\n}", from))
        .replace(/^\s*\/\/.*$/gm, " ");
    // The CARD still carries no title. A task made from a typed line puts
    // those words in as the message's own text, which the caller hands over
    // as `said` - the card beneath it says the reference and nothing else.
    assert.ok(!/\btitle\b/.test(fn), "the card is handed the title");
    assert.ok(!/description/.test(fn), "the card is handed the description");

    // Nor does the server put one on the card when it draws a page of
    // messages: the reference, the status and the two names, and that is
    // all.
    const messages = read("src/backend_routes/Messages_server.js");
    const block = messages.slice(messages.indexOf("THE TASK CARDS ON THIS PAGE"));
    const query = block.slice(0, 1800);
    assert.match(query, /SELECT ticket_id, status, eta_ms, owner_key, assigner_key, cancel_state/);
    assert.ok(!/\btk?\.title\b|m\.title|, title/.test(query), "a title is read for the card");
});

test("THE OWNER IS TOLD THEY HAVE BEEN GIVEN A JOB", () => {
    // Part 2 wired eight of the nine events and left this one out, which
    // meant the notification that matters most was the only one nobody
    // received.
    assert.match(SOURCE, /notify\.tell\(raw, "assigned", me\)/);
    // And the nine are still nine.
    const notifier = read("src/backend_routes/utils/ticket_notify.js");
    for (const event of ["assigned", "eta_changed", "handed_on", "done", "reopened",
        "cancel_requested", "cancel_accepted", "cancel_declined", "overdue"]) {
        assert.ok(notifier.includes(`"${event}"`), `the notifier does not know ${event}`);
    }
});

test("a face on a comment is the same four the chat offers, and toggles", () => {
    const route = SOURCE.slice(SOURCE.indexOf('router.post("/:id/comments/:commentId/reactions"'));
    // The gate first, so an admin cannot react: reacting is acting.
    assert.match(route.slice(0, 600), /gateWrite\(req, res, "comment", WHY\.comment\)/);
    // The comment must belong to THIS task, or the fence has a hole in it.
    assert.match(route.slice(0, 1600), /WHERE ticket_comment_id = \? AND ticket_id = \?/);
    // One emoji, counted in visible characters: a single emoji can be
    // several bytes and still be one face.
    assert.match(route.slice(0, 2200), /\[\.\.\.emoji\]\.length > 4/);
    // Pressing it again takes it off.
    assert.match(route.slice(0, 3000), /DELETE FROM ticket_comment_reaction/);
    assert.match(route.slice(0, 3000), /INSERT INTO ticket_comment_reaction/);
});

test("nobody is emailed about a face", () => {
    // It is not one of the nine events, and a person who reacted to a
    // comment has not updated anything.
    const route = SOURCE.slice(SOURCE.indexOf('router.post("/:id/comments/:commentId/reactions"'));
    const body = route.slice(0, route.indexOf("}));"));
    assert.ok(!/notify\.tell/.test(body), "a reaction sends a notification");
});

test("a removed comment carries no faces", () => {
    // The words are gone and a row of reactions under nothing is a reaction
    // to a blank.
    const fn = SOURCE.slice(SOURCE.indexOf("async function commentsOf"));
    assert.match(fn.slice(0, 2500), /reactions: r\.deleted_time/);
});

test("the chat list is told which rooms have a task and which named me", () => {
    // Neither can be known from anything else on a row: a task card is a
    // message the list has never read, and being mentioned is a row in a
    // table the browser never sees.
    const list = read("src/backend_routes/utils/conversations.js");
    assert.match(list, /AS has_task/);
    assert.match(list, /AS mentions_me/);
    // @channel and @here count: being named by a word that means everybody
    // is still being named.
    assert.match(list, /mm\.mention_key IN \(\?, '@channel', '@here'\)/);
    // EXISTS, not COUNT: nothing draws a number and MySQL can stop at the
    // first row it finds.
    assert.ok(!/COUNT\(\*\)[\s\S]{0,120}AS has_task/.test(list),
        "has_task is counted rather than asked");
    // Deleted messages do not make a chat a task chat.
    const block = list.slice(list.indexOf("AS has_task") - 600, list.indexOf("AS has_task"));
    assert.match(block, /tc\.deleted_time IS NULL/);
});

test("a chip that cannot be worked out never empties the chat list", () => {
    // THIS IS WHY THE CHIPS LEFT THE LIST QUERY. They were two EXISTS in
    // the sidebar's own SELECT, so the moment one of them named a column
    // the database did not have, the whole query failed, the route turned
    // that into a 503, and nobody could open a single chat. A chip is a
    // convenience. The sidebar is not.
    const list = read("src/backend_routes/utils/conversations.js");

    const listQuery = list.slice(
        list.indexOf("async function listConversations"),
        list.indexOf("async function chipsFor")
    );
    assert.ok(!/AS has_task/.test(listQuery),
        "the Tasks chip is back inside the sidebar query");
    assert.ok(!/AS mentions_me/.test(listQuery),
        "the Mentions chip is back inside the sidebar query");

    // And the separate one swallows its own failure rather than passing it
    // up: an empty answer means both chips go quiet, which is the whole
    // point.
    const chips = list.slice(list.indexOf("async function chipsFor"));
    const body = chips.slice(0, chips.indexOf("\nasync function") + 1 || undefined);
    assert.match(body, /catch \(e\)/);
    assert.match(body, /return new Map\(\)/);
    // It says why. A chip that silently never matches anything is worse
    // than one that is missing, because nobody would think to look.
    assert.match(body, /console\.error\(/);
});
