// dChat - API and, later, the Socket.IO gateway, on one Express server.
//
// Phase 1 step 1: the runtime only. There are no feature routes yet; sign-in
// arrives in step 5. What is here is the shape every later step plugs into -
// the crash guards, CORS, the security headers, the rate limits, the body
// parsers, the health check and the error handler.
//
// Built from dSlip's server.js, which is the house pattern. Three deliberate
// additions over it, all required by CLAUDE.md: Helmet with a strict content
// policy, rate limiting, and a health endpoint.
//
// Port 4015. Hardcoded, like every other dApp: .env carries the domain, not
// the local port. Checked free against all eleven siblings - 4000 dForms,
// 4001 dAssist, 4002 dAdmin, 4003 dTime, 4004 dBug, 4005 Inside D, 4006 dEpr,
// 4007 dSlip, 4009 dAssure, 4010 dAttendance.

// dotenv prints a line on every config() call, and once there are forty route
// and utility modules each calling it, a four line start-up becomes fifty.
// dotenv reads this variable itself and stays silent when it is set. It must
// be set before the first require, because that is what triggers the first
// config() call. Left overridable, so DOTENV_CONFIG_QUIET=false brings the
// lines back when a missing variable needs chasing. Same approach as dAdmin.
process.env.DOTENV_CONFIG_QUIET = process.env.DOTENV_CONFIG_QUIET ?? "true";

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const getDBConnection = require("./config/db");

// The two coupling modules. Nothing else in dChat may read dadmin or depr;
// see the headers of those two files for why that is a hard boundary and how
// it is enforced. Required here only for the health probes.
const dadminAuth = require("./server/auth/dadmin");
const deprAuth = require("./server/auth/depr");

const app = express();

// PORT 4015, AND ONE EXCEPTION. The number is hardcoded like every other
// dApp's, because .env carries the domain and not the local port. The
// exception is the smoke suite, which stands a SECOND copy of this server
// up on a spare port so it can run with no SendGrid key and read sign-in
// codes off the disk, while the developer's own 4015 carries on sending
// real mail. Nothing else sets this, and with it unset the port is 4015.
const port = Number(process.env.DCHAT_PORT) || 4015;

// AND THAT SECOND COPY MUST NOT SWEEP. The sweeps below send mail, post
// held messages and write "we told them" marks, and two copies of this
// server pointed at one database would do each of those twice. The copy
// the smoke suite starts is told to leave them to the real one.
const runSweeps = process.env.DCHAT_NO_SWEEPS !== "1";

const isProd = process.env.NODE_ENV === "production";

// ── The mail safety lock must never reach production ─────────────────────
// MAIL_ALLOWLIST is a DEVELOPMENT control: off production, dChat sends a
// real email only to an address on that list and writes every other one to
// .mail-dev instead. See src/backend_routes/utils/mailer.js for why.
//
// On the live server the same variable would be a disaster of the quiet
// kind. Every invite, sign-in code and escalation alert to an address
// somebody forgot to list would be written to a folder nobody reads, the
// app would look perfectly healthy, and the first anyone would know is a
// client saying they never got the invite.
//
// So it is not filtered in production, it is banned there, and the ban is
// checked before anything else: a variable that was handy on a laptop must
// not be able to ride a copied .env onto the droplet.
if (isProd && String(process.env.MAIL_ALLOWLIST || "").trim()) {
    console.error(
        "❌ dChat cannot start. MAIL_ALLOWLIST is set and NODE_ENV is production.\n" +
        "   That variable is a development safety lock: it holds back every email\n" +
        "   to an address not on the list. On the live server it would silently\n" +
        "   stop client invites, sign-in codes and escalation alerts.\n" +
        "   Remove MAIL_ALLOWLIST from the production .env and start again."
    );
    process.exit(1);
}

// ── Last line of defence ─────────────────────────────────────────────────
// One bad request must never take the app offline for everyone. Anything that
// escapes a route - a throw inside a database callback, a rejected promise
// nobody awaited - lands here, is logged loudly, and the server keeps serving.
// These are a safety net, not a fix: every entry in the log is a bug to chase.
//
// Logs never carry message text, file contents, codes, tokens or passwords.
// That rule starts here, because a stack trace is the easiest place to leak
// one by accident.
process.on("uncaughtException", (err) => {
    console.error("🔥 uncaughtException (server kept running):", err && err.stack ? err.stack : err);
});
process.on("unhandledRejection", (reason) => {
    console.error("🔥 unhandledRejection (server kept running):", reason && reason.stack ? reason.stack : reason);
});

// ── Required configuration ───────────────────────────────────────────────
// Fail at start-up, not at the first request. A missing secret that only
// surfaces when somebody tries to sign in is a secret that looks present for
// as long as nobody looks. dAdmin refuses to start without its signing key
// for the same reason.
//
// The list grows as steps land. JWT_SECRET arrives with staff sign-in in
// step 5; CLIENT_JWT_SECRET with client sign-in; the shared setup key with
// the dAdmin proxy in step 8.
//
// DCHAT_SETUP_KEY is required rather than optional even though the setup
// gate already refuses everything without it. "Refuses everything" and
// "not configured" look identical from dAdmin, and the difference is an
// afternoon: one is a wrong key, the other is no key at all.
//
// JWT_SECRET is the shared suite key, on purpose and as the one exception to
// "generate new secrets for dChat". Without it the portal cookie dChat
// writes could not be read by any sibling app, and single sign-on would
// quietly stop working rather than fail loudly.
const REQUIRED_ENV = [
    "DB_HOST", "DB_USER", "DB_NAME", "JWT_SECRET", "DCHAT_SETUP_KEY",
    // Client sign-in landed, so this is required now rather than later. It
    // is dChat's OWN key and is shared with nothing: generate it separately.
    // A client session signed with the suite key would be a client holding
    // something every other Dolluz app trusts.
    "CLIENT_JWT_SECRET",
];

// The two must not be the same string. Identical secrets would mean a client
// token verifying as a staff token in any code path that read the wrong one,
// which is exactly the mistake a separate secret exists to make impossible.
if (String(process.env.JWT_SECRET || "").trim()
    && String(process.env.JWT_SECRET || "").trim() === String(process.env.CLIENT_JWT_SECRET || "").trim()) {
    console.error(
        "❌ dChat cannot start. CLIENT_JWT_SECRET must not be the same as JWT_SECRET.\n" +
        "   Generate a separate one. See .env.example."
    );
    process.exit(1);
}

// Production also needs the CA file the database certificate is checked
// against. config/db.js throws without it rather than accepting any
// certificate, and a start-up message is a far better place to find that out
// than a failed connection on the first sign-in.
if (isProd) REQUIRED_ENV.push("DB_SSL_CA");

// EVERY LINK IN EVERY EMAIL IS BUILT FROM DCHAT_APP_URL. Left empty it
// falls back to the live address, which in production is right and in
// development means an invite email sends somebody to the real server
// with a token only the local one knows. That is a dead link and a
// confusing one, so production refuses to start and development says so
// out loud at every boot.
if (isProd) REQUIRED_ENV.push("DCHAT_APP_URL");

const missing = REQUIRED_ENV.filter((k) => !String(process.env[k] || "").trim());
if (missing.length) {
    console.error(
        `❌ dChat cannot start. Missing from .env: ${missing.join(", ")}.\n` +
        `   Copy .env.example to .env and fill it in. See README.md.`
    );
    process.exit(1);
}

if (!isProd && !String(process.env.DCHAT_APP_URL || "").trim()) {
    console.warn(
        "⚠  DCHAT_APP_URL is empty, so every link in every email points at\n" +
        "   https://dchat.dolluzcorp.com. An invite sent from here will send\n" +
        "   somebody to the live server with a token only this one knows.\n" +
        "   Set DCHAT_APP_URL=http://localhost:3000 in .env."
    );
}

// ── Never as root ────────────────────────────────────────────────────────
// The whole point of handover 005 and 006 is that MySQL itself refuses dChat
// the pay, bank and identity columns, every write to dEpr, and every table
// outside the granted set. Connecting as root removes all of it in one line,
// and nothing would look wrong: the app would work perfectly, the tests would
// pass, and the walls would simply not be there.
//
// It is an easy mistake to make, because root is what you use to RUN the
// handover files, and the credentials are already to hand. So the app refuses
// rather than trusting anybody to remember. Checked case insensitively, since
// MySQL account names are not case sensitive on the usual collations.
const dbUser = String(process.env.DB_USER || "").trim();
if (dbUser.toLowerCase() === "root") {
    console.error(
        "❌ dChat cannot start as the MySQL root user.\n" +
        "   Root bypasses every grant in sql/handover, so none of the limits\n" +
        "   dChat relies on would be in force. Run handover 005 to create the\n" +
        "   dchat_app account, then put that account in DB_USER and DB_PASSWORD."
    );
    process.exit(1);
}

// ── Security headers ─────────────────────────────────────────────────────
// Helmet's defaults, with the content policy set explicitly rather than left
// to the default, because this server does two different jobs: in development
// it is an API only (React runs separately on 3000), and in production it
// also serves the built React bundle from the same origin.
//
// The policy below is for the production case. It allows the bundle and its
// styles from this origin, images and media from this origin and from blob
// URLs (voice note playback and pasted screenshots both need blob), and
// connections to this origin only, including the websocket. Nothing may frame
// this app, and this app frames nothing.
// ── The one inline script, named by its hash ─────────────────────────────
// 'unsafe-inline' in script-src is the hole that makes the rest of the
// policy decoration: it tells the browser to run any script tag it finds in
// the page, which is precisely what an injection would be. It was there for
// one thing only, the small runtime snippet a Create React App build can
// inline into index.html.
//
// So the snippet is named instead. The built page is read at start-up, every
// script tag WITHOUT a src is hashed, and those hashes go into the policy.
// A browser then runs those exact bytes and nothing else inline. Today's
// build inlines nothing at all, so the list is usually empty and the policy
// is simply 'self'.
//
// READ AT START-UP, which means a NEW BUILD NEEDS A RESTART before its own
// inline snippet is allowed. Said out loud in the log for that reason.
function inlineScriptHashes() {
    const file = path.join(__dirname, "build", "index.html");
    let html;
    try {
        html = fs.readFileSync(file, "utf8");
    } catch (e) {
        // No build on disk. Development, where the React dev server serves
        // the page and this policy never reaches it.
        return [];
    }

    const found = [];
    const tag = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = tag.exec(html)) !== null) {
        const body = m[1];
        if (!body.trim()) continue;
        found.push(`'sha256-${crypto.createHash("sha256").update(body, "utf8").digest("base64")}'`);
    }
    return found;
}

const INLINE_SCRIPTS = inlineScriptHashes();

app.use(helmet({
    contentSecurityPolicy: {
        useDefaults: true,
        directives: {
            "default-src": ["'self'"],
            // Our own bundle, plus the hash of any snippet this build
            // inlined into index.html. NO 'unsafe-inline': a script tag
            // that arrives in a message, a name or a file name is not in
            // the list and does not run.
            "script-src": ["'self'", ...INLINE_SCRIPTS],
            // No third party is named anywhere in this policy. Poppins and
            // Inter are served from our own build, so a font request cannot
            // tell anyone outside our own origin that dChat was opened.
            "style-src": ["'self'", "'unsafe-inline'"],
            "img-src": ["'self'", "data:", "blob:"],
            "media-src": ["'self'", "blob:"],
            "font-src": ["'self'", "data:"],
            // The socket, and nothing else. In production only the
            // encrypted scheme: allowing plain ws: there would let a
            // downgraded connection carry message traffic in the clear.
            "connect-src": isProd ? ["'self'", "wss:"] : ["'self'", "ws:", "wss:"],
            "frame-ancestors": ["'none'"],
            "frame-src": ["'none'"],
            "object-src": ["'none'"],
            "base-uri": ["'self'"],
            "form-action": ["'self'"],
            // Helmet turns this on by default. In production that is what we
            // want. Locally the app is served over plain http, and leaving it
            // on makes the browser rewrite every local request to https, so
            // the dev server and the API both become unreachable with an
            // error that does not mention the content policy at all. Setting
            // it to null removes the default rather than overriding it.
            "upgrade-insecure-requests": isProd ? [] : null,
        },
    },
    // Files are served from signed URLs that may point at object storage
    // later, so the default same-origin resource policy would block them.
    crossOriginResourcePolicy: { policy: "same-site" },
    // Set by the reverse proxy in production; harmless to assert here too.
    hsts: isProd,
}));

// ── CORS ─────────────────────────────────────────────────────────────────
// Two production origins. dChat's own front end, and dAdmin, because the
// dChat setup pages live inside dAdmin and their calls are proxied by
// dAdmin's backend. The browser-facing half of that still needs the header.
//
// In development any localhost port is allowed, so the React dev server on
// 3000 and a second dApp on another port are not blocked. A browser cannot
// forge a localhost Origin from a real site, and this is gated on !isProd, so
// production stays locked to the list.
const allowedOrigins = [
    "https://dchat.dolluzcorp.com",
    "https://dadmin.dolluzcorp.com",
];

const isLocalhostOrigin = (origin) =>
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

// The delegate form, not the plain object, because the answer depends on the
// request and not only on the Origin header. A browser fetches a font in CORS
// mode even when the font sits on the page's own origin, so a check that looks
// at Origin alone will block the app's own stylesheet from loading its own
// fonts. That is exactly what happened: every woff2 came back 403.
// Is this Origin one of ours? One answer, used twice: by CORS below, and by
// the same-origin check on writes further down. Two copies of this rule
// would be two chances to widen one and not the other.
function originAllowed(origin, req) {
    const normalized = String(origin).replace(/\/$/, "");

    // Same origin as the request itself. Never a cross-origin request,
    // whatever host dChat happens to be served from, so the allowlist does
    // not apply.
    if (normalized === `${req.protocol}://${req.headers.host}`) return true;

    if (allowedOrigins.includes(normalized)) return true;
    if (!isProd && isLocalhostOrigin(normalized)) return true;
    return false;
}

app.use(cors((req, callback) => {
    const origin = req.headers.origin;

    const decide = (allowed) => callback(
        allowed ? null : new Error("Not allowed by CORS"),
        { origin: allowed, credentials: true, exposedHeaders: ["Content-Disposition"] }
    );

    // No Origin at all: server to server, health checks, curl.
    if (!origin) return decide(true);

    if (originAllowed(origin, req)) return decide(true);

    console.error("❌ Blocked by CORS:", origin);
    return decide(false);
}));

// ── Same origin, said out loud, for anything that writes ─────────────────
// The CORS delegate above already refuses a hostile Origin outright, so a
// form posted from somebody else's page is turned away before it reaches a
// route. That is real protection, but it is a side effect of a header
// policy, and a later change to CORS could remove it without anybody
// noticing what else it was holding up. So the rule is stated here as
// itself.
//
// THE RULE, IN THE ORDER IT IS ASKED:
//   1. An Origin header that is one of ours: allowed. That is the dChat
//      front end talking to its own API, in production and in development
//      both, and it is the ordinary case.
//   2. An Origin header that is not one of ours: refused.
//   3. No Origin at all, but the browser said where it came from
//      (Sec-Fetch-Site): it has to be same-origin, or none, which is what
//      a typed address or a bookmark sends.
//   4. Neither header: allowed. That is curl, a health check, and dAdmin's
//      server-to-server forwarder, none of which a web page can
//      impersonate. Every browser that can reach dChat sends an Origin on a
//      cross-origin write, which is what makes that gap safe rather than
//      lucky.
//
// ORIGIN IS ASKED BEFORE Sec-Fetch-Site DELIBERATELY. In development the
// React dev server is on another port, which a browser calls "same-site"
// and not "same-origin"; refusing on that alone would break every write on
// the development machine while looking like a server fault.
const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

app.use((req, res, next) => {
    if (!WRITES.has(req.method)) return next();

    const origin = req.headers.origin;
    if (origin) {
        if (originAllowed(origin, req)) return next();
        console.error(`❌ Cross-origin write refused: ${req.method} ${req.originalUrl}`);
        return res.status(403).json({ message: "Not allowed" });
    }

    const site = req.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") {
        console.error(`❌ Cross-site write refused: ${req.method} ${req.originalUrl} (${site})`);
        return res.status(403).json({ message: "Not allowed" });
    }

    return next();
});

// ── Body parsing and cookies ─────────────────────────────────────────────
// Deliberately smaller than dSlip's 100mb. The largest thing dChat accepts is
// a 25 MB file or a 10 MB voice note, and those arrive as multipart on their
// own route with their own limit, not as JSON. A JSON body has no reason to
// be large, and a generous limit here is free memory for anyone who asks.
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(cookieParser());

// Behind Nginx in production, so the client address used by the rate limiters
// below is the real one rather than the proxy's. One hop, named explicitly:
// `true` would trust whatever the header says, which lets a caller claim any
// address they like and walk straight past a per-address limit.
app.set("trust proxy", isProd ? 1 : false);

// ── Rate limiting ────────────────────────────────────────────────────────
// A broad ceiling for everything, so no single caller can flood the server.
// The strict limits CLAUDE.md asks for - sign-in, codes, sending and uploads -
// are tighter and belong on those routes, which arrive in later steps. This
// one is the floor, not the whole answer.
// Named export. The default export is deprecated in version 8 and goes away
// in the next major.
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");

// Who this request is spent by. A signed-in person pays for their own
// requests; only an anonymous caller is counted by address.
//
// Counting everyone by IP looks right until you remember that a whole office
// shares one public address. Ten people in the middle of an escalation would
// then throttle each other, and so would the two browsers the smoke suite
// drives, which is how this was found. The cookie is read with the same
// reader every route uses, so a forged or expired token cannot buy a
// separate bucket: it fails the signature and falls back to the address.
//
// Required lazily. Login_server pulls in the database layer and the session
// gate, and this file is still assembling itself at this line.
function spenderOf(req) {
    try {
        const login = require("./src/backend_routes/Login_server");
        const read = login.principalFromCookies(req.cookies);
        if (read && read.principal) {
            return `person:${read.principal.kind}:${read.principal.id}`;
        }
    } catch (e) {
        // An unreadable cookie is not an error here. It only means this
        // request is anonymous, and anonymous is counted by address.
    }
    // ipKeyGenerator, not req.ip: it folds an IPv6 address down to its /64,
    // so one caller cannot walk through a block of addresses it already owns.
    return ipKeyGenerator(req.ip);
}

const generalLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: spenderOf,
    // The health check is what tells us the process is alive. Rate limiting it
    // means a busy minute reads as an outage.
    skip: (req) => req.path === "/api/health",
    message: { message: "Too many requests. Please slow down." },
});
app.use(generalLimiter);

// ── Health ───────────────────────────────────────────────────────────────
// Answers 200 whenever the process is alive, and says separately whether the
// database can be reached. Those are two different questions and collapsing
// them hides which one failed.
//
// Nothing here is a secret: no version, no host, no connection string. A
// health endpoint is reachable by anyone who can reach the port.
app.get("/api/health", async (req, res) => {
    const started = Date.now();

    // One probe per database, all three at once, none of them able to hang
    // the check. "SELECT 1" names no table, so a missing grant cannot be the
    // thing that fails here: this answers "can dChat reach it at all", and
    // npm run test:grants answers "and only the parts it should".
    const probe = (label, run) => {
        let timer;
        const timeout = new Promise((resolve) => {
            timer = setTimeout(() => resolve("timeout"), 2000);
        });
        return Promise.race([run().then(() => "ok"), timeout])
            .catch((err) => {
                // The reason goes to the log, never to the caller.
                console.error(`❌ health: ${label} unreachable:`, err.message);
                return "unreachable";
            })
            // Cleared either way, so a health check never leaves a timer
            // behind. Three of them per call, on a check something polls every
            // minute, adds up to noise nobody would think to look for.
            .finally(() => clearTimeout(timer));
    };

    const own = () =>
        new Promise((resolve, reject) =>
            getDBConnection(process.env.DB_NAME).query("SELECT 1", (err) =>
                err ? reject(err) : resolve()
            )
        );

    const [database, dadminState, deprState] = await Promise.all([
        probe("database", own),
        probe("dadmin", dadminAuth.ping),
        probe("depr", deprAuth.ping),
    ]);

    res.json({
        status: "ok",
        app: "dChat",
        database,
        // The two coupled databases, reported separately. dChat can be alive
        // and unable to sign anybody in, and that is worth being able to see
        // in one request rather than guessing from a failed sign-in.
        reads: { dadmin: dadminState, depr: deprState },
        uptimeSeconds: Math.round(process.uptime()),
        checkedInMs: Date.now() - started,
    });
});

// ── Routes ───────────────────────────────────────────────────────────────
// Everything goes under /api/v1 except the health check above, which has no
// version because it is about the process rather than the contract.
//
// Step 8 mounts the setup API, called only by dAdmin's backend with the
// shared key. Everything else arrives with its own step.
app.use("/api/v1/login", require("./src/backend_routes/Login_server"));

// Client sign-in. A separate router with a separate secret and a separate
// cookie, because a client user is not a Dolluz employee and must never be
// able to hold the shared portal cookie. Most of it is PUBLIC by necessity:
// somebody following an invite link has no session yet. Every public route
// is rate limited and none of them confirms whether an address is known.
app.use("/api/v1/client", require("./src/backend_routes/ClientLogin_server"));

// Server to server only. No cookie is read here and no browser session is
// involved: the caller proves itself with the shared key and names the admin
// it is acting for, and dChat checks that admin against the directory itself.
// See server/setup/gate.js.
app.use("/api/v1/setup", require("./src/backend_routes/Setup_server"));

// Phase 2. Both behind verifyJWT, inside the files themselves rather than
// here, so a route cannot be added to either without the gate: mounting the
// middleware at this line would make it something a new router could be
// written outside of.
//
// Workspaces are the teams somebody is in, conversations are the rooms inside
// them. Neither reads a team id from the request and believes it; see the
// header of src/backend_routes/utils/conversations.js for the one rule both
// of them go through.
app.use("/api/v1/workspaces", require("./src/backend_routes/Workspaces_server"));

// Messages hang off a conversation for listing and sending, and off their own
// id for everything else. The nested one is mounted FIRST so the path is read
// as "messages inside this conversation" rather than being offered to the
// conversation router's own /:id, which matches one segment and would not
// take it anyway. Explicit, because that is a thing a reader should not have
// to work out from Express's matching rules.
{
    const messages = require("./src/backend_routes/Messages_server");
    app.use("/api/v1/conversations/:id/messages", messages.byConversation);
    app.use("/api/v1/messages", messages.byMessage);
}

// Attachments hang off a conversation to be uploaded into it, and off their
// own id to be opened, for the same reason messages do. Mounted before the
// conversation router for the same reason too.
{
    const files = require("./src/backend_routes/Attachments_server");
    app.use("/api/v1/conversations/:id/attachments", files.byConversation);
    app.use("/api/v1/attachments", files.byId);
}

app.use("/api/v1/conversations", require("./src/backend_routes/Conversations_server"));
// Escalations. Behind verifyJWT inside the file, like everything else from
// phase 2 onwards. The wall is the same one the sidebar and the search use,
// narrowed further for clients: a client sees the escalations they raised
// and the ones raised in a room they are in, never their whole team's.
app.use("/api/v1/escalations", require("./src/backend_routes/Escalations_server"));

// Tickets. Tasks between two people, R7 part 1: list, read and create.
// Behind verifyJWT inside the file. The fence is tighter than the chat
// wall and deliberately so: the assigner, the owner, the worker and an
// admin, and nobody else, enforced as one WHERE clause in the file.
app.use("/api/v1/tickets", require("./src/backend_routes/Tickets_server"));
app.use("/api/v1/scheduled", require("./src/backend_routes/Scheduled_server"));
app.use("/api/v1/people", require("./src/backend_routes/People_server"));

// Invite people, F1 page 12. A client user whose row in Teams and Mapping
// has "Can invite" ticked may invite colleagues from their own client into
// that one team, and nobody else may. Employees are never invited from
// here: their way in is Access Center plus the announcement mail that
// dAdmin sends. The domain rule, the blocked list and the expiry all live
// in the file, checked fresh on every call rather than trusted from a
// token, so taking the tick away stops the next invite at once.
app.use("/api/v1/team-invites", require("./src/backend_routes/TeamInvites_server"));

// The command centre, F2. Admins and Sub Admins only, checked inside the
// file, and a 404 for everybody else: the existence of these routes is not
// a client's business. Members, Clients and Settings are deliberately NOT
// here - dAdmin owns setup for the suite and a second copy would be two
// screens changing the same rows with two sets of rules.
app.use("/api/v1/admin", require("./src/backend_routes/Admin_server"));

// THE PRIVATE CHAT REVIEW IS GONE. /api/v1/reviews was the half the two
// people in a chat answered, and /api/v1/admin/dm-review was the half an
// admin asked from. Both were removed in phase 5: nothing in dChat lets
// anybody read a conversation they are not in. A one to one chat is now
// between its two people with no exception at all.

app.use("/api/v1/search", require("./src/backend_routes/Search_server"));
app.use("/api/v1/files", require("./src/backend_routes/Files_server"));

// ── Housekeeping ─────────────────────────────────────────────────────────
// The lockout table should be the size of "who is having trouble right now",
// not a growing list of every address anybody has ever typed at the sign-in
// screen. Rows that are neither locked nor recently failed say nothing, so
// they go. Once at start-up and every six hours after.
//
// unref so this timer never holds the process open on its own: a server
// waiting to shut down should not sit through six hours of nothing.
if (runSweeps) {
    const attempts = require("./src/backend_routes/utils/login_attempts");
    const sweep = () => attempts.prune().then((n) => {
        if (n) console.log(`🧹 pruned ${n} stale sign-in attempt rows`);
    });
    setTimeout(sweep, 30 * 1000).unref();
    setInterval(sweep, 6 * 60 * 60 * 1000).unref();
}

// Files that were uploaded and never sent. Same shape, same reasoning; the
// why is at the top of server/files/sweeper.js.
if (runSweeps) {
    const uploads = require("./server/files/sweeper");
    const sweep = () => uploads.sweep().then((n) => {
        if (n) console.log(`🧹 removed ${n} uploaded files that were never sent`);
    }).catch(() => {});
    setTimeout(sweep, 60 * 1000).unref();
    setInterval(sweep, 6 * 60 * 60 * 1000).unref();
}

// Tasks that have gone past their ETA, R7 part 2. The third sweep.
//
// FIVE MINUTES, not six hours like the two above. An ETA is a date and a
// time to the minute, so a sweep coarser than this would tell somebody they
// were late long after they knew. The first pass waits ninety seconds, so a
// restart does not fire mail before the server has finished starting.
//
// It never changes a status: a task past its ETA is still in progress and
// still somebody's to finish. It writes one column, the mark that says the
// telling has been done, and the why is at the top of
// server/tickets/overdue.js.
if (runSweeps) {
    const overdue = require("./server/tickets/overdue");
    const sweep = () => overdue.sweep().then((n) => {
        if (n) console.log(`⏰ told the people on ${n} task(s) that the ETA has passed`);
    }).catch((e) => {
        // The reference and the shape, never a title.
        console.error("overdue sweep failed:", e.message);
    });
    setTimeout(sweep, 90 * 1000).unref();
    setInterval(sweep, 5 * 60 * 1000).unref();
}

// SEND LATER, THE CLOCK. A message written now and held until Friday needs
// something awake on Friday to post it, and nothing on a screen can be
// trusted to be: the sender may be asleep, signed out, or on a different
// machine entirely.
//
// IT WAKES AT THE MOMENT, rather than every thirty seconds whatever is
// due. A person who sets 6:48 PM means 6:48 PM, and watching it arrive at
// 6:48:24 because a timer happened to tick then is the feature not
// working. Each pass asks when the next one is due and sleeps until then,
// with a thirty second heartbeat as the longest it will ever sleep. A
// pass with nothing due is one indexed read.
//
// IT CHECKS THE WORKSPACE RULE AGAIN AT THE MOMENT OF SENDING. Months can
// pass between the writing and the sending, and a message written in
// January must not arrive in March for somebody the sender is no longer
// allowed to talk to. See server/scheduled/sweeper.js.
if (runSweeps) {
    const later = require("./server/scheduled/sweeper");
    later.start({
        onSent: (n) => console.log(`📮 sent ${n} message(s) that were waiting for their time`),
        // The shape of the failure, never the words.
        onTrouble: (e) => console.error("send later sweep failed:", e.message),
    });
}

// UNREAD FOR FIFTEEN MINUTES, THE CLOCK. F1 page 6 offers "Email me if a
// mention or DM is unread for 15 min", and a switch nobody is watching is
// a promise nobody keeps.
//
// EVERY THREE MINUTES. Fifteen is the promise, so a sweep every three means
// nobody waits more than eighteen for it, and a pass with nothing owed is
// one grouped read over an index.
//
// THE EMAIL CARRIES NOTHING but "you have an update, open dChat", and the
// mark handover 031 added is what stops it being sent twice. See
// server/scheduled/unread.js.
if (runSweeps) {
    const quiet = require("./server/scheduled/unread");
    const sweep = () => quiet.sweep().then((n) => {
        if (n) console.log(`📬 told ${n} person(s) about something unread`);
    }).catch((e) => {
        // The shape of the failure. No key, no room, no address.
        console.error("unread sweep failed:", e.message);
    });
    setTimeout(sweep, 120 * 1000).unref();
    setInterval(sweep, 3 * 60 * 1000).unref();
}

// THE ATTACHMENT FOLDER IS CHECKED AT START-UP, not at the first upload. A
// folder that is missing, unwritable or inside the project should be a line
// in this console now, while somebody is looking at it, rather than a 503
// for the first person who tries to send a file. Not fatal: the rest of
// dChat works perfectly well with attachments switched off by circumstance,
// and refusing to boot would take messaging down over a folder.
{
    const files = require("./server/files/storage");
    files.check()
        .then((state) => {
            if (state.ready) console.log(`📎 File storage: ready at ${state.dir}`);
            else console.error(`📎 File storage: NOT ready. ${state.reason}`);
        })
        .catch((e) => console.error(`📎 File storage: NOT ready. ${e.message}`));
}

// ── Serving the built front end ──────────────────────────────────────────
// Production only. In development the React dev server serves itself on 3000
// and talks to this origin for the API, so mounting the build here would
// serve a stale bundle and cause an afternoon of confusion.
if (isProd) {
    const buildDir = path.join(__dirname, "build");
    app.use(express.static(buildDir));
    // Anything that is not an API path is a front-end route, so hand back the
    // shell and let the browser router decide. An unknown /api path must still
    // 404 rather than quietly returning HTML to something expecting JSON.
    app.get(/^(?!\/api\/).*/, (req, res) => {
        res.sendFile(path.join(buildDir, "index.html"));
    });
}

// Unknown API path. Explicit, so a typo in a route gets a clear answer rather
// than the front-end shell or an empty 404 body.
app.use("/api", (req, res) => {
    res.status(404).json({ message: "Not found" });
});

// ── Error handler ────────────────────────────────────────────────────────
// Anything a route throws or passes to next(err) ends here: malformed JSON, an
// oversized body, a blocked origin, an unexpected failure. The caller gets a
// short plain answer; the detail stays in the server log.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
    if (res.headersSent) return;
    if (err && err.message === "Not allowed by CORS") {
        return res.status(403).json({ message: "Not allowed" });
    }
    if (err && (err.type === "entity.parse.failed" || err instanceof SyntaxError)) {
        return res.status(400).json({ message: "Malformed request" });
    }
    if (err && err.type === "entity.too.large") {
        return res.status(413).json({ message: "Request too large" });
    }
    console.error(`❌ Unhandled error on ${req.method} ${req.originalUrl}:`, err && err.stack ? err.stack : err);
    res.status(500).json({ message: "Something went wrong. Please try again." });
});

// ── Taking the port ──────────────────────────────────────────────────────
// Failing to take the port is fatal, and must be LOUD.
//
// Found the hard way, twice over. First: the crash guards at the top of this
// file catch everything, a listen error included, so a second copy of the
// server logged one line nobody read and then sat there alive, serving
// nothing. Every request went to the copy already holding the port - an older
// build, with older behaviour - and the symptom was a change that "did not
// apply". An afternoon can go into that.
//
// Second, and the reason the banner is on a timer: on Windows, Node takes the
// port on both IP families, which netstat shows as two listening rows. When
// another copy already holds it, the clashing copy can emit "listening" for
// one family and THEN the error for the other. So the success banner fires
// before the failure, and the first line on screen says the server is running
// when it is not. The timer lets the error cancel the banner, so the output
// never contradicts itself.
let banner = null;

const server = app.listen(port);

// ── Realtime, on the same server ──────────────────────────────────
// ONE Express server, ONE http server, ONE pm2 process in fork mode. Not a
// second port and not a second process: Socket.IO across workers needs an
// adapter to pass events between them, and without one the symptom is
// messages that reach some people and not others, intermittently, which is
// a miserable thing to debug.
//
// Attached after listen, so engine.io takes over the /socket.io path ahead
// of Express and the production catch-all never sees a handshake.
//
// Everything about why this exists - the connect check, the per-event check
// and the sixty second sweep - is in the header of the gateway itself.
const realtime = require("./server/realtime/gateway").attach(server);

// Hand the attached gateway to the small box the routes read it out of, so a
// route can announce a change without reaching for a global and without
// holding a reference to something that did not exist when it was required.
// See server/realtime/bus.js.
require("./server/realtime/bus").set(realtime);

// Shut the sweep and the open connections down cleanly, so a restart does
// not leave the directory being polled by a process that is going away.
for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
        // The presence rollup first. A span that is still running is only
        // in memory, so a planned restart would otherwise lose everybody's
        // afternoon out of the F2 report. It is not allowed to hold the
        // shutdown up if the database is unreachable.
        require("./server/realtime/presence_day").flush()
            .catch(() => {})
            .finally(() => realtime.stop().finally(() => process.exit(0)));
    });
}

server.on("listening", () => {
    banner = setTimeout(() => {
        console.log(`🚀 dChat server running at http://localhost:${port}`);
        console.log(`   Health: http://localhost:${port}/api/health`);
    }, 150);
    // Do not hold the process open just for a log line.
    if (banner.unref) banner.unref();
});

server.on("error", (err) => {
    if (banner) clearTimeout(banner);
    if (err && err.code === "EADDRINUSE") {
        console.error(
            `❌ Port ${port} is already in use. Another copy of dChat is probably\n` +
            `   still running. Stop it and start again.`
        );
    } else {
        console.error(`❌ dChat could not listen on port ${port}:`, err && err.message ? err.message : err);
    }
    process.exit(1);
});
