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
//  log and its export, and a chat export.
//
//  NOT here, on purpose: Members and alignment, Clients and workspaces, and
//  Settings. The frozen F2 set draws all three, and all three are already
//  built in dAdmin, which owns setup for the whole suite. Building a second
//  copy inside dChat would be two screens that change the same rows with
//  two sets of rules, and the first time they disagreed somebody would be
//  in a team they were removed from. The command centre links out to them.
//
//  THE PRIVATE CHAT REVIEW USED TO BE HERE AND IS GONE. Phase 5 removed it
//  whole. Nothing in this file, or anywhere else in dChat, hands anybody a
//  message from a conversation they are not in. The chat export below is
//  not an exception: it goes through the exporter's own conversation wall.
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
const { clockWords, momentWords, zoneOf, zoneLine } = require("./utils/timewords");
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

    // THE ZONE OF WHOEVER PRESSED EXPORT, sent by their browser. Every
    // time in this file is drawn in it and row three says which it was.
    // The Date column is NOT: a date with no time in it is the same day
    // everywhere, and workbook.js leaves that branch alone.
    const zone = zoneOf(req);

    const book = sheets.workbookOf(ExcelJS);
    const sheet = sheets.sheetOf(book, {
        name: "Presence",
        title: "dChat presence report",
        subtitle: rangeWords(req),
        zone,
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
                : (r.last_seen ? clockWords(r.last_seen, zone) : ""),
            online: r.online,
            away: r.away,
        });
    }

    sheet.finish([
        "Online means dChat was open and active. Away means the tab was idle.",
        "Neither is a measure of work. Clients are never in this report.",
        `${zoneLine(zone)} The Date column is a plain date and is the same day in every zone.`,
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

    // HIDE TEST DATA, ON UNLESS TURNED OFF. The smoke suite runs before
    // every report and writes more rows than any person does, so the
    // default view is the one an admin actually wants. Nothing is deleted
    // and nothing is hidden silently: the switch is on the screen, it says
    // what it does, and it carries into the spreadsheet.
    //
    // Absent means ON, so a link somebody saved before this existed opens
    // on the tidy view rather than the noisy one. "0" is the only thing
    // that turns it off, which keeps a stray value from quietly widening
    // what is shown.
    if (String(req.query.hidetest ?? "1") !== "0") {
        where.push(`(a.client_id = 0 OR a.client_id IS NULL
                     OR c.name IS NULL OR c.name NOT IN (?))`);
        args.push(audit.TEST_CLIENT_NAMES);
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
// NEVER AN INTERNAL ID. This column exists for one reason: a reviewer
// matching dChat's rows against another Dolluz system, which keys on the
// employee id. Nothing else belongs in it.
//
// It used to end with "return key", which meant a client user's row
// carried "c:1" into the spreadsheet: a database row number for a named
// person, printed in a file that leaves the building. It said nothing a
// reader could use and everything an outsider should not have.
//
// So an employee gets their id, a client gets the word "Client", and
// anything else gets nothing. The word rather than a blank because a
// blank cell reads as missing data, and this is not missing: there is no
// employee id, because the person is not an employee. Who they are is in
// the Who column either way.
function actorIdOf(row) {
    const key = actorKeyOf(row);
    if (!key) return "";
    if (key.startsWith("e:")) return key.slice(2);
    if (key.startsWith("c:")) return "Client";
    return "";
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

    const zone = zoneOf(req);

    const book = sheets.workbookOf(ExcelJS);
    const sheet = sheets.sheetOf(book, {
        name: "Audit log",
        title: "dChat audit log",
        subtitle: rangeWords(req),
        zone,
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

    // SAY IT ON THE SHEET. The screen's "Hide test data" switch carries
    // into this file, and a spreadsheet leaves the screen it came from: a
    // reader who cannot see the switch has to be told that something was
    // left out, or the file quietly misrepresents the log.
    const hidingTests = String(req.query.hidetest ?? "1") !== "0";
    sheet.finish([
        "Kept for ever and never changed: the database refuses an update or a delete on this table.",
        "A row holds identifiers, counts and the reason somebody gave. Never message text, a file name or anything about a patient.",
        hidingTests
            ? `Test data hidden: rows belonging to ${audit.TEST_CLIENT_NAMES.join(", ")} are not in this file. Nothing was deleted.`
            : "Test data included: every row in the range is here, the automated test suite's included.",
        `${zoneLine(zone)} That is the zone of the browser this file was exported from.`,
    ]);

    await audit.write(req, {
        action: "audit_export",
        entity_type: "audit",
        detail: {
            rows: shown.length,
            from: req.query.from || null,
            to: req.query.to || null,
            // So the trail shows which of the two files somebody took.
            hid_tests: hidingTests,
        },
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
    // room nobody put them in. There is no longer any door that is, which
    // is why this export is safe to keep: it can only copy a conversation
    // the person asking is already a member of.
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

    const html = buildExport({
        room, rows, names, files, from, to,
        by: req.actor.name,
        // The zone of whoever pressed Export, named in the header of the
        // document. A transcript is read years later by somebody who was
        // not there, so the clock on it has to say which clock it is.
        zone: zoneOf(req),
    });

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader(
        "Content-Disposition",
        `attachment; filename="dchat-export-${room.conversation_id}-${new Date().toISOString().slice(0, 10)}.html"`
    );
    res.send(html);
}));

// The exported document. Self contained, no scripts, no network: it has to
// open in five years on a machine that has never heard of dChat.
function buildExport({ room, rows, names, files, from, to, by, zone }) {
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
    <time>${esc(momentWords(r.created_time, zone))}</time>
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
  <p>Exported by ${esc(by)} on ${esc(momentWords(new Date(), zone))}. This export is recorded in the dChat audit log.</p>
  <p>${esc(zoneLine(zone))} Every time below is written in that zone.</p>
</div>
${lines || "<p>No messages in that range.</p>"}
<div class="foot">
  This document is a copy of a private conversation held in dChat. Treat it
  as you would the conversation itself. To make a PDF, print this page and
  choose Save as PDF.
</div>
</div></body></html>`;
}

// ── The private chat review: REMOVED ────────────────────────────
// Seven routes under /dm-review used to live here: pick an escalation,
// pick a chat inside it, ask, list what was asked, read one, open a
// session and close it. They are gone, with the three tables behind them.
//
// There is now NO route anywhere in dChat that returns a message to
// somebody who is not in the conversation. An admin reads a room they
// belong to and no other, and a one to one chat is between its two
// people with no exception at all.
//
// The audit rows those routes wrote are KEPT, by decision. utils/audit.js
// still knows their English words so an old row still reads as a sentence.

module.exports = router;
module.exports.teamWall = teamWall;
module.exports.buildExport = buildExport;
module.exports.hhmm = hhmm;
