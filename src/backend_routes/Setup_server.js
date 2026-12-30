// ============================================================================
//  The setup API. dAdmin's screens call this, server to server.
//
//  Mounted at /api/v1/setup. Every route in this file sits behind the setup
//  gate, which demands the shared key AND a real, active, top tier employee
//  behind it; see server/setup/gate.js for why the key alone is never
//  enough. Every write records who made it in the setup trail, in the same
//  statement path as the change, so a change cannot land untracked.
//
//  WHAT IS HERE. Clients, their email domains, their users, teams, team
//  membership, invites, blocked addresses, the settings and the trail. In
//  other words everything the five dChat pages in dAdmin need, behind one
//  gate, with one trail.
//
//  A SUB ADMIN SEES ONLY THEIR OWN CLIENTS. Not a shorter menu: a shorter
//  answer. Every read is filtered and every write is checked against
//  admin_scope, on this server, on every call.
//
//  dEpr IS NEVER WRITTEN. A dChat client may carry a dEpr client id so the
//  two can be lined up, but it is stored here and dEpr is read only, always.
// ============================================================================

const crypto = require("crypto");

const express = require("express");
const { rateLimit } = require("express-rate-limit");

const getDBConnection = require("../../config/db");
const gate = require("../../server/setup/gate");
const history = require("./utils/setup_history");
const depr = require("../../server/auth/depr");
const dadmin = require("../../server/auth/dadmin");
const mailer = require("./utils/mailer");
const { alwaysInEmployees } = require("./utils/always_in");
const teamChat = require("./utils/team_chat");
const bus = require("../../server/realtime/bus");
const recipients = require("./utils/escalation_recipients");
const {
    DEFAULTS, NOT_YET_IN_FORCE, clearSettingCache, describeSetting, getSetting,
} = require("./utils/settings");

const router = express.Router();

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// ── Limits ───────────────────────────────────────────────────────────────
// Setup is a handful of calls by a handful of people. This is not about
// load: it is a ceiling on how fast somebody who has guessed the shape of
// the API can try keys against it.
const setupLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { message: "Too many setup calls. Please slow down." },
});

router.use(setupLimiter);
router.use(gate.requireSetupCaller);

// ── Small helpers ────────────────────────────────────────────────────────

const text = (v, max) =>
    typeof v === "string" && v.trim().length > 0 && v.trim().length <= max ? v.trim() : null;

const idOf = (v) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? n : null;
};

// A domain, normalised. Lower case, no leading @, no scheme, no path, and it
// has to look like a domain rather than an address or a sentence.
function normalDomain(v) {
    if (typeof v !== "string") return null;
    let d = v.trim().toLowerCase();
    d = d.replace(/^https?:\/\//, "").replace(/^@/, "").replace(/\/.*$/, "");
    if (d.length < 4 || d.length > 100) return null;
    // Labels of letters, digits and inner hyphens, and a last label of at
    // least two letters. The last part matters: "acme.c" passed a looser
    // pattern, and a domain nobody can own is a client nobody can invite
    // anybody into, discovered weeks later.
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/.test(d)) return null;
    return d;
}

// Domains anyone can get an address at. Allowing one as a client's domain
// turns "only this client's own people can be invited" into "anybody", and
// dEpr has at least one client carrying a free mailbox domain today. Not
// blocked: a tiny client really might run on one, and refusing would just
// mean somebody works around it. Flagged loudly instead, on the screen and
// in the trail.
const PUBLIC_DOMAINS = new Set([
    "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.in", "ymail.com",
    "hotmail.com", "outlook.com", "live.com", "msn.com",
    "icloud.com", "me.com", "aol.com", "protonmail.com", "proton.me",
    "zoho.com", "mail.com", "gmx.com", "yandex.com", "rediffmail.com",
]);

const bad = (res, message) => res.status(400).json({ message });
const notFound = (res) => res.status(404).json({ message: "Not found." });
// Deliberately the same answer as "not found". A Sub Admin asking about a
// client outside their scope must not be able to tell a client that exists
// from one that does not.
const outOfScope = (res) => res.status(404).json({ message: "Not found." });

// MySQL's duplicate key error, turned into something a person can act on.
function duplicateMessage(e, fallback) {
    if (!e || e.code !== "ER_DUP_ENTRY") return null;
    if (/uq_client_short_code/.test(e.message)) return "That short code is already used by another client.";
    if (/uq_client_domain/.test(e.message)) return "That email domain is already mapped to a client.";
    if (/uq_client_depr/.test(e.message)) return "That dEpr client is already linked to a dChat client.";
    if (/uq_client_user_email/.test(e.message)) return "Somebody with that email address already exists.";
    return fallback;
}

// Every route body is wrapped so a thrown error becomes one answer and one
// log line, rather than an unhandled rejection and a hung request.
const handle = (fn) => (req, res) => {
    Promise.resolve(fn(req, res)).catch((e) => {
        const dup = duplicateMessage(e, "That value is already in use.");
        if (dup) return res.status(409).json({ message: dup });
        console.error(`setup ${req.method} ${req.path} failed:`, e.message);

        // A read that named itself says so on the screen. "Something went
        // wrong" is true of every failure there has ever been and has sent
        // somebody to the server logs twice this month; the name of the
        // read and MySQL's own error code are neither secret nor a guess.
        if (e && e.stage) {
            return res.status(500).json({
                message: `This page ${e.message}. Nothing is broken on your side:`
                    + " send this sentence to whoever runs the server.",
                stage: e.stage,
            });
        }
        res.status(500).json({ message: "Something went wrong. Please try again." });
    });
}

// Read one client, with the scope check already applied. Returns null when
// it does not exist OR the caller may not see it, on purpose.
// ── TELLING SOMEBODY THEIR TEAMS MOVED, AT ONCE ──────────────────────────
//
//  dAdmin runs in its own process and cannot reach a dChat browser, so a
//  person added to a team used to sit looking at "You are not in a team
//  yet" until they reloaded. The socket sweep notices within the minute it
//  promises, which is right for access being taken AWAY and far too slow
//  for a chat app being given something.
//
//  dAdmin reaches dChat through these routes, though, and these routes are
//  in the same process as the socket server. So the moment a membership
//  moves, the person is told directly, and their chat list re-reads itself.
//
//  BEST EFFORT, AND NOTHING DEPENDS ON IT. If they are not connected, or
//  the socket server is not attached, nothing happens and the sweep still
//  catches it inside the minute. It carries no detail of what changed:
//  the browser asks the server, which is the only thing allowed to decide
//  what that person may see.
function tellTeamsMoved(memberKey) {
    if (!memberKey) return;
    try {
        bus.toMembers([memberKey], "session:teams", { reason: "membership" });
    } catch (e) {
        console.error("setup: could not tell somebody their teams moved:", e.message);
    }
}

// ── THE TEAM ITSELF CHANGED, NOT WHO IS IN IT ────────────────────────────
//
//  Renamed, archived, reopened, deleted, or its lead moved. Everybody in
//  the team is told, through the team's own socket room, and that is the
//  whole message: a team id and one word for what sort of change it was.
//
//  IT CARRIES NO ANSWER, ONLY THE NEWS THAT THERE IS A NEW ONE. The
//  browser then asks the server what it may see, which keeps that
//  decision in one place. A payload saying "the team is now called X"
//  would be a second place, and the day the two disagreed the browser
//  would win, which is the wrong way round.
//
//  BEST EFFORT. If nobody is connected, or the socket server is not
//  attached, nothing happens and the sixty second sweep still catches it.
function tellTeamChanged(teamId, what) {
    const id = Number(teamId);
    if (!id) return;
    try {
        bus.toTeam(id, "team:changed", { team_id: id, what: String(what || "changed") });
    } catch (e) {
        console.error("setup: could not tell a team it changed:", e.message);
    }
}

// Everybody currently in a team, by member key. Read BEFORE a change that
// takes people out, because afterwards there is nobody left to tell.
async function liveMemberKeys(teamId) {
    const id = Number(teamId);
    if (!id) return [];
    try {
        const rows = await q(
            `SELECT member_key FROM team_member
              WHERE team_id = ? AND removed_time IS NULL`,
            [id]
        );
        return rows.map((r) => r.member_key).filter(Boolean);
    } catch (e) {
        console.error("setup: could not read who is in a team:", e.message);
        return [];
    }
}

// THE TEAM LIST OF THESE PEOPLE HAS MOVED. Sent to each person's own
// socket room rather than the team's, because somebody who has just been
// added is not in the team room yet and somebody just taken out is about
// to leave it.
function tellTeamsMovedMany(memberKeys) {
    const keys = [...new Set((memberKeys || []).filter(Boolean))];
    if (!keys.length) return;
    try {
        bus.toMembers(keys, "session:teams", { reason: "membership" });
    } catch (e) {
        console.error("setup: could not tell people their teams moved:", e.message);
    }
}

// ── SOMETHING AN ADMIN CONTROLS HAS MOVED ────────────────────────────────
//
//  The invite list, the blocked addresses, the escalation recipient list,
//  the settings. None of these belongs to one team or one person, so
//  there is no room to address: every browser is told, and every browser
//  asks the server for its own answer.
//
//  WHAT TRAVELS IS ONE WORD AND NOTHING ELSE. "invites", "blocks",
//  "escalation-recipients", "settings". A client's browser has no screen
//  listening for any of them and does nothing at all with it; an admin's
//  browser re-reads the screen it has open, scoped as it always was. See
//  the header of toEveryone in server/realtime/bus.js for why a fanout is
//  allowed to carry news and never an answer.
//
//  BEST EFFORT, AND NOTHING DEPENDS ON IT. Every one of these screens also
//  re-reads when the tab comes back, so a browser that missed the event is
//  a tab away from being right.
function tellSetupChanged(what) {
    try {
        bus.toEveryone("setup:changed", { what: String(what || "changed") });
    } catch (e) {
        console.error("setup: could not announce a change:", e.message);
    }
}

// ── CUTTING SOMEBODY OFF NOW RATHER THAN WITHIN THE MINUTE ───────────────
//
//  Suspending a client, blocking an address and deactivating a person all
//  already stamp sessions_revoked_at, and the sweep closes the sockets
//  inside the minute it promises. THAT STAYS, AND IT IS THE GUARANTEE.
//  This is only the hurry: the same people, told and disconnected in the
//  same breath as the save, so a blocked person does not sit in an open
//  conversation for another fifty seconds.
//
//  The sweep underneath is what makes this safe to let fail. If the socket
//  server is not attached, if a key is wrong, if the emit throws, the
//  minute still holds.
//
//  THE SENTENCE THEY SEE IS THE SERVER'S. The browser shows what it is
//  handed, so these read like something a person can act on rather than
//  like an error.
function endSessionsFor(memberKeys, message) {
    const keys = [...new Set((memberKeys || []).filter(Boolean))];
    if (!keys.length) return;
    for (const key of keys) {
        try {
            bus.endFor(key, message);
        } catch (e) {
            console.error("setup: could not close a session:", e.message);
        }
    }
}

// Who is signed in under a client, by member key. Read for the same reason
// liveMemberKeys is: afterwards the rows say "blocked" and the people are
// still connected, so the list has to be taken while it is still true.
async function clientUserKeys(clientId, email = null) {
    const id = idOf(clientId);
    if (!id) return [];
    try {
        const rows = email
            ? await q(
                `SELECT client_user_id FROM client_user
                  WHERE client_id = ? AND email = ? AND deleted_time IS NULL`,
                [id, email]
            )
            : await q(
                `SELECT client_user_id FROM client_user
                  WHERE client_id = ? AND deleted_time IS NULL`,
                [id]
            );
        return rows.map((r) => `c:${r.client_user_id}`);
    } catch (e) {
        console.error("setup: could not read who is signed in for a client:", e.message);
        return [];
    }
}

async function clientInScope(req, client_id) {
    const id = idOf(client_id);
    if (!id) return null;
    const rows = await q(
        `SELECT client_id, depr_client_id, name, short_code, status, created_time
           FROM client
          WHERE client_id = ? AND deleted_time IS NULL
          LIMIT 1`,
        [id]
    );
    if (!rows[0]) return null;
    if (!gate.canUseClient(req.setupScope, rows[0].client_id)) return null;
    return rows[0];
}

// ── A health check behind the key ────────────────────────────────────────
// So the proxy and the shared key can be proved working end to end without
// changing anything. Says who dChat thinks is calling, which is the single
// most useful thing when the two sides disagree.
router.get("/ping", handle(async (req, res) => {
    res.json({
        ok: true,
        app: "dChat",
        actingAs: { emp_id: req.setupActor.emp_id, name: req.setupActor.name, tier: req.setupActor.tier },
        scope: req.setupScope.all
            ? "all clients"
            : `${req.setupScope.clients.size} client(s), ${req.setupScope.teams.size} team(s)`,
    });
}));

// ── The dEpr picker ──────────────────────────────────────────────────────
// Which company in dEpr is this, so a dChat workspace can be created from
// what dEpr already knows instead of somebody retyping a name and a domain
// and getting one of them slightly wrong.
//
// READ ONLY, AND THROUGH server/auth/depr.js ONLY. That module refuses to
// send anything but a SELECT, and dchat_app holds SELECT and nothing else on
// the four dEpr tables. Nothing here was granted for this feature.
//
// Admin only, like creating a client. A Sub Admin cannot create one, so
// offering them the list would be offering a choice they cannot act on.
router.get("/depr-clients", handle(async (req, res) => {
    if (req.setupActor.tier !== "admin") {
        return res.status(403).json({ message: "Only an Admin can add a client." });
    }

    const search = typeof req.query.search === "string" ? req.query.search.slice(0, 80) : "";

    let companies;
    try {
        companies = await depr.listClientsWithDomains({ search, limit: 200 });
    } catch (e) {
        // dEpr being unreachable must not read as "dEpr has no clients",
        // which would send somebody off to create one by hand that already
        // exists there.
        console.error("setup: could not read the dEpr client list:", e.message);
        return res.status(503).json({
            message: "dChat cannot reach dEpr right now. You can still add a client by hand.",
        });
    }

    // Which of them dChat already has. Read in one go rather than per row.
    const linkedRows = await q(
        `SELECT client_id, depr_client_id, name
           FROM client
          WHERE depr_client_id IS NOT NULL AND deleted_time IS NULL`
    );
    const linked = new Map(linkedRows.map((r) => [String(r.depr_client_id), r]));

    res.json({
        companies: companies.map((c) => {
            const already = linked.get(String(c.depr_client_id)) || null;
            return {
                ...c,
                // dEpr says which domain it considers primary. Used rather
                // than "the first one", which would be alphabetical luck.
                primary_domain: c.primary_domain && c.domains.includes(c.primary_domain)
                    ? c.primary_domain
                    : (c.domains[0] || null),
                already_added: Boolean(already),
                linked_client_id: already ? already.client_id : null,
                linked_name: already ? already.name : null,
                // Said here rather than worked out on the screen, so the
                // list of what counts as a public mailbox lives in one place.
                public_domains: c.domains.filter((d) => PUBLIC_DOMAINS.has(d)),
            };
        }),
    });
}));

// ── Clients ──────────────────────────────────────────────────────────────

router.get("/clients", handle(async (req, res) => {
    const only = gate.clientFilter(req.setupScope);
    const where = only ? "AND c.client_id IN (?)" : "";
    const params = only ? [only] : [];

    const rows = await q(
        `SELECT c.client_id, c.name, c.short_code, c.status, c.depr_client_id, c.created_time,
                (SELECT GROUP_CONCAT(d.domain ORDER BY d.is_primary DESC, d.domain SEPARATOR ',')
                   FROM client_domain d
                  WHERE d.client_id = c.client_id AND d.removed_time IS NULL) AS domains,
                (SELECT COUNT(*) FROM client_user u
                  WHERE u.client_id = c.client_id AND u.deleted_time IS NULL) AS client_users,
                (SELECT COUNT(DISTINCT tm.emp_id)
                   FROM team_member tm JOIN team t ON t.team_id = tm.team_id
                  WHERE t.client_id = c.client_id AND tm.removed_time IS NULL
                    AND t.deleted_time IS NULL AND tm.member_type = 'employee') AS aligned_staff
           FROM client c
          WHERE c.deleted_time IS NULL ${where}
          ORDER BY c.name`,
        params
    );

    // NO "WHICH ROW IS US" HERE ANY MORE. Every client is the same kind of
    // thing on this screen, Dolluz Corp included: it has client users, and
    // the only address refused is one that belongs to an employee. See the
    // note above createInvite.
    res.json({
        clients: rows.map((r) => ({
            ...r,
            domains: r.domains ? r.domains.split(",") : [],
            client_users: Number(r.client_users),
            aligned_staff: Number(r.aligned_staff),
        })),
    });
}));

router.post("/clients", handle(async (req, res) => {
    // Only an Admin creates a client. A Sub Admin is scoped TO clients, so
    // letting one create a client would let them mint their own scope.
    if (req.setupActor.tier !== "admin") {
        return res.status(403).json({ message: "Only an Admin can create a client." });
    }

    const name = text(req.body?.name, 160);
    const shortCode = text(req.body?.short_code, 20);
    const deprId = req.body?.depr_client_id ? text(req.body.depr_client_id, 20) : null;

    // One domain or several. A client picked from dEpr brings every domain
    // dEpr has for it; one typed by hand brings one. Both arrive here, and
    // the first in the list is the primary.
    const asked = Array.isArray(req.body?.domains)
        ? req.body.domains
        : (req.body?.domain ? [req.body.domain] : []);

    const domains = [];
    for (const raw of asked.slice(0, 20)) {
        const d = normalDomain(raw);
        if (!d) {
            return bad(res, `"${String(raw).slice(0, 60)}" does not look like an email domain. Use a form like hcltech.com.`);
        }
        if (!domains.includes(d)) domains.push(d);
    }

    if (!name) return bad(res, "Enter the client's name.");
    if (!shortCode) return bad(res, "Enter a short code for the client.");
    if (!/^[A-Za-z0-9_-]+$/.test(shortCode)) {
        return bad(res, "A short code can use letters, numbers, hyphens and underscores only.");
    }

    // A dEpr id arriving over the wire is not trusted just because the
    // dropdown usually sends a good one. An id dEpr does not know would
    // link the workspace to nothing, and every later screen that reads dEpr
    // for this client would come up empty with no clue why. So the link is
    // confirmed against dEpr before it is stored, and a link that cannot be
    // confirmed is refused rather than written on a guess.
    if (deprId) {
        let company = null;
        try {
            company = await depr.getClient(deprId);
        } catch (e) {
            return res.status(503).json({
                message: "dChat cannot reach dEpr right now, so it cannot confirm that link."
                    + " Create the client without it and link it later.",
            });
        }
        if (!company) {
            return bad(res, "dEpr does not have a client with that id. Pick one from the list again.");
        }
    }

    // A domain belongs to one client, so a clash has to be found BEFORE the
    // client row is written. Otherwise a half-made workspace is left behind
    // with no domains and somebody has to clean it up.
    if (domains.length) {
        const held = await q(
            `SELECT domain FROM client_domain WHERE domain IN (?) AND removed_time IS NULL`,
            [domains]
        );
        if (held.length) {
            return res.status(409).json({
                message: held.length === 1
                    ? `${held[0].domain} is already mapped to another client.`
                    : `These domains are already mapped to another client: ${held.map((r) => r.domain).join(", ")}.`,
            });
        }
    }

    const result = await q(
        `INSERT INTO client (depr_client_id, name, short_code, status, created_by)
         VALUES (?, ?, ?, 'active', ?)`,
        [deprId, name, shortCode.toUpperCase(), req.setupActor.emp_id]
    );
    const client_id = result.insertId;

    for (let i = 0; i < domains.length; i += 1) {
        // A removed row for the same domain may exist from an earlier life,
        // and the unique key is on the domain alone, so reuse it.
        const prior = await q(
            `SELECT domain_id FROM client_domain WHERE domain = ? LIMIT 1`,
            [domains[i]]
        );
        if (prior[0]) {
            await q(
                `UPDATE client_domain
                    SET client_id = ?, is_primary = ?, created_by = ?, created_time = NOW(3),
                        removed_time = NULL, removed_by = NULL
                  WHERE domain_id = ?`,
                [client_id, i === 0 ? 1 : 0, req.setupActor.emp_id, prior[0].domain_id]
            );
        } else {
            await q(
                `INSERT INTO client_domain (client_id, domain, is_primary, created_by)
                 VALUES (?, ?, ?, ?)`,
                [client_id, domains[i], i === 0 ? 1 : 0, req.setupActor.emp_id]
            );
        }
    }

    const risky = domains.filter((d) => PUBLIC_DOMAINS.has(d));

    await history.record(req, {
        actor: req.setupActor,
        action: "Client created",
        entity_type: "client",
        entity_id: String(client_id),
        client_id,
        summary: [
            `Workspace created for ${name}`,
            deprId ? `linked to dEpr ${deprId}` : "not linked to dEpr",
            domains.length
                ? `${domains.length === 1 ? "domain" : "domains"} ${domains.join(", ")}`
                : "no domain yet",
            // In the trail as well as on the screen. Whoever reads this in a
            // year needs to know the gate was wide for this client.
            risky.length ? `WARNING: ${risky.join(", ")} is a public mailbox domain` : "",
        ].filter(Boolean).join(", "),
    });

    res.status(201).json({
        client_id, name, short_code: shortCode.toUpperCase(),
        domains, depr_client_id: deprId, public_domains: risky,
    });
}));

router.get("/clients/:id", handle(async (req, res) => {
    const client = await clientInScope(req, req.params.id);
    if (!client) return notFound(res);

    const domains = await q(
        `SELECT domain_id, domain, is_primary
           FROM client_domain
          WHERE client_id = ? AND removed_time IS NULL
          ORDER BY is_primary DESC, domain`,
        [client.client_id]
    );

    res.json({ client, domains });
}));

router.patch("/clients/:id", handle(async (req, res) => {
    const client = await clientInScope(req, req.params.id);
    if (!client) return notFound(res);

    const changes = [];
    const sets = [];
    const params = [];

    if (req.body?.name !== undefined) {
        const name = text(req.body.name, 160);
        if (!name) return bad(res, "Enter the client's name.");
        if (name !== client.name) {
            sets.push("name = ?"); params.push(name);
            changes.push(`renamed from ${client.name} to ${name}`);
        }
    }

    if (req.body?.short_code !== undefined) {
        const code = text(req.body.short_code, 20);
        if (!code) return bad(res, "Enter a short code for the client.");
        if (!/^[A-Za-z0-9_-]+$/.test(code)) {
            return bad(res, "A short code can use letters, numbers, hyphens and underscores only.");
        }
        if (code.toUpperCase() !== client.short_code) {
            sets.push("short_code = ?"); params.push(code.toUpperCase());
            changes.push(`short code changed to ${code.toUpperCase()}`);
        }
    }

    if (req.body?.status !== undefined) {
        const status = String(req.body.status);
        if (!["active", "suspended", "archived"].includes(status)) {
            return bad(res, "A client is active, suspended or archived.");
        }
        // Suspending or archiving a client must reach the people already
        // connected, not wait for them to click something. Their sessions
        // are ended below, and the sweep closes their sockets inside the
        // minute.
        if (status !== client.status) {
            sets.push("status = ?"); params.push(status);
            changes.push(`status changed from ${client.status} to ${status}`);
        }
    }

    if (!sets.length) return res.json({ client_id: client.client_id, changed: false });

    sets.push("updated_by = ?");
    params.push(req.setupActor.emp_id, client.client_id);

    await q(`UPDATE client SET ${sets.join(", ")} WHERE client_id = ?`, params);

    // A client that is no longer active must not leave its people signed in.
    const nowClosed = req.body?.status && req.body.status !== "active" && req.body.status !== client.status;
    // Taken BEFORE the write, while the rows still say who was live.
    const signedIn = nowClosed ? await clientUserKeys(client.client_id) : [];
    if (nowClosed) {
        await q(
            `UPDATE client_user
                SET sessions_revoked_at = NOW(3), updated_by = ?
              WHERE client_id = ? AND deleted_time IS NULL`,
            [req.setupActor.emp_id, client.client_id]
        );
    }

    await history.record(req, {
        actor: req.setupActor,
        action: "Client updated",
        entity_type: "client",
        entity_id: String(client.client_id),
        client_id: client.client_id,
        summary: `${client.name}: ${changes.join("; ")}${nowClosed ? "; every session closed" : ""}`,
    });

    // Out now rather than within the minute. The revoke stamp above and the
    // sweep are the guarantee; this is the same thing without the wait.
    if (nowClosed) {
        endSessionsFor(
            signedIn,
            "Your workspace has been closed. Talk to your Dolluz contact if you think this is wrong."
        );
    }

    res.json({ client_id: client.client_id, changed: true });
}));

// ── Email domains ────────────────────────────────────────────────────────
// Only an address at one of these may be invited into the client. The
// column is unique across the whole table on purpose: one domain belongs to
// one client, or an invite could not say which workspace it was for.

router.post("/clients/:id/domains", handle(async (req, res) => {
    const client = await clientInScope(req, req.params.id);
    if (!client) return notFound(res);

    const domain = normalDomain(req.body?.domain);
    if (!domain) return bad(res, "That does not look like an email domain. Use a form like hcltech.com.");

    // The domain column is unique across the whole table, so a re-add has to
    // reuse the existing row. CHECKED BEFORE ANYTHING IS WRITTEN: an upsert
    // would have already touched another client's row by the time it found
    // out the domain was theirs.
    const held = await q(
        `SELECT domain_id, client_id, removed_time FROM client_domain WHERE domain = ? LIMIT 1`,
        [domain]
    );

    if (held[0] && held[0].removed_time === null) {
        if (Number(held[0].client_id) === Number(client.client_id)) {
            return res.status(409).json({ message: "That domain is already allowed for this client." });
        }
        // Says nothing about WHICH client holds it. A Sub Admin must not be
        // able to map the directory of clients by trying domains.
        return res.status(409).json({ message: "That email domain is already mapped to a client." });
    }

    const existing = await q(
        `SELECT COUNT(*) AS n FROM client_domain WHERE client_id = ? AND removed_time IS NULL`,
        [client.client_id]
    );
    const isFirst = Number(existing[0].n) === 0;

    if (held[0]) {
        // A removed row, possibly another client's. Moving it is the only way
        // to honour the unique key, and the trail records the move.
        await q(
            `UPDATE client_domain
                SET client_id = ?, is_primary = ?, created_by = ?, created_time = NOW(3),
                    removed_time = NULL, removed_by = NULL
              WHERE domain_id = ?`,
            [client.client_id, isFirst ? 1 : 0, req.setupActor.emp_id, held[0].domain_id]
        );
    } else {
        await q(
            `INSERT INTO client_domain (client_id, domain, is_primary, created_by)
             VALUES (?, ?, ?, ?)`,
            [client.client_id, domain, isFirst ? 1 : 0, req.setupActor.emp_id]
        );
    }

    await history.record(req, {
        actor: req.setupActor,
        action: "Domain added",
        entity_type: "domain",
        entity_id: domain,
        client_id: client.client_id,
        summary: `${domain} allowed for ${client.name}`,
    });

    res.status(201).json({ domain });
}));

// ── WHO WOULD BE LEFT BEHIND BY RETIRING A DOMAIN ────────────────────────
// Everybody at this client whose address is at that exact domain.
//
// A client user's email sits at one domain and one only, so no other domain
// this client holds can cover them: retiring theirs leaves them signed up
// at an address the client no longer allows. Nobody should be able to
// create that state by editing a text box, which is what used to happen -
// the retire went through and the history line said, out loud, that people
// already signed up keep their accounts.
//
// A deleted user is not counted. Somebody who has been removed is not left
// behind by anything.
async function usersAtDomain(clientId, domain) {
    const at = String(domain || "").toLowerCase();
    if (!at) return [];
    return q(
        `SELECT client_user_id, email, first_name, last_name, status
           FROM client_user
          WHERE client_id = ?
            AND deleted_time IS NULL
            AND LOWER(SUBSTRING_INDEX(email, '@', -1)) = ?
          ORDER BY first_name, email`,
        [clientId, at]
    );
}

// The sentence both the refusal and the warning are built from, so the
// screen and the server cannot word the same fact differently.
function orphanMessage(domain, people) {
    const many = people.length !== 1;
    return `${people.length} ${many ? "people" : "person"} at this client `
        + `${many ? "have addresses" : "has an address"} at ${domain}. `
        + "Removing it would leave them signed up at an address "
        + `this client no longer allows. Remove or move ${many ? "those users" : "that user"} first.`;
}

router.delete("/clients/:id/domains/:domainId", handle(async (req, res) => {
    const client = await clientInScope(req, req.params.id);
    if (!client) return notFound(res);

    const domainId = idOf(req.params.domainId);
    if (!domainId) return notFound(res);

    const rows = await q(
        `SELECT domain FROM client_domain
          WHERE domain_id = ? AND client_id = ? AND removed_time IS NULL
          LIMIT 1`,
        [domainId, client.client_id]
    );
    if (!rows[0]) return notFound(res);

    // THE GATE. Refused before anything is written, and refused here rather
    // than only on the screen, because the screen is not the only caller.
    const stranded = await usersAtDomain(client.client_id, rows[0].domain);
    if (stranded.length) {
        return res.status(409).json({
            message: orphanMessage(rows[0].domain, stranded),
            users: stranded.map((u) => ({
                client_user_id: u.client_user_id,
                name: [u.first_name, u.last_name].filter(Boolean).join(" ") || u.email,
                email: u.email,
                status: u.status,
            })),
        });
    }

    await q(
        `UPDATE client_domain
            SET removed_time = NOW(3), removed_by = ?, is_primary = 0
          WHERE domain_id = ?`,
        [req.setupActor.emp_id, domainId]
    );

    await history.record(req, {
        actor: req.setupActor,
        action: "Domain removed",
        entity_type: "domain",
        entity_id: rows[0].domain,
        client_id: client.client_id,
        summary: `${rows[0].domain} no longer allowed for ${client.name}.`,
    });

    res.json({ removed: rows[0].domain });
}));

// ── GET /clients/:id/domains/:domainId/stranded ──────────────────────────
// Would retiring this domain leave anybody behind, and who?
//
// Read only, and the same question the DELETE above answers by refusing.
// The screen asks this BEFORE it changes a domain, because changing one is
// two writes - add the new, retire the old - and finding out at the second
// would leave the client holding both.
router.get("/clients/:id/domains/:domainId/stranded", handle(async (req, res) => {
    const client = await clientInScope(req, req.params.id);
    if (!client) return notFound(res);

    const domainId = idOf(req.params.domainId);
    if (!domainId) return notFound(res);

    const rows = await q(
        `SELECT domain FROM client_domain
          WHERE domain_id = ? AND client_id = ? AND removed_time IS NULL
          LIMIT 1`,
        [domainId, client.client_id]
    );
    if (!rows[0]) return notFound(res);

    const stranded = await usersAtDomain(client.client_id, rows[0].domain);
    res.json({
        domain: rows[0].domain,
        can_remove: stranded.length === 0,
        message: stranded.length ? orphanMessage(rows[0].domain, stranded) : "",
        users: stranded.map((u) => ({
            client_user_id: u.client_user_id,
            name: [u.first_name, u.last_name].filter(Boolean).join(" ") || u.email,
            email: u.email,
            status: u.status,
        })),
    });
}));

// ── Client users ─────────────────────────────────────────────────────────

router.get("/clients/:id/users", handle(async (req, res) => {
    const client = await clientInScope(req, req.params.id);
    if (!client) return notFound(res);

    const users = await q(
        `SELECT client_user_id, email, first_name, last_name, status,
                last_login_time, created_time,
                (password_hash IS NOT NULL) AS has_password
           FROM client_user
          WHERE client_id = ? AND deleted_time IS NULL
          ORDER BY first_name, email`,
        [client.client_id]
    );

    res.json({
        users: users.map((u) => ({ ...u, has_password: Boolean(Number(u.has_password)) })),
    });
}));

router.patch("/users/:id", handle(async (req, res) => {
    const userId = idOf(req.params.id);
    if (!userId) return notFound(res);

    const rows = await q(
        `SELECT client_user_id, client_id, email, first_name, last_name, status
           FROM client_user
          WHERE client_user_id = ? AND deleted_time IS NULL
          LIMIT 1`,
        [userId]
    );
    const user = rows[0];
    if (!user) return notFound(res);
    if (!gate.canUseClient(req.setupScope, user.client_id)) return outOfScope(res);

    const status = String(req.body?.status || "");
    if (!["active", "deactivated", "blocked"].includes(status)) {
        return bad(res, "A client user is active, deactivated or blocked.");
    }
    if (status === user.status) return res.json({ client_user_id: userId, changed: false });

    // An invited person becomes active by accepting their invite and setting
    // a password, never by an admin switching them on. Flipping the column
    // would make an account with no password that the gate treats as live.
    // Somebody merely ADDED is further back still: nobody has even told
    // them, so there is nothing for them to have accepted.
    if (user.status === "invited" && status === "active") {
        return bad(res, "This person has not accepted their invite yet. Send the invite again instead.");
    }
    if (user.status === "added" && status === "active") {
        return bad(res, "Nobody has invited this person yet. Invite them from Invites and Access first.");
    }

    // THE SIDE EFFECT THAT IS WHY THIS LIVES IN dCHAT AND NOT IN dADMIN.
    // Deactivating or blocking stamps sessions_revoked_at, which the gate
    // compares against every token and every open socket. dAdmin could
    // write this column; it could not close the sockets.
    const ending = status !== "active";

    await q(
        `UPDATE client_user
            SET status = ?, updated_by = ?
                ${ending ? ", sessions_revoked_at = NOW(3)" : ""}
          WHERE client_user_id = ?`,
        [status, req.setupActor.emp_id, userId]
    );

    const who = `${user.first_name || ""} ${user.last_name || ""}`.trim() || user.email;

    await history.record(req, {
        actor: req.setupActor,
        action: status === "active" ? "User reactivated" : `User ${status}`,
        entity_type: "client_user",
        entity_id: String(userId),
        client_id: user.client_id,
        summary: ending
            ? `${who} ${status}, sessions closed`
            : `${who} reactivated`,
    });

    if (ending) {
        endSessionsFor(
            [`c:${userId}`],
            status === "blocked"
                ? "Your access to dChat has been blocked. Talk to your Dolluz contact."
                : "Your dChat account has been switched off. Talk to your Dolluz contact."
        );
    }

    res.json({ client_user_id: userId, changed: true, sessionsClosed: ending });
}));

// ── Teams ────────────────────────────────────────────────────────────────
//  A team is the unit of privacy in dChat. Everything a person can see, in
//  the app and over the socket, is decided by which teams they are in, so
//  these routes are the ones the isolation tests point at hardest.
//
//  WHY TEAMS ARE NOT NESTED UNDER /clients. dAdmin maps a URL prefix to the
//  page that guards it, and /clients belongs to Configure Clients. A team
//  route under /clients would be guarded by the wrong page, so a Sub Admin
//  with Configure Clients and no Teams and Mapping could still change
//  membership. The client is a query parameter instead.
//
//  SOME ADMINS ARE IN EVERY TEAM, AND THEY HAVE ROWS FOR IT. The frozen
//  screen shows them as "All teams / Always in". That could have been drawn
//  without storing anything, but then the screen and the data would
//  disagree, and the data is what the socket reads. So each of them gets a
//  real member row, auto_added = 1, written when a team is created and
//  topped up whenever a member list is read. Removing one is refused, which
//  is what "Always in" means.
//
//  WHICH admins is the `always_in_every_team` setting, NOT the whole Admin
//  tier. This was every live Admin and is no longer: see the header of
//  utils/always_in.js for why that was too wide a door to leave open.
//
//  THREE THINGS ASK "IS THIS PERSON ALWAYS IN", AND THEY ALL ASK THE LIST.
//  The badge on the member row, the switch that takes them out and puts
//  them back, and the refusal to remove them by hand. They used to disagree:
//  the switch asked the named list while the badge and the refusal asked
//  `auto_added` on the row, which means "the top-up put this row here at
//  some point" and is a fact about the past, not about the list today.
//
//  The two drifted apart the day the list was narrowed. Phase 1 put every
//  dAdmin Admin into every team, so people who are not on the list still
//  carry `auto_added = 1`. The screen called them "Always in", the refusal
//  would not let anybody remove them, and the switch never touched them
//  because it reads the list: stuck in every workspace, by a decision taken
//  weeks ago and since reversed.
//
//  So all three now ask `isAlwaysIn`, below: on the list AND the row was
//  auto-added. A stale `auto_added` row for somebody off the list is an
//  ordinary membership, removable like any other, and the screen says so.

// ONE ANSWER TO "IS THIS PERSON ALWAYS IN THIS TEAM", for the badge, the
// remove-refusal and nothing else to invent its own.
//
// Both halves are needed. The list alone would call somebody always-in
// before the top-up had given them a row. `auto_added` alone is the stale
// flag described above. Together they mean: this row is here because of the
// always-in rule, and that rule still names this person.
//
// `named` is the list from alwaysInEmployees(), read once by the caller
// rather than per row, because it asks the directory.
function isAlwaysIn(row, named) {
    if (row.member_type !== "employee") return false;
    if (!Number(row.auto_added)) return false;
    return named.includes(String(row.emp_id));
}

// Which dChat role to show beside an employee. The tier comes from dAdmin
// and nothing here can change it; the screen says as much under the table.
const ROLE_LABEL = Object.freeze({
    admin: "Super admin",
    subadmin: "Sub-admin",
    manager: "dChat User",
    user: "dChat User",
});

async function teamInScope(req, team_id) {
    const id = idOf(team_id);
    if (!id) return null;
    const rows = await q(
        `SELECT t.team_id, t.client_id, t.name, t.lead_emp_id, t.status,
                t.include_always_in, c.name AS client_name
           FROM team t
           JOIN client c ON c.client_id = t.client_id
          WHERE t.team_id = ? AND t.deleted_time IS NULL AND c.deleted_time IS NULL
          LIMIT 1`,
        [id]
    );
    if (!rows[0]) return null;
    if (!gate.canUseTeam(req.setupScope, rows[0].team_id, rows[0].client_id)) return null;
    return rows[0];
}

// Everybody on the always-in list gets a member row in this workspace. Runs
// when a workspace is made and again whenever its members are listed, so
// somebody added to that list last week is in the workspace today without
// anybody remembering to put them there.
//
// TWO THINGS IT USED TO DO AND NO LONGER DOES, both R5, both bugs.
//
// 1. IT UNDID A REMOVAL. The ON DUPLICATE KEY UPDATE cleared removed_time,
//    so taking one of these people out of a workspace worked right up until
//    somebody opened the member list, and then they were back. Nobody was
//    told, nothing was logged, and the person doing the removing had no way
//    to know it had not stuck. The clause is now a no-op on a row that
//    already exists: an explicit removal stands, and the insert still adds
//    anybody who has no row at all.
//
// 2. IT IGNORED THE WORKSPACE'S OWN ANSWER. `team.include_always_in`, from
//    handover 023, says whether this workspace wants them. Off means nobody
//    is added and nothing is topped up. It does NOT mean they stop hearing
//    about escalations: that audience is read from the setting and never
//    from membership, which is checked by a test of its own.
//
// It still adds nobody to the CLIENT and gives nobody any access they did
// not have: these are Admins, and the list is narrowed to Admins in
// utils/always_in.js.
// The switch, read from a row that has already been loaded. A row from
// before handover 023 has no column at all, and that reads as on, which is
// what the column's default says and what every workspace did before it
// existed.
const includeOn = (v) => !(Number(v) === 0 || v === false);

// 3. AND THE THING IT MUST DO AGAIN, which cost sir every chat he had.
//
//    Fix 1 above and the "Include me" switch fought each other. Switching
//    the switch OFF sets removed_time on these rows. Switching it back ON
//    calls this, whose insert collides with the row that is already there
//    and, because of fix 1, does nothing at all. removed_time was never
//    cleared, so the switch worked one way only: off took sir out of a
//    workspace and on did not put him back. A DM is filed under a team, so
//    his one to one chats went with the workspace.
//
//    `restore` is how the two are told apart. It is true ONLY when the
//    switch has just been turned on, never on the routine top-up that runs
//    every time somebody opens a member list, and it puts back only the
//    rows the switch itself removed: auto_removed = 1, set by
//    dropAutoAdded and by nothing else. A removal somebody made by hand
//    has auto_removed = 0 and stays removed, which is fix 1, still working.
//
//    See handover 026 for the column.
async function topUpAdmins(team_id, actingEmpId, include = true, restore = false) {
    // The workspace's own answer, first, because when it is off there is
    // nothing to ask the directory about.
    if (!includeOn(include)) return;

    // The named list, not the tier. alwaysInEmployees never throws: an
    // unreachable directory gives an empty list, and a member list that
    // loads with the rows already in place is better than one that will not
    // load at all.
    const admins = await alwaysInEmployees();
    if (!admins.length) return;

    // Put back what the switch took out, before adding anybody new, so a
    // person who has both a removed row and a place on the list ends up
    // with one live row rather than a collision.
    if (restore) {
        await q(
            `UPDATE team_member
                SET removed_time = NULL, removed_by = NULL,
                    auto_removed = 0, auto_added = 1, can_invite = 1
              WHERE team_id = ? AND member_type = 'employee'
                AND emp_id IN (?)
                AND auto_removed = 1
                AND removed_time IS NOT NULL`,
            [team_id, admins]
        );
    }

    for (const emp_id of admins) {
        await q(
            `INSERT INTO team_member (team_id, member_type, emp_id, can_invite, auto_added, added_by)
             VALUES (?, 'employee', ?, 1, 1, ?)
             ON DUPLICATE KEY UPDATE team_member_id = team_member_id`,
            [team_id, emp_id, actingEmpId]
        );
    }

    // A team's rooms hold the team, so anybody now in the team is in them.
    // See utils/team_chat.js.
    await teamChat.syncRoomMembers(team_id, `e:${actingEmpId}`);
}

// Switching "Include me" off takes those people out of the workspace, and
// only the rows this top-up put there: auto_added = 1 and nobody has since
// re-added them by hand. Somebody added on purpose stays, because a switch
// about automatic membership has no business undoing a human decision.
//
// A removal here is a removal like any other: removed_time and removed_by
// are set, the row stays for the record, and nothing is deleted.
//
// IT ALSO LEAVES A MARK NOW, auto_removed = 1, and that mark is the whole
// of how switching the switch back on knows what to put back. Without it a
// switch removal and a removal somebody meant look identical, which is how
// the switch ended up being one way only. See handover 026 and the note on
// topUpAdmins.
async function dropAutoAdded(team_id, actingEmpId) {
    const named = await alwaysInEmployees();
    if (!named.length) return 0;

    const done = await q(
        `UPDATE team_member
            SET removed_time = NOW(3), removed_by = ?, auto_removed = 1
          WHERE team_id = ? AND member_type = 'employee'
            AND emp_id IN (?) AND auto_added = 1 AND removed_time IS NULL`,
        [actingEmpId, team_id, named]
    );

    // Out of the team is out of its rooms, in the same breath. The half of
    // syncRoomMembers that removes is the one carrying the privacy
    // promise: see the header of utils/team_chat.js.
    await teamChat.syncRoomMembers(team_id, `e:${actingEmpId}`);

    return done.affectedRows || 0;
}

router.get("/teams", handle(async (req, res) => {
    const askedClient = req.query.client_id ? idOf(req.query.client_id) : null;
    if (req.query.client_id && !askedClient) return bad(res, "That is not a client.");

    const where = ["t.deleted_time IS NULL", "c.deleted_time IS NULL"];
    const params = [];
    if (askedClient) {
        const client = await clientInScope(req, askedClient);
        if (!client) return notFound(res);
        where.push("t.client_id = ?");
        params.push(client.client_id);
    } else {
        // No client asked for: every team the caller may administer. A Sub
        // Admin granted one team sees that team, not its whole client.
        const scope = req.setupScope;
        if (!scope.all) {
            const clients = scope.clients.size ? [...scope.clients] : [-1];
            const teams = scope.teams.size ? [...scope.teams] : [-1];
            where.push("(t.client_id IN (?) OR t.team_id IN (?))");
            params.push(clients, teams);
        }
    }

    const rows = await q(
        `SELECT t.team_id, t.client_id, t.name, t.lead_emp_id, t.status, t.created_time,
                t.include_always_in, c.name AS client_name,
                (SELECT COUNT(*) FROM team_member tm
                  WHERE tm.team_id = t.team_id AND tm.removed_time IS NULL) AS members,
                (SELECT COUNT(*) FROM client_invite ci
                  WHERE ci.team_id = t.team_id AND ci.status = 'sent') AS pending_invites,
                -- Whether the team's own chat exists yet. Nothing draws a
                -- channel count any more: a team has exactly one room and
                -- it is made with the team.
                (SELECT cv.conversation_id FROM conversation cv
                  WHERE cv.team_id = t.team_id AND cv.is_team_chat = 1
                    AND cv.deleted_time IS NULL LIMIT 1) AS team_chat_id
           FROM team t
           JOIN client c ON c.client_id = t.client_id
          WHERE ${where.join(" AND ")}
          ORDER BY c.name, t.name`,
        params
    );

    // The lead's name, resolved once for the whole list rather than per row.
    const names = new Map();
    try {
        for (const e of await dadmin.listActiveEmployees()) names.set(e.emp_id, e.name);
    } catch (e) {
        console.error("setup: team list could not resolve lead names:", e.message);
    }

    res.json({
        teams: rows.map((t) => ({
            ...t,
            members: Number(t.members),
            team_chat_id: t.team_chat_id ? Number(t.team_chat_id) : null,
            pending_invites: Number(t.pending_invites),
            // A real true or false, not MySQL's 1 and 0, because the switch
            // in dAdmin is a checkbox and "0" is true in a browser.
            include_always_in: Number(t.include_always_in) === 1,
            lead_name: t.lead_emp_id ? (names.get(t.lead_emp_id) || t.lead_emp_id) : null,
        })),
    });
}));

router.post("/teams", handle(async (req, res) => {
    const client = await clientInScope(req, req.body?.client_id);
    if (!client) return notFound(res);

    // A TEAM GRANT IS NOT A CLIENT GRANT. scopeFor lets a team grant imply
    // its client so a Sub Admin can read the client's name instead of
    // seeing "unknown" everywhere. Creating a team is not reading: a Sub
    // Admin given one team could otherwise make themselves a second one,
    // and then a third, inside a client nobody granted them. Making a team
    // needs the client itself.
    const scope = req.setupScope;
    if (!scope.all && !scope.clients.has(Number(client.client_id))) {
        return outOfScope(res);
    }
    if (!scope.all) {
        const granted = await q(
            `SELECT scope_id FROM admin_scope
              WHERE emp_id = ? AND client_id = ? AND removed_time IS NULL
              LIMIT 1`,
            [req.setupActor.emp_id, client.client_id]
        );
        if (!granted.length) return outOfScope(res);
    }

    const name = text(req.body?.name, 120);
    if (!name) return bad(res, "Enter a name for the team.");

    const lead = req.body?.lead_emp_id ? text(req.body.lead_emp_id, 20) : null;
    if (lead) {
        const who = await dadmin.employeeForSetup(lead);
        if (!who) return bad(res, "That team lead is not an employee with dChat switched on.");
    }

    const result = await q(
        `INSERT INTO team (client_id, name, lead_emp_id, status, created_by)
         VALUES (?, ?, ?, 'active', ?)`,
        [client.client_id, name, lead, req.setupActor.emp_id]
    );
    const team_id = result.insertId;

    // A brand new workspace: the column defaults to on, so this tops it up.
    await topUpAdmins(team_id, req.setupActor.emp_id, true);

    // ── THE TEAM'S OWN CHAT, BORN WITH IT ────────────────────────────────
    //
    // One room, named after the team, with everybody in the team in it.
    // No starter channels, no #general, no #daily-updates: Pavithran tested
    // those on 28 December and replaced them with this. A `starter_channels`
    // list in the body is ignored, so an older browser tab still holding
    // the removed form cannot make rooms nobody agreed to.
    const room = await teamChat.ensureTeamChat(
        { team_id, name, status: "active" }, `e:${req.setupActor.emp_id}`
    );

    await history.record(req, {
        actor: req.setupActor,
        action: "Team created",
        entity_type: "team",
        entity_id: String(team_id),
        client_id: client.client_id,
        team_id,
        summary: room.ok
            ? `${name} created in ${client.name}, with its team chat`
            : `${name} created in ${client.name}, but its team chat could not be made`,
    });

    res.status(201).json({
        team_id, name, client_id: client.client_id,
        team_chat_id: room.ok ? room.conversation_id : null,
    });
}));

router.patch("/teams/:id", handle(async (req, res) => {
    const team = await teamInScope(req, req.params.id);
    if (!team) return notFound(res);

    const sets = [];
    const params = [];
    const said = [];

    if (req.body?.name !== undefined) {
        const name = text(req.body.name, 120);
        if (!name) return bad(res, "Enter a name for the team.");
        if (name !== team.name) {
            sets.push("name = ?"); params.push(name);
            said.push(`renamed from ${team.name} to ${name}`);
        }
    }

    if (req.body?.lead_emp_id !== undefined) {
        const lead = req.body.lead_emp_id ? text(req.body.lead_emp_id, 20) : null;
        if (lead) {
            const who = await dadmin.employeeForSetup(lead);
            if (!who) return bad(res, "That team lead is not an employee with dChat switched on.");
        }
        if (lead !== team.lead_emp_id) {
            sets.push("lead_emp_id = ?"); params.push(lead);
            said.push(lead ? `lead set to ${lead}` : "lead cleared");
        }
    }

    if (req.body?.status !== undefined) {
        const status = String(req.body.status || "");
        if (!["active", "archived"].includes(status)) {
            return bad(res, "A team is active or archived.");
        }
        if (status !== team.status) {
            sets.push("status = ?"); params.push(status);
            // Archiving is an access change, not a label. teamIdsFor counts
            // an archived team as out, so everybody in it loses it at the
            // next re-check, which is inside the minute dChat promises.
            said.push(status === "archived"
                ? "archived, members lose it within a minute"
                : "reopened");
        }
    }

    // "Include me", from handover 023. Switching it ON tops the workspace
    // up straight away; switching it OFF takes out the rows the top-up put
    // there and leaves anybody somebody added by hand. Both happen after
    // the UPDATE below, so the switch is already saved when they run.
    let include = null;
    if (req.body?.include_always_in !== undefined) {
        include = req.body.include_always_in ? 1 : 0;
        if (include !== Number(team.include_always_in)) {
            sets.push("include_always_in = ?"); params.push(include);
            said.push(include
                ? "leadership included again"
                : "leadership no longer added automatically");
        } else {
            include = null;
        }
    }

    if (!sets.length) return res.json({ team_id: team.team_id, changed: false });

    // WHO IS IN IT NOW, read before the change rather than after. Archiving
    // and switching leadership off both take people out, and once they are
    // out there is nobody left to tell.
    const movesPeople = req.body?.status !== undefined || include !== null;
    const before = movesPeople ? await liveMemberKeys(team.team_id) : [];

    sets.push("updated_by = ?"); params.push(req.setupActor.emp_id);
    params.push(team.team_id);
    await q(`UPDATE team SET ${sets.join(", ")} WHERE team_id = ?`, params);

    let moved = 0;
    // restore = true: the switch has just been turned ON, so put back the
    // rows the switch itself took out. Nothing else in the app passes it.
    if (include === 1) await topUpAdmins(team.team_id, req.setupActor.emp_id, true, true);
    if (include === 0) moved = await dropAutoAdded(team.team_id, req.setupActor.emp_id);

    // THE TEAM CHAT FOLLOWS THE TEAM, in one call that covers all of it: a
    // new name goes on the room, archiving closes it, reopening opens it
    // again, and the membership is put back in step either way. It also
    // makes the room if this team is older than team chats are.
    const after = await q(
        `SELECT team_id, name, status FROM team WHERE team_id = ? LIMIT 1`,
        [team.team_id]
    );
    if (after[0]) {
        await teamChat.ensureTeamChat(after[0], `e:${req.setupActor.emp_id}`);
    }

    // ── AND NOW TELL THEM, while they are looking at the screen ──────────
    // Until today every one of these waited for a reload or for the sweep
    // to come round. A team renamed in dAdmin kept its old name in the
    // chat list for up to a minute, and the Include leadership switch
    // added and removed people who were told nothing at all.
    // One word for what sort of change it was. The browser does not act
    // on it, it only re-reads; the word is there so a log or a future
    // screen can say something sensible without inventing it.
    const changedStatus = sets.some((one) => one.startsWith("status"));
    const changedName = sets.some((one) => one.startsWith("name"));
    let what = "changed";
    if (changedStatus) what = String(req.body.status) === "archived" ? "archived" : "reopened";
    else if (include !== null) what = "members";
    else if (changedName) what = "renamed";
    tellTeamChanged(team.team_id, what);

    if (movesPeople) {
        // Both lists: the people who have just lost the team are not in
        // the second, and the ones who have just gained it are not in the
        // first.
        const now = await liveMemberKeys(team.team_id);
        tellTeamsMovedMany([...before, ...now]);
    }

    await history.record(req, {
        actor: req.setupActor,
        action: "Team changed",
        entity_type: "team",
        entity_id: String(team.team_id),
        client_id: team.client_id,
        team_id: team.team_id,
        summary: `${team.name}: ${said.join(", ")}`
            + (moved ? ` (${moved} automatic member${moved === 1 ? "" : "s"} taken out)` : ""),
    });

    res.json({ team_id: team.team_id, changed: true });
}));

// Delete, as opposed to archive. Only an empty team with no invites behind
// it, because anything else is history somebody may need, and archive
// already covers "stop using this one".
router.delete("/teams/:id", handle(async (req, res) => {
    const team = await teamInScope(req, req.params.id);
    if (!team) return notFound(res);

    const [people] = await q(
        `SELECT COUNT(*) AS n FROM team_member
          WHERE team_id = ? AND removed_time IS NULL AND auto_added = 0`,
        [team.team_id]
    );
    const [invites] = await q(
        `SELECT COUNT(*) AS n FROM client_invite WHERE team_id = ?`,
        [team.team_id]
    );
    if (Number(people.n) > 0 || Number(invites.n) > 0) {
        return res.status(409).json({
            message: "This team has people or invites in it. Archive it instead, which keeps the record.",
        });
    }

    // Read before the rows go, for the same reason as archiving.
    const wereIn = await liveMemberKeys(team.team_id);

    await q(
        `UPDATE team SET deleted_time = NOW(3), updated_by = ? WHERE team_id = ?`,
        [req.setupActor.emp_id, team.team_id]
    );
    // The auto-added admin rows go with it, or the team would still count
    // towards their membership list.
    await q(
        `UPDATE team_member SET removed_time = NOW(3), removed_by = ?
          WHERE team_id = ? AND removed_time IS NULL`,
        [req.setupActor.emp_id, team.team_id]
    );

    tellTeamChanged(team.team_id, "deleted");
    tellTeamsMovedMany(wereIn);

    await history.record(req, {
        actor: req.setupActor,
        action: "Team deleted",
        entity_type: "team",
        entity_id: String(team.team_id),
        client_id: team.client_id,
        team_id: team.team_id,
        summary: `${team.name} deleted while empty`,
    });

    res.json({ team_id: team.team_id, deleted: true });
}));

// ── Team members ─────────────────────────────────────────────────────────

router.get("/teams/:id/members", handle(async (req, res) => {
    const team = await teamInScope(req, req.params.id);
    if (!team) return notFound(res);

    // Only when this workspace wants them. See handover 023.
    await topUpAdmins(team.team_id, req.setupActor.emp_id, team.include_always_in);

    // Read once for the whole list rather than once per row: it asks the
    // dAdmin directory. An unreachable directory gives an empty list, so no
    // row claims to be always-in, which is the safe way round - the screen
    // under-promises instead of refusing a removal it cannot justify.
    const namedAlwaysIn = await alwaysInEmployees();

    const rows = await q(
        `SELECT tm.team_member_id, tm.member_type, tm.emp_id, tm.client_user_id,
                tm.can_invite, tm.auto_added, tm.added_time,
                cu.email AS client_email, cu.first_name, cu.last_name, cu.status AS client_status
           FROM team_member tm
           LEFT JOIN client_user cu ON cu.client_user_id = tm.client_user_id
          WHERE tm.team_id = ? AND tm.removed_time IS NULL
          ORDER BY tm.member_type, tm.added_time`,
        [team.team_id]
    );

    // Which other teams each of these people is in. One query for the whole
    // table rather than one per row.
    const otherRows = rows.length
        ? await q(
            `SELECT tm.member_key, t.name
               FROM team_member tm
               JOIN team t ON t.team_id = tm.team_id
              WHERE tm.removed_time IS NULL AND t.deleted_time IS NULL
                AND t.team_id <> ? AND t.client_id = ?
                AND tm.member_key IN (?)`,
            [team.team_id, team.client_id,
             rows.map((r) => (r.member_type === "employee" ? `e:${r.emp_id}` : `c:${r.client_user_id}`))]
        )
        : [];
    const others = new Map();
    for (const o of otherRows) {
        if (!others.has(o.member_key)) others.set(o.member_key, []);
        others.get(o.member_key).push(o.name);
    }

    // Everybody active, not only everybody with the switch on. A member who
    // lost dChat access keeps their row, and the screen has to be able to say
    // so rather than show a bare employee id next to the word "active".
    const staff = new Map();
    try {
        for (const e of await dadmin.listActiveEmployees()) staff.set(e.emp_id, e);
    } catch (e) {
        console.error("setup: member list could not resolve employees:", e.message);
    }

    const members = rows.map((r) => {
        const employee = r.member_type === "employee";
        const who = employee ? staff.get(r.emp_id) : null;
        const key = employee ? `e:${r.emp_id}` : `c:${r.client_user_id}`;
        const name = employee
            ? (who ? who.name : r.emp_id)
            : ([r.first_name, r.last_name].filter(Boolean).join(" ").trim() || r.client_email);
        return {
            team_member_id: r.team_member_id,
            member_type: r.member_type,
            name,
            // An employee is shown by employee id and a client user by
            // address, which is what the frozen screen does and what each
            // kind is actually known by.
            subtitle: employee ? r.emp_id : r.client_email,
            side: employee ? "Dolluz" : "Client",
            dchat_role: employee ? (who ? ROLE_LABEL[who.role] : "dChat User") : "Client",
            can_invite: Boolean(Number(r.can_invite)),
            // On the named list AND auto-added, which is the same question
            // the switch and the remove-refusal ask. A row left over from
            // the old whole-tier rule is an ordinary membership and the
            // screen no longer claims otherwise.
            always_in: isAlwaysIn(r, namedAlwaysIn),
            other_teams: others.get(key) || [],
            // Three different things, and an admin fixes each one somewhere
            // else: switch the column on in Access Center, or take the row
            // out because the person has left.
            status: employee
                ? (!who ? "no longer an employee" : (who.has_app_access ? "active" : "no dChat access"))
                : r.client_status,
        };
    });

    res.json({
        team: {
            team_id: team.team_id, name: team.name, client_id: team.client_id,
            client_name: team.client_name, status: team.status,
            // A real true or false: the switch on the dAdmin page is a
            // checkbox, and "0" is true in a browser.
            include_always_in: includeOn(team.include_always_in),
        },
        members,
    });
}));

router.post("/teams/:id/members", handle(async (req, res) => {
    const team = await teamInScope(req, req.params.id);
    if (!team) return notFound(res);
    if (team.status !== "active") {
        return bad(res, "This team is archived. Reopen it before adding anybody.");
    }

    const kind = String(req.body?.member_type || "");
    if (!["employee", "client_user"].includes(kind)) {
        return bad(res, "Say whether this is an employee or a client user.");
    }

    let empId = null;
    let clientUserId = null;
    let who = "";
    let noAccess = false;

    if (kind === "employee") {
        empId = text(req.body?.emp_id, 20);
        if (!empId) return bad(res, "Pick an employee.");
        const person = await dadmin.employeeForMapping(empId);
        if (!person) return bad(res, "That employee is not on the active employee list.");
        // The dChat switch is NOT a condition of being mapped. Mapping is a
        // plan for who talks to whom; the switch is what lets them in, and
        // the two are usually done by different people on different days.
        // Refusing the map would mean an admin has to leave this screen,
        // find Access Center, come back and start again.
        //
        // The switch is still the only thing that admits a session: nothing
        // here grants access, the row simply waits. The trail records that
        // it was made in this state so nobody later reads silence as
        // "somebody checked".
        noAccess = !person.has_app_access;
        who = person.name;
    } else {
        clientUserId = idOf(req.body?.client_user_id);
        if (!clientUserId) return bad(res, "Pick a client user.");
        const rows = await q(
            `SELECT client_user_id, client_id, email, first_name, last_name, status
               FROM client_user
              WHERE client_user_id = ? AND deleted_time IS NULL
              LIMIT 1`,
            [clientUserId]
        );
        const user = rows[0];
        if (!user) return bad(res, "That client user no longer exists.");
        // A client user belongs to exactly one client. Putting one in
        // another client's team would be the isolation failure this whole
        // app exists to prevent, so it is checked here and tested for.
        if (user.client_id !== team.client_id) {
            return bad(res, "That person belongs to another client and cannot join this team.");
        }
        if (user.status === "blocked" || user.status === "deactivated") {
            return bad(res, "That person is blocked or deactivated. Reactivate them first.");
        }
        who = [user.first_name, user.last_name].filter(Boolean).join(" ").trim() || user.email;
    }

    const canInvite = req.body?.can_invite ? 1 : 0;

    // Re-adding somebody who was removed clears removed_time rather than
    // making a second row, which is why the unique key leaves it out.
    await q(
        `INSERT INTO team_member (team_id, member_type, emp_id, client_user_id, can_invite, added_by)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE can_invite = VALUES(can_invite),
                                 added_by = VALUES(added_by), added_time = NOW(3),
                                 removed_time = NULL, removed_by = NULL`,
        [team.team_id, kind, empId, clientUserId, canInvite, req.setupActor.emp_id]
    );

    // Straight into the team chat, now rather than whenever somebody next
    // opens this page. A new member who had to wait for their team's room
    // to appear would reasonably think they had been left out. ensureTeamChat
    // rather than a plain sync, so a team older than team chats grows one
    // the first time anybody is added to it.
    await teamChat.ensureTeamChat(team, `e:${req.setupActor.emp_id}`);

    // Their chat list, now, without a reload.
    tellTeamsMoved(kind === "employee" ? `e:${empId}` : `c:${clientUserId}`);
    // AND EVERYBODY ELSE'S PEOPLE PAGE. A roster that only grows when
    // somebody reloads is a roster people stop trusting, and the person
    // who has just arrived is the one everybody is looking for.
    tellTeamChanged(team.team_id, "members");

    await history.record(req, {
        actor: req.setupActor,
        action: kind === "employee" ? "Employee mapped" : "Client user added",
        entity_type: "team_member",
        entity_id: String(empId || clientUserId),
        client_id: team.client_id,
        team_id: team.team_id,
        summary: noAccess
            ? `${who} added to ${team.name} (no dChat access yet)`
            : `${who} added to ${team.name}`,
    });

    res.status(201).json({ team_id: team.team_id, added: who, no_dchat_access: noAccess });
}));

router.patch("/teams/:id/members/:memberId", handle(async (req, res) => {
    const team = await teamInScope(req, req.params.id);
    if (!team) return notFound(res);

    const memberId = idOf(req.params.memberId);
    if (!memberId) return notFound(res);

    const rows = await q(
        `SELECT team_member_id, team_id, member_type, emp_id, client_user_id, can_invite
           FROM team_member
          WHERE team_member_id = ? AND removed_time IS NULL
          LIMIT 1`,
        [memberId]
    );
    const member = rows[0];
    // The team is read from the URL and the member is checked to be in it.
    // Without this, a member id from another team would be editable by
    // anybody who could name a team of their own.
    if (!member || member.team_id !== team.team_id) return notFound(res);

    // CLIENT USERS ONLY, and this is the whole meaning of the flag.
    //
    // It lets a client lead invite colleagues at their own company from
    // inside dChat, which is sir's F1 page 12. A Dolluz employee is never
    // invited from inside dChat: they are switched on in Access Center and
    // told from Invites and Access, so the flag would mean nothing on
    // their row and a tick box that means nothing is a tick box somebody
    // will one day tick and expect something from.
    if (member.member_type !== "client_user") {
        return bad(res, "Only a client user can be given invite rights. A Dolluz employee is"
            + " switched on in Access Center instead.");
    }

    const canInvite = req.body?.can_invite ? 1 : 0;
    if (canInvite === Number(member.can_invite)) {
        return res.json({ team_member_id: memberId, changed: false });
    }

    await q(`UPDATE team_member SET can_invite = ? WHERE team_member_id = ?`, [canInvite, memberId]);

    // Only this one person: nobody else's screen changes because of it.
    // Invite rights decide whether the New chat dialog offers to invite a
    // colleague, so the screen has to be told rather than left offering
    // something the server will refuse.
    tellTeamsMoved(`c:${member.client_user_id}`);

    await history.record(req, {
        actor: req.setupActor,
        action: "Invite rights changed",
        entity_type: "team_member",
        entity_id: String(memberId),
        client_id: team.client_id,
        team_id: team.team_id,
        summary: `${member.emp_id || `client user ${member.client_user_id}`} `
            + `${canInvite ? "can now invite" : "can no longer invite"} in ${team.name}`,
    });

    res.json({ team_member_id: memberId, changed: true, can_invite: Boolean(canInvite) });
}));

router.delete("/teams/:id/members/:memberId", handle(async (req, res) => {
    const team = await teamInScope(req, req.params.id);
    if (!team) return notFound(res);

    const memberId = idOf(req.params.memberId);
    if (!memberId) return notFound(res);

    const rows = await q(
        `SELECT tm.team_member_id, tm.team_id, tm.member_type, tm.emp_id, tm.client_user_id,
                tm.auto_added, cu.email, cu.first_name, cu.last_name
           FROM team_member tm
           LEFT JOIN client_user cu ON cu.client_user_id = tm.client_user_id
          WHERE tm.team_member_id = ? AND tm.removed_time IS NULL
          LIMIT 1`,
        [memberId]
    );
    const member = rows[0];
    if (!member || member.team_id !== team.team_id) return notFound(res);

    // The same question the badge asks. A row carrying a stale auto_added
    // from the old whole-tier rule is an ordinary membership now, and this
    // no longer stands in the way of removing it.
    if (isAlwaysIn(member, await alwaysInEmployees())) {
        // Not "cannot be removed" any more: there is a switch for it, and
        // a refusal that does not say where the door is is a dead end.
        return res.status(409).json({
            message: "They are in this team because \"Include Dolluz leadership\" is on for it. "
                + "Switch that off to take them out, which takes out everybody who is here that way.",
        });
    }

    await q(
        `UPDATE team_member SET removed_time = NOW(3), removed_by = ? WHERE team_member_id = ?`,
        [req.setupActor.emp_id, memberId]
    );

    // And out of the team chat with them.
    await teamChat.syncRoomMembers(team.team_id, `e:${req.setupActor.emp_id}`);

    // Their chat list, now. Taking something away is the sweep's promise
    // and it still keeps it within the minute; this only makes the screen
    // agree sooner.
    tellTeamsMoved(member.member_type === "employee"
        ? `e:${member.emp_id}`
        : `c:${member.client_user_id}`);
    // The rest of the team, whose People page still lists them. Sent to the
    // team room, which the person just removed has already left, so they
    // are not told twice and not told anything about a team they are out of.
    tellTeamChanged(team.team_id, "members");

    const who = member.member_type === "employee"
        ? member.emp_id
        : ([member.first_name, member.last_name].filter(Boolean).join(" ").trim() || member.email);

    await history.record(req, {
        actor: req.setupActor,
        action: "Member removed",
        entity_type: "team_member",
        entity_id: String(memberId),
        client_id: team.client_id,
        team_id: team.team_id,
        summary: `${who} removed from ${team.name}, out of its chats within a minute`,
    });

    res.json({ team_member_id: memberId, removed: true });
}));

// ── NO CHANNEL ROUTES HERE, AND NONE ANYWHERE ELSE ──────────────────────
//
//  There were three: list the workspace's channels, add one, archive one.
//  They went with the channels themselves on 28 December, when Pavithran
//  replaced the whole idea with one team chat per team. A team's room is
//  made with the team and named after it; there is nothing to list, nothing
//  to name and nothing to archive by hand.
//
//  The channels that already exist are untouched and still readable. They
//  are kept in step with their team's membership by the same sync as the
//  team chat: see utils/team_chat.js.

// Who could still be added to this team: the client's own people who are not
// in it, and the employees with dChat switched on who are not in it.
router.get("/teams/:id/candidates", handle(async (req, res) => {
    const team = await teamInScope(req, req.params.id);
    if (!team) return notFound(res);

    const inTeam = await q(
        `SELECT member_type, emp_id, client_user_id FROM team_member
          WHERE team_id = ? AND removed_time IS NULL`,
        [team.team_id]
    );
    const haveEmp = new Set(inTeam.filter((r) => r.member_type === "employee").map((r) => r.emp_id));
    const haveUser = new Set(inTeam.filter((r) => r.member_type === "client_user").map((r) => Number(r.client_user_id)));

    const users = await q(
        `SELECT client_user_id, email, first_name, last_name, status
           FROM client_user
          WHERE client_id = ? AND deleted_time IS NULL
            AND status IN ('added', 'invited', 'active')
          ORDER BY first_name, email`,
        [team.client_id]
    );

    // EVERY active employee, not only those with dChat switched on. An
    // admin mapping a team is drawing who talks to whom, and that is usually
    // decided before Access Center is updated. The ones still missing the
    // switch come back flagged, the screen says so in words, and the add is
    // allowed with a warning rather than refused with a dead end.
    let employees = [];
    try {
        employees = await dadmin.listActiveEmployees();
    } catch (e) {
        console.error("setup: candidate list could not reach the directory:", e.message);
    }

    res.json({
        client_users: users.map((u) => ({
            client_user_id: u.client_user_id,
            name: [u.first_name, u.last_name].filter(Boolean).join(" ").trim() || u.email,
            email: u.email,
            status: u.status,
            already_added: haveUser.has(Number(u.client_user_id)),
        })),
        employees: employees.map((e) => ({
            emp_id: e.emp_id,
            name: e.name,
            email: e.email,
            dchat_role: ROLE_LABEL[e.role] || "dChat User",
            has_dchat_access: Boolean(e.has_app_access),
            already_added: haveEmp.has(e.emp_id),
        })),
    });
}));

// ── Invites and access ───────────────────────────────────────────────────
//  An invite is the only way a client-side person gets into dChat. There is
//  no self sign-up and no approval queue: a lead or an admin invites an
//  address, the person follows the link and sets a password.
//
//  THREE RULES, ALL ENFORCED HERE AND NONE OF THEM IN THE BROWSER.
//    1. The address must be at one of the client's own domains. Anything
//       else and "a private workspace for this client" is not true.
//    2. A blocked address cannot be invited, and blocking one ends every
//       session it has within the minute.
//    3. The token is never stored. Only its hash is, exactly as a password
//       would be, so a leak of this table does not let anybody in.
//
//  THE LINK IS NEVER LOGGED AND NEVER PUT IN THE SETUP TRAIL. The trail says
//  who was invited and when. The thing that would let somebody become them
//  lives in one email and nowhere else.

const INVITE_PAGE_KEY = "invites";

const emailOf = (v) => {
    if (typeof v !== "string") return null;
    const e = v.trim().toLowerCase();
    if (e.length < 6 || e.length > 180) return null;
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e)) return null;
    return e;
};

const domainOf = (email) => String(email).split("@")[1] || "";

async function inviteHours() {
    const raw = await getSetting("invite_expiry_hours");
    const n = Number(raw);
    return Number.isFinite(n) && n >= 1 && n <= 720 ? Math.floor(n) : 72;
}

// ── NO SPECIAL ROW. ONE RULE FOR EVERY CLIENT ────────────────────────────
//
//  There was an isDolluzClient here, and the whole of what it did was refuse
//  every client user on one row. Pavithran took it out on 28 December, and
//  the reason is that the rule it stood for was already covered by a better
//  one: an address that belongs to a dAdmin employee is refused as a client
//  user, whichever client it is being added to. That test is about the
//  person, so it cannot be wrong about them. "Which row is us" was a test
//  about an organisation, and every way of deciding it was a guess: the
//  domain told a real client on gmail.com that it was us, and a name can be
//  renamed. The flag that replaced the domain was right but still answered
//  a question nothing needs to ask.
//
//  So: anybody who is not on the payroll can be a client user of any client,
//  Dolluz Corp included. client.is_internal is left alone where handover 035
//  put it; nothing reads it.

// Is this address one of the people dEpr already holds for this client?
//
// WHY IT MATTERS. A person picked out of dEpr is allowed in even when their
// address is not at one of the client's domains, because dEpr has already
// vetted them: they are on the company's own record as a stakeholder, a
// contact or the primary contact. A TYPED address gets no such pass and must
// match a domain.
//
// CHECKED HERE, AGAINST dEpr, rather than believed from the request. The
// screen sends "I picked this one from the list"; a request could say that
// about any address at all, so the list is read again on the server and the
// address has to be in it.
async function vettedByDepr(client, email) {
    if (!client || !client.depr_client_id || !email) return false;
    try {
        const [stakeholders, contacts, primary] = await Promise.all([
            depr.listStakeholders(client.depr_client_id),
            depr.listContacts(client.depr_client_id),
            depr.primaryContact(client.depr_client_id),
        ]);
        const known = new Set(
            [...stakeholders, ...contacts, ...(primary ? [primary] : [])]
                .map((p) => String(p.email || "").trim().toLowerCase())
                .filter(Boolean)
        );
        return known.has(String(email).trim().toLowerCase());
    } catch (e) {
        // Fails CLOSED, the same way the directory check does. If dEpr
        // cannot be read we cannot say this person is vetted, and the
        // domain rule below is the safe answer rather than a free pass.
        console.error("setup: could not check an address against dEpr:", e.message);
        return false;
    }
}

// The sentence both the screen and the server use when an address turns out
// to belong to somebody on the payroll, so the two cannot word it
// differently. The name is in it: "this is a Dolluz employee" is only
// actionable if you can see which one.
function employeeInviteRefusal(person) {
    return `This is a Dolluz employee - use Map employee. ${person.name} is on the`
        + " employee list, so they join a workspace from Teams and Mapping rather than"
        + " as a client user.";
}

// ── THE FOUR QUESTIONS ASKED OF EVERY ADDRESS ────────────────────────────
//
//  Adding somebody and inviting somebody are two separate acts now, and
//  they are done on two different screens. The rules are the same for both,
//  so they live here, in one function, rather than being written twice and
//  drifting apart. Add user on Configure Clients calls it; so does the
//  invite on Invites and Access.
//
//  Every one of them is asked HERE, on the server, whatever the screen
//  believes. Returns { error } to refuse, or { existing } with the person's
//  row when there already is one.
async function addressCheck(req, { client, clientId, email }) {

    // AN EMPLOYEE'S ADDRESS IS NEVER INVITED AS A CLIENT USER. Checked here,
    // in the one function both screens go through, so neither can skip it.
    // Checked before the domain rule, because "that is a colleague" is the
    // more useful answer when both are true, which is exactly what happens
    // on the Dolluz row.
    try {
        const colleague = await dadmin.employeeWithEmail(email);
        if (colleague) return { error: employeeInviteRefusal(colleague) };
    } catch (e) {
        // Fails CLOSED. If the directory cannot be read we cannot tell a
        // colleague from a customer, and guessing wrong here creates a
        // duplicate account for a real person.
        console.error("setup: could not check an invite address against the directory:", e.message);
        return { error: "dChat cannot reach the employee directory right now, so it cannot tell whether this address is a colleague's. Try again shortly." };
    }

    // ── THE DOMAIN RULE, AND THE ONE WAY PAST IT ─────────────────────────
    //
    // A typed address must be at one of the client's allowed domains. A
    // person who is already on the client's own dEpr record does not need
    // to be: dEpr vetted them, and a stakeholder with a personal address is
    // a real person at that company, not a stranger.
    const allowed = await q(
        `SELECT domain FROM client_domain WHERE client_id = ? AND removed_time IS NULL`,
        [clientId]
    );
    const matches = allowed.some((d) => d.domain === domainOf(email));
    if (!matches) {
        const theClient = client || (clientId
            ? (await q(`SELECT client_id, name, depr_client_id FROM client WHERE client_id = ? LIMIT 1`, [clientId]))[0]
            : null);
        if (!(await vettedByDepr(theClient, email))) {
            if (!allowed.length) {
                return { error: "This client has no allowed email domain yet. Add one on Configure Clients first, or pick somebody from dEpr." };
            }
            return {
                error: `Only addresses at ${allowed.map((d) => d.domain).join(" or ")} can be invited to this client.`
                    + " Somebody already on the client's dEpr record can be added whatever their address.",
            };
        }
    }

    const blocked = await q(
        `SELECT block_id FROM blocked_email
          WHERE client_id = ? AND email = ? AND unblocked_time IS NULL
          LIMIT 1`,
        [clientId, email]
    );
    if (blocked.length) {
        return { error: "That address is blocked. Unblock it first if you want to invite them." };
    }

    const existing = await q(
        `SELECT client_user_id, status FROM client_user
          WHERE email = ? AND deleted_time IS NULL
          LIMIT 1`,
        [email]
    );
    if (existing[0] && existing[0].status === "active") {
        // Already has an account. Adding them to the team is the right
        // action, and saying so is more use than "already exists".
        return { error: "That person already has a dChat account. Add them to the team from Teams and Mapping." };
    }

    return { existing: existing[0] || null };
}

// The one place an invite is created, used by the invite button on Invites
// and Access and by a resend. The person usually exists already, added on
// Configure Clients and sitting in 'added'; this is what tells them.
async function createInvite(req, { client, team = null, email, resendOf = null }) {
    const clientId = client ? client.client_id : (team ? team.client_id : null);
    if (!clientId) return { error: "This invite has no client. Reload the page and try again." };

    const vetted = await addressCheck(req, { client, clientId, email });
    if (vetted.error) return { error: vetted.error };
    const existing = vetted.existing ? [vetted.existing] : [];

    const hours = await inviteHours();
    const token = crypto.randomBytes(32).toString("base64url");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

    // Any invite still outstanding for this address at this client is
    // retired, so a resend cannot leave two live links to the same account.
    //
    // By CLIENT, not by team. An invite with no team would otherwise be
    // invisible to a later invite that named one, and the address would end
    // up with two live links - which is the one thing this statement is for.
    await q(
        `UPDATE client_invite SET status = 'revoked', updated_by = ?
          WHERE client_id = ? AND email = ? AND status = 'sent'`,
        [req.setupActor.emp_id, clientId, email]
    );

    const result = await q(
        `INSERT INTO client_invite (client_id, team_id, email, invited_by, token_hash, expires_at, status, replaced_invite_id)
         VALUES (?, ?, ?, ?, ?, NOW() + INTERVAL ? HOUR, 'sent', ?)`,
        [clientId, team ? team.team_id : null, email, req.setupActor.emp_id, tokenHash, hours, resendOf]
    );

    // The row for the person, so the invite has somewhere to land and the
    // client's user list shows them as invited straight away.
    //
    // USUALLY IT IS ALREADY THERE. Adding somebody and inviting them are two
    // acts now: Configure Clients makes the person, Invites and Access tells
    // them. So the ordinary path through here finds a row sitting in 'added'
    // and moves it on to 'invited'. The insert below is for the other way
    // round, an invite typed straight at an address nobody had added.
    let clientUserId = existing[0] ? existing[0].client_user_id : null;
    if (!clientUserId) {
        const made = await q(
            `INSERT INTO client_user (client_id, email, status, created_by)
             VALUES (?, ?, 'invited', ?)`,
            [clientId, email, req.setupActor.emp_id]
        );
        clientUserId = made.insertId;
    } else {
        // Only out of 'added'. A row already 'invited' is being chased, and
        // 'deactivated' is a decision somebody made that a resend must not
        // quietly undo.
        await q(
            `UPDATE client_user SET status = 'invited', updated_by = ?
              WHERE client_user_id = ? AND status = 'added'`,
            [req.setupActor.emp_id, clientUserId]
        );
    }

    // In the team from the start, WHEN THERE IS ONE, so an invite that named
    // a team is an invite to somewhere rather than an account with nothing
    // in it. With no team the account is real and empty, and dChat tells
    // them so: "You are not in a team yet."
    if (team) {
        await q(
            `INSERT INTO team_member (team_id, member_type, client_user_id, added_by)
             VALUES (?, 'client_user', ?, ?)
             ON DUPLICATE KEY UPDATE removed_time = NULL, removed_by = NULL, added_time = NOW(3)`,
            [team.team_id, clientUserId, req.setupActor.emp_id]
        );

        // And into the team's chat with them, now. Somebody who accepted an
        // invite and found an empty chat list would reasonably think the
        // invite had not worked.
        await teamChat.ensureTeamChat(team, `e:${req.setupActor.emp_id}`);
        tellTeamsMoved(`c:${clientUserId}`);
        tellTeamChanged(team.team_id, "members");
    }

    // The email. It carries the inviter's name, the client's name and the
    // link, and nothing else: no team name, no message text, no detail of
    // why. Reply-To is the inviter, so a confused invitee reaches a person.
    try {
        await mailer.sendTemplate({
            to: email,
            template: "client_invite",
            replyTo: req.setupActor.email || null,
            vars: {
                inviterName: req.setupActor.name,
                clientName: (client && client.name) || (team && team.client_name) || "Dolluz Corp",
                hours,
                link: `${String(process.env.DCHAT_APP_URL || "https://dchat.dolluzcorp.com").replace(/\/+$/, "")}/invite/${token}`,
            },
        });
    } catch (e) {
        // The invite row is real whether or not the mail went. Saying it
        // failed is better than rolling back a valid invite, because Resend
        // is right there and the person may already be expecting it.
        console.error("setup: invite email could not be sent:", e.message);
        tellSetupChanged("invites");
        return { invite_id: result.insertId, client_user_id: clientUserId, hours, mailed: false };
    }

    // THE ROW EXISTS WHETHER OR NOT THE EMAIL WENT, so the screens are told
    // either way: an invite that was made and not mailed is exactly the one
    // another admin most needs to see without reloading.
    tellSetupChanged("invites");
    return { invite_id: result.insertId, client_user_id: clientUserId, hours, mailed: true };
}

// ── Invites and Access: ONE PAGE, EVERYBODY WHO CAN GET IN ───────────────
//
//  This screen used to list invites. It now lists PEOPLE, both sides of the
//  company, and the invite is one of the things you can do to a person.
//
//  WHY THE CHANGE. Pavithran tested the old pair of screens on 28 December.
//  Configure Clients invited somebody the moment it added them, and a second
//  page called dChat Users listed who existed. Between them no screen could
//  answer the only question an admin actually asks: who can get into dChat,
//  and who is waiting to be let in. An invite row answered it for the client
//  side and said nothing at all about employees, who had never been invited
//  to anything in their lives and simply appeared one day.
//
//  SO: one list, one status column, five states, both sides.
//
//     Not invited   the person exists and nobody has told them
//     Invited       an email has gone out, they have not signed in yet
//     Joined        they have signed in at least once
//     Blocked       locked out, whatever else is true
//     No access     employees only: the dChat switch in Access Center is off
//
//  THE TWO SIDES ARE NOT THE SAME THING AND THE PAGE DOES NOT PRETEND THEY
//  ARE. A client user's invite IS their way in: it carries a one-time link,
//  they set a password at the end of it, and without it there is no account
//  to sign in to. An employee's invite is an announcement: they already have
//  a work address and a dAdmin password, and the thing that decides whether
//  dChat opens for them is the app_dChat switch, which this page cannot
//  touch. That is why an employee with the switch off reads "No access" and
//  has no invite button: emailing them would be a lie.
const PERSON_STATUS = Object.freeze({
    not_invited: "Not invited",
    invited: "Invited",
    joined: "Joined",
    blocked: "Blocked",
    no_access: "No access",
});

// Every live team membership, once, so neither side needs a query per
// person. A page with four hundred people still asks for this list once.
async function teamsByPerson() {
    const rows = await q(
        `SELECT tm.member_type, tm.emp_id, tm.client_user_id,
                t.team_id, t.name AS team_name, t.client_id, c.name AS client_name
           FROM team_member tm
           JOIN team t   ON t.team_id = tm.team_id
           JOIN client c ON c.client_id = t.client_id
          WHERE tm.removed_time IS NULL
            AND t.deleted_time IS NULL
            AND t.status = 'active'
            AND c.deleted_time IS NULL
          ORDER BY c.name, t.name`
    );

    const emp = new Map();
    const user = new Map();
    for (const m of rows) {
        const entry = {
            team_id: Number(m.team_id),
            team: m.team_name,
            client: m.client_name,
            client_id: Number(m.client_id),
        };
        if (m.member_type === "employee" && m.emp_id) {
            if (!emp.has(m.emp_id)) emp.set(m.emp_id, []);
            emp.get(m.emp_id).push(entry);
        } else if (m.member_type === "client_user" && m.client_user_id !== null) {
            const key = Number(m.client_user_id);
            if (!user.has(key)) user.set(key, []);
            user.get(key).push(entry);
        }
    }
    return { emp, user };
}

// The newest invite for each address at each client. One row per person, so
// the list can say "invited on the 3rd, expired on the 6th" without a query
// per row and without older invites arguing with the latest one.
async function latestInvites() {
    const rows = await q(
        `SELECT ci.invite_id, ci.client_id, ci.email, ci.status, ci.invited_by,
                ci.expires_at, ci.expires_at < NOW() AS expired,
                ci.created_time, ci.joined_time
           FROM client_invite ci
           JOIN (SELECT client_id, email, MAX(invite_id) AS last_id
                   FROM client_invite
                  GROUP BY client_id, email) newest
             ON newest.last_id = ci.invite_id`
    );
    const by = new Map();
    for (const r of rows) by.set(`${r.client_id}:${r.email}`, r);
    return by;
}

// Who has used dChat at all. There is no "first sign in" column for an
// employee and there does not need to be one: dChat writes a presence row
// the first time somebody connects and never deletes it, so a row here is
// proof that this person has been inside.
//
// IT FAILS SOFT, AND THAT IS NOT TIDINESS. person_presence comes from
// handover 014, and the one other place that reads it, utils/last_seen.js,
// swallows "no such table" on purpose so that a socket opening never waits
// on a nicety. The result is a database where the table can be missing and
// nothing says so anywhere: every screen works and this one page answers
// 500. It happened, twice, and it cost a day between the two.
//
// So a missing table means "nobody has been seen", which costs this page
// the difference between Invited and Joined on the Dolluz side and costs
// it nothing else. The page says so in words rather than failing.
const MISSING_TABLE = (e) =>
    Boolean(e) && (e.code === "ER_NO_SUCH_TABLE" || /doesn't exist/i.test(e.message || ""));

async function everSeen() {
    try {
        const rows = await q(`SELECT member_key, last_seen_time FROM person_presence`);
        return { seen: new Map(rows.map((r) => [String(r.member_key), r.last_seen_time])), why: "" };
    } catch (e) {
        if (!MISSING_TABLE(e)) throw e;
        console.error("setup: person_presence is missing, so nobody can be shown as Joined. Run handover 014.");
        return {
            seen: new Map(),
            why: "dChat cannot tell who has signed in: the person_presence table is missing."
                + " Run handover 014. Until then a Dolluz employee who has been told reads Invited"
                + " even after they have joined.",
        };
    }
}

// Each read says what it was reading when it failed. The page used to
// answer "Something went wrong. Please try again." for every one of them,
// which is true, useless, and exactly what it said the last two times a
// table was missing. The name of the read and the database's own error
// code are in the answer now: neither is a secret, and between them they
// say what to go and look at.
const stage = (what, work) => work.catch((e) => {
    const code = e && e.code ? ` (${e.code})` : "";
    const err = new Error(`could not read ${what}${code}`);
    err.stage = what;
    throw err;
});

router.get("/invites", handle(async (req, res) => {
    const scope = req.setupScope;

    const [people0, blocks0, presence, teams, invites, told] = await Promise.all([
        stage("the client's people", q(
            `SELECT u.client_user_id, u.client_id, u.email, u.first_name, u.last_name,
                    u.status, u.password_hash IS NOT NULL AS has_password,
                    u.last_login_time, u.created_time, u.created_by,
                    c.name AS client_name
               FROM client_user u
               JOIN client c ON c.client_id = u.client_id
              WHERE u.deleted_time IS NULL AND c.deleted_time IS NULL
              ORDER BY u.first_name, u.email`
        )),
        stage("the blocked addresses", q(
            `SELECT b.block_id, b.client_id, b.email, b.reason, b.blocked_by, b.blocked_time,
                    c.name AS client_name
               FROM blocked_email b
               JOIN client c ON c.client_id = b.client_id
              WHERE b.unblocked_time IS NULL AND c.deleted_time IS NULL
              ORDER BY b.blocked_time DESC`
        )),
        everSeen(),
        stage("the team memberships", teamsByPerson()),
        stage("the invites", latestInvites()),
        stage("who has been told about dChat", q(`SELECT emp_id, invited_time, times_sent, invited_by FROM staff_invite`)),
    ]);
    const seen = presence.seen;

    const blockFor = new Map(blocks0.map((b) => [`${b.client_id}:${b.email}`, b]));
    const staffTold = new Map(told.map((t) => [String(t.emp_id), t]));

    // Names for every employee id that appears as "invited by", and the
    // Dolluz side of the list itself. One call to the directory.
    let employees = [];
    let directoryError = "";
    try {
        employees = await dadmin.listActiveEmployees();
    } catch (e) {
        console.error("setup: Invites and Access could not reach the directory:", e.message);
        directoryError = "dChat cannot reach the employee directory right now, so only the client side is shown.";
    }
    const names = new Map(employees.map((e) => [e.emp_id, e.name]));
    const nameOf = (empId) => (empId ? (names.get(empId) || empId) : null);

    // ── The client side ──────────────────────────────────────────────
    const clientPeople = people0.map((u) => {
        const key = `${u.client_id}:${u.email}`;
        const block = blockFor.get(key) || null;
        const invite = invites.get(key) || null;
        const mine = teams.user.get(Number(u.client_user_id)) || [];

        // THE ORDER BELOW IS THE ORDER OF AUTHORITY, and it is the same one
        // the sign-in gate uses. A block beats everything, because a blocked
        // address cannot get in whatever its status column says. Then having
        // actually been inside. Then having been told.
        let status = "not_invited";
        let note = "";
        if (block) {
            status = "blocked";
        } else if (u.status === "active" || u.last_login_time) {
            status = "joined";
        } else if (u.status === "deactivated") {
            status = "no_access";
            note = "Turned off for this person";
        } else if (u.status === "invited") {
            status = "invited";
            if (invite && Number(invite.expired) === 1 && invite.status === "sent") {
                note = "Their link has expired - invite them again";
            }
        } else if (invite && invite.status === "revoked") {
            note = "An earlier invite was revoked";
        }

        return {
            key: `c:${u.client_user_id}`,
            side: "client",
            side_label: "Client",
            name: [u.first_name, u.last_name].filter(Boolean).join(" ").trim() || u.email,
            email: u.email,
            client_id: Number(u.client_id),
            client: u.client_name,
            client_ids: [Number(u.client_id)],
            teams: mine.map((t) => t.team),
            team_ids: mine.map((t) => t.team_id),
            dchat_role: "Client",
            status,
            status_label: PERSON_STATUS[status],
            note,
            // Everything the row's buttons need. The screen never works an
            // id out for itself.
            //
            // THE INVITE ID COMES WHATEVER STATE THE INVITE IS IN. It used
            // to come only while the invite was still outstanding, and the
            // result was a Joined row with Resend greyed out and nothing to
            // act on: the thing you want to reach for somebody who has
            // joined is their invite, and it has status 'joined'.
            invite_id: invite ? invite.invite_id : null,
            // Revoking is the one action that needs the invite to still be
            // live. Taking back a link somebody already used is not a thing.
            can_revoke: Boolean(invite && invite.status === "sent" && Number(invite.expired) !== 1),
            block_id: block ? block.block_id : null,
            added_time: u.created_time,
            added_by_name: nameOf(u.created_by),
            invited_time: invite ? invite.created_time : null,
            invited_by_name: invite ? nameOf(invite.invited_by) : null,
            joined_time: invite ? invite.joined_time : (u.last_login_time || null),
            last_seen: seen.get(`c:${u.client_user_id}`) || u.last_login_time || null,
            can_invite: status === "not_invited" || status === "invited",
        };
    });

    // ── The Dolluz side ──────────────────────────────────────────────
    //  Everybody with the dChat switch on, plus anybody mapped into a team
    //  without it. That second group is the one this page exists to catch:
    //  the row sits in a team doing nothing, the person cannot open dChat,
    //  and until now no screen said why.
    const dolluzPeople = employees
        .filter((e) => e.has_app_access || teams.emp.has(e.emp_id))
        .map((e) => {
            const mine = teams.emp.get(e.emp_id) || [];
            const clients = [...new Set(mine.map((t) => t.client))];
            const toldRow = staffTold.get(String(e.emp_id)) || null;
            const been = seen.get(`e:${e.emp_id}`) || null;

            let status = "not_invited";
            let note = "";
            if (!e.has_app_access) {
                status = "no_access";
                note = mine.length
                    ? "In a team but cannot open dChat - turn it on in Access Center"
                    : "Turn dChat on in Access Center";
            } else if (been) {
                status = "joined";
            } else if (toldRow) {
                status = "invited";
                if (Number(toldRow.times_sent) > 1) note = `Told ${toldRow.times_sent} times`;
            } else {
                note = "Has access, nobody has told them";
            }

            return {
                key: `e:${e.emp_id}`,
                side: "dolluz",
                side_label: "Dolluz",
                name: e.name,
                email: e.email,
                client_id: null,
                // The Dolluz side's clients are a list in the same column, so
                // the column reads the same for both sides.
                client: clients.length ? clients.join(", ") : "-",
                client_ids: [...new Set(mine.map((t) => t.client_id))],
                teams: mine.map((t) => t.team),
                team_ids: mine.map((t) => t.team_id),
                dchat_role: ROLE_LABEL[e.role] || "dChat User",
                status,
                status_label: PERSON_STATUS[status],
                note,
                invite_id: null,
                can_revoke: false,
                block_id: null,
                added_time: null,
                added_by_name: null,
                invited_time: toldRow ? toldRow.invited_time : null,
                invited_by_name: toldRow ? nameOf(toldRow.invited_by) : null,
                joined_time: null,
                last_seen: been,
                // An employee with no access is not invited. The switch is
                // the door and this screen is not it.
                can_invite: e.has_app_access && status !== "joined",
            };
        });

    // ── Scope, then the filters ──────────────────────────────────────
    //
    //  THE SCOPE AND THE FILTERS ARE KEPT APART. The scope is what this
    //  admin may see at all; the filters are what they have asked to look
    //  at just now. The tiles count the first and ignore the second, or
    //  picking "Blocked" in the dropdown would take "Joined" to zero.
    const inScope = (p) => {
        if (scope.all) return true;
        if (p.client_ids.some((id) => scope.clients.has(id))) return true;
        return p.team_ids.some((id) => scope.teams.has(id));
    };

    // Only an Admin sees the Dolluz side. A sub-admin is given a client, or
    // a team, to look after; every employee in the company is neither.
    const everyone = [
        ...(req.setupActor.tier === "admin" ? dolluzPeople : []),
        ...clientPeople,
    ].filter(inScope);

    const counts = {
        not_invited: everyone.filter((p) => p.status === "not_invited").length,
        invited: everyone.filter((p) => p.status === "invited").length,
        joined: everyone.filter((p) => p.status === "joined").length,
        blocked: everyone.filter((p) => p.status === "blocked").length,
        no_access: everyone.filter((p) => p.status === "no_access").length,
    };

    const wantSide = ["dolluz", "client"].includes(String(req.query.side || ""))
        ? String(req.query.side) : null;
    const wantStatus = Object.keys(PERSON_STATUS).includes(String(req.query.status || ""))
        ? String(req.query.status) : null;
    const wantClient = req.query.client_id ? idOf(req.query.client_id) : null;
    const search = typeof req.query.q === "string"
        ? req.query.q.trim().slice(0, 120).toLowerCase() : "";

    let people = everyone;
    if (wantSide) people = people.filter((p) => p.side === wantSide);
    if (wantStatus) people = people.filter((p) => p.status === wantStatus);
    if (wantClient) people = people.filter((p) => p.client_ids.includes(wantClient));
    if (search) {
        people = people.filter((p) => (
            `${p.name} ${p.email} ${p.client} ${p.teams.join(" ")}`.toLowerCase().includes(search)
        ));
    }
    people.sort((a, b) => a.name.localeCompare(b.name));

    // When this admin last looked, so a person added since then can be
    // marked. Reading does NOT move the stamp: the screen says when it has
    // been seen, or opening the page would clear the mark before anybody
    // had read a line of it.
    const seenRow = await stage("when you last looked", q(
        `SELECT seen_time FROM admin_page_visit WHERE emp_id = ? AND page_key = ? LIMIT 1`,
        [req.setupActor.emp_id, INVITE_PAGE_KEY]
    ));
    const lastSeen = seenRow[0] ? seenRow[0].seen_time : null;
    for (const p of people) {
        p.is_new = Boolean(lastSeen && p.added_time && new Date(p.added_time) > new Date(lastSeen));
    }

    // Addresses blocked with no account behind them. They belong on a page
    // called "who can get in" and they have no person row to sit in.
    const orphanBlocks = blocks0
        .filter((b) => !people0.some((u) => u.email === b.email && Number(u.client_id) === Number(b.client_id)))
        .filter((b) => scope.all || scope.clients.has(Number(b.client_id)))
        .map((b) => ({
            block_id: b.block_id,
            email: b.email,
            client_id: Number(b.client_id),
            client_name: b.client_name,
            reason: b.reason,
            blocked_time: b.blocked_time,
            blocked_by_name: nameOf(b.blocked_by),
        }));

    const clientList = await stage("the client list", q(
        `SELECT client_id, name FROM client WHERE deleted_time IS NULL ORDER BY name`
    ));

    res.json({
        people,
        blocks: orphanBlocks,
        clients: clientList
            .filter((c) => scope.all || scope.clients.has(Number(c.client_id)))
            .map((c) => ({ client_id: Number(c.client_id), name: c.name })),
        counts,
        totals: { shown: people.length, all: everyone.length },
        lastSeen,
        directory_error: [directoryError, presence.why].filter(Boolean).join(" "),
        sees_dolluz: req.setupActor.tier === "admin",
    });
}));

// ── Inviting somebody, either side ───────────────────────────────────────
//
//  ONE ROUTE FOR BOTH, because the screen has one button and it would be a
//  poor screen that needed two. What happens behind it is not the same
//  thing twice: a client user is sent a one-time link that ends in a
//  password, and an employee is sent a sentence telling them dChat is open.
//  The difference is explained in the comment above PERSON_STATUS.
// ── SHOW ME THE EMAIL FIRST ──────────────────────────────────────────────
//  The same thing dSpr's Cycle Scheduler does: an eye beside the button,
//  and the real rendered email behind it. It builds through the very same
//  templates the sender uses, so what is shown is what goes out.
//
//  THE LINK IS THE ONE THING IT CANNOT SHOW. An invite link is a one-time
//  credential: minting one merely because somebody looked at a preview
//  would leave a live key behind every time a preview was closed again.
//  The preview carries a placeholder in its place and says so in words.
//
//  ONE SIDE AT A TIME. A client user gets an invite with a link and an
//  employee gets an announcement with none: two different emails, so a
//  mixed selection is refused rather than previewed as whichever came
//  first and quietly wrong for the rest.
router.post("/invites/preview", handle(async (req, res) => {
    const keys = Array.isArray(req.body?.keys)
        ? req.body.keys.map((k) => String(k || "")).filter(Boolean)
        : [];
    if (!keys.length) return bad(res, "Nobody is selected, so there is nothing to preview.");
    if (keys.length > 200) return bad(res, "Too many people at once. Select fewer.");

    const clientSide = keys.filter((k) => k.startsWith("c:"));
    const staffSide = keys.filter((k) => k.startsWith("e:"));
    if (clientSide.length && staffSide.length) {
        return bad(res, "Client users and Dolluz employees get different emails."
            + " Preview and send one side at a time.");
    }

    const recipients = [];
    let built = null;
    let placeholder = false;

    if (clientSide.length) {
        const ids = clientSide.map((k) => idOf(k.slice(2))).filter(Boolean);
        if (!ids.length) return bad(res, "That list is out of date. Reload the page.");
        const rows = await q(
            `SELECT u.client_user_id, u.client_id, u.email, u.first_name, u.last_name,
                    c.name AS client_name
               FROM client_user u
               JOIN client c ON c.client_id = u.client_id
              WHERE u.client_user_id IN (${ids.map(() => "?").join(",")})
                AND u.deleted_time IS NULL AND c.deleted_time IS NULL
              ORDER BY u.email`,
            ids
        );
        for (const r of rows) {
            if (!(await clientInScope(req, r.client_id))) continue;
            recipients.push({
                key: `c:${r.client_user_id}`,
                name: [r.first_name, r.last_name].filter(Boolean).join(" ").trim() || r.email,
                email: r.email,
            });
        }
        if (!recipients.length) return notFound(res);

        const first = rows.find((r) => recipients.some((p) => p.key === `c:${r.client_user_id}`));
        const hours = await inviteHours();
        placeholder = true;
        built = mailer.renderTemplate({
            template: "client_invite",
            vars: {
                inviterName: req.setupActor.name,
                clientName: first.client_name || "Dolluz Corp",
                hours,
                link: `${String(process.env.DCHAT_APP_URL || "https://dchat.dolluzcorp.com").replace(/\/+$/, "")}/invite/...`,
            },
        });
    } else {
        if (req.setupActor.tier !== "admin") {
            return res.status(403).json({ message: "Only an Admin can invite a Dolluz employee." });
        }
        for (const key of staffSide) {
            const empId = String(key.slice(2)).trim().slice(0, 40);
            if (!empId) continue;
            let person = null;
            try {
                person = await dadmin.employeeForMapping(empId);
            } catch (e) {
                console.error("setup: could not read an employee before previewing:", e.message);
                return bad(res, "dChat cannot reach the employee directory right now. Try again shortly.");
            }
            if (person) recipients.push({ key, name: person.name, email: person.email });
        }
        if (!recipients.length) return notFound(res);

        built = mailer.renderTemplate({
            template: "staff_invite",
            vars: {
                firstName: String(recipients[0].name || "").split(" ")[0] || "there",
                inviterName: req.setupActor.name,
            },
        });
    }

    res.json({
        side: clientSide.length ? "client" : "dolluz",
        subject: built.subject,
        html: built.html,
        // dChat invites copy nobody. The field is here so the screen can
        // leave the row out rather than draw an empty one.
        cc: [],
        reply_to: req.setupActor.email || null,
        recipients,
        count: recipients.length,
        // Each person gets their own email, addressed to them alone: an
        // invite list is not a mailing list and nobody sees who else was
        // asked.
        separate: true,
        placeholder_link: placeholder,
    });
}));

router.post("/invites/send", handle(async (req, res) => {
    const key = String(req.body?.key || "");

    // ── A client user ────────────────────────────────────────────────
    if (key.startsWith("c:")) {
        const id = idOf(key.slice(2));
        if (!id) return bad(res, "That person is no longer on the list. Reload the page.");

        const rows = await q(
            `SELECT u.client_user_id, u.client_id, u.email, u.status,
                    c.name AS client_name, c.depr_client_id
               FROM client_user u
               JOIN client c ON c.client_id = u.client_id
              WHERE u.client_user_id = ? AND u.deleted_time IS NULL AND c.deleted_time IS NULL
              LIMIT 1`,
            [id]
        );
        const person = rows[0];
        if (!person) return notFound(res);
        if (!(await clientInScope(req, person.client_id))) return notFound(res);
        if (person.status === "active") {
            return bad(res, "That person has already joined. There is nothing to invite them to.");
        }
        if (person.status === "deactivated") {
            return bad(res, "That person is turned off. Turn them back on before inviting them.");
        }

        // Their team, when they have one, so the invite lands somewhere
        // rather than opening an empty chat list. The first one: somebody in
        // two teams is in both whichever the invite names.
        const mine = await q(
            `SELECT t.team_id, t.client_id, t.name, t.status, c.name AS client_name
               FROM team_member tm
               JOIN team t   ON t.team_id = tm.team_id
               JOIN client c ON c.client_id = t.client_id
              WHERE tm.member_type = 'client_user' AND tm.client_user_id = ?
                AND tm.removed_time IS NULL AND t.deleted_time IS NULL
                AND t.status = 'active'
              ORDER BY t.name
              LIMIT 1`,
            [person.client_user_id]
        );

        const client = {
            client_id: person.client_id,
            name: person.client_name,
            depr_client_id: person.depr_client_id,
        };
        const made = await createInvite(req, {
            client,
            team: mine[0] || null,
            email: person.email,
        });
        if (made.error) return bad(res, made.error);

        await history.record(req, {
            actor: req.setupActor,
            action: "User invited",
            entity_type: "client_invite",
            entity_id: String(made.invite_id),
            client_id: person.client_id,
            team_id: mine[0] ? mine[0].team_id : null,
            summary: mine[0]
                ? `${person.email} invited to ${mine[0].name}, link valid ${made.hours} hours`
                : `${person.email} invited to ${person.client_name}, no team yet, link valid ${made.hours} hours`,
        });

        return res.status(201).json({
            invite_id: made.invite_id,
            email: person.email,
            mailed: made.mailed,
            side: "client",
        });
    }

    // ── A Dolluz employee ────────────────────────────────────────────
    if (key.startsWith("e:")) {
        if (req.setupActor.tier !== "admin") {
            return res.status(403).json({ message: "Only an Admin can invite a Dolluz employee." });
        }
        const empId = String(key.slice(2)).trim().slice(0, 40);
        if (!empId) return bad(res, "That person is no longer on the list. Reload the page.");

        let person = null;
        try {
            person = await dadmin.employeeForMapping(empId);
        } catch (e) {
            console.error("setup: could not read an employee before inviting them:", e.message);
            return bad(res, "dChat cannot reach the employee directory right now. Try again shortly.");
        }
        if (!person) return notFound(res);

        // THE SWITCH IS THE DOOR AND THIS IS NOT IT. Telling somebody dChat
        // is open when it is not would send them to a sign-in screen that
        // refuses them, with nothing on it to explain why.
        if (!person.has_app_access) {
            return bad(res, `${person.name} does not have dChat access yet. Turn dChat on for them`
                + " in Access Center, then invite them.");
        }

        try {
            await mailer.sendTemplate({
                to: person.email,
                template: "staff_invite",
                replyTo: req.setupActor.email || null,
                vars: {
                    firstName: String(person.name || "").split(" ")[0] || "there",
                    inviterName: req.setupActor.name,
                },
            });
        } catch (e) {
            console.error("setup: staff invite email could not be sent:", e.message);
            return bad(res, "dChat could not send that email. Try again shortly.");
        }

        await q(
            `INSERT INTO staff_invite (emp_id, email, invited_by)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE times_sent = times_sent + 1,
                                     invited_by = VALUES(invited_by),
                                     email = VALUES(email)`,
            [person.emp_id, person.email, req.setupActor.emp_id]
        );

        await history.record(req, {
            actor: req.setupActor,
            action: "Employee told about dChat",
            entity_type: "employee",
            entity_id: String(person.emp_id),
            client_id: null,
            team_id: null,
            summary: `${person.name} emailed that dChat is open for them`,
        });

        return res.status(201).json({ email: person.email, mailed: true, side: "dolluz" });
    }

    return bad(res, "That person is no longer on the list. Reload the page.");
}));

// Just the number, for the menu badge. Its own route so the menu does not
// have to load the whole screen to draw "(3 new)".
//
// IT COUNTS WHAT IS WAITING TO BE DONE, not what has arrived. It used to
// count invites made since this admin last looked, which made sense when
// invites came in from team leads on their own. They do not any more:
// since 28 December an invite only happens because somebody pressed the
// button on this very screen, so "new invites" was a badge counting the
// admin's own clicks back at them.
//
// What is worth a badge is a person sitting in the list with nobody having
// told them: added, mapped, able to do nothing. That number does not clear
// when the page is opened. It clears when they are invited, which is the
// point of it.
router.get("/invites/badge", handle(async (req, res) => {
    const scope = req.setupScope;
    const where = ["u.deleted_time IS NULL", "c.deleted_time IS NULL", "u.status = 'added'"];
    const params = [];
    if (!scope.all) {
        where.push("u.client_id IN (?)");
        params.push(scope.clients.size ? [...scope.clients] : [-1]);
    }

    const [row] = await q(
        `SELECT COUNT(*) AS n
           FROM client_user u
           JOIN client c ON c.client_id = u.client_id
          WHERE ${where.join(" AND ")}`,
        params
    );

    // ── AND THE DOLLUZ SIDE, for an Admin ────────────────────────────
    //
    //  An employee with the dChat switch on, whom nobody has told and who
    //  has never signed in, is waiting exactly as a client user is. The
    //  badge counted only the client side at first and Pavithran asked for
    //  both on 28 December.
    //
    //  ADMIN ONLY, because the page is: a Sub Admin is never shown the
    //  Dolluz side, so counting it for them would be a badge pointing at
    //  rows they cannot see.
    //
    //  SOMEBODY WHO HAS SIGNED IN IS NOT WAITING, whether or not an email
    //  ever went. That is the same rule the page itself uses, so the badge
    //  and the Not invited tile always agree.
    let staff = 0;
    if (scope.all) {
        try {
            const [employees, told, presence] = await Promise.all([
                dadmin.listActiveEmployees(),
                q(`SELECT emp_id FROM staff_invite`),
                everSeen(),
            ]);
            const heard = new Set(told.map((t) => String(t.emp_id)));
            staff = employees.filter((e) => (
                e.has_app_access
                && !heard.has(String(e.emp_id))
                && !presence.seen.has(`e:${e.emp_id}`)
            )).length;
        } catch (e) {
            // A badge is not worth failing a menu for. The client half is
            // a real number and the page itself will show the rest.
            console.error("setup: the invite badge could not count the Dolluz side:", e.message);
        }
    }

    const waiting = Number(row.n) + staff;

    // "count" is the name dAdmin's shared badge helper reads, and every
    // other app in the suite answers with it. waiting_to_be_invited is the
    // same number under a name that says what it is, for anything reading
    // this route directly.
    res.json({
        count: waiting,
        waiting_to_be_invited: waiting,
        client_users: Number(row.n),
        employees: staff,
    });
}));

// The screen says it has been read. Separate from the read so the badge
// clears when somebody has actually looked, not when a tab was opened.
router.post("/invites/seen", handle(async (req, res) => {
    await q(
        `INSERT INTO admin_page_visit (emp_id, page_key, seen_time)
         VALUES (?, ?, NOW(3))
         ON DUPLICATE KEY UPDATE seen_time = NOW(3)`,
        [req.setupActor.emp_id, INVITE_PAGE_KEY]
    );
    res.json({ seen: true });
}));

router.post("/invites", handle(async (req, res) => {
    const team = await teamInScope(req, req.body?.team_id);
    if (!team) return notFound(res);
    if (team.status !== "active") {
        return bad(res, "This team is archived. Reopen it before inviting anybody.");
    }

    const email = emailOf(req.body?.email);
    if (!email) return bad(res, "Enter a valid email address.");

    const made = await createInvite(req, { team, email });
    if (made.error) return bad(res, made.error);

    await history.record(req, {
        actor: req.setupActor,
        action: "User invited",
        entity_type: "client_invite",
        entity_id: String(made.invite_id),
        client_id: team.client_id,
        team_id: team.team_id,
        summary: `${email} invited to ${team.name}, link valid ${made.hours} hours`,
    });

    res.status(201).json({ invite_id: made.invite_id, email, mailed: made.mailed });
    // (Invites and Access still invites to a team. That screen is about a
    // team, so naming one there is right; page 1 is about a client, and
    // that is the one that no longer asks.)
}));

// Who this client's people are, according to dEpr, so "+ Add user" offers
// the names already on file instead of asking somebody to retype an address
// they will get slightly wrong.
//
// READ ONLY, THROUGH server/auth/depr.js, AND NOTHING NEW GRANTED. Handover
// 006 already allows SELECT on the stakeholders and client_contacts
// tables in dEpr.
//
// A client with no dEpr link gets an empty list and a reason, not an error:
// typing an address by hand is a first-class way to invite somebody.
router.get("/clients/:id/people", handle(async (req, res) => {
    const client = await clientInScope(req, req.params.id);
    if (!client) return notFound(res);

    const [already, domains] = await Promise.all([
        q(`SELECT email, status FROM client_user WHERE client_id = ? AND deleted_time IS NULL`,
          [client.client_id]),
        q(`SELECT domain FROM client_domain WHERE client_id = ? AND removed_time IS NULL`,
          [client.client_id]),
    ]);
    const have = new Map(already.map((u) => [String(u.email).toLowerCase(), u.status]));
    const allowed = new Set(domains.map((d) => d.domain));

    if (!client.depr_client_id) {
        return res.json({
            linked: false,
            why: "This client is not linked to dEpr, so there are no names to offer. Type the address instead.",
            stakeholders: [], contacts: [], domains: [...allowed],
        });
    }

    let stakeholders = [];
    let contacts = [];
    let primary = null;
    try {
        [stakeholders, contacts, primary] = await Promise.all([
            depr.listStakeholders(client.depr_client_id),
            depr.listContacts(client.depr_client_id),
            depr.primaryContact(client.depr_client_id),
        ]);
    } catch (e) {
        console.error("setup: could not read the client's people from dEpr:", e.message);
        return res.status(503).json({
            message: "dChat cannot reach dEpr right now. You can still invite somebody by typing their address.",
        });
    }

    // dEpr contact ids and stakeholder ids are different lengths and a
    // contact may have no id at all, so the address is the key here. It is
    // also what an invite is actually addressed to.
    const shape = (p, group) => {
        const email = String(p.email || "").trim().toLowerCase();
        return {
            email,
            name: [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || email,
            designation: p.designation || p.type || p.department || null,
            group,
            already_added: email ? have.has(email) : false,
            current_status: email ? (have.get(email) || null) : null,
            department: p.department || null,
            // STILL FLAGGED, NO LONGER A REFUSAL. A person on the client's
            // own dEpr record can be added whatever their address: dEpr has
            // already vetted them. The flag stays so the screen can say
            // "this one is not at an allowed domain" beside them, which is
            // worth knowing, rather than pretending every address matches.
            outside_domain: Boolean(email) && !allowed.has(email.split("@")[1]),
            no_email: !email,
        };
    };

    // THE PRIMARY CONTACT IS A PERSON TOO, and dEpr keeps them on the client
    // row rather than in the stakeholder table. They were the one name the
    // picker did not offer, and they are usually the first person anybody
    // wants to invite. Left out if they are also a stakeholder, so nobody
    // appears twice.
    const seen = new Set(
        [...stakeholders, ...contacts]
            .map((pp) => String(pp.email || "").trim().toLowerCase())
            .filter(Boolean)
    );
    const primaries = primary && !seen.has(String(primary.email).trim().toLowerCase())
        ? [shape(primary, "Primary contact")]
        : [];

    res.json({
        linked: true,
        domains: [...allowed],
        primary: primaries,
        stakeholders: stakeholders.map((p) => shape(p, "Stakeholders")),
        contacts: contacts.map((p) => shape(p, "Contacts")),
    });
}));

// Invite somebody straight from a client, which is what "+ Add user" on
// Configure Clients does. Same rules, same function; the only difference is
// which dAdmin page guards the URL.
//
// NO TEAM REQUIRED, and that is sir's page 1: a client panel with a user
// list and "+ Add user", and not a team in sight. A team may still be named
// - nothing on this route insists on one either way - but a client made ten
// seconds ago has none, and its "+ Add user" has to work anyway. Where they
// land is page 2's job, and page 2 picks from the users this creates.
// ── Add user: ADDS THE PERSON AND SENDS NOTHING ──────────────────────────
//
//  This used to invite. Pavithran split the two acts on 28 December and the
//  reason is worth keeping: adding somebody and telling them are different
//  decisions, taken at different moments, often by different people. An
//  admin sets a client's people up on Monday and the work starts on Friday;
//  the old button emailed all of them on Monday, and a link that sits in an
//  inbox for four days is a link that has expired by the time it is clicked.
//
//  So: this makes the person, in state 'added'. They show up in Teams and
//  Mapping straight away, so they can be put in a team. Invites and Access
//  is the one screen that invites anybody, client user or employee.
//
//  'added' IS NOT A WAY IN. The sign-in gate lets 'invited' and 'active'
//  ask for a code and nothing else, so somebody added and not yet invited
//  cannot reach dChat however much of the sign-in screen they find.
router.post("/clients/:id/users", handle(async (req, res) => {
    const client = await clientInScope(req, req.params.id);
    if (!client) return notFound(res);

    // Optional. An id that is given must still be a real team of THIS
    // client: a caller must not be able to post somebody into a team
    // belonging to somebody else by sending its number.
    let team = null;
    if (req.body?.team_id !== undefined && req.body?.team_id !== null && req.body?.team_id !== "") {
        team = await teamInScope(req, req.body.team_id);
        if (!team || team.client_id !== client.client_id) {
            return bad(res, "That team does not belong to this client.");
        }
        if (team.status !== "active") {
            return bad(res, "This team is archived. Reopen it before adding anybody to it.");
        }
    }

    const email = emailOf(req.body?.email);
    if (!email) return bad(res, "Enter a valid email address.");

    // The same four questions an invite is asked, in the same function, so
    // the two screens cannot end up with two sets of rules.
    const vetted = await addressCheck(req, { client, clientId: client.client_id, email });
    if (vetted.error) return bad(res, vetted.error);

    if (vetted.existing) {
        // Already added or already invited. Saying which, and where to go
        // next, beats "that email is taken".
        return bad(res, vetted.existing.status === "invited"
            ? "That person has already been added and invited. Invites and Access shows where they are up to."
            : "That person has already been added. Map them into a team from Teams and Mapping, then invite them from Invites and Access.");
    }

    const made = await q(
        `INSERT INTO client_user (client_id, email, status, created_by)
         VALUES (?, ?, 'added', ?)`,
        [client.client_id, email, req.setupActor.emp_id]
    );
    const clientUserId = made.insertId;

    // A team named here is a convenience, not a requirement: sir's page 1
    // has no team on it at all. When one is named the person is in it, and
    // in its chat, from this moment.
    if (team) {
        await q(
            `INSERT INTO team_member (team_id, member_type, client_user_id, added_by)
             VALUES (?, 'client_user', ?, ?)
             ON DUPLICATE KEY UPDATE removed_time = NULL, removed_by = NULL, added_time = NOW(3)`,
            [team.team_id, clientUserId, req.setupActor.emp_id]
        );
        await teamChat.ensureTeamChat(team, `e:${req.setupActor.emp_id}`);
        tellTeamsMoved(`c:${clientUserId}`);
        tellTeamChanged(team.team_id, "members");
    }

    await history.record(req, {
        actor: req.setupActor,
        action: "Client user added",
        entity_type: "client_user",
        entity_id: String(clientUserId),
        client_id: client.client_id,
        team_id: team ? team.team_id : null,
        summary: team
            ? `${email} added to ${client.name} and mapped to ${team.name}, not invited yet`
            : `${email} added to ${client.name}, no team yet, not invited yet`,
    });

    res.status(201).json({
        client_user_id: clientUserId,
        email,
        status: "added",
        invited: false,
        team: team ? team.name : null,
    });
}));

// One place to read an invite with its team and its scope check, so the
// three actions below cannot each get it slightly differently wrong.
//
// THE CLIENT IS JOINED FROM THE INVITE, NOT THROUGH THE TEAM. An invite made
// from sir's page 1 has no team, and an inner join through `team` would have
// hidden every one of them: Resend, Revoke and Block would all have answered
// "no such invite" for a real, live link. The team is joined LEFT, so it
// comes along when there is one and is simply absent when there is not.
async function inviteInScope(req, invite_id) {
    const id = idOf(invite_id);
    if (!id) return null;
    const rows = await q(
        `SELECT ci.invite_id, ci.email, ci.status, ci.team_id,
                ci.client_id,
                t.name AS team_name, t.status AS team_status,
                c.name AS client_name
           FROM client_invite ci
           LEFT JOIN team t ON t.team_id = ci.team_id AND t.deleted_time IS NULL
           JOIN client c    ON c.client_id = ci.client_id
          WHERE ci.invite_id = ? AND c.deleted_time IS NULL
          LIMIT 1`,
        [id]
    );
    if (!rows[0]) return null;
    // An invite with no team is scoped by its client alone, which is what a
    // client-wide invite means. canUseTeam already falls back to the client
    // when the team is not granted, and a null team id never matches a
    // grant, so one call covers both shapes.
    if (!gate.canUseTeam(req.setupScope, rows[0].team_id, rows[0].client_id)) return null;
    return rows[0];
}

router.post("/invites/:id/resend", handle(async (req, res) => {
    const invite = await inviteInScope(req, req.params.id);
    if (!invite) return notFound(res);
    if (invite.status === "joined") return bad(res, "That person has already joined.");
    if (invite.status === "blocked") return bad(res, "That address is blocked. Unblock it first.");

    // A resend goes back to exactly where the first one went: the same
    // client, and the same team when there was one.
    const team = invite.team_id
        ? {
            team_id: invite.team_id,
            client_id: invite.client_id,
            name: invite.team_name,
            client_name: invite.client_name,
        }
        : null;
    const client = { client_id: invite.client_id, name: invite.client_name };
    const made = await createInvite(req, { client, team, email: invite.email, resendOf: invite.invite_id });
    if (made.error) return bad(res, made.error);

    await history.record(req, {
        actor: req.setupActor,
        action: "Invite resent",
        entity_type: "client_invite",
        entity_id: String(made.invite_id),
        client_id: invite.client_id,
        team_id: invite.team_id,
        summary: team
            ? `${invite.email} invited again to ${invite.team_name}, link valid ${made.hours} hours`
            : `${invite.email} invited again to ${invite.client_name}, no team yet, link valid ${made.hours} hours`,
    });

    res.json({ invite_id: made.invite_id, email: invite.email, mailed: made.mailed });
}));

router.post("/invites/:id/revoke", handle(async (req, res) => {
    const invite = await inviteInScope(req, req.params.id);
    if (!invite) return notFound(res);
    if (invite.status !== "sent") {
        return bad(res, "Only an invite that is still waiting can be revoked.");
    }

    await q(
        `UPDATE client_invite SET status = 'revoked', updated_by = ? WHERE invite_id = ?`,
        [req.setupActor.emp_id, invite.invite_id]
    );

    // THE PERSON STAYS. The account goes back to 'added', which is where it
    // was before anybody invited them.
    //
    // It used to be deleted here, and that was right when an invite was the
    // only way a client-side person came into being: no invite, no reason
    // for the row. Since 28 December somebody is ADDED first, on purpose, on
    // Configure Clients, and then invited later from Invites and Access.
    // Deleting them now would throw away a decision somebody took and a team
    // mapping somebody made, because an invite went out a day too early.
    //
    // Only out of 'invited', and only with no password: somebody who has
    // already set one has joined, and the guard above has already refused
    // that case.
    await q(
        `UPDATE client_user
            SET status = 'added', updated_by = ?
          WHERE email = ? AND status = 'invited' AND password_hash IS NULL
            AND deleted_time IS NULL`,
        [req.setupActor.emp_id, invite.email]
    );

    await history.record(req, {
        actor: req.setupActor,
        action: "Invite revoked",
        entity_type: "client_invite",
        entity_id: String(invite.invite_id),
        client_id: invite.client_id,
        team_id: invite.team_id,
        summary: `${invite.email} revoked before joining ${invite.team_name || invite.client_name},`
            + " still added and can be invited again",
    });

    tellSetupChanged("invites");
    res.json({ invite_id: invite.invite_id, revoked: true });
}));

// Block is the strong one: the address cannot be invited again, cannot sign
// in, and every session it has ends inside the minute.
router.post("/invites/:id/block", handle(async (req, res) => {
    const invite = await inviteInScope(req, req.params.id);
    if (!invite) return notFound(res);

    const reason = req.body?.reason ? text(req.body.reason, 255) : null;
    await blockAddress(req, {
        client_id: invite.client_id,
        client_name: invite.client_name,
        email: invite.email,
        reason,
    });

    // Every status except revoked, JOINED INCLUDED. Leaving joined out is
    // what made a blocked client keep a row reading "Joined" with a Block
    // button beside it, while the Blocked counter said 1. A revoked invite
    // is already dead and saying "blocked" over it would lose that.
    await q(
        `UPDATE client_invite SET status = 'blocked', updated_by = ?
          WHERE email = ? AND status IN ('sent', 'expired', 'joined')`,
        [req.setupActor.emp_id, invite.email]
    );

    res.json({ email: invite.email, blocked: true });
}));

// Block an address with no invite behind it, for somebody an admin knows
// should never get in. Same effects, reachable from the same screen.
router.post("/blocks", handle(async (req, res) => {
    const client = await clientInScope(req, req.body?.client_id);
    if (!client) return notFound(res);

    const email = emailOf(req.body?.email);
    if (!email) return bad(res, "Enter a valid email address.");

    const reason = req.body?.reason ? text(req.body.reason, 255) : null;
    await blockAddress(req, {
        client_id: client.client_id,
        client_name: client.name,
        email,
        reason,
    });
    await q(
        `UPDATE client_invite
            SET status = 'blocked', updated_by = ?
          WHERE email = ? AND client_id = ? AND status IN ('sent', 'expired', 'joined')`,
        [req.setupActor.emp_id, email, client.client_id]
    );

    res.status(201).json({ email, blocked: true });
}));

// The three things blocking does, in one place so no caller can do two of
// them and forget the third.
async function blockAddress(req, { client_id, client_name, email, reason }) {
    // Before the UPDATE below, for the same reason as everywhere else here:
    // afterwards the row says blocked and the person is still connected.
    const signedIn = await clientUserKeys(client_id, email);

    const already = await q(
        `SELECT block_id FROM blocked_email
          WHERE client_id = ? AND email = ? AND unblocked_time IS NULL
          LIMIT 1`,
        [client_id, email]
    );
    if (!already.length) {
        await q(
            `INSERT INTO blocked_email (client_id, email, reason, blocked_by)
             VALUES (?, ?, ?, ?)`,
            [client_id, email, reason, req.setupActor.emp_id]
        );
    }

    // The session half. Without this, blocking would stop the next sign-in
    // and leave the tab they are sitting in working until it felt like
    // stopping, which is not what anybody reading the word "block" expects.
    await q(
        `UPDATE client_user
            SET status = 'blocked', sessions_revoked_at = NOW(3), updated_by = ?
          WHERE email = ? AND client_id = ? AND deleted_time IS NULL`,
        [req.setupActor.emp_id, email, client_id]
    );

    await history.record(req, {
        actor: req.setupActor,
        action: "Email blocked",
        entity_type: "blocked_email",
        entity_id: email,
        client_id,
        summary: `${email} blocked for ${client_name}, sessions closed`
            + (reason ? `, reason: ${reason}` : ""),
    });

    endSessionsFor(
        signedIn,
        "Your access to dChat has been blocked. Talk to your Dolluz contact."
    );
    // And the Invites screen every other admin has open.
    tellSetupChanged("invites");
}

router.post("/blocks/:id/unblock", handle(async (req, res) => {
    const blockId = idOf(req.params.id);
    if (!blockId) return notFound(res);

    const rows = await q(
        `SELECT b.block_id, b.client_id, b.email, c.name AS client_name
           FROM blocked_email b
           JOIN client c ON c.client_id = b.client_id
          WHERE b.block_id = ? AND b.unblocked_time IS NULL
          LIMIT 1`,
        [blockId]
    );
    const block = rows[0];
    if (!block) return notFound(res);
    if (!gate.canUseClient(req.setupScope, block.client_id)) return outOfScope(res);

    await q(
        `UPDATE blocked_email SET unblocked_time = NOW(3), unblocked_by = ?
          WHERE block_id = ?`,
        [req.setupActor.emp_id, blockId]
    );

    // UNBLOCKING PUTS THEM BACK WHERE THEY WERE. Blocking took two things
    // away at once, the invite and the account, so giving back only one of
    // them leaves a person who is no longer blocked and still cannot get
    // in, with no screen saying why.
    //
    // It does NOT invite anybody, and after 28 December that has a third
    // case. Somebody who had an account gets that account back. Somebody
    // who was invited and never set a password goes back to "invited" and
    // still needs their link. Somebody who was only ever ADDED goes back to
    // "added": nobody had told them before the block and nobody has told
    // them now, and putting them in "invited" would hand them the code
    // screen that the block was there to keep them off.
    const back = await q(
        `UPDATE client_user cu
            SET cu.status = CASE
                    WHEN cu.password_hash IS NOT NULL THEN 'active'
                    WHEN EXISTS (SELECT 1 FROM client_invite ci
                                  WHERE ci.client_id = cu.client_id
                                    AND ci.email = cu.email) THEN 'invited'
                    ELSE 'added' END,
                cu.updated_by = ?
          WHERE cu.email = ? AND cu.client_id = ? AND cu.status = 'blocked'
            AND cu.deleted_time IS NULL`,
        [req.setupActor.emp_id, block.email, block.client_id]
    );

    // And the invite row, back to what it plainly is rather than to
    // whatever it said before, which nothing records. Joined if they ever
    // joined, expired if the date has passed, otherwise still sent.
    await q(
        `UPDATE client_invite
            SET status = CASE
                    WHEN joined_time IS NOT NULL THEN 'joined'
                    WHEN expires_at < NOW() THEN 'expired'
                    ELSE 'sent' END,
                updated_by = ?
          WHERE email = ? AND client_id = ? AND status = 'blocked'`,
        [req.setupActor.emp_id, block.email, block.client_id]
    );

    const account = Number(back?.affectedRows || 0) > 0;

    await history.record(req, {
        actor: req.setupActor,
        action: "Email unblocked",
        entity_type: "blocked_email",
        entity_id: block.email,
        client_id: block.client_id,
        summary: `${block.email} unblocked for ${block.client_name}`
            + (account
                ? ", account switched back on and they can sign in again"
                : ", can be invited again. No account to switch back on"),
    });

    tellSetupChanged("invites");
    res.json({ block_id: blockId, unblocked: true, account_restored: account });
}));

// ── Settings ─────────────────────────────────────────────────────────────
// The writable keys are exactly the ones the code has a safe default for.
// A key nobody has declared is refused rather than stored, because a stored
// setting nothing reads is a setting somebody believes is doing something.

router.get("/settings", handle(async (req, res) => {
    const rows = await q(
        `SELECT setting_key, setting_value, updated_by, updated_time
           FROM setting
          WHERE client_id = 0`
    );
    const saved = new Map(rows.map((r) => [r.setting_key, r]));

    res.json({
        settings: Object.keys(DEFAULTS).map((key) => {
            const row = saved.get(key);
            return {
                key,
                value: row ? row.setting_value : DEFAULTS[key],
                isDefault: !row,
                // Whether anything actually reads this yet. The screen marks
                // the ones that do not, so a saved setting cannot be mistaken
                // for a setting in force.
                inForce: !NOT_YET_IN_FORCE.has(key),
                updated_by: row ? row.updated_by : null,
                updated_time: row ? row.updated_time : null,
            };
        }),
    });
}));

router.put("/settings", handle(async (req, res) => {
    if (req.setupActor.tier !== "admin") {
        return res.status(403).json({ message: "Only an Admin can change dChat's settings." });
    }

    const incoming = req.body && typeof req.body === "object" ? req.body.settings : null;
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
        return bad(res, "Send the settings to change as an object of key and value.");
    }

    const keys = Object.keys(incoming);
    if (!keys.length) return bad(res, "Nothing to change.");

    const unknown = keys.filter((k) => !(k in DEFAULTS));
    if (unknown.length) {
        return bad(res, `dChat has no setting called ${unknown.join(", ")}.`);
    }

    const changed = [];
    for (const key of keys) {
        const value = String(incoming[key]);
        if (value.length > 500) return bad(res, `The value for ${key} is too long.`);

        await q(
            `INSERT INTO setting (client_id, setting_key, setting_value, created_by, updated_by)
             VALUES (0, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
            [key, value, req.setupActor.emp_id, req.setupActor.emp_id]
        );
        changed.push(describeSetting(key, value));
    }

    // The ten second read cache would otherwise make a saved setting look
    // like it had not saved.
    clearSettingCache();

    await history.record(req, {
        actor: req.setupActor,
        action: "Setting changed",
        entity_type: "setting",
        entity_id: keys.join(","),
        summary: changed.join("; "),
    });

    tellSetupChanged("settings");

    res.json({ changed: keys.length });
}));

// ── Escalation recipients ─────────────────────────────────
//
// R3b. ONE LIST FOR THE WHOLE COMPANY of the people an escalation may be
// sent to, with one or more of them marked "always included". See
// utils/escalation_recipients.js for what the flag means and handover 024
// for the table.
//
// THIS IS NOT A TIER AND IT GRANTS NOTHING ELSE. Being on this list does not
// put anybody into a team, a channel or a conversation, and it does not make
// them a dChat Admin. It means two things and no more: a raiser may choose
// them, and somebody who was chosen may acknowledge and resolve.
//
// Admin only, like the settings below it. A Sub Admin's scope is a set of
// clients and teams, and this list belongs to none of them.

router.get("/escalation-recipients", handle(async (req, res) => {
    const [on, staff] = await Promise.all([
        recipients.listRecipients(),
        // Everybody on the payroll, switch or no switch, for the same reason
        // the team mapping picker uses this list: an admin who has just
        // turned their own access on would otherwise see a list of one and
        // no way to tell whether the rest of the company is missing or
        // simply switched off.
        dadmin.listActiveEmployees().catch((e) => {
            console.error("the recipient picker could not read the directory:", e.message);
            return [];
        }),
    ]);

    const already = new Set(on.map((p) => p.emp_id));

    res.json({
        recipients: on,
        // Who could be added. Name, id, what they do, and whether they still
        // need the dChat switch, which is a sentence an admin can act on in
        // Access Center. No email and nothing else.
        candidates: staff
            .filter((p) => !already.has(p.emp_id))
            .map((p) => ({
                emp_id: p.emp_id,
                name: p.name,
                position: p.position || null,
                department: p.department || null,
                has_app_access: Boolean(p.has_app_access),
            })),
    });
}));

router.post("/escalation-recipients", handle(async (req, res) => {
    if (req.setupActor.tier !== "admin") {
        return res.status(403).json({ message: "Only an Admin can change who escalations go to." });
    }

    const empId = text(req.body?.emp_id, 20);
    if (!empId) return bad(res, "Pick who to add.");

    // Checked against the directory rather than taken as given. An id typed
    // into a box must not be a way to put a name on a list the whole company
    // reads, and a leaver on this list is an escalation that reaches nobody.
    const person = await dadmin.employeeForMapping(empId);
    if (!person) return bad(res, "There is no active employee with that id.");

    const always = Boolean(req.body?.always_included);
    await recipients.addRecipient(person.emp_id, { alwaysIncluded: always }, req.setupActor.emp_id);

    await history.record(req, {
        actor: req.setupActor,
        action: "Escalation recipient added",
        entity_type: "escalation_recipient",
        entity_id: person.emp_id,
        summary: `${person.name} (${person.emp_id}) can now be sent escalations`
            + (always ? ", and is included on every one" : "")
            + (person.has_app_access ? "" : ". They still need the dChat switch in Access Center"),
    });

    tellSetupChanged("escalation-recipients");
    res.status(201).json({ added: person.emp_id, has_app_access: Boolean(person.has_app_access) });
}));

router.patch("/escalation-recipients/:empId", handle(async (req, res) => {
    if (req.setupActor.tier !== "admin") {
        return res.status(403).json({ message: "Only an Admin can change who escalations go to." });
    }

    const empId = text(req.params.empId, 20);
    if (!empId) return notFound(res);
    if (req.body?.always_included === undefined) return bad(res, "Nothing to change.");

    const always = Boolean(req.body.always_included);
    const done = await recipients.setAlwaysIncluded(empId, always, req.setupActor.emp_id);
    if (!done) return notFound(res);

    const person = await dadmin.employeeForMapping(empId);
    const who = person ? `${person.name} (${empId})` : empId;

    await history.record(req, {
        actor: req.setupActor,
        action: "Escalation recipient changed",
        entity_type: "escalation_recipient",
        entity_id: empId,
        summary: always
            ? `${who} is now included on every escalation`
            : `${who} is no longer included on every escalation, and can still be chosen`,
    });

    tellSetupChanged("escalation-recipients");
    res.json({ emp_id: empId, always_included: always });
}));

router.delete("/escalation-recipients/:empId", handle(async (req, res) => {
    if (req.setupActor.tier !== "admin") {
        return res.status(403).json({ message: "Only an Admin can change who escalations go to." });
    }

    const empId = text(req.params.empId, 20);
    if (!empId) return notFound(res);

    // A SOFT delete: taking somebody off the list must not take their name
    // off the escalations they were already on. See the util.
    const done = await recipients.removeRecipient(empId, req.setupActor.emp_id);
    if (!done) return notFound(res);

    const person = await dadmin.employeeForMapping(empId);
    const who = person ? `${person.name} (${empId})` : empId;

    await history.record(req, {
        actor: req.setupActor,
        action: "Escalation recipient removed",
        entity_type: "escalation_recipient",
        entity_id: empId,
        summary: `${who} can no longer be sent new escalations. The ones they are already on are unchanged`,
    });

    tellSetupChanged("escalation-recipients");
    res.json({ removed: empId });
}));

// ── The trail ────────────────────────────────────────────────────────────

router.get("/history", handle(async (req, res) => {
    const where = ["1 = 1"];
    const params = [];

    const only = gate.clientFilter(req.setupScope);
    if (only) {
        // A Sub Admin sees their own clients' history, and rows that name no
        // client (a global setting change) stay hidden from them, because a
        // global change is not theirs to see.
        where.push("h.client_id IN (?)");
        params.push(only);
    }

    const client = idOf(req.query.client_id);
    if (client) {
        if (!gate.canUseClient(req.setupScope, client)) return outOfScope(res);
        where.push("h.client_id = ?");
        params.push(client);
    }

    const action = text(req.query.action, 80);
    if (action) { where.push("h.action = ?"); params.push(action); }

    const from = text(req.query.from, 30);
    if (from) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return bad(res, "Use a date like 2026-12-01.");
        where.push("h.created_time >= ?");
        params.push(`${from} 00:00:00`);
    }

    const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 1000);

    const rows = await q(
        `SELECT h.history_id, h.actor_emp_id, h.action, h.entity_type, h.entity_id,
                h.client_id, h.team_id, h.summary, h.created_time,
                c.name AS client_name
           FROM setup_history h
           LEFT JOIN client c ON c.client_id = h.client_id
          WHERE ${where.join(" AND ")}
          ORDER BY h.created_time DESC, h.history_id DESC
          LIMIT ?`,
        [...params, limit]
    );

    // The trail stores an employee id. The screen shows a name, so the ids
    // are resolved here rather than by dAdmin, which would mean a second
    // round trip for every row.
    const names = new Map();
    for (const r of rows) names.set(r.actor_emp_id, r.actor_emp_id);
    if (names.size) {
        const live = await dadmin.listActiveEmployees();
        for (const e of live) if (names.has(e.emp_id)) names.set(e.emp_id, e.name);
    }

    res.json({
        history: rows.map((r) => ({ ...r, actor_name: names.get(r.actor_emp_id) || r.actor_emp_id })),
        actions: [...new Set(rows.map((r) => r.action))].sort(),
    });
}));

module.exports = router;

// The small pure pieces, exposed for tests. A domain that normalises wrongly
// is a client somebody cannot invite anybody into, and it is worth a test
// that does not need a database to run.
module.exports.__internals = { normalDomain, duplicateMessage, text, idOf };
