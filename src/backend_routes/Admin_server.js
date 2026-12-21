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
const sheets = require("./utils/workbook");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const gate = require("../../server/setup/gate");
const presence = require("../../server/realtime/presence");
const conv = require("./utils/conversations");
const msg = require("./utils/messages");
const audit = require("./utils/audit");
const { namerFor } = require("./utils/people");
const { getSetting } = require("./utils/settings");
const { clockWords, momentWords } = require("./utils/timewords");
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
        if (res.headersSent) return;
        // A handover file that has not been run yet is not a fault in the
        // app, and "try again shortly" would have somebody pressing the
        // button all afternoon. Say what is actually missing.
        if (e && (e.code === "ER_NO_SUCH_TABLE" || e.code === "ER_BAD_FIELD_ERROR")) {
            return res.status(503).json({
                message: "This needs a database change that has not been run yet "
                    + "(sql/handover/019). Ask Shoban to run it.",
            });
        }
        res.status(503).json({ message: "Could not do that. Try again shortly." });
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
    const roles = await rolerFor(rows.map((r) => r.member_key));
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
                role: roles(r.member_key),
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
// The date range in words, for the line under the title of a sheet. The
// same wording the audit Detail column uses, from the same formatter.
function rangeWords(req) {
    const from = req.query.from || null;
    const to = req.query.to || null;
    const say = (v) => {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || ""));
        return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
    };
    const a = say(from);
    const b = say(to);
    if (a && b) return `${a} to ${b}`;
    if (a) return `From ${a}`;
    if (b) return `Up to ${b}`;
    return "Every date";
}

// The Excel export the frozen screen offers. exceljs, which is what dSlip
// and dAdmin already use, so an export from any Dolluz app opens the same
// way, and utils/workbook.js makes it LOOK the same as well.
router.get("/presence.xlsx", handle(async (req, res) => {
    const { rows } = await presenceRows(req);

    const book = sheets.workbookOf(ExcelJS);
    const sheet = sheets.sheetOf(book, {
        name: "Presence",
        title: "dChat presence report",
        subtitle: rangeWords(req),
        columns: [
            { header: "Person", key: "name", width: 26 },
            { header: "Role", key: "role", width: 14 },
            // A real date, not the text "2026-12-21". The column sorts and
            // filters as a date in Excel and reads as 21/12/2026, which is
            // the format every screen in this app uses.
            { header: "Date", key: "date", width: 14, type: "date" },
            { header: "First online", key: "first", width: 20, type: "time" },
            { header: "Last seen", key: "last", width: 20 },
            { header: "Total online", key: "online", width: 14 },
            { header: "Away", key: "away", width: 12 },
        ],
    });

    for (const r of rows) {
        sheet.addRow({
            name: r.name,
            role: r.role,
            date: r.date,
            first: r.first_online,
            // "Online now" is a word, not a time, so this column stays
            // text. A column that is half dates and half words would sort
            // into nonsense either way.
            last: typeof r.last_seen === "string" && /now$/.test(r.last_seen)
                ? r.last_seen
                : (r.last_seen ? clockWords(r.last_seen) : ""),
            online: r.online,
            away: r.away,
        });
    }

    sheet.finish([
        "Online means dChat was open and active. Away means the tab was idle.",
        "Neither is a measure of work. Clients are never in this report.",
    ]);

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

// An employee used to be written here as a bare "DZIND148" and by the
// messages route as "e:DZIND148". The name lookup only understands the
// key, so the Who column showed a name on some rows and an id on others.
// Both writers agree now, and this repairs the rows written before they
// did, so the old ones read as names too.
function actorKeyOf(row) {
    if (!row.actor_id) return null;
    if (row.actor_type === "employee" && !String(row.actor_id).includes(":")) {
        return `e:${row.actor_id}`;
    }
    return row.actor_id;
}

// The bare employee id, for its own column in the Excel export. A reviewer
// matching rows against another system wants the id; a person reading the
// screen wants the name. Both, in their own places.
function actorIdOf(row) {
    const key = actorKeyOf(row);
    if (!key) return "";
    return key.startsWith("e:") ? key.slice(2) : key;
}

// Every member key a page of audit rows needs a name for: who did it, and
// anybody named inside a detail.
function keysOfAudit(rows) {
    const keys = [];
    for (const r of rows) {
        const key = actorKeyOf(r);
        if (key) keys.push(key);
        const d = audit.detailOf(r.detail);
        if (d && d.owner) keys.push(`e:${d.owner}`);
    }
    return keys;
}

// THE ROLE A PERSON HAS IN dCHAT, not the word "Employee" for everybody.
// The tier comes from dAdmin's access level, the same one the gate reads,
// so what this column says and what somebody can actually open are the
// same fact. Only staff appear in this report at all; a client key would
// say Client rather than invent a tier for them.
const ROLE_WORDS = Object.freeze({
    admin: "Admin",
    subadmin: "Sub Admin",
    manager: "Manager",
    user: "User",
});

async function rolerFor(memberKeys) {
    const wanted = [...new Set((memberKeys || []).filter((k) => String(k).startsWith("e:")))];
    if (!wanted.length) return () => "Client";

    let byEmp = new Map();
    try {
        const staff = await dadmin.listActiveEmployees();
        byEmp = new Map(staff.map((p) => [p.emp_id, p]));
    } catch (e) {
        // dAdmin is the only place a tier lives. If it cannot be reached
        // the column says nothing rather than guessing.
        return (key) => (String(key).startsWith("e:") ? "" : "Client");
    }

    return function roleOf(key) {
        const text = String(key || "");
        if (!text.startsWith("e:")) return "Client";
        const person = byEmp.get(text.slice(2));
        return (person && ROLE_WORDS[person.role]) || "User";
    };
}

function presentAudit(rows, names) {
    return rows.map((r) => {
        const key = actorKeyOf(r);
        return {
            audit_id: Number(r.audit_id),
            when: r.created_time,
            who: key ? names(key) : "dChat",
            who_id: actorIdOf(r),
            action: audit.ACTIONS[r.action] || r.action,
            action_key: r.action,
            target: r.entity_type,
            target_id: r.entity_id,
            client_name: r.client_name || null,
            // In words, worked out on the server so the screen and the
            // spreadsheet cannot disagree. The raw row is not sent: it is
            // the shape the table stores, not something to read.
            detail: audit.describe(r, names),
            // Old rows hold whichever shape Node gave at the time, so
            // they are tidied on the way out as well.
            ip: audit.plainAddress(r.ip),
        };
    });
}

router.get("/audit", handle(async (req, res) => {
    const rows = await auditRows(req, PAGE + 1);
    const more = rows.length > PAGE;
    const page = more ? rows.slice(0, PAGE) : rows;
    const names = await namerFor(keysOfAudit(page));

    res.json({
        rows: presentAudit(page, names),
        more,
        next_before: page.length ? Number(page[page.length - 1].audit_id) : null,
        actions: Object.entries(audit.ACTIONS).map(([value, label]) => ({ value, label })),
    });
}));

router.get("/audit.xlsx", handle(async (req, res) => {
    const rows = await auditRows(req, EXPORT_MAX);
    const names = await namerFor(keysOfAudit(rows));
    const shown = presentAudit(rows, names);

    const book = sheets.workbookOf(ExcelJS);
    const sheet = sheets.sheetOf(book, {
        name: "Audit log",
        title: "dChat audit log",
        subtitle: rangeWords(req),
        columns: [
            { header: "Time", key: "when", width: 20, type: "time" },
            { header: "Who", key: "who", width: 26 },
            // The id as well as the name, in its own column, for a
            // reviewer matching these rows against another system.
            { header: "Employee id", key: "who_id", width: 14 },
            { header: "Action", key: "action", width: 30 },
            { header: "Target", key: "target", width: 16 },
            { header: "Reference", key: "target_id", width: 16 },
            { header: "Client", key: "client", width: 22 },
            { header: "Detail", key: "detail", width: 54, wrap: true },
            { header: "IP", key: "ip", width: 16 },
        ],
    });

    for (const r of shown) {
        sheet.addRow({
            when: r.when,
            who: r.who,
            who_id: r.who_id,
            action: r.action,
            target: r.target,
            target_id: r.target_id,
            client: r.client_name,
            // The same sentence the screen shows, from the same function,
            // so a printed row and a read row never disagree. Identifiers
            // and counts only: see utils/audit.js.
            detail: r.detail,
            ip: r.ip,
        });
    }

    sheet.finish([
        "Kept for ever and never changed: the database refuses an update or a delete on this table.",
        "A row holds identifiers, counts and the reason somebody gave. Never message text, a file name or anything about a patient.",
    ]);

    await audit.write(req, {
        action: "audit_export",
        entity_type: "audit",
        detail: { rows: shown.length, from: req.query.from || null, to: req.query.to || null },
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
    <time>${esc(momentWords(r.created_time))}</time>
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
  <p>Exported by ${esc(by)} on ${esc(momentWords(new Date()))}. This export is recorded in the dChat audit log.</p>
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

// ============================================================================
//  THE PRIVATE CHAT REVIEW, AND WHO HAS TO AGREE
//
//  "Ask first" is the default and it used to ask nobody. A socket event
//  went out that no screen listened for, the request sat at "pending", and
//  the only way past it was the urgent override. Pavithran asked to review
//  a chat and neither person in it was ever shown a thing.
//
//  THE RULE NOW, and it is the same rule in three places:
//
//    EVERY person in the chat must allow it. Not a majority, not the
//    first to answer: a one to one chat belongs to both of them and
//    either one can keep it shut.
//
//    ONE DECLINE ENDS IT. There is no asking again on the same request.
//    The admin may ask again, with a new reason, which is a new row and a
//    new audit line.
//
//    THE OVERRIDE IS FOR SILENCE, NOT FOR REFUSAL. An URGENT escalation
//    whose request nobody has answered within the wait may be opened
//    anyway, and the row says opened_unanswered for ever. A request that
//    was DECLINED can never be overridden, however urgent.
//
//  WHAT THE TWO PEOPLE ARE TOLD: that a named person asked to review this
//  chat, and for which escalation. Never the reason. The reason is for the
//  audit log and whoever reads it.
// ============================================================================

const REVIEW_STATES = Object.freeze(["pending", "approved", "denied", "opened_unanswered"]);

async function waitMinutes() {
    const n = Number(await getSetting("private_chat_review_wait_minutes"));
    return Number.isFinite(n) && n > 0 ? n : 120;
}

async function openMinutes() {
    const n = Number(await getSetting("private_chat_review_open_minutes"));
    return Number.isFinite(n) && n > 0 ? n : 30;
}

async function daysBefore() {
    const n = Number(await getSetting("private_chat_review_days_before"));
    if (!Number.isFinite(n)) return 7;
    return Math.min(30, Math.max(1, Math.round(n)));
}

// ONLY THE PART OF THE CHAT THE ESCALATION IS ABOUT.
//
// A review used to hand over the whole history of a one to one chat. Sir
// opened one for an escalation raised on the 21st and was shown messages
// from the 18th about a different escalation entirely. Nobody asked to see
// those and nobody needed to.
//
// So the window runs from a few days before the escalation was raised -
// enough to catch what led up to it - to the moment it was resolved, or to
// now while it is still open. The number of days is a Setting.
async function windowFor(row, days) {
    // A row with no raised time should be impossible; if it ever happens,
    // the window closes in rather than opening up.
    const raised = new Date(row.raised_time);
    const anchor = Number.isNaN(raised.getTime()) ? new Date() : raised;
    const from = new Date(anchor.getTime() - days * 86400000);
    const ended = row.resolved_time ? new Date(row.resolved_time) : null;
    // A resolved escalation stops the window where it stopped. An open one
    // runs to now, and "now" moves, which is right: a message sent while
    // the review is open is part of the same escalation.
    const to = ended && !Number.isNaN(ended.getTime()) ? ended : null;
    return { from, to, days };
}

// "Showing 14/12/2026 to 21/12/2026", in the format every screen uses.
const dayWords = (value) => {
    const d = value ? new Date(value) : new Date();
    if (Number.isNaN(d.getTime())) return "";
    const ist = new Date(d.getTime() + 330 * 60 * 1000);
    const two = (n) => String(n).padStart(2, "0");
    return `${two(ist.getUTCDate())}/${two(ist.getUTCMonth() + 1)}/${ist.getUTCFullYear()}`;
};

// Everything about one request, in the shape all three screens read: the
// admin's panel, the banner in the chat, and the audit detail. Built from
// the answers table rather than from a status column, so "waiting on two
// people" cannot drift away from who has actually answered.
async function reviewState(requestId) {
    const rows = await q(
        `SELECT r.request_id, r.conversation_id, r.escalation_id, r.requested_by,
                r.reason, r.status, r.created_time,
                TIMESTAMPDIFF(SECOND, r.created_time, NOW()) AS age_seconds,
                e.urgency, e.status AS escalation_status,
                e.created_time AS raised_time, e.resolved_time, e.deleted_time AS escalation_gone,
                c.team_id, t.client_id
           FROM dm_review_request r
           JOIN escalation e ON e.escalation_id = r.escalation_id
           JOIN conversation c ON c.conversation_id = r.conversation_id
           JOIN team t ON t.team_id = c.team_id
          WHERE r.request_id = ?
          LIMIT 1`,
        [Number(requestId)]
    );
    const row = rows[0];
    if (!row) return null;

    const [members, answers, sessions] = await Promise.all([
        conv.memberKeysOf(row.conversation_id),
        q(`SELECT member_key, answer, note, answered_time
             FROM dm_review_answer WHERE request_id = ?`, [row.request_id]),
        // The reading itself, if there has been one. Newest first, because
        // a request is opened once in practice and the last one is the one
        // anybody is asking about.
        q(`SELECT session_id, opened_by, opened_time, ended_time, ended_reason,
                  expires_time, messages_shown,
                  TIMESTAMPDIFF(SECOND, NOW(3), expires_time) AS closes_in
             FROM dm_review_session
            WHERE request_id = ?
            ORDER BY session_id DESC LIMIT 1`, [row.request_id]),
    ]);

    const byKey = new Map(answers.map((a) => [a.member_key, a]));
    const names = await namerFor([...members.map((m) => m.member_key), `e:${row.requested_by}`]);

    const people = members.map((m) => {
        const a = byKey.get(m.member_key);
        return {
            member_key: m.member_key,
            name: names(m.member_key),
            answer: a ? a.answer : null,
            note: a ? a.note || null : null,
            answered_time: a ? a.answered_time : null,
        };
    });

    const declined = people.filter((p) => p.answer === "decline");
    const allowed = people.filter((p) => p.answer === "allow");
    const waiting = people.filter((p) => !p.answer);

    const readBack = await daysBefore();
    const { from: windowFrom, to: windowEnd } = await windowFor(row, readBack);
    const windowTo = windowEnd || new Date();

    const wait = await waitMinutes();
    const waitedSeconds = Number(row.age_seconds) || 0;
    const secondsLeft = Math.max(0, wait * 60 - waitedSeconds);

    // THE REASON IS OVER. A resolved escalation, or one the person who
    // raised it took back, which is a soft delete rather than a status.
    const escalationOver = row.escalation_status === "resolved"
        ? "resolved"
        : row.escalation_gone ? "withdrawn" : "";

    const session = sessions[0] || null;
    const liveSession = session && !session.ended_time
        && (!session.expires_time || Number(session.closes_in) > 0)
        ? session
        : null;

    // The stored status is the record; this is what is true right now.
    let state = "waiting";
    if (row.status === "opened_unanswered") state = "overridden";
    else if (declined.length) state = "declined";
    else if (members.length && allowed.length === members.length) state = "allowed";

    const mayOverride = !escalationOver
        && state === "waiting"
        && row.urgency === "urgent"
        && secondsLeft === 0;

    return {
        request_id: Number(row.request_id),
        conversation_id: Number(row.conversation_id),
        escalation_id: Number(row.escalation_id),
        reference: audit.REF(row.escalation_id),
        requested_by: row.requested_by,
        requested_by_name: names(`e:${row.requested_by}`),
        asked_time: row.created_time,
        reason: row.reason,
        urgency: row.urgency,
        escalation_status: row.escalation_status,
        team_id: Number(row.team_id),
        client_id: Number(row.client_id),
        stored_status: row.status,
        state,
        people,
        waiting_on: waiting.map((p) => p.name),
        declined_by: declined.map((p) => p.name),
        raised_time: row.raised_time,
        resolved_time: row.resolved_time || null,
        // The slice of the chat this request may read, worked out here so
        // the panel, the opening and the audit row all say the same dates.
        window: {
            from: windowFrom,
            to: windowTo,
            days_before: readBack,
            words: `Showing ${dayWords(windowFrom)} to ${dayWords(windowTo)}`,
        },
        wait_minutes: wait,
        seconds_left: secondsLeft,
        may_override: mayOverride,
        // What is happening to the chat itself, which is a different
        // question from what the two people said. Open, Closed by the
        // person who opened it, or Expired because its time ran out.
        session: session ? {
            session_id: Number(session.session_id),
            opened_time: session.opened_time,
            ended_time: session.ended_time,
            ended_reason: session.ended_reason || null,
            expires_time: session.expires_time,
            seconds_open_left: liveSession ? Math.max(0, Number(session.closes_in) || 0) : 0,
            messages_shown: Number(session.messages_shown) || 0,
            open_now: Boolean(liveSession),
        } : null,
        escalation_over: escalationOver,
        may_open: !escalationOver
            && (state === "allowed" || state === "overridden" || mayOverride),
        // The one line under the Open button that says what is missing.
        blocked_because: escalationOver
            ? `That escalation was ${escalationOver}, so its chat can no longer be read.`
            : state === "allowed" || state === "overridden"
            ? ""
            : state === "declined"
                ? `${declined.map((p) => p.name).join(" and ")} declined. Ask them directly, or escalate it another way.`
                : mayOverride
                    ? ""
                    : row.urgency === "urgent"
                        ? `Waiting for ${waiting.map((p) => p.name).join(" and ")}. This escalation is urgent, so you can open it anyway in ${Math.ceil(secondsLeft / 60)} minutes if nobody answers.`
                        : `Waiting for ${waiting.map((p) => p.name).join(" and ")} to allow it. Only an urgent escalation can be opened without an answer.`,
    };
}

// The one word the list shows. The reading beats the answers: once a chat
// has actually been opened, "Allowed" is no longer the thing to say about
// it.
function stateWord(state) {
    if (state.escalation_over) return `Closed: escalation ${state.escalation_over}`;
    if (state.session && state.session.open_now) return "Open";
    if (state.session && state.session.ended_reason === "expired") return "Expired";
    if (state.session) return "Closed";
    if (state.state === "allowed") return "Allowed";
    if (state.state === "declined") return "Declined";
    if (state.state === "overridden") return "Opened without an answer";
    return "Waiting";
}

// Told to the two people, and to the admin who asked. THE REASON IS NOT IN
// IT: the people are told that a review was asked for and by whom, which
// is what the frozen screen promises them, and nothing else.
function tellAboutReview(state, event, extra = {}) {
    const bus = require("../../server/realtime/bus");
    const toThem = state.people.map((p) => p.member_key);
    bus.toMembers(toThem, event, {
        request_id: state.request_id,
        conversation_id: state.conversation_id,
        reference: state.reference,
        asked_by: state.requested_by_name,
        state: state.state,
        ...extra,
    });
    // The admin watching their own panel.
    bus.toMembers([`e:${state.requested_by}`], event, {
        request_id: state.request_id,
        conversation_id: state.conversation_id,
        reference: state.reference,
        state: state.state,
        ...extra,
    });
}

// ── POST /dm-review ──────────────────────────────────────────────────────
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

    // An admin in the chat does not ask anybody: they can simply open it.
    const members = await conv.memberKeysOf(room.conversation_id);
    if (members.some((m) => m.member_key === `e:${req.actor.emp_id}`)) {
        return bad(res, "You are in that chat. Open it from Chats.");
    }

    const mode = String(await getSetting("private_chat_review_mode") || "ask_first");

    const made = await q(
        `INSERT INTO dm_review_request
              (conversation_id, escalation_id, requested_by, reason, status)
         VALUES (?, ?, ?, ?, ?)`,
        [room.conversation_id, escalation.escalation_id, req.actor.emp_id, reason,
            mode === "open" ? "approved" : "pending"]
    );

    // ASKED MEANS TOLD. Everything from here on can fail - and did once,
    // when the consent table had not been created yet - and a request row
    // that nobody was told about is worse than no request at all: the
    // admin thinks they have asked and the two people never hear. So if
    // any of it fails, the row goes with it. Nothing has been logged and
    // nobody has been told, so it never happened.
    let state;
    try {
        // "Ask first" is off, so the people are deemed to have allowed it.
        // The row still says who, when and why, and they are still told.
        if (mode === "open") {
            for (const m of members) {
                await q(
                    `INSERT INTO dm_review_answer (request_id, member_key, answer, note)
                     VALUES (?, ?, 'allow', 'Asking is turned off in Settings')
                     ON DUPLICATE KEY UPDATE answer = VALUES(answer)`,
                    [made.insertId, m.member_key]
                );
            }
        }

        state = await reviewState(made.insertId);
        if (!state) throw new Error("the request could not be read back");
    } catch (e) {
        await q(`DELETE FROM dm_review_request WHERE request_id = ?`, [made.insertId])
            .catch(() => {});
        throw e;
    }

    await audit.write(req, {
        action: "dm_review_requested",
        entity_type: "conversation",
        entity_id: room.conversation_id,
        client_id: room.client_id,
        team_id: room.team_id,
        detail: {
            request_id: state.request_id,
            escalation_id: state.escalation_id,
            waiting_on: state.waiting_on.length,
            mode,
            reason,
        },
    });

    tellAboutReview(state, "dm_review:requested");

    res.status(201).json({ review: state });
}));

// ── GET /dm-review ───────────────────────────────────────────────────────
// EVERY REQUEST THIS ADMIN HAS MADE, so asking for one is not a thing that
// disappears the moment the page is reloaded. Sir asked to read a chat and
// then had nowhere to see what had become of it: no state, nobody's
// answer, no countdown, and no way back to the Open button.
//
// Somebody else's requests are not in it. A request is tied to the reason
// its own author gave, and reading a chat on the back of another admin's
// reason is exactly what this screen exists to prevent.
router.get("/dm-review", requireSuperAdmin, handle(async (req, res) => {
    const mine = await q(
        `SELECT r.request_id
           FROM dm_review_request r
          WHERE r.requested_by = ?
            AND r.created_time > DATE_SUB(NOW(), INTERVAL 30 DAY)
          ORDER BY r.request_id DESC
          LIMIT 25`,
        [req.actor.emp_id]
    );

    const rows = [];
    for (const row of mine) {
        const state = await reviewState(row.request_id);
        if (!state) continue;
        rows.push({
            ...state,
            word: stateWord(state),
            // The reason is the admin's own, and this is the admin's own
            // list, so it is shown here and nowhere else.
            reason: state.reason,
        });
    }

    res.json({ reviews: rows });
}));

// ── GET /dm-review/:id ───────────────────────────────────────────────────
// What the admin's panel reads to show Waiting, Allowed or Declined live.
router.get("/dm-review/:id", requireSuperAdmin, handle(async (req, res) => {
    const state = await reviewState(req.params.id);
    if (!state) return missing(res);
    if (state.requested_by !== req.actor.emp_id) return missing(res);
    res.json({ review: state });
}));

// ── POST /dm-review/:id/open ─────────────────────────────────────────────
// The read itself. Returns the messages and nothing that could be posted
// to. A session row and an audit row are written BEFORE the messages are
// built, so a read that half happened is still a read that was recorded.
router.post("/dm-review/:id/open", requireSuperAdmin, handle(async (req, res) => {
    const state = await reviewState(req.params.id);
    if (!state) return missing(res);
    if (state.requested_by !== req.actor.emp_id) {
        return bad(res, "That request was made by somebody else. Make your own, with your own reason.");
    }
    if (state.escalation_status === "resolved") {
        return bad(res, "That escalation is resolved. A private chat can only be read for an open one.");
    }
    if (state.state === "declined") {
        return res.status(409).json({ message: state.blocked_because });
    }
    if (!state.may_open) {
        return res.status(409).json({ message: state.blocked_because });
    }

    let status = state.stored_status;
    if (state.state === "waiting" && state.may_override) {
        // THE OVERRIDE, and it is the only one. The row says
        // opened_unanswered for ever: its own word in the audit log, and
        // not the same as approved.
        status = "opened_unanswered";
        await q(`UPDATE dm_review_request SET status = ? WHERE request_id = ?`,
            [status, state.request_id]);
        await audit.write(req, {
            action: "dm_review_overridden",
            entity_type: "conversation",
            entity_id: state.conversation_id,
            client_id: state.client_id,
            team_id: state.team_id,
            detail: {
                request_id: state.request_id,
                escalation_id: state.escalation_id,
                waited_minutes: state.wait_minutes,
            },
        });
    } else if (state.state === "allowed" && status !== "approved") {
        status = "approved";
        await q(`UPDATE dm_review_request SET status = 'approved' WHERE request_id = ?`,
            [state.request_id]);
    }

    // ONLY THE WINDOW. Not the whole chat: see windowFor above for why.
    // Bound as parameters, and worked out on the server from the
    // escalation's own dates, so nothing a browser sends can widen it.
    const messages = await q(
        `SELECT m.message_id, m.sender_key, m.body_html, m.body_text,
                m.created_time, m.attachment_count
           FROM message m
          WHERE m.conversation_id = ? AND m.deleted_time IS NULL
            AND m.created_time >= ? AND m.created_time <= ?
          ORDER BY m.message_id
          LIMIT 500`,
        [state.conversation_id, state.window.from, state.window.to]
    );

    const minutes = await openMinutes();
    const session = await q(
        `INSERT INTO dm_review_session
              (request_id, opened_by, expires_time, messages_shown, ip)
         VALUES (?, ?, DATE_ADD(NOW(3), INTERVAL ? MINUTE), ?, ?)`,
        [state.request_id, req.actor.emp_id, minutes, messages.length, audit.addressOf(req)]
    );

    await audit.write(req, {
        action: "dm_review_opened",
        entity_type: "conversation",
        entity_id: state.conversation_id,
        client_id: state.client_id,
        team_id: state.team_id,
        detail: {
            request_id: state.request_id,
            session_id: Number(session.insertId),
            escalation_id: state.escalation_id,
            messages: messages.length,
            status,
            // The slice that was actually shown. An opening with no range
            // in the record is an opening nobody can check afterwards.
            from: dayWords(state.window.from),
            to: dayWords(state.window.to),
            days_before: state.window.days_before,
        },
    });

    // The two people see a banner in the chat for as long as it is open.
    tellAboutReview({ ...state, state: "open" }, "dm_review:opened", {
        session_id: Number(session.insertId),
        minutes,
    });

    const names = await namerFor(messages.map((m) => m.sender_key));
    // dChat writes messages of its own: a resolution posted into the chat,
    // somebody joining. The chat screen signs those "dChat" and so does
    // this, instead of showing the raw word "system".
    const senderName = (key) => (String(key || "").startsWith("system") ? "dChat" : names(key));

    res.json({
        session_id: Number(session.insertId),
        status,
        readOnly: true,
        minutes,
        between: state.people.map((p) => p.name),
        window: state.window,
        messages: messages.map((m) => ({
            message_id: Number(m.message_id),
            who: senderName(m.sender_key),
            body_html: m.body_html,
            created_time: m.created_time,
            attachment_count: Number(m.attachment_count),
        })),
        notice: `Read only, and it closes itself in ${minutes} minutes. Only the days `
            + "around this escalation are shown, not the whole chat. This access is logged "
            + "with your name, the time, the dates shown and your reason. Both people can "
            + "see that it is open; they are not shown the reason.",
    });
}));

// ── POST /dm-review/:id/close ────────────────────────────────────────────
router.post("/dm-review/:id/close", requireSuperAdmin, handle(async (req, res) => {
    const sessionId = Number(req.body?.session_id);
    const done = await q(
        `UPDATE dm_review_session s
            JOIN dm_review_request r ON r.request_id = s.request_id
            SET s.ended_time = NOW(3), s.ended_reason = 'closed'
          WHERE s.session_id = ? AND s.request_id = ?
            AND s.opened_by = ? AND s.ended_time IS NULL`,
        [sessionId, Number(req.params.id), req.actor.emp_id]
    );
    if (Number(done.affectedRows)) {
        const state = await reviewState(req.params.id);
        await audit.write(req, {
            action: "dm_review_closed",
            entity_type: "conversation",
            entity_id: state ? state.conversation_id : null,
            client_id: state ? state.client_id : null,
            team_id: state ? state.team_id : null,
            detail: { request_id: Number(req.params.id), session_id: sessionId, by: "person" },
        });
        if (state) tellAboutReview({ ...state, state: "closed" }, "dm_review:closed", { session_id: sessionId });
    }
    res.json({ ok: true });
}));

module.exports = router;
module.exports.teamWall = teamWall;
module.exports.buildExport = buildExport;
module.exports.hhmm = hhmm;
