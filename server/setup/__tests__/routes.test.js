// ============================================================================
//  The setup routes: what they refuse, and what they can never do.
//
//  THE DATABASE IS DELIBERATELY UNREACHABLE HERE. Pointing it at a host that
//  does not resolve is what makes the important things provable. Every route
//  sits behind the gate, and the gate checks the shared key before it reads
//  anything, so a call with a bad key must come back 401 even though no
//  database is answering. If one of these ever returns 503 instead, a route
//  has been mounted somewhere the gate does not cover.
//
//  The rest is read off the source. That is not a weaker test than calling
//  the route: "every route that changes something records who changed it"
//  and "no value from a request is ever pasted into SQL" are properties of
//  the file, and a test that exercised one route at a time would pass while
//  the eleventh route quietly broke both.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

process.env.DB_HOST = "dchat-test-no-such-host.invalid";
process.env.DB_NAME = "dchat";
process.env.DB_USER = "dchat_app_test";
process.env.DB_PASSWORD = "not-a-real-password";
process.env.DCHAT_SETUP_KEY = "test-key-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const express = require("express");
const setup = require("../../../src/backend_routes/Setup_server");
const { DEFAULTS } = require("../../../src/backend_routes/utils/settings");

const SOURCE = fs.readFileSync(
    path.join(__dirname, "..", "..", "..", "src", "backend_routes", "Setup_server.js"),
    "utf8"
);

async function withSetup(fn) {
    const app = express();
    app.use(express.json());
    app.use("/api/v1/setup", setup);

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}/api/v1/setup`;
    try {
        return await fn(base);
    } finally {
        await new Promise((r) => server.close(r));
    }
}

const hit = (base, method, pathname, headers = {}, body) =>
    fetch(`${base}${pathname}`, {
        method,
        headers: body ? { ...headers, "content-type": "application/json" } : headers,
        body: body ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

// Every route this file answers, so a new one cannot be added without being
// listed here and therefore without being checked.
const ROUTES = [
    ["GET", "/ping"],
    ["GET", "/depr-clients"],
    ["GET", "/clients"],
    ["POST", "/clients"],
    ["GET", "/clients/1"],
    ["PATCH", "/clients/1"],
    ["POST", "/clients/1/domains"],
    ["DELETE", "/clients/1/domains/1"],
    ["GET", "/clients/1/users"],
    ["POST", "/clients/1/users"],
    ["PATCH", "/users/1"],
    ["GET", "/teams"],
    ["POST", "/teams"],
    ["PATCH", "/teams/1"],
    ["DELETE", "/teams/1"],
    ["GET", "/teams/1/members"],
    ["POST", "/teams/1/members"],
    ["PATCH", "/teams/1/members/1"],
    ["DELETE", "/teams/1/members/1"],
    ["GET", "/teams/1/candidates"],
    ["GET", "/invites"],
    ["POST", "/invites"],
    ["GET", "/invites/badge"],
    ["POST", "/invites/seen"],
    ["POST", "/invites/1/resend"],
    ["POST", "/invites/1/revoke"],
    ["POST", "/invites/1/block"],
    ["POST", "/blocks"],
    ["POST", "/blocks/1/unblock"],
    ["GET", "/settings"],
    ["PUT", "/settings"],
    ["GET", "/history"],
];

// ── Nothing is reachable without the key ─────────────────────────────────

test("every setup route refuses a call with no key, before touching anything", async () => {
    const results = await withSetup(async (base) => {
        const out = [];
        for (const [method, pathname] of ROUTES) {
            out.push([method, pathname, await hit(base, method, pathname, {}, method === "GET" ? undefined : {})]);
        }
        return out;
    });

    for (const [method, pathname, r] of results) {
        assert.equal(r.status, 401, `${method} ${pathname} answered ${r.status}, not 401`);
        assert.equal(r.body.message, "This call was refused.");
    }
});

test("every setup route refuses a wrong key the same way", async () => {
    const results = await withSetup(async (base) => {
        const out = [];
        for (const [method, pathname] of ROUTES) {
            out.push([
                method,
                pathname,
                await hit(base, method, pathname, { "x-admin-key": "wrong", "x-admin-emp-id": "DOL001" }, method === "GET" ? undefined : {}),
            ]);
        }
        return out;
    });

    for (const [method, pathname, r] of results) {
        assert.equal(r.status, 401, `${method} ${pathname} answered ${r.status}, not 401`);
    }
});

test("an unknown setup path never answers with anything", async () => {
    // The gate is mounted on the router, not on each route, so an unknown
    // path is refused by the gate before it reaches the 404. That ordering
    // is the point: a path that does not exist must not be a way around the
    // key either.
    const results = await withSetup(async (base) => ({
        noKey: await hit(base, "GET", "/secrets"),
        badKey: await hit(base, "GET", "/secrets", { "x-admin-key": "wrong", "x-admin-emp-id": "DOL001" }),
        goodKey: await hit(base, "GET", "/secrets", {
            "x-admin-key": process.env.DCHAT_SETUP_KEY,
            "x-admin-emp-id": "DOL001",
        }),
    }));

    assert.equal(results.noKey.status, 401);
    assert.equal(results.badKey.status, 401);
    assert.notEqual(results.goodKey.status, 200, "an unknown path answered as though it existed");
});

test("with the right key, a route reaches the directory and says so honestly", async () => {
    // 503, because the directory is unreachable in this test. Proves the
    // router is wired to the real gate: a stub would have answered 200 and a
    // missing gate would have answered 500 from the first query.
    const r = await withSetup((base) =>
        hit(base, "GET", "/clients", {
            "x-admin-key": process.env.DCHAT_SETUP_KEY,
            "x-admin-emp-id": "DOL001",
        })
    );
    assert.equal(r.status, 503);
    assert.match(r.body.message, /cannot reach its directory/i);
});

// ── Every change is recorded, and recorded against a person ──────────────

// A line comment can say "ON DUPLICATE KEY UPDATE" while the code below it
// does nothing of the sort, and a scan that cannot tell the two apart
// accuses the wrong function. Every "does this write?" question below is
// asked of the code only.
const stripComments = (t) => t.replace(/^\s*\/\/.*$/gm, "");
const writesToDb = (t) => /INSERT INTO|UPDATE\s+\w|DELETE FROM/i.test(stripComments(t));

// admin_page_visit holds one fact: when this admin last opened a page. It
// is not setup state, nobody else can see it, and a trail entry every time
// a page is marked as read would bury the entries that matter.
const onlyTouchesVisits = (t) => {
    // ON DUPLICATE KEY UPDATE is part of the INSERT above it, not a second
    // statement, and reading it as one made this see a table called
    // "seen_time".
    const code = stripComments(t).replace(/ON DUPLICATE KEY UPDATE/gi, "");
    const writes = code.match(/(?:INSERT INTO|UPDATE|DELETE FROM)\s+`?(\w+)`?/gi) || [];
    return writes.length > 0 && writes.every((w) => /admin_page_visit/i.test(w));
};

// Each route's OWN body, ending at the "}));" that closes its handler.
// Slicing merely at the next router. line would hand a route every helper
// function written after it, which first showed up as a GET being accused
// of writing to the database because an INSERT in a later helper fell
// inside its slice.
function routeBlocks() {
    const parts = SOURCE.split(/\nrouter\.(?=get|post|patch|put|delete)/).slice(1);
    return parts.map((part) => {
        const end = part.indexOf("\n}));");
        return end >= 0 ? part.slice(0, end) : part;
    });
}

// Everything that is NOT inside a route handler: the helper functions.
function helperSource() {
    const parts = SOURCE.split(/\nrouter\.(?=get|post|patch|put|delete)/);
    const outside = [parts[0]];
    for (const part of parts.slice(1)) {
        const end = part.indexOf("\n}));");
        if (end >= 0) outside.push(part.slice(end));
    }
    return outside.join("\n");
}

test("every route that changes something records who changed it", () => {
    const blocks = routeBlocks();
    assert.ok(blocks.length >= ROUTES.length, "expected one block per route");

    for (const block of blocks) {
        const head = block.slice(0, block.indexOf("\n"));
        if (!writesToDb(block)) continue;
        if (onlyTouchesVisits(block)) continue;
        // A route may record the change itself, or hand the whole job to a
        // helper that records it. Both are named here so neither can be a
        // quiet way of writing without a trail.
        const recordsHere = /history\.record\(/.test(block);
        const viaHelper = /\b(createInvite|blockAddress)\(/.test(block);
        assert.ok(
            recordsHere || viaHelper,
            `a route writes to the database without recording it: ${head}`
        );
        if (recordsHere) {
            assert.match(
                block,
                /actor: req\.setupActor/,
                `a route records a change without naming the admin behind it: ${head}`
            );
        }
    }
});

test("a helper that writes either records the change or says why it does not", () => {
    // The routes are covered above. This covers the functions they call,
    // which is where a write can hide from a per-route scan.
    //
    // topUpAdmins is the one deliberate exception and it is here by name:
    // it adds the Admin rows that make "Admins are in every team" true,
    // writes nothing a person chose, and runs on a plain page load, so a
    // trail entry every time somebody opens a team would bury the entries
    // that matter.
    //
    // dropAutoAdded is the second, and it is silent for a different
    // reason: its one caller, the PATCH route that turns "Include me"
    // off, records the change AND the number of people it took out, in
    // the same trail entry as the switch itself. A second entry saying
    // the same thing from inside the helper would be the same event
    // written twice.
    const EXPECTED_SILENT = ["topUpAdmins", "dropAutoAdded"];
    const helpers = helperSource();

    const names = [...helpers.matchAll(/\basync function (\w+)\s*\(/g)].map((m) => m[1]);
    assert.ok(names.includes("topUpAdmins"), "the helper scan found nothing, so it proves nothing");

    for (const name of names) {
        const start = helpers.indexOf(`async function ${name}`);
        const next = names
            .map((n) => helpers.indexOf(`async function ${n}`))
            .filter((i) => i > start)
            .sort((a, b) => a - b)[0];
        const body = helpers.slice(start, next === undefined ? helpers.length : next);
        if (!writesToDb(body)) continue;
        if (EXPECTED_SILENT.includes(name)) continue;
        assert.match(
            body,
            /history\.record\(|return \{ invite_id/,
            `${name} writes to the database and records nothing`
        );
    }
});

test("the trail is never written with an actor the request did not prove", () => {
    // The only actor any route may name is the one the gate attached. A
    // route taking an emp_id out of the request body would make the trail
    // say whatever the caller wanted it to say.
    const actors = [...SOURCE.matchAll(/actor:\s*([^,\n]+)/g)].map((m) => m[1].trim());
    assert.ok(actors.length >= 5, "expected several recorded changes");
    for (const a of actors) {
        assert.equal(a, "req.setupActor", `a change was recorded against ${a}`);
    }
    // The acting admin can only ever be the one the gate proved.
    assert.ok(
        !/setupActor\s*=/.test(SOURCE),
        "something assigns req.setupActor instead of using what the gate attached"
    );

    // An employee id MAY come out of a body when it names a target rather
    // than the actor: who to make team lead, who to map to a team. Those two
    // are listed here, and each has to be checked against the directory
    // before it is stored, so a made-up id cannot become a member row.
    const TARGETS = ["req.body?.lead_emp_id", "req.body.lead_emp_id", "req.body?.emp_id"];
    const fromBody = [...SOURCE.matchAll(/req\.body\??\.[A-Za-z_]*emp_id/g)].map((m) => m[0]);
    for (const found of fromBody) {
        assert.ok(TARGETS.includes(found), `an employee id is read from a request body as ${found}`);
    }
    // Checked against the directory before it is stored, either way round:
    // a lead must have dChat switched on, a mapped member need not (the
    // switch is what admits them, not what plans them), but BOTH have to be
    // a real active employee or a made-up id becomes a row.
    assert.ok(
        /dadmin\.employeeForSetup\(/.test(SOURCE),
        "a team lead id arrives from a body and is never checked against the directory"
    );
    assert.ok(
        /dadmin\.employeeForMapping\(/.test(SOURCE),
        "a member emp_id arrives from a body and is never checked against the directory"
    );

    // created_by, added_by and the rest are the actor's, never the caller's.
    const stamped = [...SOURCE.matchAll(/(created_by|updated_by|added_by|removed_by|blocked_by|unblocked_by|invited_by)[^\n]*req\.body/g)];
    assert.equal(stamped.length, 0, "a who-did-it column is being filled from the request body");
});

// ── SQL ──────────────────────────────────────────────────────────────────

test("no value from a request is ever pasted into SQL", () => {
    // Backticked SQL with ${...} in it, other than the two fragments this
    // file builds from its own fixed strings.
    const allowed = new Set([
        "${where}",
        "${sets.join(\", \")}",
        "${where.join(\" AND \")}",
        "${blockWhere.join(\" AND \")}",
        // Added 19 December with the read-time status. Every one of these
        // is built from fixed strings in this file, and the test below
        // checks each push that builds them.
        "${scopeWhere.join(\" AND \")}",
        "${blockedTileWhere.join(\" AND \")}",
        "${effective}",
        "${having}",
        "${blockJoin}",
        "${tileFrom}",
        "${ending ? \", sessions_revoked_at = NOW(3)\" : \"\"}",
        // A run of placeholders, one per id, and nothing else: the ids
        // themselves still travel as parameters. Added 28 December with
        // the email preview, which reads several people at once.
        "${ids.map(() => \"?\").join(\",\")}",
    ]);
    const interpolations = [...SOURCE.matchAll(/\$\{[^}]*\}/g)].map((m) => m[0]);

    // Only look at the ones inside SQL strings. The source is split on the
    // backtick itself, so odd pieces are the insides of template literals
    // and nothing can run from one literal into the next. An earlier version
    // matched across two literals and reported a sentence in a trail summary
    // as if it were SQL.
    const sqlChunks = SOURCE.split("`")
        .filter((_, i) => i % 2 === 1)
        .filter((lit) => /\b(SELECT|INSERT INTO|UPDATE|DELETE FROM)\b/i.test(lit));
    assert.ok(sqlChunks.length >= 20, "the SQL scan found almost nothing, so it proves nothing");
    for (const chunk of sqlChunks) {
        for (const found of chunk.match(/\$\{[^}]*\}/g) || []) {
            assert.ok(allowed.has(found), `SQL interpolates ${found}`);
        }
    }
    assert.ok(interpolations.length > 0, "the scan found nothing to check, so it proves nothing");
});

test("the only interpolated SQL fragments are built from fixed strings", () => {
    // where / sets are assembled by pushing literals like "name = ?" and
    // pushing the value onto params. If a push ever carried a value instead
    // of a placeholder, the test above would still pass, so check the pushes.
    const pushes = [...SOURCE.matchAll(/(?:sets|where|blockWhere|scopeWhere|blockedTileWhere)\.push\((.*?)\);/g)].map((m) => m[1].trim());
    assert.ok(pushes.length >= 5, "expected the fragments this file builds");
    for (const p of pushes) {
        assert.ok(
            /^["'`][^"'`]*["'`]$/.test(p),
            `a SQL fragment is not a plain literal: ${p}`
        );
        assert.ok(!/\$\{/.test(p), `a SQL fragment interpolates: ${p}`);
    }
});

// ── Settings ─────────────────────────────────────────────────────────────

test("only settings the code has a default for can be written", () => {
    const block = SOURCE.split("router.put(\"/settings\"")[1] || "";
    assert.match(block, /in DEFAULTS/, "the writable keys are not checked against DEFAULTS");
    assert.match(block, /clearSettingCache\(\)/, "a saved setting would look unsaved for ten seconds");
    assert.ok(Object.keys(DEFAULTS).length >= 6, "expected the declared settings");
});

test("the settings screen is shown every declared setting, not only the saved ones", () => {
    // A setting with no row yet has to appear with its default, or it is
    // invisible on the screen until somebody happens to save it.
    const block = SOURCE.split("router.get(\"/settings\"")[1] || "";
    assert.match(block, /Object\.keys\(DEFAULTS\)/);
    assert.match(block, /isDefault/);
});

// ── Scope ────────────────────────────────────────────────────────────────

test("every route that names a client checks the scope, and every list filters by it", () => {
    const blocks = routeBlocks();
    for (const block of blocks) {
        const head = block.slice(0, block.indexOf("\n"));
        // /ping says who you are, /settings is global and Admin only,
        // /depr-clients is a dEpr read, and /invites/seen writes nothing but
        // this admin's own "I have read this page" stamp, keyed by the
        // employee id the gate proved. None of them names a client.
        //
        // /escalation-recipients is the same shape: one company-wide list of
        // Dolluz employees, no client anywhere in it, read by every setup
        // caller and written only by an Admin, which the three write routes
        // check for themselves.
        if (/\/ping/.test(head) || /\/settings/.test(head)
            || /depr-clients/.test(head) || /invites\/seen/.test(head)
            || /escalation-recipients/.test(head)) continue;

        const namesOne = /:id/.test(head);
        // Creating a client names no client, so the check that belongs there
        // is the tier one: a Sub Admin creating a client would be minting
        // their own scope.
        // A team route checks the team, which checks the client behind it;
        // an invite route checks the invite's team the same way. Each of
        // these ends in canUseClient or canUseTeam on the server.
        const checked =
            /clientInScope\(|canUseClient\(|clientFilter\(/.test(block) ||
            /teamInScope\(|canUseTeam\(|inviteInScope\(/.test(block) ||
            /scope\.clients|scope\.teams/.test(block) ||
            /setupActor\.tier !== "admin"/.test(block);
        assert.ok(
            checked,
            `a route reads or writes client data with no scope check: ${head}`
        );
        if (namesOne) {
            assert.ok(
                /clientInScope\(|canUseClient\(|teamInScope\(|inviteInScope\(/.test(block),
                `a route takes a client, team, user or invite id without checking it: ${head}`
            );
        }
    }
});

test("out of scope looks exactly like not found", () => {
    // A Sub Admin trying client 7 must not be able to tell "there is no
    // client 7" from "client 7 is not yours". Both answers are built from
    // the same sentence.
    const notFound = [...SOURCE.matchAll(/const (notFound|outOfScope) = \(res\) =>[^\n]*/g)].map((m) => m[0]);
    assert.equal(notFound.length, 2);
    const messages = notFound.map((l) => l.match(/message:\s*"([^"]*)"/)[1]);
    assert.equal(messages[0], messages[1], "the two answers differ");
    assert.equal(messages[0], "Not found.");
});

// ── Domains ──────────────────────────────────────────────────────────────

const { normalDomain } = setup.__internals;

test("an email domain is tidied up before it is stored", () => {
    assert.equal(normalDomain("HCLTech.com"), "hcltech.com");
    assert.equal(normalDomain("  acme.co.uk  "), "acme.co.uk");
    assert.equal(normalDomain("@acme.com"), "acme.com");
    assert.equal(normalDomain("https://acme.com"), "acme.com");
    assert.equal(normalDomain("http://acme.com/careers"), "acme.com");
    assert.equal(normalDomain("sub.acme.com"), "sub.acme.com");
    assert.equal(normalDomain("a-b.acme-corp.com"), "a-b.acme-corp.com");
});

test("things that are not domains are refused", () => {
    for (const bad of [
        "",
        "   ",
        "acme",                      // no dot: would match every address
        "acme.",
        ".com",
        "name@acme.com",             // an address, not a domain
        "acme com",
        "acme.c",
        "-acme.com",
        "acme-.com",
        "acme..com",
        "*.acme.com",                // a wildcard would trust a whole tree
        "acme.com; DROP TABLE client_domain",
        "<script>acme.com</script>",
        "a".repeat(120) + ".com",
        null,
        undefined,
        42,
        {},
    ]) {
        assert.equal(normalDomain(bad), null, `accepted ${JSON.stringify(bad)}`);
    }
});

test("a domain is checked for an owner before anything is written", () => {
    // The bug this stops: an INSERT ... ON DUPLICATE KEY UPDATE that
    // restores a removed row would have already rewritten another client's
    // row by the time it discovered the domain was theirs.
    const block = SOURCE.split("router.post(\"/clients/:id/domains\"")[1].split("router.")[0];
    const check = block.indexOf("SELECT domain_id");
    const write = Math.min(
        ...["INSERT INTO client_domain", "UPDATE client_domain"]
            .map((s) => block.indexOf(s))
            .filter((i) => i >= 0)
    );
    assert.ok(check >= 0, "the owner is never looked up");
    assert.ok(check < write, "the domain is written before its owner is checked");
    assert.ok(
        !/ON DUPLICATE KEY UPDATE/.test(block),
        "an upsert here writes before it checks"
    );
});

test("a dEpr link is confirmed with dEpr before the client row is written", () => {
    // The bug this stops: the dropdown normally sends a good dEpr id, but
    // the id arrives over the wire and a wrong one would link a workspace
    // to a company that does not exist. Every later screen that reads dEpr
    // for that client would then come up empty with no clue why.
    const block = SOURCE.split("router.post(\"/clients\"")[1].split("router.")[0];
    const confirm = block.indexOf("depr.getClient");
    const write = block.indexOf("INSERT INTO client ");
    assert.ok(confirm >= 0, "the dEpr id is stored without ever being confirmed");
    assert.ok(write >= 0, "the create route no longer inserts a client");
    assert.ok(confirm < write, "the client is written before the link is confirmed");
    // dEpr being down must not produce a client linked on a guess.
    assert.ok(
        /catch[\s\S]{0,400}?503/.test(block.slice(confirm - 400, confirm + 600)),
        "dEpr being unreachable does not stop the link being written anyway"
    );
});

// ── Sessions ─────────────────────────────────────────────────────────────

test("switching a client user off closes their sessions in the same breath", () => {
    const block = SOURCE.split("router.patch(\"/users/:id\"")[1].split("\nrouter.")[0];
    assert.match(block, /sessions_revoked_at = NOW\(3\)/,
        "deactivating somebody would leave them signed in until their token expired");
});

test("suspending a client closes every one of its users' sessions", () => {
    const block = SOURCE.split("router.patch(\"/clients/:id\"")[1].split("\nrouter.")[0];
    assert.match(block, /UPDATE client_user[\s\S]*sessions_revoked_at = NOW\(3\)/);
    assert.match(block, /client_id = \?/, "the close must be scoped to that client");
});

test("an invited person cannot be switched straight to active", () => {
    const block = SOURCE.split("router.patch(\"/users/:id\"")[1].split("\nrouter.")[0];
    assert.match(block, /invited.*&&.*active|status === "active"/s);
    assert.match(block, /has not accepted their invite/);
});

// ── dEpr ─────────────────────────────────────────────────────────────────

test("dEpr is reached only through the one module that may read it", () => {
    // The rule was never "do not touch dEpr": the picker on Configure
    // Clients has to read it. The rule is that every read goes through
    // server/auth/depr.js, which refuses to send anything but a SELECT and
    // runs as an account holding SELECT and nothing else on four tables.
    //
    // So: exactly one require of that module, and no second way in.
    const requires = [...SOURCE.matchAll(/require\(([^)]*)\)/g)].map((m) => m[1].replace(/["'`]/g, "").trim());
    const deprRequires = requires.filter((r) => /depr/i.test(r));
    assert.deepEqual(deprRequires, ["../../server/auth/depr"],
        `dEpr is required from somewhere other than the one module: ${deprRequires.join(", ")}`);

    // No connection of its own, and no SQL naming the dEpr schema.
    assert.ok(!/getDBConnection\(["'`]depr|DB_NAME_DEPR/i.test(SOURCE),
        "this file opens its own connection to dEpr");

    // And no statement names a dEpr table, qualified or not. Checked by
    // table name rather than by scanning SQL strings: a regex that tries to
    // find the SQL first will happily run past a backtick into a comment,
    // which is how the first version of this test failed on the word "dEpr"
    // in a sentence.
    for (const table of ["clients", "client_domains", "stakeholders", "client_contacts"]) {
        const qualified = new RegExp(`depr\\s*\\.\\s*\`?${table}\\b`, "i");
        assert.ok(!qualified.test(SOURCE), `a query names depr.${table}`);
        const fromJoin = new RegExp(`\\b(FROM|JOIN)\\s+\`?${table}\`?\\b`, "i");
        assert.ok(!fromJoin.test(SOURCE), `a query reads from ${table}, which is a dEpr table`);
    }
});

test("nothing in the setup routes can write to dEpr", () => {
    // Belt and braces over the module's own guard. Every call into it must
    // be one of the read functions; a write function does not exist, and a
    // new one must not be invented here either.
    const calls = [...SOURCE.matchAll(/\bdepr\.(\w+)\(/g)].map((m) => m[1]);
    assert.ok(calls.length > 0, "the scan found no dEpr calls, so it proves nothing");
    const allowed = new Set([
        "listClients", "listClientsWithDomains", "getClient",
        "domainsForClient", "listStakeholders", "primaryContact",
        "getStakeholder", "listContacts", "ping",
    ]);
    for (const c of calls) {
        assert.ok(allowed.has(c), `an unknown dEpr call: depr.${c}()`);
    }
});

// ── Nothing private is logged ────────────────────────────────────────────

test("no log line in the setup routes carries a key, a token or a password", () => {
    const logs = [...SOURCE.matchAll(/console\.\w+\(([^;]*)\);/g)].map((m) => m[1]);
    for (const line of logs) {
        assert.ok(
            !/key|token|password|hash|otp/i.test(line),
            `a log line names something private: ${line}`
        );
    }
});

// ── The mount ────────────────────────────────────────────────────────────
// WHAT THIS DOES AND DOES NOT PROVE. The tests above run the router on a
// server this file starts. They cannot run server.js itself, because the
// port is hardcoded to 4015 like every other dApp and a test must not fight
// a running backend for it. So the mount is checked by reading server.js:
// that the path is mounted at all, and that it sits after the protections
// rather than in front of them. Starting the real process and calling it is
// a manual step, and it is in the report for this change.

test("the setup API is mounted on the real server, behind the protections", () => {
    const server = fs.readFileSync(path.join(__dirname, "..", "..", "..", "server.js"), "utf8");

    const mount = server.indexOf('app.use("/api/v1/setup"');
    assert.ok(mount > 0, "server.js does not mount the setup API");

    for (const earlier of ["helmet(", "app.use(cors(", "app.use(generalLimiter)"]) {
        const at = server.indexOf(earlier);
        assert.ok(at > 0, `server.js no longer has ${earlier}`);
        assert.ok(at < mount, `${earlier} runs after the setup API, so it does not cover it`);
    }

    // And before the catch-all, or every setup path would 404.
    const catchAll = server.indexOf('app.use("/api", (req, res)');
    assert.ok(catchAll > mount, "the unknown-path 404 is registered before the setup API");
});

test("the server refuses to start without the setup key", () => {
    const server = fs.readFileSync(path.join(__dirname, "..", "..", "..", "server.js"), "utf8");
    assert.match(server, /REQUIRED_ENV = \[[^\]]*DCHAT_SETUP_KEY/,
        "a missing setup key would look exactly like a wrong one, from dAdmin");
});

// ── Blocking, and putting it back ────────────────────────────────────────
//
// Reported on 19 December: after blocking a client who had already
// joined, the Blocked counter went to 1, the client was thrown out, and
// the row still said "Joined" with a Block button on it. The cause is
// below, in the one word missing from a WHERE clause.

const BLOCK_SQL = SOURCE.slice(
    SOURCE.indexOf('router.post("/invites/:id/block"'),
    SOURCE.indexOf("// ── Settings ")
);

test("blocking moves a JOINED invite to blocked, not only a pending one", () => {
    const updates = BLOCK_SQL.match(/UPDATE client_invite[\s\S]*?`/g) || [];
    // SET, not WHERE: the unblock route reads status = 'blocked' too.
    const toBlocked = updates.filter((u) => /SET (ci\.)?status = 'blocked'/.test(u));
    assert.equal(toBlocked.length, 2, "both block routes set the invite status");
    for (const u of toBlocked) {
        assert.match(u, /IN \('sent', 'expired', 'joined'\)/,
            "a joined invite left out here is a row that keeps saying Joined after a block");
        assert.ok(!/'revoked'/.test(u),
            "a revoked invite is already dead and writing blocked over it loses that");
    }
});

test("blocking closes the account as well as the invite", () => {
    assert.match(BLOCK_SQL, /UPDATE client_user[\s\S]*?status = 'blocked'/);
    assert.match(BLOCK_SQL, /sessions_revoked_at = NOW\(3\)/);
});

test("unblocking gives back both of the things blocking took", () => {
    const un = SOURCE.slice(SOURCE.indexOf('router.post("/blocks/:id/unblock"'));
    assert.match(un, /UPDATE blocked_email SET unblocked_time/);
    // Three cases since 28 December: an account comes back as 'active',
    // somebody who was invited and never finished comes back as 'invited',
    // and somebody who was only ever added comes back as 'added', because
    // nobody has told them and the code screen is not theirs yet.
    const user = un.slice(un.indexOf("UPDATE client_user"));
    assert.match(user.slice(0, 700), /password_hash IS NOT NULL THEN 'active'/,
        "somebody who is no longer blocked and still cannot sign in has no screen telling them why");
    assert.match(user.slice(0, 700), /FROM client_invite ci[\s\S]*?THEN 'invited'/);
    assert.match(user.slice(0, 700), /ELSE 'added'/);
    // No `ci.` prefix any more: handover 033 gave the invite its own
    // client_id, so the statement no longer joins through team and has no
    // alias to prefix with.
    assert.match(un, /UPDATE client_invite[\s\S]*?WHEN joined_time IS NOT NULL THEN 'joined'/,
        "the row has to stop saying Blocked");
});

test("unblocking never sends an invite or creates one", () => {
    const un = SOURCE.slice(
        SOURCE.indexOf('router.post("/blocks/:id/unblock"'),
        SOURCE.indexOf("// ── Settings ")
    );
    assert.ok(!/INSERT INTO client_invite/.test(un));
    assert.ok(!/sendTemplate|mailer\./.test(un),
        "unblocking is not a reason to email anybody");
});

test("unblocking only touches rows that the block put where they are", () => {
    const un = SOURCE.slice(SOURCE.indexOf('router.post("/blocks/:id/unblock"'));
    const userUpdate = un.match(/UPDATE client_user[\s\S]*?`/)[0];
    assert.match(userUpdate, /status = 'blocked'/,
        "a deactivated account must not be switched on by an unblock");
    const inviteUpdate = un.match(/UPDATE client_invite[\s\S]*?`/)[0];
    assert.match(inviteUpdate, /status = 'blocked'/);
    // And by client, which is the column an invite with no team is found by.
    assert.match(inviteUpdate, /client_id = \?/);
});

// ── Invites and Access lists people, not invite rows ─────────────────────
//
// Rebuilt on 28 December. The page used to list invites, which could not
// answer the question an admin actually has - who can get into dChat, and
// who is waiting to be let in - and said nothing at all about the Dolluz
// side. It now lists PEOPLE, both sides, with one status column. The tests
// below are about that list.

const LIST_SQL = SOURCE.slice(
    SOURCE.indexOf('router.get("/invites"'),
    // Up to the preview route, which was added after the list and is not
    // part of it. Ending at /invites/send would swallow it.
    SOURCE.indexOf('router.post("/invites/preview"')
);

test("the five statuses are the five that were asked for, and no others", () => {
    const map = SOURCE.slice(SOURCE.indexOf("const PERSON_STATUS"), SOURCE.indexOf("async function teamsByPerson"));
    for (const [key, label] of [
        ["not_invited", "Not invited"],
        ["invited", "Invited"],
        ["joined", "Joined"],
        ["blocked", "Blocked"],
        ["no_access", "No access"],
    ]) {
        assert.ok(map.includes(`${key}: "${label}"`), `${key} is missing or worded differently`);
    }
    const keys = (map.match(/^\s{4}(\w+): "/gm) || []).length;
    assert.equal(keys, 5, "a sixth status would be a state no screen explains");
});

test("a block beats whatever the person's own row says", () => {
    const branch = LIST_SQL.slice(LIST_SQL.indexOf("let status = \"not_invited\""));
    assert.ok(
        branch.indexOf("if (block)") < branch.indexOf('u.status === "active"'),
        "a blocked address cannot get in whatever its status column says, so the block is asked first"
    );
});

test("being in the list is proof of nothing: the block table is read live", () => {
    assert.match(LIST_SQL, /FROM blocked_email b/);
    assert.match(LIST_SQL, /b\.unblocked_time IS NULL/);
});

test("nothing has to be run by hand to repair a block made before this", () => {
    // The repair is the read, so there is no UPDATE and no migration.
    assert.ok(!/UPDATE client_invite/.test(LIST_SQL), "a GET must not write");
    assert.ok(!/sql\/handover\/019/.test(SOURCE));
});

test("the row carries the ids its own buttons need", () => {
    // The screen never works an id out for itself. Invite, Revoke, Block
    // and Unblock each get theirs with the row.
    // Whatever state the invite is in: the thing you reach for on a Joined
    // row is their invite, and its status is 'joined'.
    assert.match(LIST_SQL, /invite_id: invite \? invite\.invite_id : null/);
    // Revoking is the one action that needs it to still be live.
    assert.match(LIST_SQL, /can_revoke: Boolean\(invite && invite\.status === "sent"/);
    assert.match(LIST_SQL, /block_id: block \? block\.block_id : null/);
    assert.match(LIST_SQL, /can_invite:/);
});

test("the tiles count the scope, never the filters", () => {
    const counts = LIST_SQL.slice(LIST_SQL.indexOf("const counts = {"), LIST_SQL.indexOf("const wantSide"));
    assert.ok(counts.includes("everyone.filter"),
        "the tiles count everybody in scope");
    assert.ok(!/people\.filter/.test(counts),
        "a total that moves when somebody changes a dropdown is not a total");
    assert.ok(
        LIST_SQL.indexOf("const counts = {") < LIST_SQL.indexOf("if (wantSide)"),
        "the counting happens before the filtering, or picking Blocked takes Joined to zero"
    );
});

test("a Sub Admin is never shown the Dolluz side", () => {
    // An employee belongs to no client, so no grant can reach one. A page
    // that showed them would be showing a Sub Admin the whole company.
    assert.match(LIST_SQL, /req\.setupActor\.tier === "admin" \? dolluzPeople : \[\]/);
    assert.match(LIST_SQL, /sees_dolluz: req\.setupActor\.tier === "admin"/);
});

test("the scope is applied to people, by client AND by team", () => {
    const inScope = LIST_SQL.slice(LIST_SQL.indexOf("const inScope ="), LIST_SQL.indexOf("// Only an Admin"));
    assert.match(inScope, /scope\.clients\.has/);
    assert.match(inScope, /scope\.teams\.has/);
    assert.ok(LIST_SQL.includes(".filter(inScope)"), "the scope is applied, not merely worked out");
});

test("the teams, the presence and the invites are read once, not once per person", () => {
    assert.equal((LIST_SQL.match(/FROM person_presence/g) || []).length, 0,
        "presence is read by its own helper, once");
    assert.equal((SOURCE.match(/FROM person_presence/g) || []).length, 1);
    // Twice now: the list reads it, and so does the badge, which counts
    // the employees nobody has told yet without loading the page.
    assert.equal((SOURCE.match(/FROM staff_invite/g) || []).length, 2);
    assert.match(LIST_SQL, /await Promise\.all\(\[/, "the reads go out together");
});

// ── The invite itself ────────────────────────────────────────────────────

const SEND = SOURCE.slice(
    SOURCE.indexOf('router.post("/invites/send"'),
    SOURCE.indexOf('router.get("/invites/badge"')
);

test("an employee with no dChat access is never emailed that dChat is open", () => {
    assert.match(SEND, /if \(!person\.has_app_access\)/);
    assert.match(SEND, /Turn dChat on for them/);
    assert.ok(
        SEND.indexOf("has_app_access") < SEND.indexOf('template: "staff_invite"'),
        "the switch is checked before the email goes, not after"
    );
});

test("the employee email carries no link, no token and no client name", () => {
    const tpl = fs.readFileSync(
        path.join(__dirname, "..", "..", "..", "src", "backend_routes", "utils", "mailer.js"),
        "utf8"
    );
    const staff = tpl.slice(tpl.indexOf("staff_invite: {"), tpl.indexOf("client_invite: {"));
    assert.ok(!/token|invite\/\$\{/.test(staff), "an employee needs no link and gets none");
    assert.ok(!/clientName|teamName/.test(staff), "no client and no team travels in an email");
});

test("only an Admin can invite an employee", () => {
    assert.match(SEND, /tier !== "admin"[\s\S]*?Only an Admin can invite a Dolluz employee/);
});

test("inviting a client user goes through the one invite function", () => {
    const clientSide = SEND.slice(0, SEND.indexOf('if (key.startsWith("e:"))'));
    assert.match(clientSide, /await createInvite\(req, \{/);
    assert.ok(!/INSERT INTO client_invite/.test(clientSide),
        "two places making invites is two sets of rules");
    assert.match(clientSide, /clientInScope/, "the person's client is checked against this admin's scope");
});

// -- No test writes a row somebody will read later ----------------------
//
// grants.dbtest.js runs against the REAL database. It used to insert a
// marker row the first time it ran and never clean it up, on the grounds
// that those two tables cannot be cleaned up. It was right about the
// tables and wrong about the audit log: the row turned up on the Command
// centre audit screen looking like something a person had done, and there
// is no way to take it out. This is what stops the next version of that
// idea. Only the .dbtest.js files reach a real database; the others drive
// a fake pool and their SQL strings are just text.

const dbTests = () => {
    const dir = path.join(__dirname, "..", "..");
    const walk = (at) => fs.readdirSync(at, { withFileTypes: true }).flatMap((e) => {
        const full = path.join(at, e.name);
        if (e.isDirectory()) return walk(full);
        return e.name.endsWith(".dbtest.js") ? [full] : [];
    });
    return walk(dir);
};

test("no database test writes to the audit log or setup history outside a rollback", () => {
    for (const file of dbTests()) {
        const code = fs.readFileSync(file, "utf8");
        if (!/INSERT INTO\s+(dchat\.)?(audit_log|setup_history)/i.test(code)) continue;

        assert.ok(
            /START TRANSACTION/.test(code) && /ROLLBACK/.test(code),
            `${path.basename(file)} writes to an append-only table and never rolls back`
        );
        // The rollback sits in a finally, so a thrown assertion cannot leave
        // the row behind either.
        assert.match(
            code, /finally\s*\{[\s\S]*?ROLLBACK/,
            `${path.basename(file)} rolls back, but not in a finally, so a failing assertion leaks the row`
        );
    }
});

test("no database test writes the old marker row again", () => {
    for (const file of dbTests()) {
        for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
            if (!line.includes("grant" + "_test_marker")) continue;
            // It may be named in a comment explaining the history. It may
            // not be written.
            assert.match(line.trim(), /^(\/\/|\*)/,
                `${path.basename(file)} still writes the old marker: ${line.trim()}`);
        }
    }
});
