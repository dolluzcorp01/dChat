// ============================================================================
//  CLIENT SIGN-IN: what it refuses, and what it can never say.
//
//  THE DATABASE IS DELIBERATELY UNREACHABLE. Pointing it at a host that does
//  not resolve is what makes the important things provable: a route that
//  refuses a bad token BEFORE reading anything must still refuse when there
//  is nothing to read. Anything that comes back 503 here reached the
//  database first, which for the token checks would be the wrong order.
//
//  The rest is read off the source. "No route ever writes the shared portal
//  cookie" and "no password or code is ever logged" are properties of the
//  file, and a test that drove one route at a time would pass while the
//  seventh route quietly broke both.
// ============================================================================

const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");

process.env.DB_HOST = "dchat-test-no-such-host.invalid";
process.env.DB_NAME = "dchat";
process.env.DB_USER = "dchat_app_test";
process.env.DB_PASSWORD = "not-a-real-password";
process.env.JWT_SECRET = "staff-secret-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
process.env.CLIENT_JWT_SECRET = "client-secret-bbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const express = require("express");
const cookieParser = require("cookie-parser");
const clientToken = require("../client_token");
const clientLogin = require("../../../src/backend_routes/ClientLogin_server");

const ROOT = path.join(__dirname, "..", "..", "..");
const SOURCE = fs.readFileSync(
    path.join(ROOT, "src", "backend_routes", "ClientLogin_server.js"),
    "utf8"
);
const TOKEN_SOURCE = fs.readFileSync(path.join(ROOT, "server", "auth", "client_token.js"), "utf8");

// Comments say what the code must not do, and naming the thing it must not
// do is the clearest way to say it. The checks below read the CODE, so a
// comment explaining why the portal cookie is absent does not fail the test
// that proves it is absent.
const withoutComments = (text) =>
    text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const CODE = withoutComments(SOURCE);
const TOKEN_CODE = withoutComments(TOKEN_SOURCE);

async function withApp(fn) {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api/v1/client", clientLogin);

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}/api/v1/client`;
    try {
        return await fn(base);
    } finally {
        await new Promise((r) => server.close(r));
    }
}

const hit = (base, method, pathname, body, headers = {}) =>
    fetch(`${base}${pathname}`, {
        method,
        headers: body ? { ...headers, "content-type": "application/json" } : headers,
        body: body ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({
        status: r.status,
        body: await r.json().catch(() => ({})),
        cookies: r.headers.getSetCookie ? r.headers.getSetCookie() : [],
    }));

// ── The two secrets are not one secret ───────────────────────────────────

test("a staff token is not a client token", () => {
    const staff = jwt.sign({ client_user_id: 7, aud: "dchat-client" }, process.env.JWT_SECRET);
    const read = clientToken.principalFromCookies({ dChat_client_token: staff });
    assert.ok(read.error, "a token signed with the staff secret must not be accepted");
    assert.equal(read.error.status, 401);
});

test("a client token is not a staff token", () => {
    const { principalFromCookies } = require("../../../src/backend_routes/Login_server");
    const client = jwt.sign({ emp_id: "DZIND002" }, process.env.CLIENT_JWT_SECRET);
    const read = principalFromCookies({ dChat_token: client });
    assert.ok(read.error, "a token signed with the client secret must not sign in an employee");
});

test("the client cookie produces a client principal, and nothing else does", () => {
    const good = jwt.sign({ client_user_id: 7, aud: "dchat-client" }, process.env.CLIENT_JWT_SECRET);
    const read = clientToken.principalFromCookies({ dChat_client_token: good });
    assert.deepEqual(read.principal.kind, "client");
    assert.equal(read.principal.id, 7);

    // No cookie at all is not a failure, so the one reader can fall through
    // to the staff cookie rather than refusing on the client's behalf.
    assert.equal(clientToken.principalFromCookies({}), null);
});

test("a challenge token cannot be used as a session", () => {
    for (const stage of ["otp", "set_password"]) {
        const token = jwt.sign(
            { client_user_id: 7, stage, aud: "dchat-client" },
            process.env.CLIENT_JWT_SECRET
        );
        const read = clientToken.principalFromCookies({ dChat_client_token: token });
        assert.ok(read.error, `a ${stage} token must never authenticate a request`);
    }
});

test("an expired client token is refused", () => {
    const token = jwt.sign(
        { client_user_id: 7, aud: "dchat-client" },
        process.env.CLIENT_JWT_SECRET,
        { expiresIn: -10 }
    );
    const read = clientToken.principalFromCookies({ dChat_client_token: token });
    assert.ok(read.error);
    assert.equal(read.error.clear, true);
});

test("the wrong audience is refused, so a token minted for something else cannot be reused", () => {
    const token = jwt.sign(
        { client_user_id: 7, aud: "some-other-app" },
        process.env.CLIENT_JWT_SECRET
    );
    assert.ok(clientToken.principalFromCookies({ dChat_client_token: token }).error);
});

// ── The one principal reader ─────────────────────────────────────────────

test("the staff reader falls through to the client cookie, so sockets get it free", () => {
    const { principalFromCookies } = require("../../../src/backend_routes/Login_server");
    const good = jwt.sign({ client_user_id: 11, aud: "dchat-client" }, process.env.CLIENT_JWT_SECRET);
    const read = principalFromCookies({ dChat_client_token: good });
    assert.equal(read.principal.kind, "client");
    assert.equal(read.principal.id, 11);
});

test("a staff cookie wins when a browser carries both", () => {
    const { principalFromCookies } = require("../../../src/backend_routes/Login_server");
    const staff = jwt.sign({ emp_id: "DZIND002" }, process.env.JWT_SECRET);
    const client = jwt.sign({ client_user_id: 11, aud: "dchat-client" }, process.env.CLIENT_JWT_SECRET);
    const read = principalFromCookies({ dChat_token: staff, dChat_client_token: client });
    assert.equal(read.principal.kind, "employee");
});

// ── What the routes refuse before they read anything ─────────────────────

test("a bad challenge is refused without touching the database", async () => {
    await withApp(async (base) => {
        const made = await hit(base, "POST", "/code/verify", { challenge: "nonsense", code: "123456" });
        assert.equal(made.status, 400, "a forged challenge must be refused, not 503");

        const resent = await hit(base, "POST", "/code/resend", { challenge: "nonsense" });
        assert.equal(resent.status, 400);
    });
});

test("a code of the wrong shape is refused without touching the database", async () => {
    await withApp(async (base) => {
        const challenge = jwt.sign(
            { client_user_id: 3, stage: "otp", purpose: "sign_in" },
            process.env.CLIENT_JWT_SECRET
        );
        const r = await hit(base, "POST", "/code/verify", { challenge, code: "12" });
        assert.equal(r.status, 400);
    });
});

test("a short password is refused before any proof of who is asking is read", async () => {
    await withApp(async (base) => {
        const r = await hit(base, "POST", "/password/set", { setupToken: "nonsense", password: "short" });
        assert.equal(r.status, 400);
        assert.match(r.body.message, /at least/i);
    });
});

test("setting a password with no proof at all is 401, never 503", async () => {
    await withApp(async (base) => {
        const r = await hit(base, "POST", "/password/set", { password: "a-long-enough-passphrase" });
        assert.equal(r.status, 401);
    });
});

// SIGNING OUT NEEDS A SESSION, since the security review of 29 December.
// It no longer only clears a cookie: it writes the moment the person
// signed out, and the gate refuses every token issued before it. Something
// that cuts sessions cannot be open to a caller with none.
//
// Nobody is left holding a dead cookie by that: the gate clears it on its
// way to the refusal, which is what the second half of this checks.
test("sign out needs a session, and still clears a stale cookie on the way", async () => {
    await withApp(async (base) => {
        const bare = await hit(base, "POST", "/logout", {});
        assert.equal(bare.status, 401, "an unsigned caller may not cut sessions");

        // A cookie that no longer verifies. The refusal is the same, and
        // the cookie goes, so nobody is left holding a dead one.
        const stale = await hit(base, "POST", "/logout", {}, {
            cookie: "dChat_client_token=not-a-real-token",
        });
        assert.equal(stale.status, 401);

        const all = stale.cookies.join(" ");
        assert.match(all, /dChat_client_token=/, "the stale cookie is cleared anyway");
        assert.doesNotMatch(all, /dolluzcorp_token/, "a client must never be handed the shared portal cookie");
    });
});

// THE DECOY, from the security review of 29 December. The words were
// already the same for a stranger and for a real client; the shape was
// not, because only a real one came back with a challenge in it. Now both
// do, and the decoy fails at the verify step exactly as a wrong code does.
test("asking for a code with no email answers quietly rather than complaining", async () => {
    await withApp(async (base) => {
        const r = await hit(base, "POST", "/code", { email: "" });
        assert.equal(r.status, 200, "a missing address must not be distinguishable from an unknown one");
        assert.equal(typeof r.body.challenge, "string",
            "the answer must have the same shape as a real one, challenge included");

        // And it is worth nothing: presented with a code it fails like any
        // wrong code, with no hint that it named nobody.
        const v = await hit(base, "POST", "/code/verify", { challenge: r.body.challenge, code: "123456" });
        assert.equal(v.status, 400);
        assert.match(String(v.body.message || ""), /code/i);
    });
});

test("the password door answers one sentence, whatever is wrong with the request", async () => {
    await withApp(async (base) => {
        const noEmail = await hit(base, "POST", "/password", { password: "whatever" });
        const noPass = await hit(base, "POST", "/password", { email: "someone@example.com" });
        assert.equal(noEmail.status, 401);
        assert.equal(noPass.status, 401);
        assert.equal(noEmail.body.message, noPass.body.message);
        assert.equal(noEmail.body.message, clientLogin.SIGNIN_FAILED);
    });
});

// ── Properties of the file ───────────────────────────────────────────────

test("no client route ever writes the shared portal cookie", () => {
    assert.ok(
        !/dolluzcorp_token/.test(CODE),
        "the shared portal cookie is the key to every other Dolluz app and a client must never hold one"
    );
    assert.ok(!/dolluzcorp_token/.test(TOKEN_CODE));
});

test("the client routes never sign anything with the shared staff secret", () => {
    assert.ok(
        !/process\.env\.JWT_SECRET/.test(CODE) && !/process\.env\.JWT_SECRET/.test(TOKEN_CODE),
        "client sessions use CLIENT_JWT_SECRET and nothing else"
    );
});

test("nothing in client sign-in is logged except a shape", () => {
    // Every console line in the file. None may interpolate a password, a
    // code, a token or an email address.
    const lines = SOURCE.match(/console\.(log|error|warn)\([^;]*\)/g) || [];
    assert.ok(lines.length > 0, "the file does log failures, and this test checks what is in them");
    for (const line of lines) {
        for (const forbidden of ["password", "code", "otp", "token", "email", "hash"]) {
            assert.ok(
                !new RegExp(`\\$\\{[^}]*${forbidden}`, "i").test(line),
                `a log line interpolates something named "${forbidden}": ${line}`
            );
        }
        assert.ok(!/\bcode\b\s*\)/.test(line), `a log line passes the code itself: ${line}`);
    }
});

test("the emailed code is stored only as a hash", () => {
    assert.match(SOURCE, /bcrypt\.hashSync\(code/, "the code must be hashed before it is stored");
    assert.ok(
        !/otp_hash[^)]*\bcode\b(?!Hash)/.test(SOURCE.replace(/bcrypt\.hashSync\(code, 10\)/g, "HASH")),
        "the plain code must never reach the otp_hash column"
    );
});

test("every query is parameterized: no request value is pasted into SQL", () => {
    // Template literals inside a q(...) call would be the way it happened.
    const queries = SOURCE.match(/q\(\s*`[^`]*`/g) || [];
    assert.ok(queries.length > 5, "there are queries in this file and this test reads them");
    for (const query of queries) {
        assert.ok(
            !/\$\{/.test(query),
            `a query interpolates a value instead of binding it: ${query.slice(0, 120)}`
        );
    }
});

test("the account is only made active once a password exists", () => {
    // status = 'active' is what the gate reads. Letting somebody through on
    // a code alone would leave an account with no password at all, and the
    // next sign-in would need another code forever.
    const activations = SOURCE.match(/status = 'active'/g) || [];
    assert.equal(activations.length, 1, "there should be exactly one place that activates an account");
    assert.match(SOURCE, /if \(activate && user\.status !== "active"\)/);
});

test("the invite token is never compared in plain text", () => {
    assert.match(SOURCE, /token_hash = \?/);
    assert.ok(
        !/ci\.token = /.test(SOURCE),
        "the raw invite token must never be used as a lookup key"
    );
});

test("the gate is the only thing that decides whether a client is still allowed", () => {
    // One call to sessionGate.gate, and no second copy of its three
    // questions anywhere in this file.
    assert.match(SOURCE, /sessionGate\s*\n?\s*\.gate\(/);
    assert.ok(
        !/login_session_revoke/.test(SOURCE),
        "the revoke check belongs to the gate, not to a copy in here"
    );
});
