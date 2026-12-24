// ============================================================================
//  ESCALATIONS. The reason dChat exists.
//
//  Mounted at /api/v1/escalations, behind verifyJWT, so every route already
//  knows who is calling and which teams they were in at the moment the
//  request arrived.
//
//  WHO SEES WHAT, AND IT IS NOT THE SAME FOR EVERYBODY:
//
//    An ADMIN sees every escalation. A SUB ADMIN sees the ones in the
//    clients and teams listed for them in admin_scope, and with no rows
//    there, none.
//
//    An EMPLOYEE sees every escalation in their own teams. They are the
//    people doing the work, and an escalation nobody on the team can see is
//    an escalation nobody acts on.
//
//    A CLIENT sees the ones they raised, and the ones raised in a
//    conversation they are in. Not their whole team's: a client's colleague
//    escalating a conversation the first client is not part of is not their
//    business, and the team wall is not fine enough to say so on its own.
//
//  EVERY ONE OF THOSE IS A WHERE CLAUSE, built once in visibility() and
//  applied in SQL. Nothing is read and then filtered in JavaScript, because
//  a row that was never selected cannot be mishandled by a later line.
//
//  WHAT ONLY AN ADMIN MAY DO: acknowledge, set an owner, resolve, reopen,
//  and read or write the internal notes. The role is re-derived from the
//  directory on every request by verifyJWT and is never read from the body.
//
//  THE EMAIL CARRIES NOTHING. CLAUDE.md, with no exceptions: no message
//  text, no file name, no patient detail. The TITLE of an escalation is
//  typed by a person and may carry all three, so it is treated exactly like
//  message text. The email says there is an escalation and where to read it.
//  So does the log line. So does audit_log.detail and the timeline's detail
//  column.
//
//  THE STATUS IS THE TRUTH, THE TIMELINE IS THE RECORD. escalation.status
//  and its five timestamps are what every screen and every figure reads.
//  escalation_event is what the detail screen draws underneath, and it is
//  append only in the database. Deriving the state from the event log is how
//  two screens come to disagree about whether something is resolved.
// ============================================================================

const express = require("express");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const gate = require("../../server/setup/gate");
const bus = require("../../server/realtime/bus");
const conv = require("./utils/conversations");
const msg = require("./utils/messages");
const { namerFor } = require("./utils/people");
const { getSetting } = require("./utils/settings");
const { alwaysInEmployees, ESCALATION_KEY } = require("./utils/always_in");
const dadmin = require("../../server/auth/dadmin");
const { sendTemplate } = require("./utils/mailer");
const auditLog = require("./utils/audit");

const router = express.Router();

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

router.use(verifyJWT);

const MAX_TITLE = 200;
const MAX_NOTE = 4000;
const MAX_RESOLUTION = 2000;
const PAGE = 40;

// ESC-014 on the frozen screens. Generated from the id rather than stored as
// a second counter, because two counters for one thing is one of them being
// wrong.
const referenceOf = (id) => `ESC-${String(id).padStart(3, "0")}`;

const text = (v, max) => {
    const s = typeof v === "string" ? v.trim() : "";
    return s.length > 0 && s.length <= max ? s : null;
};

const bad = (res, message) => res.status(400).json({ message });

// A 404, never a 403. A 403 says the escalation exists.
const missing = (res) => res.status(404).json({ message: "That escalation was not found." });

const isAdmin = (actor) => actor.kind === "employee" && (actor.role === "admin" || actor.role === "subadmin");

const handle = (fn) => (req, res) => {
    Promise.resolve(fn(req, res)).catch((e) => {
        // The shape, never the content. A title or a note in a log line
        // would be exactly the thing CLAUDE.md forbids in an email.
        console.error(`escalations ${req.method} ${req.path} failed:`, e.message);
        if (!res.headersSent) {
            res.status(503).json({ message: "Could not do that. Try again shortly." });
        }
    });
};

// ── The wall ─────────────────────────────────────────────────────────────
// One WHERE clause and its parameters, for whoever is asking. Every list and
// every single-row read goes through it, so there is one answer to "may this
// person see this escalation" rather than one per route.
//
// Returns null when the answer is "nothing at all", which the callers treat
// as an empty list rather than building a query that cannot match.
async function visibility(req) {
    const actor = req.actor;

    if (isAdmin(actor)) {
        const scope = await gate.scopeFor({ tier: actor.role, emp_id: actor.emp_id });
        req.scope = scope;
        if (scope.all) return { sql: "1 = 1", params: [] };

        const teams = scope.teams.size ? [...scope.teams] : null;
        const clients = scope.clients.size ? [...scope.clients] : null;
        if (!teams && !clients) return null;

        const parts = [];
        const params = [];
        if (teams) { parts.push("e.team_id IN (?)"); params.push(teams); }
        if (clients) { parts.push("t.client_id IN (?)"); params.push(clients); }
        return { sql: `(${parts.join(" OR ")})`, params };
    }

    if (!req.teams.length) return null;

    if (actor.kind === "employee") {
        return { sql: "e.team_id IN (?)", params: [req.teams] };
    }

    // A client. Theirs, or raised in a room they are in. The team check is
    // kept as well as the membership one, so a membership left behind on a
    // team somebody was removed from cannot reach past the wall.
    const me = conv.memberKeyOf(actor);
    return {
        sql: `e.team_id IN (?) AND (
                e.raised_by_key = ?
                OR EXISTS (SELECT 1 FROM conversation_member cm
                            WHERE cm.conversation_id = e.conversation_id
                              AND cm.member_key = ?
                              AND cm.removed_time IS NULL)
              )`,
        params: [req.teams, me, me],
    };
}

// One escalation, or null, through the same wall.
async function load(req, escalationId) {
    const id = Number(escalationId);
    if (!Number.isInteger(id) || id <= 0) return null;

    const wall = await visibility(req);
    if (!wall) return null;

    const rows = await q(
        `SELECT e.*, t.name AS team_name, t.client_id, c.name AS client_name,
                cv.kind AS conversation_kind, cv.name AS conversation_name
           FROM escalation e
           JOIN team t ON t.team_id = e.team_id
           JOIN client c ON c.client_id = t.client_id
           LEFT JOIN conversation cv ON cv.conversation_id = e.conversation_id
          WHERE e.escalation_id = ?
            AND e.deleted_time IS NULL
            AND ${wall.sql}
          LIMIT 1`,
        [id, ...wall.params]
    );
    return rows[0] || null;
}

// ── The timeline ─────────────────────────────────────────────────────────
// One function writes events, so no caller can change a status and forget
// the line that records it. Never throws into the caller: a timeline that
// could not be written must not undo an acknowledgement that did happen.
async function note(escalationId, kind, actor, detail = null) {
    const actorType = actor === "system"
        ? "system"
        : (actor.kind === "client" ? "client_user" : "employee");
    const actorId = actor === "system" ? null : conv.memberKeyOf(actor);

    await q(
        `INSERT INTO escalation_event (escalation_id, kind, actor_type, actor_id, detail)
         VALUES (?, ?, ?, ?, ?)`,
        [escalationId, kind, actorType, actorId, detail ? JSON.stringify(detail) : null]
    ).catch((e) => console.error("escalation timeline could not be written:", e.message));
}

// ── The audit row ────────────────────────────────────────────────────────
// Beside the timeline, not instead of it. The timeline is what the people
// on the escalation read; the audit log is the permanent record a reviewer
// follows, it carries the client and the team, and the database refuses to
// change it. Until now not one escalation step reached it.
//
// THE TITLE NEVER COMES IN HERE, and neither does a note or a resolution.
// All three are typed by a person and are treated exactly like message
// text. The reference, the ids and the counts are the whole payload.
async function logIt(req, row, action, detail = {}) {
    await auditLog.write(req, {
        action,
        entity_type: "escalation",
        entity_id: referenceOf(row.escalation_id),
        client_id: row.client_id || null,
        team_id: row.team_id || null,
        detail,
    });
}

// Minutes since it was raised, for the record. Rounded, because a reviewer
// reads "11 minutes", not a duration to the millisecond.
const minutesSince = (from) =>
    Math.max(0, Math.round((Date.now() - new Date(from).getTime()) / 60000));

// ── Who is told ──────────────────────────────────────────────────────────
// Shoban is always notified. Both frozen screens say so in their own words,
// so it is a LIST in the settings rather than a rule in code, and the list
// defaults to the one person the build is for.
//
// escalation_alerts_to decides whether every Admin is told as well, which is
// what the Settings screen offers. escalation_email_copy decides whether the
// email goes out at all; the in-app event always does, because that is the
// thing the person is looking at.
async function audienceFor() {
    // alwaysInEmployees does the checking: it refuses a named id that is not
    // a live dChat employee, and refuses one who is not an Admin, so the
    // setting can narrow that tier and never widen it.
    const always = await alwaysInEmployees(ESCALATION_KEY);

    const mode = String(await getSetting("escalation_alerts_to") || "all_admins");

    let admins = [];
    if (mode === "all_admins") {
        try {
            admins = (await dadmin.listLiveEmployees())
                .filter((p) => p.role === "admin")
                .map((p) => p.emp_id);
        } catch (e) {
            // A directory that cannot be read means the named list only,
            // which is fewer people rather than none. Failing closed here
            // would mean nobody is told about an escalation, which is the
            // one outcome this whole feature exists to prevent.
            console.error("escalation audience could not read the directory:", e.message);
        }
    }

    return [...new Set([...always, ...admins])];
}

// The email, and what is NOT in it: no title, no message text, no file name,
// no client name, no team name. "There is an escalation, open dChat." That
// is the whole rule and this is the function it has to survive.
async function tellThem(escalation, kinds) {
    const empIds = await audienceFor();
    if (!empIds.length) return [];

    // The socket first. It is what somebody with dChat open actually sees,
    // and it costs nothing when nobody is listening.
    // The reference and nothing a person typed. A toast pops up on a screen
    // somebody may not be sitting in front of, so it carries what the email
    // carries: that there is one, and which one.
    const payload = {
        escalation_id: Number(escalation.escalation_id),
        reference: referenceOf(escalation.escalation_id),
        team_id: Number(escalation.team_id),
        status: escalation.status,
        urgency: escalation.urgency,
        // So a tab does not pop a toast at the person who just raised it.
        raised_by_key: escalation.raised_by_key,
    };
    bus.toTeam(escalation.team_id, kinds.team, payload);
    bus.toMembers(empIds.map((id) => `e:${id}`), kinds.person, payload);

    if (!kinds.email) return empIds;

    const copy = String(await getSetting("escalation_email_copy") || "1");
    if (copy !== "1") return empIds;

    let people = [];
    try {
        const wanted = new Set(empIds);
        people = (await dadmin.listLiveEmployees()).filter((p) => wanted.has(p.emp_id));
    } catch (e) {
        console.error("escalation email could not read the directory:", e.message);
        return empIds;
    }

    for (const person of people) {
        if (!person.email) continue;
        try {
            await sendTemplate({
                to: person.email,
                template: "escalation_raised",
                vars: {
                    firstName: person.first_name || "there",
                    reference: referenceOf(escalation.escalation_id),
                    urgent: escalation.urgency === "urgent",
                },
            });
        } catch (e) {
            console.error("escalation email could not be sent:", e.message);
        }
    }
    return empIds;
}

// ── Shaping a row for a screen ───────────────────────────────────────────
// A client never gets an employee id, an email address or a role out of this
// file, the same rule the member list follows.
function present(row, actor, names) {
    const client = actor.kind === "client";
    const raisedBy = names(row.raised_by_key);

    return {
        escalation_id: Number(row.escalation_id),
        reference: referenceOf(row.escalation_id),
        title: row.title,
        urgency: row.urgency,
        status: row.status,
        team_id: Number(row.team_id),
        team_name: row.team_name,
        client_name: row.client_name,
        // WHO IT IS FOR. One of general, team, resource. Every row has one
        // from handover 022; the old rows are 'team', which is what they
        // always were.
        //
        // This says who it is ABOUT, not yet who may act on it. The scope
        // aware permission check is R4 and comes with its own tests. Until
        // then this is shown and recorded and changes nobody's buttons,
        // which is deliberate: a permission change is not riding in on a
        // screen that only had to learn a new word.
        scope: row.scope || "team",
        // Only ever filled for scope 'resource'. Name and employee id, and
        // NO EMAIL: see peopleFor() below.
        resources: Array.isArray(row.resources) ? row.resources : [],
        conversation_id: row.conversation_id === null ? null : Number(row.conversation_id),
        conversation_name: row.conversation_name || null,
        conversation_kind: row.conversation_kind || null,
        // WHERE IT CAME FROM, in pieces rather than in a sentence. "You
        // raised it in Team meeting" was wrong on both halves: an
        // escalation raised inside a chat was not raised "in" a team, and
        // "Team meeting" without the client it belongs to is a name three
        // clients could share. The screen builds the sentence; this says
        // what the sentence is about.
        //
        // conversation_with is everybody in that chat except the person
        // reading and the person who raised it, so the three sentences the
        // screen needs - mine, yours, somebody else's - can all be told
        // apart without comparing names.
        conversation_with: row.conversation_with || null,
        in_conversation: Boolean(row.in_conversation),
        message_id: row.message_id === null ? null : Number(row.message_id),
        raised_by: raisedBy,
        raised_by_side: row.raised_by_type === "client_user" ? "client" : "dolluz",
        raised_by_me: row.raised_by_key === conv.memberKeyOf(actor),
        raised_time: row.raised_time,
        acknowledged_time: row.acknowledged_time,
        resolved_time: row.resolved_time,
        resolution_note: row.resolution_note || null,
        owner_name: row.owner_name || null,
        // Minutes, worked out once on the server so two screens cannot
        // disagree about an age. Null until the step has happened.
        minutes_to_acknowledge: row.acknowledged_time
            ? Math.max(0, Math.round((new Date(row.acknowledged_time) - new Date(row.raised_time)) / 60000))
            : null,
        minutes_to_resolve: row.resolved_time
            ? Math.max(0, Math.round((new Date(row.resolved_time) - new Date(row.raised_time)) / 60000))
            : null,
        minutes_open: row.resolved_time
            ? null
            : Math.max(0, Math.round((Date.now() - new Date(row.raised_time)) / 60000)),
        ...(client ? {} : { owner_emp_id: row.owner_emp_id || null }),
    };
}

// Owner names and raiser names in one pass, so a page of forty rows is two
// queries rather than eighty.
async function decorate(rows, actor) {
    const keys = new Set();
    for (const r of rows) {
        keys.add(r.raised_by_key);
        if (r.owner_emp_id) keys.add(`e:${r.owner_emp_id}`);
    }

    // Who else is in the chat each one came from. One query for the page,
    // and none at all when nothing on it came from a chat. The ids are the
    // ones load() and the list already pulled through the wall, so this
    // reads no membership nobody checked.
    const me = actor ? conv.memberKeyOf(actor) : null;
    const fromChat = rows
        .filter((r) => r.conversation_id)
        .map((r) => Number(r.conversation_id));

    let members = new Map();
    if (fromChat.length) {
        try {
            members = await conv.memberKeysOfMany([...new Set(fromChat)]);
            for (const list of members.values()) {
                for (const m of list) keys.add(m.member_key);
            }
        } catch (e) {
            // A sentence that says less is better than a screen that does
            // not load. It falls back to the team wording.
            console.error("escalation chat members could not be read:", e.message);
        }
    }

    const names = await namerFor([...keys]);
    for (const r of rows) {
        if (r.owner_emp_id) r.owner_name = names(`e:${r.owner_emp_id}`);

        const inRoom = r.conversation_id ? (members.get(Number(r.conversation_id)) || []) : [];
        r.in_conversation = inRoom.some((m) => m.member_key === me);
        const others = inRoom
            .filter((m) => m.member_key !== me && m.member_key !== r.raised_by_key)
            .map((m) => names(m.member_key))
            .filter(Boolean);
        r.conversation_with = others.length ? others.join(" and ") : null;
    }

    // The people a resource escalation names. One query for the whole
    // page, and none at all when nothing on it is a resource escalation,
    // which is the common case.
    const resourceIds = rows
        .filter((r) => r.scope === "resource")
        .map((r) => Number(r.escalation_id));

    if (resourceIds.length) {
        try {
            const picks = await q(
                `SELECT escalation_id, emp_id
                   FROM escalation_resource
                  WHERE escalation_id IN (?)
                  ORDER BY emp_id`,
                [resourceIds]
            );
            const whoElse = await namerFor(picks.map((p) => `e:${p.emp_id}`));
            const byId = new Map();
            for (const p of picks) {
                const list = byId.get(Number(p.escalation_id)) || [];
                // Name and employee id. NO EMAIL, ever: see peopleFor().
                list.push({ emp_id: p.emp_id, name: whoElse(`e:${p.emp_id}`) || p.emp_id });
                byId.set(Number(p.escalation_id), list);
            }
            for (const r of rows) r.resources = byId.get(Number(r.escalation_id)) || [];
        } catch (e) {
            // A row that cannot list its people is still a row worth
            // drawing. The screen says "named people" without them rather
            // than failing the page.
            console.error("escalation resources could not be read:", e.message);
        }
    }

    return names;
}

// ── Who a raiser may name ────────────────────────────────────────────────
//
// The Dolluz employees in a team, for the Resource checkboxes.
//
// NAME AND EMPLOYEE ID AND NOTHING ELSE. Not an email, not a phone number,
// not a role. A client uses this list, and the member list already refuses
// to send a client an email address; a second endpoint that leaked one
// would make that refusal pointless. The columns are listed one by one
// below rather than spread from a row, so adding a field to the employee
// record cannot quietly add it here too.
//
// CLIENT USERS ARE NOT IN THIS LIST. A resource escalation names the
// Dolluz people who will work on it. Letting a client name another client
// would be a way to find out who else is on a team.
async function peopleFor(req, teamId) {
    const id = Number(teamId);
    if (!Number.isInteger(id) || id <= 0) return null;

    // THE TEAM IS CHECKED AGAINST THIS REQUEST, not taken on trust. A team
    // id in a body is a team id somebody could change.
    if (!req.teams.includes(id)) return null;

    const rows = await q(
        `SELECT emp_id
           FROM team_member
          WHERE team_id = ?
            AND member_type = 'employee'
            AND removed_time IS NULL
          ORDER BY emp_id`,
        [id]
    );
    if (!rows.length) return [];

    const names = await namerFor(rows.map((r) => `e:${r.emp_id}`));
    return rows
        .map((r) => ({ emp_id: r.emp_id, name: names(`e:${r.emp_id}`) || r.emp_id }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

// ── GET / ────────────────────────────────────────────────────────────────
// The Escalations page. Newest first, forty at a time, paged by the last id
// rather than by an offset for the same reason the Files screen is: things
// arrive while somebody is reading, and an offset would show a row twice.
//
// The four counts the chips draw come back with the list and are counted
// through the same wall, so "Open 1" cannot mean a different one from the
// list underneath it.
router.get("/", handle(async (req, res) => {
    const wall = await visibility(req);
    if (!wall) return res.json({ escalations: [], counts: { all: 0, open: 0, acknowledged: 0, resolved: 0 }, more: false });

    const status = ["open", "acknowledged", "resolved"].includes(req.query.status)
        ? req.query.status
        : null;

    const teamId = Number(req.query.team);
    const before = Number(req.query.before);

    const extra = [];
    const params = [...wall.params];
    if (status) { extra.push("e.status = ?"); params.push(status); }
    if (Number.isInteger(teamId) && teamId > 0) { extra.push("e.team_id = ?"); params.push(teamId); }
    if (Number.isInteger(before) && before > 0) { extra.push("e.escalation_id < ?"); params.push(before); }

    const rows = await q(
        `SELECT e.*, t.name AS team_name, t.client_id, c.name AS client_name,
                cv.kind AS conversation_kind, cv.name AS conversation_name
           FROM escalation e
           JOIN team t ON t.team_id = e.team_id
           JOIN client c ON c.client_id = t.client_id
           LEFT JOIN conversation cv ON cv.conversation_id = e.conversation_id
          WHERE e.deleted_time IS NULL
            AND ${wall.sql}
            ${extra.length ? `AND ${extra.join(" AND ")}` : ""}
          ORDER BY e.escalation_id DESC
          LIMIT ?`,
        [...params, PAGE + 1]
    );

    const more = rows.length > PAGE;
    const page = more ? rows.slice(0, PAGE) : rows;
    const names = await decorate(page, req.actor);

    // The counts are over everything the wall allows, not over this page.
    const tallies = await q(
        `SELECT e.status, COUNT(*) AS n
           FROM escalation e
           JOIN team t ON t.team_id = e.team_id
          WHERE e.deleted_time IS NULL AND ${wall.sql}
          GROUP BY e.status`,
        wall.params
    );

    const counts = { all: 0, open: 0, acknowledged: 0, resolved: 0 };
    for (const t of tallies) {
        counts[t.status] = Number(t.n);
        counts.all += Number(t.n);
    }

    res.json({
        escalations: page.map((r) => present(r, req.actor, names)),
        counts,
        more,
        can: { administer: isAdmin(req.actor) },
    });
}));

// ── POST / ───────────────────────────────────────────────────────────────
// Raising one. Two ways in, and they end in the same row:
//
//   From a message: the Escalate button beside Send, or on any message.
//   The conversation and the message are both named, and the TEAM comes
//   from the conversation that was read through the wall, never from the
//   body. A team id in a request is a team id somebody could change.
//
//   From the Escalations page: no conversation at all, and a team id, which
//   is checked against the teams read on this request.
router.post("/", handle(async (req, res) => {
    const title = text(req.body?.title, MAX_TITLE);
    if (!title) return bad(res, `Say what the problem is, in up to ${MAX_TITLE} characters.`);

    const urgency = req.body?.urgency === "urgent" ? "urgent" : "normal";

    // AN ESCALATION NO LONGER COMES FROM A CHAT. Until R2 this route took
    // a message_id or a conversation_id, because Escalate sat on every
    // message and beside Send. Both buttons are gone: an escalation is
    // raised on the Escalations page and nowhere else.
    //
    // The two columns are still on the table and the detail screen still
    // draws them, because the rows raised the old way are kept exactly as
    // they are. New rows simply never fill them in.
    //
    // A message_id or conversation_id in the body is IGNORED, not refused.
    // A stale tab left open across the change should not meet an error it
    // cannot do anything about; it should raise the escalation against the
    // team, which is the part that was always true.
    const conversationId = null;
    const messageId = null;

    const teamId = Number(req.body?.team_id);
    if (!Number.isInteger(teamId) || !req.teams.includes(teamId)) {
        return bad(res, "Pick which team this is about.");
    }

    // ── WHO IT IS FOR ────────────────────────────────────────────────────
    //
    //   general   Everyone mapped to that client's teams, plus admins.
    //   team      One team, the one above.
    //   resource  Named employees, picked from that team.
    //
    // Not defaulted. A body with no scope is a body from something that
    // has not been updated, and guessing on its behalf is how a resource
    // escalation quietly becomes a team one. The team id is still
    // required for all three: see handover 022 for why a general
    // escalation still belongs to a team.
    const scope = String(req.body?.scope || "").trim();
    if (!["general", "team", "resource"].includes(scope)) {
        return bad(res, "Say who this escalation is for.");
    }

    // The picked employees, checked against the team rather than taken as
    // given. Somebody editing the request could otherwise name an employee
    // from a client they have nothing to do with, and that name would then
    // be read back to them by the detail screen: a way to discover who
    // works where.
    let picked = [];
    if (scope === "resource") {
        const asked = Array.isArray(req.body?.resources) ? req.body.resources : [];
        const wanted = [...new Set(
            asked.map((v) => String(v || "").trim()).filter(Boolean)
        )];
        if (!wanted.length) {
            return bad(res, "Pick at least one person, or choose Team instead.");
        }

        const allowed = await peopleFor(req, teamId);
        if (allowed === null) return bad(res, "Pick which team this is about.");

        const byId = new Set(allowed.map((p) => p.emp_id));
        const unknown = wanted.filter((e) => !byId.has(e));
        if (unknown.length) {
            // Said as a count, not as a list of ids. Naming them back
            // would confirm which of a guessed set exist.
            return bad(res, unknown.length === wanted.length
                ? "Those people are not on that team. Pick from the list."
                : `${unknown.length} of those people are not on that team. Pick from the list.`);
        }
        picked = wanted;
    }

    const me = req.actor;
    const employee = me.kind === "employee";

    const made = await q(
        `INSERT INTO escalation
              (team_id, scope, conversation_id, message_id, title, urgency, status,
               raised_by_type, raised_by_emp_id, raised_by_client_user_id)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
        [
            teamId, scope, conversationId, messageId, title, urgency,
            employee ? "employee" : "client_user",
            employee ? me.emp_id : null,
            employee ? null : me.client_user_id,
        ]
    );

    const id = Number(made.insertId);

    if (picked.length) {
        // One statement, so a half-written set of picks is not possible.
        //
        // mysql2's bulk form: one ? bound to an array of rows. Building
        // "(?, ?, ?), (?, ?, ?)" from the list would be just as safe, but
        // it puts a template into the SQL string, and the guard in
        // server/setup/__tests__/escalations.test.js cannot tell that
        // apart from pasting a value in. A rule that has to be argued with
        // every time it fires is a rule that gets switched off, so the
        // query is written the way the rule can read.
        const by = conv.memberKeyOf(me);
        await q(
            "INSERT INTO escalation_resource (escalation_id, emp_id, added_by) VALUES ?",
            [picked.map((e) => [id, e, by])]
        );
    }

    // A COUNT, NOT THE NAMES. escalation_event is read by people reviewing
    // an incident and holds identifiers and counts, never anything that
    // reads as a detail about a person. The names are in
    // escalation_resource, where the screen reads them through the wall.
    await note(id, "raised", me, {
        from_message: false,
        scope,
        people: picked.length || undefined,
    });

    const row = await load(req, id);
    const told = await tellThem(row, {
        team: "escalation:new",
        person: "escalation:new",
        email: true,
    });
    await note(id, "notified", "system", { people: told.length });
    await logIt(req, row, "escalation_raised", {
        urgency: row.urgency,
        scope,
        people: picked.length || undefined,
        from_chat: Boolean(conversationId),
        notified: told.length,
    });

    const names = await decorate([row], req.actor);
    res.status(201).json({ escalation: present(row, req.actor, names) });
}));

// ── GET /people ──────────────────────────────────────────────────────────
// Who the Resource checkboxes offer.
//
// DECLARED BEFORE GET /:id ON PURPOSE. Express matches in order, and
// "/people" would otherwise be read as an escalation whose id is the word
// people. That is a 404 rather than a leak, but it is the kind of 404
// nobody can explain for an hour.
router.get("/people", handle(async (req, res) => {
    const people = await peopleFor(req, req.query.team);
    if (people === null) {
        // The same answer for "no such team" and "not your team", because
        // telling them apart is a way to find out which teams exist.
        return bad(res, "Pick one of your own teams first.");
    }
    res.json({ people });
}));

// ── GET /:id ─────────────────────────────────────────────────────────────
// The detail screen. The timeline and the linked messages for everybody who
// may see the escalation at all; the internal notes for employees only,
// because the frozen F2 screen says "Admins only. The client never sees
// these" and a client must not even learn that a note exists.
router.get("/:id", handle(async (req, res) => {
    const row = await load(req, req.params.id);
    if (!row) return missing(res);

    const names = await decorate([row], req.actor);
    const escalation = present(row, req.actor, names);

    // THE TIMELINE A CLIENT READS IS NOT THE WHOLE TIMELINE.
    //
    // The note bodies were already kept from them, and the screen was
    // right: no note text ever reached a client. The LINE still did.
    // "Pavithran V V added an internal note" told the client an internal
    // note exists, which is the one thing the frozen F2 screen says they
    // must never learn. Filtered in SQL, so the row is never selected
    // rather than selected and dropped later.
    const hideNotes = req.actor.kind !== "employee";
    const events = await q(
        `SELECT event_id, kind, actor_type, actor_id, detail, created_time
           FROM escalation_event
          WHERE escalation_id = ?
            ${hideNotes ? "AND kind <> 'note_added'" : ""}
          ORDER BY event_id`,
        [row.escalation_id]
    );

    const actorKeys = events.map((e) => e.actor_id).filter(Boolean);
    const eventNames = await namerFor([...new Set(actorKeys)]);

    const links = await q(
        `SELECT em.link_id, em.message_id, em.added_by_key, em.created_time,
                m.sender_key, m.body_text, m.created_time AS message_time,
                m.deleted_time
           FROM escalation_message em
           JOIN message m ON m.message_id = em.message_id
          WHERE em.escalation_id = ? AND em.removed_time IS NULL
          ORDER BY em.link_id`,
        [row.escalation_id]
    );
    const linkNames = await namerFor([...new Set(links.map((l) => l.sender_key))]);

    let notes = [];
    if (req.actor.kind === "employee") {
        const raw = await q(
            `SELECT note_id, emp_id, body, created_time, edited_time
               FROM escalation_note
              WHERE escalation_id = ? AND deleted_time IS NULL
              ORDER BY note_id`,
            [row.escalation_id]
        );
        const noteNames = await namerFor([...new Set(raw.map((n) => `e:${n.emp_id}`))]);
        notes = raw.map((n) => ({
            note_id: Number(n.note_id),
            body: n.body,
            author: noteNames(`e:${n.emp_id}`),
            mine: n.emp_id === req.actor.emp_id,
            created_time: n.created_time,
            edited_time: n.edited_time,
        }));
    }

    res.json({
        escalation,
        timeline: events.map((e) => ({
            event_id: Number(e.event_id),
            kind: e.kind,
            who: e.actor_id ? eventNames(e.actor_id) : "dChat",
            detail: e.detail || null,
            created_time: e.created_time,
        })),
        messages: links.map((l) => ({
            link_id: Number(l.link_id),
            message_id: Number(l.message_id),
            who: linkNames(l.sender_key),
            // A deleted message leaves the link and loses its words. The
            // escalation did not stop existing because somebody removed the
            // message that raised it.
            body: l.deleted_time ? null : l.body_text,
            deleted: Boolean(l.deleted_time),
            created_time: l.message_time,
        })),
        notes,
        can: {
            administer: isAdmin(req.actor),
            // Anything a user can create they can cancel. The person who
            // raised it may withdraw it while it is still open and nobody
            // has picked it up.
            withdraw: row.raised_by_key === conv.memberKeyOf(req.actor) && row.status === "open",
            note: req.actor.kind === "employee",
        },
    });
}));

// ── DELETE /:id ──────────────────────────────────────────────────────────
// Withdrawing one. CLAUDE.md: anything a user can create, they can edit,
// remove or cancel. The person who raised it may take it back WHILE IT IS
// STILL OPEN - once an admin has picked it up, somebody else has spent time
// on it and the record of that is not the raiser's to delete.
//
// A soft delete, so the trail survives. The timeline rows stay and remain
// append only.
router.delete("/:id", handle(async (req, res) => {
    const row = await load(req, req.params.id);
    if (!row) return missing(res);

    if (row.raised_by_key !== conv.memberKeyOf(req.actor)) {
        return res.status(403).json({ message: "Only the person who raised it can withdraw it." });
    }
    if (row.status !== "open") {
        return bad(res, "Somebody has already picked this up. Ask them to resolve it instead.");
    }

    await q(
        `UPDATE escalation SET deleted_time = NOW(3), updated_by = ?
          WHERE escalation_id = ? AND status = 'open' AND deleted_time IS NULL`,
        [conv.memberKeyOf(req.actor), row.escalation_id]
    );

    await logIt(req, row, "escalation_withdrawn", {
        minutes: minutesSince(row.raised_time),
    });

    bus.toTeam(row.team_id, "escalation:updated", {
        escalation_id: Number(row.escalation_id),
        reference: referenceOf(row.escalation_id),
        team_id: Number(row.team_id),
        status: "withdrawn",
        urgency: row.urgency,
        raised_by_key: row.raised_by_key,
    });

    res.json({ ok: true });
}));

// Everything below this line is an admin act. One middleware rather than a
// check at the top of six routes, because the seventh is the one somebody
// forgets.
function requireAdmin(req, res, next) {
    if (!isAdmin(req.actor)) {
        // 404 for a client, because the existence of the route is not their
        // business; 403 for an employee who is simply not an admin, which is
        // a thing they can usefully be told.
        if (req.actor.kind === "client") return missing(res);
        return res.status(403).json({ message: "Only a dChat admin can do that." });
    }
    next();
}

// ── POST /:id/acknowledge ────────────────────────────────────────────────
router.post("/:id/acknowledge", requireAdmin, handle(async (req, res) => {
    const row = await load(req, req.params.id);
    if (!row) return missing(res);
    if (row.status !== "open") {
        return bad(res, "That escalation has already been picked up.");
    }

    // ACKNOWLEDGING TAKES IT. "Owner: nobody yet" on an escalation somebody
    // has just picked up is a lie the screen tells about itself: the person
    // who said "I have this" is the owner until they hand it on. IFNULL, so
    // an owner set deliberately before the acknowledgement is not overwritten
    // by whoever happens to press the button.
    const takesIt = !row.owner_emp_id;

    await q(
        `UPDATE escalation
            SET status = 'acknowledged', acknowledged_by = ?, acknowledged_time = NOW(3),
                owner_emp_id = IFNULL(owner_emp_id, ?),
                owner_set_by = IFNULL(owner_set_by, ?),
                owner_set_time = IFNULL(owner_set_time, NOW(3)),
                updated_by = ?
          WHERE escalation_id = ? AND status = 'open'`,
        [req.actor.emp_id, req.actor.emp_id, req.actor.emp_id, req.actor.emp_id,
         row.escalation_id]
    );

    await note(row.escalation_id, "acknowledged", req.actor);
    // A second line, not a silent change. Every owner change is in the
    // timeline, and one that happened as a side effect of a button labelled
    // something else is the one that most needs to be.
    if (takesIt) {
        await note(row.escalation_id, "owner_set", req.actor,
            { owner: req.actor.emp_id, with_acknowledgement: true });
    }
    await logIt(req, row, "escalation_acknowledged", {
        took_ownership: takesIt,
        minutes: minutesSince(row.raised_time),
    });
    const fresh = await load(req, row.escalation_id);
    await tellThem(fresh, { team: "escalation:updated", person: "escalation:updated", email: false });

    const names = await decorate([fresh], req.actor);
    res.json({ escalation: present(fresh, req.actor, names) });
}));

// ── POST /:id/owner ──────────────────────────────────────────────────────
// Who is responsible for the fix. Only an employee may own one: an
// escalation is Dolluz work, and assigning it to the client who raised it
// would be a nonsense. They must also be in the team, because an owner who
// cannot open the conversation cannot do the thing they now own.
router.post("/:id/owner", requireAdmin, handle(async (req, res) => {
    const row = await load(req, req.params.id);
    if (!row) return missing(res);

    const empId = text(req.body?.owner_emp_id, 20);

    if (empId) {
        const inTeam = await conv.isTeamMember(row.team_id, `e:${empId}`);
        if (!inTeam) {
            return bad(res, "That person is not on this team. Add them first, then assign it.");
        }
    }

    await q(
        `UPDATE escalation
            SET owner_emp_id = ?, owner_set_by = ?, owner_set_time = NOW(3), updated_by = ?
          WHERE escalation_id = ?`,
        [empId, req.actor.emp_id, req.actor.emp_id, row.escalation_id]
    );

    // The id, not the name. A timeline row is read by people reviewing an
    // incident and it carries identifiers, never anything a person typed.
    await note(row.escalation_id, "owner_set", req.actor, { owner: empId || null });
    await logIt(req, row, "escalation_owner_set", { owner: empId || null });

    const fresh = await load(req, row.escalation_id);
    await tellThem(fresh, { team: "escalation:updated", person: "escalation:updated", email: false });

    const names = await decorate([fresh], req.actor);
    res.json({ escalation: present(fresh, req.actor, names) });
}));

// ── POST /:id/resolve ────────────────────────────────────────────────────
// The resolution note is SHARED IN THE CHAT, which is what the frozen F2
// screen's own label says, so it is posted as a system message in the
// conversation the escalation came from. That is the only thing on this
// screen a client reads, and it is why it is required: closing somebody's
// escalation without telling them what happened is closing it at them.
router.post("/:id/resolve", requireAdmin, handle(async (req, res) => {
    const row = await load(req, req.params.id);
    if (!row) return missing(res);
    if (row.status === "resolved") return bad(res, "That escalation is already resolved.");

    const resolution = text(req.body?.resolution_note, MAX_RESOLUTION);
    if (!resolution) {
        return bad(res, "Say what was done. The person who raised it reads this in the chat.");
    }

    await q(
        `UPDATE escalation
            SET status = 'resolved', resolved_by = ?, resolved_time = NOW(3),
                resolution_note = ?, updated_by = ?,
                acknowledged_by = IFNULL(acknowledged_by, ?),
                acknowledged_time = IFNULL(acknowledged_time, NOW(3))
          WHERE escalation_id = ?`,
        [req.actor.emp_id, resolution, req.actor.emp_id, req.actor.emp_id, row.escalation_id]
    );

    await note(row.escalation_id, "resolved", req.actor);

    // The system message. Posted only when the escalation came from a
    // conversation: one raised from the Escalations page has no room to post
    // it in, and inventing one would be a conversation nobody started.
    if (row.conversation_id) {
        const body = `${referenceOf(row.escalation_id)} resolved: ${resolution}`;
        const made = await q(
            `INSERT INTO message
                  (conversation_id, sender_type, kind, body_html, body_text)
             VALUES (?, 'system', 'system', ?, ?)`,
            [row.conversation_id, msg.renderBody(body), body]
        );
        await q(
            `UPDATE conversation SET last_message_id = ?, last_message_time = NOW(3)
              WHERE conversation_id = ?`,
            [made.insertId, row.conversation_id]
        );
        bus.toMembers(await msg.audienceOf(row.conversation_id), "message:new", {
            conversation_id: Number(row.conversation_id),
            message_id: Number(made.insertId),
            parent_message_id: null,
        });
    }

    await logIt(req, row, "escalation_resolved", {
        minutes: minutesSince(row.raised_time),
        told_in_chat: Boolean(row.conversation_id),
    });

    const fresh = await load(req, row.escalation_id);
    await tellThem(fresh, { team: "escalation:updated", person: "escalation:updated", email: false });

    const names = await decorate([fresh], req.actor);
    res.json({ escalation: present(fresh, req.actor, names) });
}));

// ── POST /:id/reopen ─────────────────────────────────────────────────────
// "Reopen later" on the frozen screen. The resolution note and the two
// timestamps are cleared, because leaving them would make every figure on
// the command centre count a resolution that was taken back.
router.post("/:id/reopen", requireAdmin, handle(async (req, res) => {
    const row = await load(req, req.params.id);
    if (!row) return missing(res);
    if (row.status !== "resolved") return bad(res, "That escalation is not resolved.");

    await q(
        `UPDATE escalation
            SET status = 'open', resolved_by = NULL, resolved_time = NULL,
                acknowledged_by = NULL, acknowledged_time = NULL,
                resolution_note = NULL,
                reopened_count = reopened_count + 1, updated_by = ?
          WHERE escalation_id = ?`,
        [req.actor.emp_id, row.escalation_id]
    );

    await note(row.escalation_id, "reopened", req.actor);
    await logIt(req, row, "escalation_reopened", {
        times: Number(row.reopened_count || 0) + 1,
    });
    const fresh = await load(req, row.escalation_id);
    await tellThem(fresh, { team: "escalation:updated", person: "escalation:updated", email: true });

    const names = await decorate([fresh], req.actor);
    res.json({ escalation: present(fresh, req.actor, names) });
}));

// ── Internal notes ───────────────────────────────────────────────────────
// Admins only, and the client never learns one exists. Not append only,
// because a note is something a person wrote and CLAUDE.md says anything a
// user can create they can edit or remove.
router.post("/:id/notes", requireAdmin, handle(async (req, res) => {
    const row = await load(req, req.params.id);
    if (!row) return missing(res);

    const body = text(req.body?.body, MAX_NOTE);
    if (!body) return bad(res, `Write the note, in up to ${MAX_NOTE} characters.`);

    const made = await q(
        `INSERT INTO escalation_note (escalation_id, emp_id, body) VALUES (?, ?, ?)`,
        [row.escalation_id, req.actor.emp_id, body]
    );

    // The timeline records that a note was added and NOT what it said. The
    // detail column is read by people reviewing an incident and it carries
    // identifiers and counts, never anything a person typed.
    await note(row.escalation_id, "note_added", req.actor, { note_id: Number(made.insertId) });
    // That one was written, never what it says.
    await logIt(req, row, "escalation_note_added", { note_id: Number(made.insertId) });

    res.status(201).json({
        note: {
            note_id: Number(made.insertId),
            body,
            author: req.actor.name,
            mine: true,
            created_time: new Date(),
            edited_time: null,
        },
    });
}));

router.patch("/:id/notes/:noteId", requireAdmin, handle(async (req, res) => {
    const row = await load(req, req.params.id);
    if (!row) return missing(res);

    const body = text(req.body?.body, MAX_NOTE);
    if (!body) return bad(res, `Write the note, in up to ${MAX_NOTE} characters.`);

    // Their own note. One admin rewriting another's note would make the
    // name on it a lie.
    const done = await q(
        `UPDATE escalation_note
            SET body = ?, edited_time = NOW(3)
          WHERE note_id = ? AND escalation_id = ? AND emp_id = ? AND deleted_time IS NULL`,
        [body, Number(req.params.noteId), row.escalation_id, req.actor.emp_id]
    );
    if (!Number(done.affectedRows)) return bad(res, "That note is not yours to change.");

    res.json({ note_id: Number(req.params.noteId), body });
}));

router.delete("/:id/notes/:noteId", requireAdmin, handle(async (req, res) => {
    const row = await load(req, req.params.id);
    if (!row) return missing(res);

    const done = await q(
        `UPDATE escalation_note
            SET deleted_by = ?, deleted_time = NOW(3)
          WHERE note_id = ? AND escalation_id = ? AND emp_id = ? AND deleted_time IS NULL`,
        [req.actor.emp_id, Number(req.params.noteId), row.escalation_id, req.actor.emp_id]
    );
    if (!Number(done.affectedRows)) return bad(res, "That note is not yours to remove.");

    res.json({ ok: true });
}));

// ── Linked messages ──────────────────────────────────────────────────────
// "Share to escalation". The message is checked through the message wall,
// so somebody can only attach a message they can already read, and it must
// be in the same team as the escalation: attaching a message from another
// client's room would carry it across the wall in one move.
router.post("/:id/messages", handle(async (req, res) => {
    const row = await load(req, req.params.id);
    if (!row) return missing(res);

    const found = await msg.loadMessage(req.body?.message_id, req.actor, req.teams);
    if (!found) return bad(res, "That message was not found.");
    if (Number(found.conversation.team_id) !== Number(row.team_id)) {
        return bad(res, "That message is in a different team.");
    }

    await q(
        `INSERT INTO escalation_message (escalation_id, message_id, added_by_key)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE removed_by = NULL, removed_time = NULL`,
        [row.escalation_id, Number(found.message.message_id), conv.memberKeyOf(req.actor)]
    );

    await note(row.escalation_id, "message_linked", req.actor, {
        message_id: Number(found.message.message_id),
    });

    res.status(201).json({ ok: true });
}));

router.delete("/:id/messages/:linkId", handle(async (req, res) => {
    const row = await load(req, req.params.id);
    if (!row) return missing(res);

    const me = conv.memberKeyOf(req.actor);
    const done = await q(
        `UPDATE escalation_message
            SET removed_by = ?, removed_time = NOW(3)
          WHERE link_id = ? AND escalation_id = ? AND removed_time IS NULL
            AND (added_by_key = ? OR ? = 1)`,
        [me, Number(req.params.linkId), row.escalation_id, me, isAdmin(req.actor) ? 1 : 0]
    );
    if (!Number(done.affectedRows)) return bad(res, "That link is not yours to remove.");

    res.json({ ok: true });
}));

// ── POST /:id/seen ───────────────────────────────────────────────────────
// The stamp moves when somebody LOOKS, never when a tab opens. Same
// decision as the dAdmin invites badge.
router.post("/:id/seen", handle(async (req, res) => {
    const row = await load(req, req.params.id);
    if (!row) return missing(res);

    await q(
        `INSERT INTO escalation_seen (escalation_id, member_key)
         VALUES (?, ?)
         ON DUPLICATE KEY UPDATE seen_time = NOW(3)`,
        [row.escalation_id, conv.memberKeyOf(req.actor)]
    );
    res.json({ ok: true });
}));

module.exports = router;
module.exports.referenceOf = referenceOf;
module.exports.visibility = visibility;
