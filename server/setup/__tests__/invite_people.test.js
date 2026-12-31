// ============================================================================
//  "INVITE PEOPLE" MUST APPEAR FOR A CLIENT LEAD. Sir's F1 page 12.
//
//  WHAT WENT WRONG, 30 December. A client user at Al-Futtaim had "Can
//  invite" ticked in dAdmin's Teams and Mapping, and the room menu on
//  their team chat showed four items and no Invite people. A reload
//  changed nothing.
//
//  Nothing was wrong with the tick, the team chat or the person's address.
//  The route behind the panel read the invite-expiry setting with a query
//  it had written by hand, naming columns called `key` and `value`. The
//  settings table has setting_key and setting_value. MySQL answered
//  "unknown column", the route turned the failure into a 503, and the menu
//  reads may_invite off that answer: a failed call means no button. Every
//  test passed throughout, because every one of them was reading source
//  rather than asking the route.
//
//  SO THIS FILE ASKS THE ROUTE. A real Express app, the real router, and a
//  pool this file controls standing in for MySQL. Nothing connects to
//  anything: the point is to be able to make a read fail on purpose.
//
//  THE RULE IT PINS DOWN, and it is bigger than one query: WHETHER
//  SOMEBODY MAY INVITE IS DECIDED BY can_invite AND NOTHING ELSE. Not by
//  the domains, not by how long a link lasts, not by what they have sent
//  before, and not by their own email address. Those are detail for the
//  panel to draw, and a detail that cannot be read must never take away a
//  permission an admin has granted.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_NAME = "dchat";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-only-signing-key-not-a-real-secret";

const express = require("express");

const ROOT = path.join(__dirname, "..", "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

// ── The stand-in pool ────────────────────────────────────────────────────
//  Answers a query by the first table it names, so a test says what the
//  database holds rather than in what order the route asks. `fail` makes
//  one table unreadable, which is the whole point of the file.
const answers = { rows: {}, fail: new Set(), asked: [] };

function tableOf(sql) {
    const m = /(?:FROM|INTO|UPDATE)\s+`?(\w+)`?/i.exec(String(sql));
    return m ? m[1].toLowerCase() : "";
}

const fakePool = {
    query(sql, params, done) {
        const cb = typeof params === "function" ? params : done;
        const table = tableOf(sql);
        answers.asked.push(table);
        if (answers.fail.has(table)) {
            // The shape MySQL really returns for a column that is not there.
            const err = new Error(`Unknown column 'value' in 'field list'`);
            err.code = "ER_BAD_FIELD_ERROR";
            return cb(err);
        }
        return cb(null, answers.rows[table] || []);
    },
};

// Put the stand-ins in place BEFORE the router is required, so the router
// closes over them exactly as it would over the real ones.
function stub(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

stub("../../../config/db", () => fakePool);
stub("../../../src/backend_routes/Login_server", {
    // The gate is not what this file is about. It has its own tests, and
    // the route reads req.actor and req.teams exactly as it sets them.
    verifyJWT: (req, res, next) => {
        req.actor = { kind: "client", client_user_id: 41, name: "Test Lead" };
        req.teams = [7];
        next();
    },
});
stub("../../../src/backend_routes/utils/mailer", { sendTemplate: async () => ({}) });
stub("../../../src/backend_routes/utils/setup_history", { record: async () => {} });

const invites = require("../../../src/backend_routes/TeamInvites_server");
const { clearSettingCache } = require("../../../src/backend_routes/utils/settings");

// A lead at Al-Futtaim, in team 7, with the tick on. Their own address is
// a gmail one on purpose: that is the person the bug was found on, and it
// must make no difference to whether the button is there.
const LEAD_WITH_TICK = [{
    team_member_id: 55,
    can_invite: 1,
    team_id: 7,
    team_name: "Team meeting",
    team_status: "active",
    client_id: 3,
    client_name: "Al-Futtaim",
    first_name: "Test",
    last_name: "Lead",
    email: "lead@example.invalid",
}];

function reset() {
    answers.rows = {
        team_member: LEAD_WITH_TICK,
        client_domain: [{ domain: "alfuttaim.invalid" }],
        setting: [{ setting_key: "invite_expiry_hours", setting_value: "48" }],
        client_invite: [],
    };
    answers.fail = new Set();
    answers.asked = [];
    clearSettingCache();
}

async function ask(teamId = 7) {
    const app = express();
    app.use(express.json());
    app.use("/api/v1/team-invites", invites);

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${server.address().port}/api/v1/team-invites/${teamId}`;
    try {
        const r = await fetch(url);
        return { status: r.status, body: await r.json().catch(() => ({})) };
    } finally {
        await new Promise((r) => server.close(r));
    }
}

// ── The bug itself ───────────────────────────────────────────────────────

test("a client lead with the tick is told they may invite", async () => {
    reset();
    const r = await ask();
    assert.equal(r.status, 200);
    assert.equal(r.body.may_invite, true, "the menu item would not be drawn");
    assert.equal(r.body.label, "Al-Futtaim - Team meeting");
    assert.equal(r.body.hours, 48);
});

test("the expiry setting is read by its real column names", async () => {
    reset();
    const r = await ask();
    // 48 is the stored row. Reading `value` off a table that has
    // setting_value would have given the fallback and, before the fix, an
    // exception instead of an answer.
    assert.equal(r.body.hours, 48);
    assert.ok(answers.asked.includes("setting"), "the setting was never read");
});

test("a setting that cannot be read does not take the button away", async () => {
    reset();
    answers.fail.add("setting");
    const r = await ask();
    assert.equal(r.status, 200, "the whole route fell over for a number on a sentence");
    assert.equal(r.body.may_invite, true, "THE BUG: no tick, no menu item, no reason given");
    assert.equal(r.body.hours, 72, "the product's own default should stand");
});

test("domains that cannot be read do not take it away either", async () => {
    reset();
    answers.fail.add("client_domain");
    const r = await ask();
    assert.equal(r.status, 200);
    assert.equal(r.body.may_invite, true);
    assert.deepEqual(r.body.domains, []);
});

test("their own past invites failing does not take it away", async () => {
    reset();
    answers.fail.add("client_invite");
    const r = await ask();
    assert.equal(r.status, 200);
    assert.equal(r.body.may_invite, true);
    assert.deepEqual(r.body.invites, []);
});

// ── What must still say no ───────────────────────────────────────────────

test("the tick off is the one thing that says no", async () => {
    reset();
    answers.rows.team_member = [{ ...LEAD_WITH_TICK[0], can_invite: 0 }];
    const r = await ask();
    assert.equal(r.body.may_invite, false);
});

test("a team this person is not in says no, whatever the row says", async () => {
    reset();
    const r = await ask(99);          // req.teams is [7]
    assert.equal(r.body.may_invite, false);
    assert.ok(!answers.asked.includes("team_member"),
        "a team outside the person's own was looked up at all");
});

test("the membership read is what decides, not anything in the request", async () => {
    reset();
    answers.rows.team_member = [];    // no row: removed from the team
    const r = await ask();
    assert.equal(r.body.may_invite, false);
});

test("an archived team still shows the panel, and says it is closed", async () => {
    reset();
    answers.rows.team_member = [{ ...LEAD_WITH_TICK[0], team_status: "archived" }];
    const r = await ask();
    assert.equal(r.body.may_invite, true);
    assert.equal(r.body.team_live, false,
        "the panel needs to say why rather than vanish");
});

// ── And the class of mistake, not just this one ──────────────────────────

test("nothing writes its own settings query", () => {
    // One place knows the column names. This is the test the original bug
    // would have failed on the day it was written.
    const allowed = new Set([
        "src/backend_routes/utils/settings.js",   // the helper itself
        "src/backend_routes/Setup_server.js",     // the Settings page, which reads every row
    ]);

    const offenders = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
            const here = `${dir}/${entry.name}`;
            if (entry.isDirectory()) {
                if (entry.name === "node_modules" || entry.name === "__tests__") continue;
                walk(here);
            } else if (entry.name.endsWith(".js")) {
                if (allowed.has(here)) continue;
                if (/\bFROM\s+setting\b/i.test(read(here))) offenders.push(here);
            }
        }
    };
    walk("src/backend_routes");
    walk("server");

    assert.deepEqual(offenders, [],
        `these read the settings table by hand instead of through getSetting: ${offenders.join(", ")}`);
});

test("the panel route goes through the shared helper", () => {
    const src = read("src/backend_routes/TeamInvites_server.js");
    assert.match(src, /const \{ getSetting \} = require\("\.\/utils\/settings"\);/);
    assert.match(src, /await getSetting\("invite_expiry_hours"\)/);
    // And it cannot throw: a number under a box is not a permission.
    assert.match(src, /async function inviteHours\(\) \{\s*try \{/);
});

test("the menu item is drawn from the server's answer and nothing else", () => {
    const chats = read("src/chat/Chats.js");
    // Not from a role, not from the person's own email domain.
    assert.match(chats, /\{open\.is_team_chat && mayInvite\[openTeamId\] && \(/);
    assert.match(chats, /setMayInvite\(\(was\) => \(\{ \.\.\.was, \[openTeamId\]: Boolean\(r\.may_invite\) \}\)\)/);
    assert.ok(!/viewer\.email|@gmail/.test(chats), "the menu is judging an address itself");
});
