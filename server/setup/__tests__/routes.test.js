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
    ["PATCH", "/users/1"],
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

test("every route that changes something records who changed it", () => {
    // Split the file at each route declaration and check the writing ones.
    const blocks = SOURCE.split(/\nrouter\.(?=get|post|patch|put|delete)/).slice(1);
    assert.ok(blocks.length >= ROUTES.length, "expected one block per route");

    for (const block of blocks) {
        const head = block.slice(0, block.indexOf("\n"));
        const writes = /INSERT INTO|UPDATE\s+\w|DELETE FROM/i.test(block);
        if (!writes) continue;
        assert.match(
            block,
            /history\.record\(/,
            `a route writes to the database without recording it: ${head}`
        );
        assert.match(
            block,
            /actor: req\.setupActor/,
            `a route records a change without naming the admin behind it: ${head}`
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
    assert.ok(
        !/req\.body[^\n]*emp_id/i.test(SOURCE),
        "an employee id is being read out of a request body"
    );
});

// ── SQL ──────────────────────────────────────────────────────────────────

test("no value from a request is ever pasted into SQL", () => {
    // Backticked SQL with ${...} in it, other than the two fragments this
    // file builds from its own fixed strings.
    const allowed = new Set(["${where}", "${sets.join(\", \")}", "${where.join(\" AND \")}", "${ending ? \", sessions_revoked_at = NOW(3)\" : \"\"}"]);
    const interpolations = [...SOURCE.matchAll(/\$\{[^}]*\}/g)].map((m) => m[0]);

    // Only look at the ones inside SQL strings.
    const sqlChunks = [...SOURCE.matchAll(/`(?:[^`\\]|\\.)*?(?:SELECT|INSERT|UPDATE|DELETE)(?:[^`\\]|\\.)*?`/gis)].map((m) => m[0]);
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
    const pushes = [...SOURCE.matchAll(/(?:sets|where)\.push\((.*?)\);/g)].map((m) => m[1].trim());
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
    const blocks = SOURCE.split(/\nrouter\.(?=get|post|patch|put|delete)/).slice(1);
    for (const block of blocks) {
        const head = block.slice(0, block.indexOf("\n"));
        if (/\/ping/.test(head) || /\/settings/.test(head) || /depr-clients/.test(head)) continue;

        const namesOne = /:id/.test(head);
        // Creating a client names no client, so the check that belongs there
        // is the tier one: a Sub Admin creating a client would be minting
        // their own scope.
        const checked =
            /clientInScope\(|canUseClient\(|clientFilter\(/.test(block) ||
            /setupActor\.tier !== "admin"/.test(block);
        assert.ok(
            checked,
            `a route reads or writes client data with no scope check: ${head}`
        );
        if (namesOne) {
            assert.ok(
                /clientInScope\(|canUseClient\(/.test(block),
                `a route takes a client or user id without checking it: ${head}`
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
        "domainsForClient", "listStakeholders", "getStakeholder", "listContacts", "ping",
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
