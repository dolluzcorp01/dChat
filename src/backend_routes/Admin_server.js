// ============================================================================
//  THE COMMAND CENTRE. F2, inside dChat, for admins only.
//
//  Mounted at /api/v1/admin. Every route sits behind verifyJWT AND behind
//  requireAdmin below, which re-derives the tier from the directory on this
//  request. A client calling any of these gets a 404: the existence of the
//  route is not their business.
//
//  SUB ADMIN SCOPE IS NOT A DECORATION. Every list here is filtered by
//  admin_scope through the same helpers the setup API uses, so a Sub Admin
//  granted one client sees that client's people, that client's hours and
//  that client's audit rows, and nothing else. A Sub Admin granted nothing
//  sees nothing.
//
//  WHAT IS HERE AND WHAT IS DELIBERATELY NOT.
//
//  Here: the overview, the presence report and its Excel export, the audit
//  log and its export, a chat export, and the private chat review flow.
//
//  NOT here, on purpose: Members and alignment, Clients and workspaces, and
//  Settings. The frozen F2 set draws all three, and all three are already
//  built in dAdmin, which owns setup for the whole suite. Building a second
//  copy inside dChat would be two screens that change the same rows with
//  two sets of rules, and the first time they disagreed somebody would be
//  in a team they were removed from. The command centre links out to them.
//
//  THE HARDEST THING IN THIS FILE IS THE DM REVIEW, and it is written to be
//  hard to use by accident: an escalation is required, it must be open, the
//  reason is required, the two people are asked first unless the setting
//  and the urgency say otherwise, every opening writes a session row AND an
//  audit row, and nothing it returns can be posted to.
// ============================================================================

const express = require("express");
const ExcelJS = require("exceljs");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const gate = require("../../server/setup/gate");
const presence = require("../../server/realtime/presence");
const conv = require("./utils/conversations");
const msg = require("./utils/messages");
const audit = require("./utils/audit");
const { namerFor } = require("./utils/people");
const { getSetting } = require("./utils/settings");
// ESC-001 and the rest. Imported rather than copied, so the reference on
// this screen is the same string as the one on the Escalations screen and
// in the email.
const { referenceOf } = require("./Escalations_server");
const dadmin = require("../../server/auth/dadmin");

const router = express.Router();

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

router.use(verifyJWT);

const MAX_REASON = 500;
const PAGE = 100;
const EXPORT_MAX = 5000;

const bad = (res, message) => res.status(400).json({ message });
const missing = (res) => res.status(404).json({ message: "Not found." });

const handle = (fn) => (req, res) => {
    Promise.resolve(fn(req, res)).catch((e) => {
        console.error(`admin ${req.method} ${req.path} failed:`, e.message);
        if (!res.headersSent) {
            res.status(503).json({ message: "Could not do that. Try again shortly." });
        }
    });
};

// ── The gate in front of the gate ────────────────────────────────────────
// 404 rather than 403, for everybody. An employee who is not an admin
// learns nothing about what F2 contains, and neither does a client.
function requireAdmin(req, res, next) {
    const actor = req.actor;
    if (actor.kind !== "employee" || (actor.role !== "admin" && actor.role !== "subadmin")) {
        return missing(res);
    }
    gate.scopeFor({ tier: actor.role, emp_id: actor.emp_id })
        .then((scope) => {
            req.scope = scope;
            next();
        })
        .catch((e) => {
            console.error("admin scope could not be read:", e.message);
            res.status(503).json({ message: "dChat cannot reach its directory right now. Try again shortly." });
        });
}

router.use(requireAdmin);

// Super admin only, for the one act that reads messages the reader is not
// party to. A Sub Admin never gets it, whatever their scope says.
function requireSuperAdmin(req, res, next) {
    if (req.actor.role !== "admin") return missing(res);
    next();
}

// ── Scope in SQL ─────────────────────────────────────────────────────────
// One fragment, used by every list. Returns null for "nothing at all",
// which the callers answer as an empty list rather than building a query
// that cannot match.
function teamWall(scope) {
    if (scope.all) return { sql: "1 = 1", params: [] };

    const teams = scope.teams.size ? [...scope.teams] : null;
    const clients = scope.clients.size ? [...scope.clients] : null;
    if (!teams && !clients) return null;

    const parts = [];
    const params = [];
    if (teams) { parts.push("t.team_id IN (?)"); params.push(teams); }
    if (clients) { parts.push("t.client_id IN (?)"); params.push(clients); }
    return { sql: `(${parts.join(" OR ")})`, params };
}

// The teams this admin may look at, as a plain list, for the routes that
// need ids rather than a WHERE clause.
async function teamsInScope(scope) {
    const wall = teamWall(scope);
    if (!wall) return [];
    const rows = await q(
        `SELECT t.team_id FROM team t
          WHERE t.deleted_time IS NULL AND t.status = 'active' AND ${wall.sql}`,
        wall.params
    );
    return rows.map((r) => Number(r.team_id));
}

const hhmm = (seconds) => {
    const s = Math.max(0, Number(seconds) || 0);
    const h = Math.floor(s / 3600);
    const m = Math.round((s - h * 3600) / 60);
    return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
};

// ── GET /overview ────────────────────────────────────────────────────────
// The top of the command centre: the clients this admin may see, and for
// the one they picked, who is online right now and what is open.
//
// The dots come from the in-memory presence map, which is the only honest
// source: a row saying somebody is online survives a crash and then lies.
router.get("/overview", handle(async (req, res) => {
    const wall = teamWall(req.scope);
    if (!wall) return res.json({ clients: [], people: [], escalations: [], figures: null });

    const clients = await q(
        `SELECT c.client_id, c.name,
                COUNT(DISTINCT t.team_id) AS teams,
                SUM(CASE WHEN e.status IN ('open','acknowledged') THEN 1 ELSE 0 END) AS open_escalations
           FROM client c
           JOIN team t ON t.client_id = c.client_id
                      AND t.deleted_time IS NULL AND t.status = 'active'
           LEFT JOIN escalation e ON e.team_id = t.team_id AND e.deleted_time IS NULL
          WHERE c.deleted_time IS NULL AND ${wall.sql}
          GROUP BY c.client_id, c.name
          ORDER BY c.name`,
        wall.params
    );

    const wanted = Number(req.query.client);
    const chosen = clients.find((c) => Number(c.client_id) === wanted) || clients[0] || null;

    if (!chosen) {
        return res.json({ clients: [], people: [], escalations: [], figures: null });
    }

    // Everybody in that client's teams, once, whichever team they are in.
    const members = await q(
        `SELECT DISTINCT tm.member_key, tm.member_type
           FROM team_member tm
           JOIN team t ON t.team_id = tm.team_id
          WHERE t.client_id = ? AND t.deleted_time IS NULL AND t.status = 'active'
            AND tm.removed_time IS NULL`,
        [Number(chosen.client_id)]
    );

    const keys = members.map((m) => m.member_key);
    const names = await namerFor(keys);
    const dots = presence.statusFor(keys);

    // Today's figures, from the rollup. Employees only: there is no client
    // row in presence_day and there never will be.
    const staffKeys = keys.filter((k) => k.startsWith("e:"));
    const today = staffKeys.length
        ? await q(
            `SELECT member_key, online_seconds, away_seconds, first_online, last_seen
               FROM presence_day
              WHERE on_date = CURDATE() AND member_key IN (?)`,
            [staffKeys]
        )
        : [];
    const byKey = new Map(today.map((r) => [r.member_key, r]));

    const people = keys.map((key) => {
        const hours = byKey.get(key);
        return {
            member_key: key,
            name: names(key),
            side: key.startsWith("e:") ? "Dolluz" : "Client",
            status: dots[key] || "offline",
            // A client has no hours here, because there is no row to have
            // them from. The screen says so rather than drawing a dash and
            // leaving somebody to wonder.
            online_today: hours ? hhmm(hours.online_seconds) : null,
            away_today: hours ? hhmm(hours.away_seconds) : null,
            first_online: hours ? hours.first_online : null,
        };
    });

    people.sort((a, b) =>
        a.side === b.side ? String(a.name).localeCompare(String(b.name)) : (a.side === "Dolluz" ? -1 : 1));

    const open = await q(
        `SELECT e.escalation_id, e.title, e.status, e.urgency, e.raised_time,
                e.raised_by_key, e.conversation_id, t.name AS team_name
           FROM escalation e
           JOIN team t ON t.team_id = e.team_id
          WHERE t.client_id = ? AND e.deleted_time IS NULL
            AND e.status IN ('open','acknowledged')
          ORDER BY e.escalation_id DESC
          LIMIT 20`,
        [Number(chosen.client_id)]
    );
    const openNames = await namerFor(open.map((e) => e.raised_by_key));

    // The average time to acknowledge, over the last thirty days, for this
    // client. The figure the frozen screen draws beside the list.
    const avg = await q(
        `SELECT AVG(TIMESTAMPDIFF(MINUTE, e.raised_time, e.acknowledged_time)) AS minutes,
                COUNT(*) AS n
           FROM escalation e
           JOIN team t ON t.team_id = e.team_id
          WHERE t.client_id = ? AND e.deleted_time IS NULL
            AND e.acknowledged_time IS NOT NULL
            AND e.raised_time >= NOW() - INTERVAL 30 DAY`,
        [Number(chosen.client_id)]
    );

    res.json({
        clients: clients.map((c) => ({
            client_id: Number(c.client_id),
            name: c.name,
            teams: Number(c.teams),
            open_escalations: Number(c.open_escalations || 0),
        })),
        chosen: Number(chosen.client_id),
        people,
        escalations: open.map((e) => ({
            escalation_id: Number(e.escalation_id),
            reference: `ESC-${String(e.escalation_id).padStart(3, "0")}`,
            title: e.title,
            status: e.status,
            urgency: e.urgency,
            team_name: e.team_name,
            raised_by: openNames(e.raised_by_key),
            raised_time: e.raised_time,
            conversation_id: e.conversation_id === null ? null : Number(e.conversation_id),
        })),
        figures: {
            avg_acknowledge_minutes: avg[0] && avg[0].minutes !== null ? Math.round(Number(avg[0].minutes)) : null,
            acknowledged_count: avg[0] ? Number(avg[0].n) : 0,
            online_now: people.filter((p) => p.status === "online").length,
        },
        // Where the three F2 screens that dAdmin owns actually live.
        setupUrl: String(process.env.DADMIN_URL || "").trim() || "https://dadmin.dolluzcorp.com",
    });
}));

// ── The presence report ──────────────────────────────────────────────────
// Per person per day: first online, last seen, total online, away. Read
// from the rollup, which is the only thing dChat writes down about when
// anybody was connected.
async function presenceRows(req) {
    const teams = await teamsInScope(req.scope);
    if (!teams.length) return { rows: [], days: 0 };

    const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || "") ? req.query.from : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || "") ? req.query.to : null;
    const clientId = Number(req.query.client);
    const person = typeof req.query.person === "string" ? req.query.person.trim() : "";

    // Whose rows this admin may read: the staff in the teams they
    // administer, and nobody else. Worked out first, so the report query
    // never looks outside it.
    const params = [teams];
    let sql = `SELECT DISTINCT tm.member_key
                 FROM team_member tm
                 JOIN team t ON t.team_id = tm.team_id
                WHERE tm.team_id IN (?) AND tm.removed_time IS NULL
                  AND tm.member_type = 'employee'`;
    if (Number.isInteger(clientId) && clientId > 0) {
        sql += " AND t.client_id = ?";
        params.push(clientId);
    }
    const allowed = (await q(sql, params)).map((r) => r.member_key);
    if (!allowed.length) return { rows: [], days: 0 };

    const who = person && allowed.includes(person) ? [person] : allowed;

    const where = ["member_key IN (?)"];
    const args = [who];
    if (from) { where.push("on_date >= ?"); args.push(from); }
    if (to) { where.push("on_date <= ?"); args.push(to); }

    const rows = await q(
        `SELECT member_key, on_date, first_online, last_seen,
                online_seconds, away_seconds
           FROM presence_day
          WHERE ${where.join(" AND ")}
          ORDER BY on_date DESC, member_key
          LIMIT ?`,
        [...args, EXPORT_MAX]
    );

    const names = await namerFor(rows.map((r) => r.member_key));
    const dots = presence.statusFor(rows.map((r) => r.member_key));
    const todayKey = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);

    const days = new Set(rows.map((r) => String(r.on_date))).size;

    return {
        days,
        rows: rows.map((r) => {
            const isToday = String(r.on_date).slice(0, 10) === todayKey;
            const live = dots[r.member_key] || "offline";
            return {
                member_key: r.member_key,
                name: names(r.member_key),
                role: "Employee",
                date: String(r.on_date).slice(0, 10),
                first_online: r.first_online,
                // "Online now" rather than a time, when they still are. The
                // frozen screen draws exactly that.
                last_seen: isToday && live !== "offline"
                    ? (live === "away" ? "Away now" : "Online now")
                    : r.last_seen,
                online_seconds: Number(r.online_seconds),
                away_seconds: Number(r.away_seconds),
                online: hhmm(r.online_seconds),
                away: hhmm(r.away_seconds),
            };
        }),
    };
}

router.get("/presence", handle(async (req, res) => {
    const { rows, days } = await presenceRows(req);

    const total = rows.reduce((n, r) => n + r.online_seconds, 0);
    const away = rows.reduce((n, r) => n + r.away_seconds, 0);

    res.json({
        rows,
        figures: {
            days,
            // Per day, over the days that actually have rows. Dividing by
            // the length of the range instead would quietly count weekends
            // as zero and halve every average.
            avg_online: days ? hhmm(total / days) : hhmm(0),
            avg_away: days ? hhmm(away / days) : hhmm(0),
            people: new Set(rows.map((r) => r.member_key)).size,
        },
        // Said on the screen, because a figure whose limits are not stated
        // is a figure somebody will quote at a person.
        note: "Online means dChat was open and active. Away means the tab was idle. "
            + "Neither is a measure of work, and a client is never in this report.",
    });
}));

// ── GET /presence.xlsx ───────────────────────────────────────────────────
// The Excel export the frozen screen offers. exceljs, which is what dSlip
// and dAdmin already use, so an export from any Dolluz app opens the same
// way.
router.get("/presence.xlsx", handle(async (req, res) => {
    const { rows } = await presenceRows(req);

    const book = new ExcelJS.Workbook();
    book.creator = "dChat";
    book.created = new Date();
    const sheet = book.addWorksheet("Presence");

    sheet.columns = [
        { header: "Person", key: "name", width: 26 },
        { header: "Role", key: "role", width: 12 },
        { header: "Date", key: "date", width: 12 },
        { header: "First online", key: "first", width: 20 },
        { header: "Last seen", key: "last", width: 20 },
        { header: "Total online", key: "online", width: 14 },
        { header: "Away", key: "away", width: 12 },
    ];
    sheet.getRow(1).font = { bold: true };

    for (const r of rows) {
        sheet.addRow({
            name: r.name,
            role: r.role,
            date: r.date,
            first: r.first_online ? new Date(r.first_online).toLocaleString("en-GB") : "",
            last: typeof r.last_seen === "string" && /now$/.test(r.last_seen)
                ? r.last_seen
                : (r.last_seen ? new Date(r.last_seen).toLocaleString("en-GB") : ""),
            online: r.online,
            away: r.away,
        });
    }

    sheet.addRow([]);
    sheet.addRow(["Online means dChat was open and active. Away means the tab was idle."]);
    sheet.addRow(["Neither is a measure of work. Clients are never in this report."]);

    await audit.write(req, {
        action: "presence_export",
        entity_type: "presence",
        detail: { rows: rows.length, from: req.query.from || null, to: req.query.to || null },
    });

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="dchat-presence-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    await book.xlsx.write(res);
    res.end();
}));

// ── The audit log ────────────────────────────────────────────────────────
// Every sensitive act, kept for ever, and this is the only way to read it.
// Scoped the same as everything else: an audit row with a team outside this
// admin's scope is not in the answer.
async function auditRows(req, limit) {
    const teams = await teamsInScope(req.scope);

    const where = [];
    const args = [];

    if (!req.scope.all) {
        if (!teams.length) return [];
        // A row with no team is a system-wide act. A Sub Admin does not see
        // those: they are not about any client they administer.
        where.push("a.team_id IN (?)");
        args.push(teams);
    }

    if (typeof req.query.action === "string" && audit.ACTIONS[req.query.action]) {
        where.push("a.action = ?");
        args.push(req.query.action);
    }
    if (typeof req.query.who === "string" && req.query.who.trim()) {
        where.push("a.actor_id = ?");
        args.push(req.query.who.trim());
    }
    if (Number(req.query.client) > 0) {
        where.push("a.client_id = ?");
        args.push(Number(req.query.client));
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.from || "")) {
        where.push("a.created_time >= ?");
        args.push(`${req.query.from} 00:00:00`);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.to || "")) {
        where.push("a.created_time <= ?");
        args.push(`${req.query.to} 23:59:59`);
    }
    if (Number(req.query.before) > 0) {
        where.push("a.audit_id < ?");
        args.push(Number(req.query.before));
    }

    return q(
        `SELECT a.audit_id, a.actor_type, a.actor_id, a.action, a.entity_type,
                a.entity_id, a.client_id, a.team_id, a.detail, a.ip, a.created_time,
                c.name AS client_name
           FROM audit_log a
           LEFT JOIN client c ON c.client_id = a.client_id
          ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
          ORDER BY a.audit_id DESC
          LIMIT ?`,
        [...args, limit]
    );
}

function presentAudit(rows, names) {
    return rows.map((r) => ({
        audit_id: Number(r.audit_id),
        when: r.created_time,
        who: r.actor_id ? names(r.actor_id) : "dChat",
        action: audit.ACTIONS[r.action] || r.action,
        action_key: r.action,
        target: r.entity_type,
        target_id: r.entity_id,
        client_name: r.client_name || null,
        detail: r.detail || null,
        ip: r.ip || null,
    }));
}

router.get("/audit", handle(async (req, res) => {
    const rows = await auditRows(req, PAGE + 1);
    const more = rows.length > PAGE;
    const page = more ? rows.slice(0, PAGE) : rows;
    const names = await namerFor(page.map((r) => r.actor_id).filter(Boolean));

    res.json({
        rows: presentAudit(page, names),
        more,
        next_before: page.length ? Number(page[page.length - 1].audit_id) : null,
        actions: Object.entries(audit.ACTIONS).map(([value, label]) => ({ value, label })),
    });
}));

router.get("/audit.xlsx", handle(async (req, res) => {
    const rows = await auditRows(req, EXPORT_MAX);
    const names = await namerFor(rows.map((r) => r.actor_id).filter(Boolean));
    const shown = presentAudit(rows, names);

    const book = new ExcelJS.Workbook();
    book.creator = "dChat";
    const sheet = book.addWorksheet("Audit log");
    sheet.columns = [
        { header: "Time", key: "when", width: 22 },
        { header: "Who", key: "who", width: 24 },
        { header: "Action", key: "action", width: 28 },
        { header: "Target", key: "target", width: 18 },
        { header: "Target id", key: "target_id", width: 14 },
        { header: "Client", key: "client", width: 22 },
        { header: "Detail", key: "detail", width: 40 },
        { header: "IP", key: "ip", width: 16 },
    ];
    sheet.getRow(1).font = { bold: true };

    for (const r of shown) {
        sheet.addRow({
            when: new Date(r.when).toLocaleString("en-GB"),
            who: r.who,
            action: r.action,
            target: r.target,
            target_id: r.target_id || "",
            client: r.client_name || "",
            // Identifiers and counts only. Nothing in this column is ever
            // message text or a file name: see utils/audit.js.
            detail: r.detail ? JSON.stringify(r.detail) : "",
            ip: r.ip || "",
        });
    }

    await audit.write(req, {
        action: "audit_export",
        entity_type: "audit",
        detail: { rows: shown.length },
    });

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="dchat-audit-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    await book.xlsx.write(res);
    res.end();
}));

// ── Chat export ──────────────────────────────────────────────────────────
// A copy of a conversation for a date range, with a reason, logged.
//
// HTML, and the dialog says to print it to PDF. The frozen screen offers
// both; a server-side PDF needs a headless browser, which on a box that is
// waiting for a RAM upgrade is the wrong thing to add, and a browser's own
// print produces a better document than most renderers anyway. The reason
// is on the screen rather than only in here.
//
// THE FILE IS NOT KEPT. It is built, sent and forgotten. A folder of whole
// conversations in plain text on this server would sit outside every other
// protection in this app.
router.post("/exports/chat", handle(async (req, res) => {
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (reason.length < 5 || reason.length > MAX_REASON) {
        return bad(res, "Say why this export is needed. It is recorded with your name.");
    }

    // Through the admin's OWN conversation wall. An admin exporting a chat
    // still has to be able to read it: being an admin is not a way into a
    // room nobody put them in, and the private chat review flow is the one
    // door that is.
    const room = await conv.loadConversation(req.body?.conversation_id, req.actor, req.teams);
    if (!room || !conv.mayRead(room)) return missing(res);

    const from = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.from || "") ? req.body.from : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.to || "") ? req.body.to : null;
    const threads = req.body?.include_threads !== false;

    const where = ["m.conversation_id = ?", "m.deleted_time IS NULL"];
    const args = [room.conversation_id];
    if (!threads) where.push("m.parent_message_id IS NULL");
    if (from) { where.push("m.created_time >= ?"); args.push(`${from} 00:00:00`); }
    if (to) { where.push("m.created_time <= ?"); args.push(`${to} 23:59:59`); }

    const rows = await q(
        `SELECT m.message_id, m.sender_key, m.kind, m.body_html, m.body_text,
                m.parent_message_id, m.created_time, m.attachment_count
           FROM message m
          WHERE ${where.join(" AND ")}
          ORDER BY m.message_id
          LIMIT ?`,
        [...args, EXPORT_MAX]
    );

    const names = await namerFor(rows.map((r) => r.sender_key));

    const files = await q(
        `SELECT a.original_name, a.size_bytes, a.message_id
           FROM message_attachment a
          WHERE a.conversation_id = ? AND a.message_id IS NOT NULL
            AND a.deleted_time IS NULL
          ORDER BY a.attachment_id`,
        [room.conversation_id]
    );

    await q(
        `INSERT INTO chat_export
              (conversation_id, taken_by, from_date, to_date, format,
               include_threads, message_count, reason, ip)
         VALUES (?, ?, ?, ?, 'html', ?, ?, ?, ?)`,
        [
            room.conversation_id, req.actor.emp_id, from, to,
            threads ? 1 : 0, rows.length, reason, audit.addressOf(req),
        ]
    );

    await audit.write(req, {
        action: "chat_export",
        entity_type: "conversation",
        entity_id: room.conversation_id,
        client_id: room.client_id,
        team_id: room.team_id,
        // The reason is here because a reason nobody can read is not a
        // reason. The message text is not, and never is.
        detail: { messages: rows.length, from, to, threads, reason },
    });

    const html = buildExport({ room, rows, names, files, from, to, by: req.actor.name });

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader(
        "Content-Disposition",
        `attachment; filename="dchat-export-${room.conversation_id}-${new Date().toISOString().slice(0, 10)}.html"`
    );
    res.send(html);
}));

// The exported document. Self contained, no scripts, no network: it has to
// open in five years on a machine that has never heard of dChat.
function buildExport({ room, rows, names, files, from, to, by }) {
    const esc = msg.escapeHtml;
    const byMessage = new Map();
    for (const f of files) {
        if (!byMessage.has(f.message_id)) byMessage.set(f.message_id, []);
        byMessage.get(f.message_id).push(f);
    }

    const lines = rows.map((r) => {
        const attached = byMessage.get(r.message_id) || [];
        return `<article class="m${r.parent_message_id ? " reply" : ""}">
  <div class="meta"><b>${esc(names(r.sender_key))}</b>
    <time>${esc(new Date(r.created_time).toLocaleString("en-GB"))}</time>
    ${r.parent_message_id ? `<span class="in">in a thread</span>` : ""}</div>
  <div class="body">${r.body_html || esc(r.body_text || "")}</div>
  ${attached.length
            ? `<ul class="files">${attached.map((f) => `<li>${esc(f.original_name)} (${Math.round(Number(f.size_bytes) / 1024)} KB)</li>`).join("")}</ul>`
            : ""}
</article>`;
    }).join("\n");

    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>dChat export - ${esc(room.name || "chat")}</title>
<style>
 body{font-family:Inter,Arial,sans-serif;background:#FBFAF7;color:#0D1B2A;margin:0;padding:32px}
 .wrap{max-width:760px;margin:0 auto}
 h1{font-size:20px;margin:0 0 4px}
 .head{border-bottom:2px solid #E8520A;padding-bottom:14px;margin-bottom:22px}
 .head p{margin:3px 0;font-size:12px;color:#5E6B7A}
 .m{background:#fff;border:1px solid #E3DED4;border-radius:10px;padding:10px 13px;margin:0 0 9px}
 .m.reply{margin-left:28px;border-left:3px solid #E8520A}
 .meta{font-size:11px;color:#5E6B7A;margin-bottom:5px}
 .meta time{margin-left:8px}
 .meta .in{margin-left:8px;font-style:italic}
 .body{font-size:14px;line-height:1.6;white-space:pre-wrap}
 .files{margin:7px 0 0;padding-left:18px;font-size:12px;color:#5E6B7A}
 .foot{margin-top:26px;font-size:11px;color:#7A8795;line-height:1.7;border-top:1px solid #E3DED4;padding-top:14px}
 @media print{body{background:#fff;padding:0}.m{break-inside:avoid}}
</style></head><body><div class="wrap">
<div class="head">
  <h1>${esc(room.name || "Direct messages")}</h1>
  <p>${esc(room.client_name || "")} ${room.team_name ? `- ${esc(room.team_name)}` : ""}</p>
  <p>${rows.length} messages${from ? `, from ${esc(from)}` : ""}${to ? ` to ${esc(to)}` : ""}</p>
  <p>Exported by ${esc(by)} on ${esc(new Date().toLocaleString("en-GB"))}. This export is recorded in the dChat audit log.</p>
</div>
${lines || "<p>No messages in that range.</p>"}
<div class="foot">
  This document is a copy of a private conversation held in dChat. Treat it
  as you would the conversation itself. To make a PDF, print this page and
  choose Save as PDF.
</div>
</div></body></html>`;
}

// ── The private chat review ──────────────────────────────────────────────
// Addendum 06 item 7 and the frozen F2 page 3. Super admin only.
//
// FIVE THINGS MUST HOLD before any message is read, and they are checked in
// this order so the cheapest refusal comes first:
//   1. The caller is a super admin.
//   2. The conversation is a one to one DM. A channel or a group has no
//      privacy to override; the admin either belongs in it or does not.
//   3. An escalation is named, and it is OPEN. There is no shape of request
//      that reads a private chat for no incident, or for a closed one.
//   4. A reason is given and stored.
//   5. The setting says whether the two people are asked first.
// ── What there is to review ──────────────────────────────────────────────
//
// THE SCREEN USED TO ASK FOR TWO NUMBERS. A "Chat id" and an
// "Escalation id", typed in. Nobody knows an id: they are not shown
// anywhere a person reads, so the only way to fill the form in was to
// go and look in the database, which is the opposite of what this
// screen is for. Pavithran said so on 19 December.
//
// Two lists instead. The open escalations this admin may act on, and
// then the one to one chats inside that escalation's team. The ids
// still travel, they are just never typed.

router.get("/dm-review/escalations", requireSuperAdmin, handle(async (req, res) => {
    const rows = await q(
        `SELECT e.escalation_id, e.title, e.status, e.urgency, e.raised_time,
                e.raised_by_key, e.team_id, t.name AS team_name,
                t.client_id, c.name AS client_name
           FROM escalation e
           JOIN team t   ON t.team_id = e.team_id
           JOIN client c ON c.client_id = t.client_id
          WHERE e.deleted_time IS NULL
            AND e.status IN ('open', 'acknowledged')
          ORDER BY e.urgency = 'urgent' DESC, e.raised_time DESC
          LIMIT ?`,
        [PAGE]
    );

    const names = await namerFor(rows.map((r) => r.raised_by_key));
    res.json({
        escalations: rows.map((r) => ({
            escalation_id: r.escalation_id,
            reference: referenceOf(r.escalation_id),
            title: r.title,
            status: r.status,
            urgency: r.urgency,
            team_id: r.team_id,
            team_name: r.team_name,
            client_name: r.client_name,
            raised_by: names(r.raised_by_key),
            raised_time: r.raised_time,
        })),
    });
}));

// The one to one chats inside one escalation's team, each named by the
// two people in it rather than by a number. A chat the admin is in
// themselves is left out: they can simply open it.
router.get("/dm-review/escalations/:id/chats", requireSuperAdmin, handle(async (req, res) => {
    const escalations = await q(
        `SELECT escalation_id, team_id, status FROM escalation
          WHERE escalation_id = ? AND deleted_time IS NULL LIMIT 1`,
        [Number(req.params.id)]
    );
    const escalation = escalations[0];
    if (!escalation) return missing(res);
    if (escalation.status === "resolved") {
        return bad(res, "That escalation is resolved. A private chat can only be read for an open one.");
    }

    const rows = await q(
        `SELECT c.conversation_id, c.last_message_time, cm.member_key
           FROM conversation c
           JOIN conversation_member cm ON cm.conversation_id = c.conversation_id
          WHERE c.team_id = ? AND c.kind = 'dm' AND c.deleted_time IS NULL
            AND cm.removed_time IS NULL
          ORDER BY c.last_message_time DESC`,
        [escalation.team_id]
    );

    const byChat = new Map();
    for (const r of rows) {
        if (!byChat.has(r.conversation_id)) {
            byChat.set(r.conversation_id, { id: r.conversation_id, when: r.last_message_time, keys: [] });
        }
        byChat.get(r.conversation_id).keys.push(r.member_key);
    }

    const names = await namerFor(rows.map((r) => r.member_key));
    const mine = `e:${req.actor.emp_id}`;
    const chats = [...byChat.values()]
        .filter((chat) => !chat.keys.includes(mine))
        .map((chat) => ({
            conversation_id: chat.id,
            between: chat.keys.map((k) => names(k)),
            label: chat.keys.map((k) => names(k)).join(" and "),
            last_message_time: chat.when,
        }));

    res.json({ escalation_id: escalation.escalation_id, chats });
}));

router.post("/dm-review", requireSuperAdmin, handle(async (req, res) => {
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (reason.length < 5 || reason.length > MAX_REASON) {
        return bad(res, "Say why you need to read this chat. The reason is recorded and cannot be changed.");
    }

    const rooms = await q(
        `SELECT c.conversation_id, c.kind, c.team_id, t.client_id
           FROM conversation c
           JOIN team t ON t.team_id = c.team_id
          WHERE c.conversation_id = ? AND c.deleted_time IS NULL
          LIMIT 1`,
        [Number(req.body?.conversation_id)]
    );
    const room = rooms[0];
    if (!room) return missing(res);
    if (room.kind !== "dm") {
        return bad(res, "This is only for one to one chats. A channel or a group is joined, not reviewed.");
    }

    const escalations = await q(
        `SELECT escalation_id, status, team_id FROM escalation
          WHERE escalation_id = ? AND deleted_time IS NULL LIMIT 1`,
        [Number(req.body?.escalation_id)]
    );
    const escalation = escalations[0];
    if (!escalation) return bad(res, "Name the open escalation this is for.");
    if (escalation.status === "resolved") {
        return bad(res, "That escalation is resolved. A private chat can only be read for an open one.");
    }
    if (Number(escalation.team_id) !== Number(room.team_id)) {
        return bad(res, "That escalation is in a different team from this chat.");
    }

    const mode = String(await getSetting("private_chat_review_mode") || "ask_first");

    const made = await q(
        `INSERT INTO dm_review_request
              (conversation_id, escalation_id, requested_by, reason, status)
         VALUES (?, ?, ?, ?, ?)`,
        [room.conversation_id, escalation.escalation_id, req.actor.emp_id, reason,
            mode === "open" ? "approved" : "pending"]
    );

    await audit.write(req, {
        action: "dm_review_requested",
        entity_type: "conversation",
        entity_id: room.conversation_id,
        client_id: room.client_id,
        team_id: room.team_id,
        detail: {
            request_id: Number(made.insertId),
            escalation_id: Number(escalation.escalation_id),
            reason,
            mode,
        },
    });

    // The two people are told, in the app. They are NOT told what the
    // reason says: that is for the audit log and for whoever reviews it.
    const members = await conv.memberKeysOf(room.conversation_id);
    require("../../server/realtime/bus").toMembers(
        members.map((m) => m.member_key),
        "dm_review:requested",
        { conversation_id: Number(room.conversation_id), request_id: Number(made.insertId) }
    );

    res.status(201).json({
        request_id: Number(made.insertId),
        status: mode === "open" ? "approved" : "pending",
        waitHours: Number(await getSetting("private_chat_urgent_hours") || 2),
    });
}));

// ── POST /dm-review/:id/open ─────────────────────────────────────────────
// The read itself. Returns the messages and nothing that could be posted
// to: no conversation membership, no composer, no can.post. A session row
// and an audit row are written BEFORE the messages are built, so a read
// that half happened is still a read that was recorded.
router.post("/dm-review/:id/open", requireSuperAdmin, handle(async (req, res) => {
    const rows = await q(
        `SELECT r.request_id, r.conversation_id, r.escalation_id, r.status,
                r.requested_by, r.created_time,
                TIMESTAMPDIFF(HOUR, r.created_time, NOW()) AS age_hours,
                e.status AS escalation_status, e.urgency,
                c.team_id, t.client_id
           FROM dm_review_request r
           JOIN escalation e ON e.escalation_id = r.escalation_id
           JOIN conversation c ON c.conversation_id = r.conversation_id
           JOIN team t ON t.team_id = c.team_id
          WHERE r.request_id = ?
          LIMIT 1`,
        [Number(req.params.id)]
    );
    const request = rows[0];
    if (!request) return missing(res);
    if (request.requested_by !== req.actor.emp_id) {
        return bad(res, "That request was made by somebody else. Make your own, with your own reason.");
    }
    if (request.escalation_status === "resolved") {
        return bad(res, "That escalation is resolved. A private chat can only be read for an open one.");
    }
    if (request.status === "denied") {
        return bad(res, "The two people refused. Ask them directly, or escalate it another way.");
    }

    let status = request.status;
    if (status === "pending") {
        // THE OVERRIDE, and it is the only one. An urgent escalation whose
        // request has gone unanswered for longer than the setting allows
        // may be opened anyway, and the row says so for ever: the status
        // becomes opened_unanswered, which is its own word in the audit log
        // and is not the same as approved.
        const waitHours = Number(await getSetting("private_chat_urgent_hours") || 2);
        const mayOverride = request.urgency === "urgent" && Number(request.age_hours) >= waitHours;
        if (!mayOverride) {
            return res.status(409).json({
                message: `Waiting for the two people to answer. For an urgent escalation you can open it after ${waitHours} hours without an answer.`,
            });
        }
        status = "opened_unanswered";
        await q(`UPDATE dm_review_request SET status = ? WHERE request_id = ?`,
            [status, request.request_id]);
    }

    const messages = await q(
        `SELECT m.message_id, m.sender_key, m.body_html, m.body_text,
                m.created_time, m.attachment_count
           FROM message m
          WHERE m.conversation_id = ? AND m.deleted_time IS NULL
          ORDER BY m.message_id
          LIMIT 500`,
        [request.conversation_id]
    );

    const session = await q(
        `INSERT INTO dm_review_session (request_id, opened_by, messages_shown, ip)
         VALUES (?, ?, ?, ?)`,
        [request.request_id, req.actor.emp_id, messages.length, audit.addressOf(req)]
    );

    await audit.write(req, {
        action: "dm_review_opened",
        entity_type: "conversation",
        entity_id: request.conversation_id,
        client_id: request.client_id,
        team_id: request.team_id,
        detail: {
            request_id: Number(request.request_id),
            session_id: Number(session.insertId),
            escalation_id: Number(request.escalation_id),
            messages: messages.length,
            status,
        },
    });

    const names = await namerFor(messages.map((m) => m.sender_key));
    const members = await conv.memberKeysOf(request.conversation_id);

    res.json({
        session_id: Number(session.insertId),
        status,
        readOnly: true,
        between: members.map((m) => names(m.member_key)),
        messages: messages.map((m) => ({
            message_id: Number(m.message_id),
            who: names(m.sender_key),
            body_html: m.body_html,
            created_time: m.created_time,
            attachment_count: Number(m.attachment_count),
        })),
        notice: "Read only. This access is logged with your name, the time and your reason. "
            + "The two people are not shown the reason.",
    });
}));

router.post("/dm-review/:id/close", requireSuperAdmin, handle(async (req, res) => {
    const sessionId = Number(req.body?.session_id);
    const done = await q(
        `UPDATE dm_review_session s
            JOIN dm_review_request r ON r.request_id = s.request_id
            SET s.ended_time = NOW(3)
          WHERE s.session_id = ? AND s.request_id = ?
            AND s.opened_by = ? AND s.ended_time IS NULL`,
        [sessionId, Number(req.params.id), req.actor.emp_id]
    );
    if (Number(done.affectedRows)) {
        await audit.write(req, {
            action: "dm_review_closed",
            entity_type: "conversation",
            detail: { request_id: Number(req.params.id), session_id: sessionId },
        });
    }
    res.json({ ok: true });
}));

module.exports = router;
module.exports.teamWall = teamWall;
module.exports.buildExport = buildExport;
module.exports.hhmm = hhmm;
