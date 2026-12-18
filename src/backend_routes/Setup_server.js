// ============================================================================
//  The setup API. dAdmin's screens call this, server to server.
//
//  Mounted at /api/v1/setup. Every route in this file sits behind the setup
//  gate, which demands the shared key AND a real, active, top tier employee
//  behind it; see server/setup/gate.js for why the key alone is never
//  enough. Every write records who made it in the setup trail, in the same
//  statement path as the change, so a change cannot land untracked.
//
//  WHAT IS HERE, AND WHAT IS NOT. Clients, their email domains, their users,
//  the settings and the trail. Teams, team membership and client invites are
//  NOT here: client_invite cannot exist without a team row to point at, so
//  both land with the teams work and its isolation tests rather than being
//  half built now. The gate, the scoping and the trail are already general,
//  so those routes are additions to this file and nothing else.
//
//  A SUB ADMIN SEES ONLY THEIR OWN CLIENTS. Not a shorter menu: a shorter
//  answer. Every read is filtered and every write is checked against
//  admin_scope, on this server, on every call.
//
//  dEpr IS NEVER WRITTEN. A dChat client may carry a dEpr client id so the
//  two can be lined up, but it is stored here and dEpr is read only, always.
// ============================================================================

const express = require("express");
const { rateLimit } = require("express-rate-limit");

const getDBConnection = require("../../config/db");
const gate = require("../../server/setup/gate");
const history = require("./utils/setup_history");
const depr = require("../../server/auth/depr");
const { DEFAULTS, NOT_YET_IN_FORCE, clearSettingCache, describeSetting } = require("./utils/settings");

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
        const dadmin = require("../../server/auth/dadmin");
        const live = await dadmin.listLiveEmployees();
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
