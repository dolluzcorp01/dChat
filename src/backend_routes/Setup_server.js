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
const channels = require("./utils/channels");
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
        res.status(500).json({ message: "Something went wrong. Please try again." });
    });
}

// Read one client, with the scope check already applied. Returns null when
// it does not exist OR the caller may not see it, on purpose.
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
        summary: `${rows[0].domain} no longer allowed for ${client.name}. People already signed up keep their accounts.`,
    });

    res.json({ removed: rows[0].domain });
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
    if (user.status === "invited" && status === "active") {
        return bad(res, "This person has not accepted their invite yet. Send the invite again instead.");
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

    // A channel is the workspace talking to itself, so anybody now in the
    // workspace is in its channels. See utils/channels.js.
    await channels.syncChannelMembers(team_id, `e:${actingEmpId}`);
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

    // Out of the workspace is out of its channels, in the same breath. The
    // half of syncChannelMembers that removes is the one carrying the
    // privacy promise: see the header of utils/channels.js.
    await channels.syncChannelMembers(team_id, `e:${actingEmpId}`);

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
                -- The second number on the workspace card, F2 page 6: "3
                -- channels". Archived ones are not counted, because an
                -- archived room is not one anybody is talking in.
                (SELECT COUNT(*) FROM conversation cv
                  WHERE cv.team_id = t.team_id AND cv.kind = 'channel'
                    AND cv.deleted_time IS NULL AND cv.archived_time IS NULL) AS channels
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
            channels: Number(t.channels),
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

    // ── Starter channels, as F2 page 6 draws them ────────────────────────
    //
    // "# general" and "# daily-updates", both already ticked on the form.
    // The request says which of the two survived the tick, and a request
    // that says nothing gets both, which is what the form sends when
    // nobody touches it.
    //
    // A CLASH DOES NOT STOP THE WORKSPACE. createChannel reports rather
    // than throws, and a starter channel that could not be made is noted
    // and passed over: a workspace half created because of the name of a
    // room is a far worse outcome than a workspace with one room instead
    // of two.
    const starters = Array.isArray(req.body?.starter_channels)
        ? req.body.starter_channels
        : channels.STARTER_CHANNELS;
    const made = [];
    for (const wanted of starters.slice(0, 10)) {
        const r = await channels.createChannel(team_id, wanted, `e:${req.setupActor.emp_id}`);
        if (r.ok) made.push(r.name);
        else console.warn(`setup: starter channel skipped in team ${team_id}: ${r.message}`);
    }

    await history.record(req, {
        actor: req.setupActor,
        action: "Team created",
        entity_type: "team",
        entity_id: String(team_id),
        client_id: client.client_id,
        team_id,
        summary: made.length
            ? `${name} created in ${client.name}, with ${made.map((n) => `#${n}`).join(" and ")}`
            : `${name} created in ${client.name}`,
    });

    res.status(201).json({ team_id, name, client_id: client.client_id, channels: made });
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

    sets.push("updated_by = ?"); params.push(req.setupActor.emp_id);
    params.push(team.team_id);
    await q(`UPDATE team SET ${sets.join(", ")} WHERE team_id = ?`, params);

    let moved = 0;
    // restore = true: the switch has just been turned ON, so put back the
    // rows the switch itself took out. Nothing else in the app passes it.
    if (include === 1) await topUpAdmins(team.team_id, req.setupActor.emp_id, true, true);
    if (include === 0) moved = await dropAutoAdded(team.team_id, req.setupActor.emp_id);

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

    // Straight into the workspace's channels, now rather than whenever
    // somebody next opens this page. A new member who had to wait for a
    // channel to appear would reasonably think they had been left out.
    await channels.syncChannelMembers(team.team_id, `e:${req.setupActor.emp_id}`);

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

    const canInvite = req.body?.can_invite ? 1 : 0;
    if (canInvite === Number(member.can_invite)) {
        return res.json({ team_member_id: memberId, changed: false });
    }

    await q(`UPDATE team_member SET can_invite = ? WHERE team_member_id = ?`, [canInvite, memberId]);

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

    // And out of the workspace's channels with them.
    await channels.syncChannelMembers(team.team_id, `e:${req.setupActor.emp_id}`);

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

// ── CHANNELS IN A WORKSPACE THAT ALREADY EXISTS ──────────────────────────
//
//  THIS IS THE ONE THING HERE THAT IS NOT ON A SCREEN, AND IT IS DELIBERATE.
//  F2 page 6 creates channels with the workspace and shows no way to add one
//  to a workspace already running, which would mean a workspace is stuck
//  with the two rooms it was born with for ever. It would also break
//  CLAUDE.md's plainest rule - anything that can be created can be removed -
//  because a starter channel named by mistake would have no undo.
//
//  So: the smallest thing that fixes both. A list of the workspace's
//  channels on the Teams and Mapping page, a name box that adds one, and
//  Archive on each row. No renaming, no topics, no private channels, no
//  per-channel membership: all of those would be inventing screens sir has
//  not drawn, and membership has one answer already.
//
//  WHO MAY DO IT is the "Who can create channels" setting from F2 page 9,
//  which until now was drawn and not read.
async function mayCreateChannels(req) {
    // Super admin always may. The setting chooses whether a Sub Admin who
    // already runs this workspace's membership may name a room as well.
    if (req.setupScope.all) return true;
    return (await getSetting("channel_creators")) === "admins";
}

router.get("/teams/:id/channels", handle(async (req, res) => {
    const team = await teamInScope(req, req.params.id);
    if (!team) return notFound(res);

    const rows = await channels.listChannels(team.team_id);
    res.json({
        can_create: await mayCreateChannels(req),
        channels: rows.map((r) => ({
            conversation_id: Number(r.conversation_id),
            name: r.name,
            archived: Boolean(r.archived_time),
        })),
    });
}));

router.post("/teams/:id/channels", handle(async (req, res) => {
    const team = await teamInScope(req, req.params.id);
    if (!team) return notFound(res);
    if (team.status !== "active") {
        return bad(res, "This workspace is archived. Reopen it before adding a channel.");
    }
    if (!(await mayCreateChannels(req))) {
        return res.status(403).json({
            message: "\"Who can create channels\" is set to Super admin only. "
                + "Ask a Super admin, or change it on the dChat Settings page.",
        });
    }

    const made = await channels.createChannel(
        team.team_id, req.body?.name, `e:${req.setupActor.emp_id}`
    );
    if (!made.ok) return bad(res, made.message);

    await history.record(req, {
        actor: req.setupActor,
        action: "Channel created",
        entity_type: "conversation",
        entity_id: String(made.conversation_id),
        client_id: team.client_id,
        team_id: team.team_id,
        summary: `#${made.name} added to ${team.name}, with everybody in the workspace`,
    });

    res.status(201).json({ conversation_id: made.conversation_id, name: made.name });
}));

router.delete("/teams/:id/channels/:conversationId", handle(async (req, res) => {
    const team = await teamInScope(req, req.params.id);
    if (!team) return notFound(res);
    if (!(await mayCreateChannels(req))) {
        return res.status(403).json({
            message: "\"Who can create channels\" is set to Super admin only. "
                + "Ask a Super admin, or change it on the dChat Settings page.",
        });
    }

    const convId = idOf(req.params.conversationId);
    if (!convId) return notFound(res);

    // Archive, never delete. Every message stays and the room goes
    // read-only, which is what archiving means everywhere else in dChat.
    const done = await channels.archiveChannel(team.team_id, convId, `e:${req.setupActor.emp_id}`);
    if (!done) return notFound(res);

    await history.record(req, {
        actor: req.setupActor,
        action: "Channel archived",
        entity_type: "conversation",
        entity_id: String(convId),
        client_id: team.client_id,
        team_id: team.team_id,
        summary: `A channel in ${team.name} was archived. Its messages are kept, read-only.`,
    });

    res.json({ conversation_id: convId, archived: true });
}));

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
          WHERE client_id = ? AND deleted_time IS NULL AND status IN ('invited', 'active')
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

// The one place an invite is created, used by both the Invites screen and
// the Add user button on Configure Clients. Two screens, one set of rules.
async function createInvite(req, { team, email, resendOf = null }) {
    const allowed = await q(
        `SELECT domain FROM client_domain WHERE client_id = ? AND removed_time IS NULL`,
        [team.client_id]
    );
    if (!allowed.length) {
        return { error: "This client has no allowed email domain yet. Add one on Configure Clients first." };
    }
    if (!allowed.some((d) => d.domain === domainOf(email))) {
        return {
            error: `Only addresses at ${allowed.map((d) => d.domain).join(" or ")} can be invited to this client.`,
        };
    }

    const blocked = await q(
        `SELECT block_id FROM blocked_email
          WHERE client_id = ? AND email = ? AND unblocked_time IS NULL
          LIMIT 1`,
        [team.client_id, email]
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

    const hours = await inviteHours();
    const token = crypto.randomBytes(32).toString("base64url");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

    // Any invite still outstanding for this address in this team is retired,
    // so a resend cannot leave two live links to the same account.
    await q(
        `UPDATE client_invite SET status = 'revoked', updated_by = ?
          WHERE team_id = ? AND email = ? AND status = 'sent'`,
        [req.setupActor.emp_id, team.team_id, email]
    );

    const result = await q(
        `INSERT INTO client_invite (team_id, email, invited_by, token_hash, expires_at, status, replaced_invite_id)
         VALUES (?, ?, ?, ?, NOW() + INTERVAL ? HOUR, 'sent', ?)`,
        [team.team_id, email, req.setupActor.emp_id, tokenHash, hours, resendOf]
    );

    // The row for the person, so the invite has somewhere to land and the
    // client's user list shows them as invited straight away.
    let clientUserId = existing[0] ? existing[0].client_user_id : null;
    if (!clientUserId) {
        const made = await q(
            `INSERT INTO client_user (client_id, email, status, created_by)
             VALUES (?, ?, 'invited', ?)`,
            [team.client_id, email, req.setupActor.emp_id]
        );
        clientUserId = made.insertId;
    }

    // In the team from the start, so the invite is an invite to somewhere
    // rather than an account with nothing in it.
    await q(
        `INSERT INTO team_member (team_id, member_type, client_user_id, added_by)
         VALUES (?, 'client_user', ?, ?)
         ON DUPLICATE KEY UPDATE removed_time = NULL, removed_by = NULL, added_time = NOW(3)`,
        [team.team_id, clientUserId, req.setupActor.emp_id]
    );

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
                clientName: team.client_name,
                hours,
                link: `${String(process.env.DCHAT_APP_URL || "https://dchat.dolluzcorp.com").replace(/\/+$/, "")}/invite/${token}`,
            },
        });
    } catch (e) {
        // The invite row is real whether or not the mail went. Saying it
        // failed is better than rolling back a valid invite, because Resend
        // is right there and the person may already be expecting it.
        console.error("setup: invite email could not be sent:", e.message);
        return { invite_id: result.insertId, client_user_id: clientUserId, hours, mailed: false };
    }

    return { invite_id: result.insertId, client_user_id: clientUserId, hours, mailed: true };
}

// Everything the Invites and Access screen draws: the four tiles, the list,
// and the blocked addresses, which share the table with the invites because
// on that screen they are one list of "who can get in".
router.get("/invites", handle(async (req, res) => {
    const scope = req.setupScope;

    // THE SCOPE AND THE FILTERS ARE KEPT APART.
    //
    // The scope is what this admin may see at all. The filters are what
    // they have asked to look at just now. The four tiles count the
    // first and ignore the second, or picking "Blocked" in the dropdown
    // would take "Joined this month" to zero, which it did.
    const scopeWhere = ["t.deleted_time IS NULL", "c.deleted_time IS NULL"];
    const scopeParams = [];
    if (!scope.all) {
        scopeWhere.push("(c.client_id IN (?) OR t.team_id IN (?))");
        scopeParams.push(scope.clients.size ? [...scope.clients] : [-1]);
        scopeParams.push(scope.teams.size ? [...scope.teams] : [-1]);
    }

    const where = [...scopeWhere];
    const params = [...scopeParams];

    if (req.query.client_id) {
        const client = await clientInScope(req, req.query.client_id);
        if (!client) return notFound(res);
        where.push("c.client_id = ?");
        params.push(client.client_id);
    }

    const status = String(req.query.status || "");
    const wantStatus = ["sent", "joined", "expired", "revoked", "blocked"].includes(status)
        ? status
        : null;

    const search = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 120) : "";
    if (search) {
        where.push("ci.email LIKE ?");
        params.push(`%${search}%`);
    }

    // THE STATUS IS WORKED OUT WHEN THE PAGE IS READ, not only when
    // somebody clicks something.
    //
    // Two things were wrong with trusting ci.status. An invite past its
    // date is expired whether or not anything got round to saying so. And
    // a blocked address stayed whatever it was before the block: a client
    // who had joined and was then blocked kept a row reading "Joined"
    // with a Block button on it, while the Blocked counter said 1 and
    // they were locked out. Every block made before this was written is
    // in that state, and nothing is going to run SQL by hand to fix them.
    //
    // So the block table is joined in and it wins. The order below is the
    // order of authority: an active block beats everything, then the
    // calendar, then whatever the row says about itself.
    const effective = `CASE
                    WHEN b.block_id IS NOT NULL THEN 'blocked'
                    WHEN ci.status = 'sent' AND ci.expires_at < NOW() THEN 'expired'
                    ELSE ci.status END`;

    const having = wantStatus ? "HAVING status = ?" : "";
    const rows = await q(
        `SELECT ci.invite_id, ci.email, ci.invited_by, ci.expires_at,
                ci.created_time, ci.joined_time,
                b.block_id, b.blocked_time, b.blocked_by,
                t.team_id, t.name AS team_name, c.client_id, c.name AS client_name,
                ${effective} AS status
           FROM client_invite ci
           JOIN team t   ON t.team_id = ci.team_id
           JOIN client c ON c.client_id = t.client_id
           LEFT JOIN blocked_email b
                  ON b.email = ci.email
                 AND b.client_id = c.client_id
                 AND b.unblocked_time IS NULL
          WHERE ${where.join(" AND ")}
          ${having}
          ORDER BY ci.created_time DESC
          LIMIT 400`,
        wantStatus ? [...params, wantStatus] : params
    );

    // The blocked list, scoped the same way.
    const blockWhere = ["b.unblocked_time IS NULL", "c.deleted_time IS NULL"];
    const blockParams = [];
    if (req.query.client_id) {
        blockWhere.push("b.client_id = ?");
        blockParams.push(idOf(req.query.client_id));
    } else if (!scope.all) {
        blockWhere.push("b.client_id IN (?)");
        blockParams.push(scope.clients.size ? [...scope.clients] : [-1]);
    }
    const blocks = await q(
        `SELECT b.block_id, b.email, b.reason, b.blocked_by, b.blocked_time,
                c.client_id, c.name AS client_name
           FROM blocked_email b
           JOIN client c ON c.client_id = b.client_id
          WHERE ${blockWhere.join(" AND ")}
          ORDER BY b.blocked_time DESC
          LIMIT 200`,
        blockParams
    );

    // When this admin last looked, for the "new since your last visit" tile
    // and the badge in the menu. Reading does NOT move it: the stamp moves
    // only when the screen says it has been seen, or opening the page would
    // clear the badge before anybody had read a line of it.
    const seen = await q(
        `SELECT seen_time FROM admin_page_visit WHERE emp_id = ? AND page_key = ? LIMIT 1`,
        [req.setupActor.emp_id, INVITE_PAGE_KEY]
    );
    const lastSeen = seen[0] ? seen[0].seen_time : null;

    const names = new Map();
    try {
        for (const e of await dadmin.listActiveEmployees()) names.set(e.emp_id, e.name);
    } catch (e) {
        console.error("setup: invite list could not resolve inviter names:", e.message);
    }

    const invites = rows.map((r) => ({
        invite_id: r.invite_id,
        email: r.email,
        invited_by: r.invited_by,
        // An invite sent by a client lead has no employee id behind it, so
        // the address stands in rather than a blank column.
        invited_by_name: names.get(r.invited_by) || r.invited_by,
        status: r.status,
        // Sent with the row, so Unblock has something to call without the
        // screen having to match the two lists up by address.
        block_id: r.block_id || null,
        blocked_time: r.blocked_time || null,
        blocked_by_name: r.blocked_by ? (names.get(r.blocked_by) || r.blocked_by) : null,
        expires_at: r.expires_at,
        created_time: r.created_time,
        joined_time: r.joined_time,
        team_id: r.team_id,
        workspace: `${r.client_name} - ${r.team_name}`,
        client_id: r.client_id,
        client_name: r.client_name,
        is_new: Boolean(lastSeen && new Date(r.created_time) > new Date(lastSeen)),
    }));

    // ── The four tiles ───────────────────────────────────────────────────
    //
    // Counted in the database over the WHOLE scope, not over the rows on
    // screen. Two reasons. They are totals, and a total that moves when
    // somebody changes a dropdown is not a total. And the list is capped
    // at 400 rows, so counting what came back would quietly start lying
    // on a busy client.
    //
    // Blocked wins here exactly as it does in the list, so the tiles and
    // the rows cannot tell two different stories about one address.
    const blockJoin = `LEFT JOIN blocked_email b
                              ON b.email = ci.email
                             AND b.client_id = c.client_id
                             AND b.unblocked_time IS NULL`;
    const tileFrom = `FROM client_invite ci
                      JOIN team t   ON t.team_id = ci.team_id
                      JOIN client c ON c.client_id = t.client_id
                      ${blockJoin}
                     WHERE ${scopeWhere.join(" AND ")}`;

    const [tally] = await q(
        `SELECT
            SUM(CASE WHEN b.block_id IS NULL
                      AND ci.status = 'sent'
                      AND ci.expires_at >= NOW() THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN b.block_id IS NULL
                      AND ci.joined_time IS NOT NULL
                      AND ci.joined_time >= DATE_FORMAT(NOW(), '%Y-%m-01')
                     THEN 1 ELSE 0 END) AS joined_this_month,
            SUM(CASE WHEN ? IS NOT NULL AND ci.created_time > ? THEN 1 ELSE 0 END) AS fresh
         ${tileFrom}`,
        [lastSeen, lastSeen, ...scopeParams]
    );

    // The blocked tile counts the block table, not the invites, because an
    // address can be blocked with no invite behind it.
    const blockedTileWhere = ["b.unblocked_time IS NULL", "c.deleted_time IS NULL"];
    const blockedTileParams = [];
    if (!scope.all) {
        blockedTileWhere.push("b.client_id IN (?)");
        blockedTileParams.push(scope.clients.size ? [...scope.clients] : [-1]);
    }
    const [blockedTally] = await q(
        `SELECT COUNT(*) AS n
           FROM blocked_email b
           JOIN client c ON c.client_id = b.client_id
          WHERE ${blockedTileWhere.join(" AND ")}`,
        blockedTileParams
    );

    res.json({
        invites,
        // The same name resolution the invites get. Without it the blocked
        // rows in the same table said "DZIND148" beside names.
        blocks: blocks.map((b) => ({ ...b, blocked_by_name: names.get(b.blocked_by) || b.blocked_by })),
        lastSeen,
        counts: {
            new_since_last_visit: Number(tally?.fresh || 0),
            pending: Number(tally?.pending || 0),
            joined_this_month: Number(tally?.joined_this_month || 0),
            blocked: Number(blockedTally?.n || 0),
        },
    });
}));

// Just the number, for the menu badge. Its own route so the menu does not
// have to load the whole screen to draw "(3 new)".
router.get("/invites/badge", handle(async (req, res) => {
    const scope = req.setupScope;
    const where = ["ci.status = 'sent'", "t.deleted_time IS NULL", "c.deleted_time IS NULL"];
    const params = [];
    if (!scope.all) {
        where.push("(c.client_id IN (?) OR t.team_id IN (?))");
        params.push(scope.clients.size ? [...scope.clients] : [-1]);
        params.push(scope.teams.size ? [...scope.teams] : [-1]);
    }

    const seen = await q(
        `SELECT seen_time FROM admin_page_visit WHERE emp_id = ? AND page_key = ? LIMIT 1`,
        [req.setupActor.emp_id, INVITE_PAGE_KEY]
    );
    if (seen[0]) {
        where.push("ci.created_time > ?");
        params.push(seen[0].seen_time);
    }

    const [row] = await q(
        `SELECT COUNT(*) AS n
           FROM client_invite ci
           JOIN team t   ON t.team_id = ci.team_id
           JOIN client c ON c.client_id = t.client_id
          WHERE ${where.join(" AND ")}`,
        params
    );
    // "count" is the name dAdmin's shared badge helper reads, and every
    // other app in the suite answers with it. new_invites is the same
    // number under a name that says what it is, for anything reading this
    // route directly.
    res.json({ count: Number(row.n), new_invites: Number(row.n) });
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
    try {
        [stakeholders, contacts] = await Promise.all([
            depr.listStakeholders(client.depr_client_id),
            depr.listContacts(client.depr_client_id),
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
            // Flagged rather than hidden. A contact at the wrong domain is
            // a dEpr record worth seeing, and the reason it cannot be
            // invited belongs beside it.
            outside_domain: Boolean(email) && !allowed.has(email.split("@")[1]),
            no_email: !email,
        };
    };

    res.json({
        linked: true,
        domains: [...allowed],
        stakeholders: stakeholders.map((p) => shape(p, "Stakeholders")),
        contacts: contacts.map((p) => shape(p, "Contacts")),
    });
}));

// Invite somebody straight from a client, which is what "+ Add user" on
// Configure Clients does. Same rules, same function; the only difference is
// which dAdmin page guards the URL.
router.post("/clients/:id/users", handle(async (req, res) => {
    const client = await clientInScope(req, req.params.id);
    if (!client) return notFound(res);

    const team = await teamInScope(req, req.body?.team_id);
    if (!team || team.client_id !== client.client_id) {
        return bad(res, "Pick a team for this person. An invite is an invite to a team.");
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
        client_id: client.client_id,
        team_id: team.team_id,
        summary: `${email} invited to ${team.name}, link valid ${made.hours} hours`,
    });

    res.status(201).json({ invite_id: made.invite_id, email, mailed: made.mailed });
}));

// One place to read an invite with its team and its scope check, so the
// three actions below cannot each get it slightly differently wrong.
async function inviteInScope(req, invite_id) {
    const id = idOf(invite_id);
    if (!id) return null;
    const rows = await q(
        `SELECT ci.invite_id, ci.email, ci.status, ci.team_id,
                t.client_id, t.name AS team_name, t.status AS team_status,
                c.name AS client_name
           FROM client_invite ci
           JOIN team t   ON t.team_id = ci.team_id
           JOIN client c ON c.client_id = t.client_id
          WHERE ci.invite_id = ? AND t.deleted_time IS NULL AND c.deleted_time IS NULL
          LIMIT 1`,
        [id]
    );
    if (!rows[0]) return null;
    if (!gate.canUseTeam(req.setupScope, rows[0].team_id, rows[0].client_id)) return null;
    return rows[0];
}

router.post("/invites/:id/resend", handle(async (req, res) => {
    const invite = await inviteInScope(req, req.params.id);
    if (!invite) return notFound(res);
    if (invite.status === "joined") return bad(res, "That person has already joined.");
    if (invite.status === "blocked") return bad(res, "That address is blocked. Unblock it first.");

    const team = {
        team_id: invite.team_id,
        client_id: invite.client_id,
        name: invite.team_name,
        client_name: invite.client_name,
    };
    const made = await createInvite(req, { team, email: invite.email, resendOf: invite.invite_id });
    if (made.error) return bad(res, made.error);

    await history.record(req, {
        actor: req.setupActor,
        action: "Invite resent",
        entity_type: "client_invite",
        entity_id: String(made.invite_id),
        client_id: invite.client_id,
        team_id: invite.team_id,
        summary: `${invite.email} invited again to ${invite.team_name}, link valid ${made.hours} hours`,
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

    // The placeholder account the invite created goes too, unless they have
    // somehow set a password already. Leaving it would show a person in the
    // client's user list who was never really invited.
    await q(
        `UPDATE client_user
            SET deleted_time = NOW(3), updated_by = ?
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
        summary: `${invite.email} revoked before joining ${invite.team_name}`,
    });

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
        `UPDATE client_invite ci
           JOIN team t ON t.team_id = ci.team_id
            SET ci.status = 'blocked', ci.updated_by = ?
          WHERE ci.email = ? AND t.client_id = ? AND ci.status IN ('sent', 'expired', 'joined')`,
        [req.setupActor.emp_id, email, client.client_id]
    );

    res.status(201).json({ email, blocked: true });
}));

// The three things blocking does, in one place so no caller can do two of
// them and forget the third.
async function blockAddress(req, { client_id, client_name, email, reason }) {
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
    // It does NOT invite anybody. Somebody who never set a password goes
    // back to "invited" and still needs their link; somebody who had an
    // account gets that account back.
    const back = await q(
        `UPDATE client_user
            SET status = CASE WHEN password_hash IS NULL THEN 'invited' ELSE 'active' END,
                updated_by = ?
          WHERE email = ? AND client_id = ? AND status = 'blocked'
            AND deleted_time IS NULL`,
        [req.setupActor.emp_id, block.email, block.client_id]
    );

    // And the invite row, back to what it plainly is rather than to
    // whatever it said before, which nothing records. Joined if they ever
    // joined, expired if the date has passed, otherwise still sent.
    await q(
        `UPDATE client_invite ci
           JOIN team t ON t.team_id = ci.team_id
            SET ci.status = CASE
                    WHEN ci.joined_time IS NOT NULL THEN 'joined'
                    WHEN ci.expires_at < NOW() THEN 'expired'
                    ELSE 'sent' END,
                ci.updated_by = ?
          WHERE ci.email = ? AND t.client_id = ? AND ci.status = 'blocked'`,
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
