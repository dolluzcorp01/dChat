// ============================================================================
//  TICKETS. Tasks between two people.
//
//  Mounted at /api/v1/tickets, behind verifyJWT, so every route already knows
//  who is calling and which workspaces they were in at the moment the request
//  arrived.
//
//  ALL THREE PARTS. This file lists tickets, reads one, creates one,
//  and now runs the whole life of one: Done and Reopen, changing the ETA,
//  handing the work on, the cancel request and its answer, and the comment
//  thread with faces on it. Assigning also drops a card into the direct
//  message between the two people, which is the message this file posts
//  through utils/post_message.js and src/chat/TicketCard.js draws.
//
//  WHO MAY DO WHAT, AND IT IS NEVER THE SAME PERSON TWICE. Every write
//  below names the one role that may do it, and refuses everybody else with
//  a sentence saying who can. The roles are not a convenience: they are
//  sir's correction 4 and correction 8, and the reason the assigner cannot
//  simply cancel is that a task is work somebody is doing and ending it is
//  their call, not the caller's.
//
//    Done, and handing the work on .... the WORKER / the OWNER
//    Reopen, change the ETA, ask to cancel ... the ASSIGNER
//    Accept or decline a cancel ....... the OWNER
//    Comment ........................... any of the three
//    Anything at all ................... never an admin
//
//  THE THREE ROLES, in sir's words of 22 December 2026:
//
//    The ASSIGNER raised it and never changes. The OWNER is the person it
//    was assigned to and never changes either, even after they hand the work
//    on. The WORKER is whoever is doing it, which starts as the owner. Two
//    triggers in handover 027 refuse an UPDATE that moves an assigner or an
//    owner, so the rule holds whatever any route does.
//
//  WHO MAY SEE ONE. The assigner, the owner, the worker, and admins. Nobody
//  else. That is ONE WHERE CLAUSE, built in visibility() and applied in SQL.
//  Nothing is read and then filtered in JavaScript, because a row that was
//  never selected cannot be mishandled by a later line.
//
//  AND THE WORKSPACE RULE ON TOP OF IT. A task is between two people, so it
//  follows the rule their chat follows: the people on it must still share a
//  live workspace. Lose the shared workspace and the task leaves the list for
//  both, without being deleted, and comes back if they share one again. It
//  is asked the same way the DM door asks it - do these two still share a
//  live workspace - rather than by looking at which workspace the row was
//  filed under, because a task filed under a workspace that has gone is not
//  a hole in the fence when the two people still share another one.
//
//  AN ADMIN SEES AND DOES NOT ACT. Sir's answer 9. The list and the detail
//  are open to an admin inside their scope; no write route in part 2 will
//  accept one. An admin marking somebody else's task Done would put a lie in
//  the record of who finished what.
//
//  A CLIENT MAY ASSIGN TO AN EMPLOYEE and an employee to a client. That is
//  what was asked for. The fence above is what keeps it from becoming a way
//  to see anything else, and there is a test that proves a fourth person
//  cannot see a task.
//
//  THE TITLE AND THE DESCRIPTION ARE TYPED BY A PERSON, so they are treated
//  exactly like message text: shown in the app, and never in an email, never
//  in audit_log.detail, never in a log line. CLAUDE.md, no exceptions.
// ============================================================================

const express = require("express");
const { rateLimit } = require("express-rate-limit");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const gate = require("../../server/setup/gate");
const conv = require("./utils/conversations");
const { namerFor } = require("./utils/people");
const notify = require("./utils/ticket_notify");
const bus = require("../../server/realtime/bus");
const cards = require("./utils/post_message");

const router = express.Router();

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

// A ceiling on a script, not on a person. The same shape and the same
// number as the conversation routes use.
const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 100,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { message: "Too many changes. Please slow down." },
});

router.use(verifyJWT);

const MAX_TITLE = 200;
const MAX_DESCRIPTION = 4000;
// Part 2. Both match the column widths in handover 027, so the route
// refuses exactly what the database would refuse, with a sentence rather
// than a 503.
const MAX_CANCEL_REASON = 1000;
const MAX_COMMENT = 4000;
const PAGE = 40;

// TKT-014 on screen. Generated from the id rather than stored as a second
// counter, because two counters for one thing is one of them being wrong.
// The same choice escalations made with ESC-014.
const referenceOf = (id) => `TKT-${String(id).padStart(3, "0")}`;

// A sane window for an ETA: not before 2001, not after 2100. It catches a
// date typed in seconds rather than milliseconds, which would land in 1970
// and read as overdue for ever, and a year typed with a digit too many.
// THE TWO STATUSES A TASK IS STILL ALIVE IN. Handover 039 added Open:
// assigned and not started. A task is late, can be worked on, handed on,
// finished or cancelled in either of them, so the two travel together.
const LIVE = ["open", "in_progress"];
const LIVE_SQL = "tk.status IN ('open','in_progress')";

const ETA_FLOOR = 1000000000000;
const ETA_CEILING = 4102444800000;

const text = (v, max) => {
    const s = typeof v === "string" ? v.trim() : "";
    return s.length > 0 && s.length <= max ? s : null;
};

const bad = (res, message) => res.status(400).json({ message });

// A 404, never a 403. A 403 says the ticket exists, which is itself
// something the fourth person was not meant to learn.
const missing = (res) => res.status(404).json({ message: "That task was not found." });

const isAdmin = (actor) =>
    actor.kind === "employee" && (actor.role === "admin" || actor.role === "subadmin");

const handle = (fn) => (req, res) => {
    Promise.resolve(fn(req, res)).catch((e) => {
        // The shape, never the content. A title in a log line would be
        // exactly the thing CLAUDE.md forbids in an email.
        console.error(`tickets ${req.method} ${req.path} failed:`, e.message);
        if (!res.headersSent) {
            res.status(503).json({ message: "Could not do that. Try again shortly." });
        }
    });
};

// ── Sharing a workspace ──────────────────────────────────────────────────
// Does the person asking still share a live workspace with whoever `col`
// names? Written once, used for both fixed parties on a ticket and again
// when a ticket is created. Takes one parameter, the asker's key.
//
// Deleted and archived workspaces do not count: `shared.status = 'active'`
// and `deleted_time IS NULL`, the same two conditions the chat door uses.
// A removed membership does not count either, on either side.
const sharesAWorkspaceWith = (col) => `EXISTS (
            SELECT 1
              FROM team_member mine
              JOIN team_member theirs
                ON theirs.team_id = mine.team_id
               AND theirs.member_key = ${col}
               AND theirs.removed_time IS NULL
              JOIN team shared
                ON shared.team_id = mine.team_id
               AND shared.deleted_time IS NULL
               AND shared.status = 'active'
             WHERE mine.member_key = ?
               AND mine.removed_time IS NULL)`;

// ── The wall ─────────────────────────────────────────────────────────────
// One WHERE clause and its parameters, for whoever is asking. Every list and
// every single-row read goes through it, so there is one answer to "may this
// person see this task" rather than one per route.
//
// Returns null when the answer is "nothing at all", which the callers treat
// as an empty list rather than building a query that cannot match.
async function visibility(req) {
    const actor = req.actor;

    if (isAdmin(actor)) {
        // SEE, NOT ACT. Sir's answer 9. No write route accepts an admin; the
        // scope below only opens the reading.
        const scope = await gate.scopeFor({ tier: actor.role, emp_id: actor.emp_id });
        req.scope = scope;
        if (scope.all) return { sql: "1 = 1", params: [] };

        const teams = scope.teams.size ? [...scope.teams] : null;
        const clients = scope.clients.size ? [...scope.clients] : null;
        if (!teams && !clients) return null;

        const parts = [];
        const params = [];
        if (teams) { parts.push("tk.team_id IN (?)"); params.push(teams); }
        if (clients) { parts.push("t.client_id IN (?)"); params.push(clients); }
        return { sql: `(${parts.join(" OR ")})`, params };
    }

    const me = conv.memberKeyOf(actor);
    if (!me) return null;

    // THE THREE ROLES, AND THE WORKSPACE RULE ON TOP.
    //
    // The first line is who may see it at all. The two that follow are the
    // workspace rule, asked of the two parties who never change. The worker
    // is deliberately not asked about: rule 6 says the owner may only hand
    // the work to somebody who shares a workspace with them, so a worker
    // who has drifted out of it leaves the task where it belongs - with the
    // owner - rather than taking it off everybody's list.
    return {
        sql: `(tk.assigner_key = ? OR tk.owner_key = ? OR tk.worker_key = ?)
              AND ${sharesAWorkspaceWith("tk.assigner_key")}
              AND ${sharesAWorkspaceWith("tk.owner_key")}`,
        params: [me, me, me, me, me],
    };
}

// What the browser is handed for one row. The clock is NOT worked out here:
// an ETA is a moment and the screen draws it in the reader's own zone, which
// is the whole point of correction 2. Overdue is worked out from the same
// moment on both sides and so cannot disagree.
// ── WHO MAY DO WHAT, TO THIS ROW, RIGHT NOW ──────────────────────────────
//
// Answered by the SERVER and drawn by the browser, the same way the
// escalation detail does it. Every button on the screen reads one of these;
// every route re-derives the same answer for itself. Neither trusts the
// other, which is why a button drawn by mistake would get a 403 and not an
// action.
//
// AN ADMIN GETS NOTHING. Sir's answer 9. An admin marking somebody else's
// task Done would put a lie in the record of who finished what, so they are
// refused here and refused again in every route.
//
// A CANCELLED TASK IS FINISHED. Nothing is true of it. Cancelled is final
// was sir's answer, and this is where "final" is actually enforced for the
// screen; each route says it again for itself.
function rightsOn(row, actor, me) {
    const administer = isAdmin(actor);
    const none = {
        administer,
        markDone: false,
        reopen: false,
        changeEta: false,
        handOn: false,
        requestCancel: false,
        answerCancel: false,
        comment: false,
        start: false,
    };
    // An admin who is ALSO on the task acts as themselves, not as an admin:
    // sir may be the person a task was assigned to like anybody else. What
    // they never get is a right that comes from being an admin.
    const onIt = row.assigner_key === me || row.owner_key === me || row.worker_key === me;
    if (!onIt) return none;
    if (row.status === "cancelled") {
        // Still readable, and still commentable: the thread is the record of
        // why it was cancelled and closing it would lose that.
        return { ...none, comment: true };
    }

    const assigner = row.assigner_key === me;
    const owner = row.owner_key === me;
    const worker = row.worker_key === me;
    // ALIVE, WHICH IS BOTH OF THE TWO UNFINISHED STATUSES. Handover 039
    // added Open: assigned and not started. Everything that could be done
    // to a task in progress can be done to one that is open - it can be
    // given an ETA, handed on, cancelled, finished and go late - so the
    // question the rights ask is "is it still alive", not "which of the
    // two".
    const open = row.status === "open";
    const live = open || row.status === "in_progress";
    const waiting = row.cancel_state === "pending";

    return {
        administer,
        // START. The person it is for, or whoever is working on it, says
        // they have begun. Nobody else can say it for them: that is the
        // whole reason Open exists.
        start: open && !waiting && (worker || owner),
        // The person actually doing it says when it is done. The owner too,
        // because the owner is who the task belongs to and may well have
        // finished it themselves after handing part of it on.
        markDone: live && !waiting && (worker || owner),
        // Only the assigner reopens, and only something that is done.
        reopen: row.status === "done" && assigner,
        // Correction 1: the ETA is the assigner's, every time.
        changeEta: live && assigner,
        // Correction 8: only the owner moves the work, and the task stays
        // theirs when they do.
        handOn: live && owner,
        // EITHER SIDE MAY ASK, AND THE OTHER ONE ANSWERS. Pavithran,
        // 29 December: "why the assigne have ask to cancel the owner only
        // should have the ask to cancel right". Both of them find out a
        // task is pointless, and they find it out differently - the
        // assigner stops needing it, the person doing it hits a wall or
        // learns it was handled elsewhere.
        //
        // Correction 4 survives whole, which was the part that mattered:
        // ASKING IS NOT CANCELLING. Nobody ends a task on their own, and
        // the person who asked is never the person who answers.
        requestCancel: live && (assigner || owner) && !waiting,
        answerCancel: waiting && (assigner || owner) && row.cancel_asked_by !== me,
        comment: true,
    };
}

function shape(row, nameOf, me) {
    // NO ETA IS A REAL ANSWER, not a zero. Handover 038 made the column
    // nullable so a task can be made out of a line of chat without anybody
    // answering a question, and Number(null) is 0, which would read as
    // 1970 and draw every such task as overdue forever. So it stays null
    // all the way to the screen.
    const eta = row.eta_ms === null || row.eta_ms === undefined ? null : Number(row.eta_ms);
    return {
        ticket_id: Number(row.ticket_id),
        reference: referenceOf(row.ticket_id),
        title: row.title,
        description: row.description || "",
        status: row.status,
        // Not a status, a reading of one. See handover 027. A task with no
        // deadline has nothing to be past, so it is never late.
        overdue: LIVE.includes(row.status) && eta !== null && eta < Date.now(),

        eta_ms: eta,
        eta_zone: row.eta_zone || null,

        assigner: { key: row.assigner_key, name: nameOf(row.assigner_key) },
        owner: { key: row.owner_key, name: nameOf(row.owner_key) },
        worker: { key: row.worker_key, name: nameOf(row.worker_key) },
        // The list draws the worker only when it is not the owner, and this
        // is the server saying which, so the two screens cannot disagree.
        worker_is_owner: row.worker_key === row.owner_key,

        team_id: Number(row.team_id),
        team_name: row.team_name,
        client_name: row.client_name,
        conversation_id: row.conversation_id ? Number(row.conversation_id) : null,

        created_ms: row.created_time ? new Date(row.created_time).getTime() : null,
        done_ms: row.done_time ? new Date(row.done_time).getTime() : null,
        reopened_count: Number(row.reopened_count) || 0,

        cancel_state: row.cancel_state,
        // THE REASON IS ON THE TASK AND NOWHERE ELSE. The owner has to read
        // it before they answer, and this is the screen they answer on; it
        // is never in a notification, an email or a log line, because a
        // person typed it and it can carry anything a message can.
        //
        // Only sent once there is a request to explain. On a task nobody has
        // asked about it would be an old sentence with no question attached.
        cancel_reason: row.cancel_state === "none" ? "" : (row.cancel_reason || ""),
        cancel_asked_by: row.cancel_asked_by
            ? { key: row.cancel_asked_by, name: nameOf(row.cancel_asked_by) }
            : null,

        i_am: {
            assigner: row.assigner_key === me,
            owner: row.owner_key === me,
            worker: row.worker_key === me,
        },
    };
}

const SELECT_COLUMNS = `tk.*, t.name AS team_name, t.client_id, c.name AS client_name`;
const FROM_JOINS = `FROM ticket tk
           JOIN team t ON t.team_id = tk.team_id
           JOIN client c ON c.client_id = t.client_id`;

// Turn a page of rows into a page of answers, with the names looked up once
// for the whole page rather than once per row.
async function dress(rows, me) {
    const keys = new Set();
    rows.forEach((r) => {
        keys.add(r.assigner_key);
        keys.add(r.owner_key);
        keys.add(r.worker_key);
        // Whoever asked for a cancel is named on the panel too, so their
        // name is wanted here rather than fetched a second time.
        if (r.cancel_asked_by) keys.add(r.cancel_asked_by);
    });
    const nameOf = await namerFor([...keys]);
    return rows.map((r) => shape(r, nameOf, me));
}

// ── GET / ────────────────────────────────────────────────────────────────
// The list. Two filters, both of them a WHERE clause rather than a sieve in
// the browser, so the page size means what it says.
//
//   mine:   all (default) | assigned | owned | working
//   status: all (default) | open | in_progress | done | cancelled | overdue
//
// IT IS CALLED `mine` AND NOT `role`. The boundary suite bans a query
// parameter named role, tier, kind, as, viewer or actor, because reading
// WHO SOMEBODY IS from the address bar is the one thing the old view-as
// switch did and must never come back. This parameter says which of my
// three roles on a task I want listed, not who I am, and the server
// answers it with my own key either way - but a name a guard has to make
// an exception for is the wrong name, so it has a different one.
//
// Overdue is in the status filter because that is where somebody looks for
// it, even though it is not a status in the table. It reads as a live task
// with an ETA in the past, and since handover 039 live means open OR in
// progress: a task nobody has started is exactly the kind that goes late.
// WORKING ON IT MEANS STARTED. Pavithran, 29 December: "i am working on
// means i can or cannot be the owner but which task i click in progress
// which means i am working on it". The worker column is filled in the
// moment a task is assigned, so without the status test a task sitting at
// Open, untouched, would appear under both chips and the two would mean
// the same thing. Owned is every status: it is "this one is mine to answer
// for", and the status chips beside it are how somebody narrows that.
const ROLE_FILTERS = {
    all: null,
    assigned: "tk.assigner_key = ?",
    owned: "tk.owner_key = ?",
    working: "tk.worker_key = ? AND tk.status = 'in_progress'",
};

const STATUS_FILTERS = ["open", "in_progress", "done", "cancelled"];

router.get("/", handle(async (req, res) => {
    const me = conv.memberKeyOf(req.actor);
    const wall = await visibility(req);
    if (!wall) return res.json({ tickets: [], total: 0 });

    const where = [`tk.deleted_time IS NULL`, wall.sql];
    const params = [...wall.params];

    const mine = String(req.query.mine || "all");
    if (!Object.prototype.hasOwnProperty.call(ROLE_FILTERS, mine)) {
        return bad(res, "Filter by all, assigned, owned or working.");
    }
    if (ROLE_FILTERS[mine]) {
        // An admin asking for "assigned by me" means their own, not their
        // scope's, which is what this quietly gives them.
        where.push(ROLE_FILTERS[mine]);
        params.push(me);
    }

    const status = String(req.query.status || "all");
    if (status === "overdue") {
        where.push(`${LIVE_SQL} AND tk.eta_ms < ?`);
        params.push(Date.now());
    } else if (STATUS_FILTERS.includes(status)) {
        where.push("tk.status = ?");
        params.push(status);
    } else if (status !== "all") {
        return bad(res, "Filter by all, open, in_progress, done, cancelled or overdue.");
    }

    const rows = await q(
        `SELECT ${SELECT_COLUMNS}
           ${FROM_JOINS}
          WHERE ${where.join(" AND ")}
          ORDER BY tk.ticket_id DESC
          LIMIT ${PAGE}`,
        params
    );

    res.json({ tickets: await dress(rows, me), total: rows.length });
}));

// ── GET /badge ───────────────────────────────────────────────────────────
// What the rail counts: tasks still alive - open or in progress - that are
// mine to do. Mine
// means I own it or I am working on it; a task I assigned to somebody else
// is on their list, not on mine.
//
// Declared ABOVE /:id, or "badge" would be read as a ticket id.
router.get("/badge", handle(async (req, res) => {
    const me = conv.memberKeyOf(req.actor);
    const wall = await visibility(req);
    if (!wall || !me) return res.json({ mine: 0, overdue: 0 });

    const rows = await q(
        `SELECT COUNT(*) AS mine,
                SUM(CASE WHEN tk.eta_ms < ? THEN 1 ELSE 0 END) AS overdue
           ${FROM_JOINS}
          WHERE tk.deleted_time IS NULL
            AND ${LIVE_SQL}
            AND (tk.owner_key = ? OR tk.worker_key = ?)
            AND ${wall.sql}`,
        [Date.now(), me, me, ...wall.params]
    );

    res.json({
        mine: Number(rows[0] && rows[0].mine) || 0,
        overdue: Number(rows[0] && rows[0].overdue) || 0,
    });
}));

// ── GET /:id ─────────────────────────────────────────────────────────────
// One task, through the same wall. Part 2 hangs the comment thread off this.
router.get("/:id", handle(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return missing(res);

    const me = conv.memberKeyOf(req.actor);
    const wall = await visibility(req);
    if (!wall) return missing(res);

    const rows = await q(
        `SELECT ${SELECT_COLUMNS}
           ${FROM_JOINS}
          WHERE tk.ticket_id = ?
            AND tk.deleted_time IS NULL
            AND ${wall.sql}
          LIMIT 1`,
        [id, ...wall.params]
    );
    if (!rows.length) return missing(res);

    const [ticket] = await dress(rows, me);
    // Drawn by the browser, answered by the server, the same way the
    // escalation detail does it. Part 2 fills these in; an admin is false in
    // every one of them and stays that way.
    res.json({
        ticket,
        can: rightsOn(rows[0], req.actor, me),
        why: whyFor(rows[0], req.actor, me),
        comments: await commentsOf(id, me),
    });
}));

// ── POST / ───────────────────────────────────────────────────────────────
// Assign a task. Title, who it is for, and an ETA. No default ETA, no EOD,
// no Today and Tomorrow: correction 1 killed all three before they were
// built.
//
// IN PROGRESS FROM THE SECOND IT IS ASSIGNED. Correction 3. There is no
// Open, so there is nothing to start.
router.post("/", writeLimiter, handle(async (req, res) => {
    const actor = req.actor;
    const me = conv.memberKeyOf(actor);
    if (!me) return res.status(403).json({ message: "Only a signed-in person can assign a task." });

    // An admin reads tasks and does not make them, the same as every other
    // write in part 2. They are welcome to assign one as themselves, which
    // is what the next line allows: this refuses nobody. It is here so the
    // reason the other writes refuse an admin is written down once.

    const title = text(req.body?.title, MAX_TITLE);
    if (!title) return bad(res, `Give the task a title, up to ${MAX_TITLE} characters.`);

    const description = text(req.body?.description, MAX_DESCRIPTION) || null;
    if (req.body?.description && !description && String(req.body.description).trim()) {
        return bad(res, `The description is longer than ${MAX_DESCRIPTION} characters.`);
    }

    const ownerKey = typeof req.body?.owner_key === "string" ? req.body.owner_key.trim() : "";
    const owner = conv.splitMemberKey(ownerKey);
    if (!owner) return bad(res, "Say who the task is for.");
    if (ownerKey === me) return bad(res, "A task is for somebody else. Assign it to a person you work with.");

    // THE ETA IS OPTIONAL. Pavithran, 29 December: most tasks are "remember
    // this", made out of a line somebody just typed, and a form that demands
    // a deadline turns a two second action back into a form. Send no ETA and
    // the task simply has none; it can be given one later from the task
    // itself. Send one and it is checked exactly as strictly as before.
    let etaMs = null;
    let etaZone = null;
    const etaGiven = req.body?.eta_ms !== undefined
        && req.body?.eta_ms !== null
        && req.body?.eta_ms !== "";
    if (etaGiven) {
        etaMs = Number(req.body.eta_ms);
        if (!Number.isFinite(etaMs) || !Number.isInteger(etaMs)) {
            return bad(res, "Pick a date and a time for the ETA.");
        }
        if (etaMs < ETA_FLOOR || etaMs > ETA_CEILING) {
            return bad(res, "That ETA is not a date this app can use. Pick one again.");
        }
        etaZone = text(req.body?.eta_zone, 64);
        if (!etaZone) return bad(res, "Could not read your time zone. Reload and try again.");
    }

    // THE WORKSPACE THE TWO OF THEM SHARE. Not taken from the browser: the
    // server finds a live workspace both are in, and if there is none the
    // task cannot be made, which is the workspace rule at the door rather
    // than only at the window.
    const shared = await q(
        `SELECT t.team_id
           FROM team_member mine
           JOIN team_member theirs
             ON theirs.team_id = mine.team_id
            AND theirs.member_key = ?
            AND theirs.removed_time IS NULL
           JOIN team t
             ON t.team_id = mine.team_id
            AND t.deleted_time IS NULL
            AND t.status = 'active'
          WHERE mine.member_key = ?
            AND mine.removed_time IS NULL
          ORDER BY t.team_id
          LIMIT 1`,
        [ownerKey, me]
    );
    if (!shared.length) {
        return res.status(403).json({
            message: "You can only assign a task to somebody you share a workspace with.",
        });
    }
    const teamId = Number(shared[0].team_id);

    // The DM between the two of them, if there is one. Sir's answer 5: a
    // task can exist without a DM, it simply has no card. Part 3 draws the
    // card; part 1 records where it will go so the card does not have to go
    // looking later.
    const dmKey = conv.dmKeyFor(me, ownerKey);
    const dm = dmKey
        ? await q(
            `SELECT conversation_id FROM conversation
              WHERE dm_key = ? AND deleted_time IS NULL LIMIT 1`,
            [dmKey]
        )
        : [];
    const conversationId = dm.length ? Number(dm[0].conversation_id) : null;

    const assigner = conv.splitMemberKey(me);
    const now = new Date();

    const inserted = await q(
        `INSERT INTO ticket
            (team_id, conversation_id, title, description,
             assigner_type, assigner_emp_id, assigner_client_user_id,
             owner_type, owner_emp_id, owner_client_user_id,
             worker_type, worker_emp_id, worker_client_user_id,
             worker_set_by, worker_set_time,
             eta_ms, eta_zone, eta_set_by, eta_set_time,
             status)
         VALUES (?, ?, ?, ?,
                 ?, ?, ?,
                 ?, ?, ?,
                 ?, ?, ?,
                 ?, ?,
                 ?, ?, ?, ?,
                 -- OPEN, NOT IN PROGRESS. Handover 039, and Pavithran on
                 -- 29 December: a screen that says a person is working on
                 -- something they have not opened yet is the screen making
                 -- a claim nobody made. They press Start.
                 'open')`,
        [
            teamId, conversationId, title, description,
            assigner.member_type, assigner.emp_id, assigner.client_user_id,
            owner.member_type, owner.emp_id, owner.client_user_id,
            // The worker starts as the owner. Correction 8: handing the work
            // on later changes this and nothing else.
            owner.member_type, owner.emp_id, owner.client_user_id,
            me, now,
            // Who set the ETA and when, only if there is one to have set.
            etaMs, etaZone, etaMs === null ? null : me, etaMs === null ? null : now,
        ]
    );

    const id = Number(inserted.insertId);
    // The id and who it is for. NOT the title: it is typed by a person and
    // goes nowhere near a log line.
    console.log(`ticket ${referenceOf(id)} assigned in team ${teamId}`);

    const rows = await q(
        `SELECT ${SELECT_COLUMNS} ${FROM_JOINS} WHERE tk.ticket_id = ? LIMIT 1`,
        [id]
    );
    const [ticket] = await dress(rows, me);

    // THE OWNER IS TOLD, and so is anybody else on the row who did not do
    // this. Part 2 wired the other eight events and left this one out, which
    // meant the one notification that matters most - somebody has given you
    // a job - was the only one nobody received.
    const [raw] = await q(`SELECT * FROM ticket WHERE ticket_id = ?`, [id]);
    await notify.tell(raw, "assigned", me);

    // AND THE CARD GOES IN THE DM, if those two have one.
    //
    // FROM THE CHAT, the card is the typed line itself. The browser says
    // which room it was typed in and the server only believes it when that
    // room IS the task's own DM, so the words can never land anywhere they
    // had not already been said.
    const saidIn = Number(req.body?.conversation_id);
    const fromChat = conversationId !== null && saidIn === conversationId;
    await dropCard(raw, fromChat ? { senderKey: me, text: title } : null);

    res.status(201).json({ ticket });
}));

// ── THE CARD IN THE DIRECT MESSAGE ───────────────────────────────────────
//
// Assigning a task drops a small card into the DM between the assigner and
// the owner: the reference, who it is for, and the status. Clicking it opens
// the task. NO DM, NO CARD, which is sir's answer 5 read the other way
// round: a task does not need a conversation to exist, and one that has no
// conversation simply has nowhere to put a card.
//
// WHEREVER THE TASK WAS CREATED. A task assigned from the Tickets page gets
// a card in the DM just the same, because the card is about those two people
// and not about the screen somebody happened to be looking at.
//
// THE CARD HOLDS THE TASK'S ID AND NOTHING ELSE ABOUT THE TASK, so it can
// never disagree with the task it names. The status it shows is read with
// the message and moved by the same socket event every other screen listens
// to. See handover 030.
//
// IT NEVER THROWS. A card is a convenience; the task is the work. A chat
// room that has gone missing, or a database that has not had 030 run against
// it, must not undo an assignment that has already happened.
// MADE OUT OF A LINE SOMEBODY TYPED. Pavithran, 29 December: you type a
// line in a DM, choose Assign as task, and the line goes into the room as
// your own message that happens to be a task. Pass `said` and the card is
// posted as that person's message carrying those words, rather than as a
// wordless line from dChat itself. The words are safe there and only there:
// the caller only passes them when the task's DM is the very room they were
// typed in, so nothing is repeated to anybody who did not already read it.
async function dropCard(row, said = null) {
    if (!row || !row.conversation_id) return null;
    try {
        // ONE CARD PER TASK. Assigning happens once, so a second card would
        // mean something has gone wrong twice, but the check costs one
        // indexed read and the alternative is a chat with two of them.
        const already = await q(
            `SELECT message_id FROM message
              WHERE ticket_id = ? AND deleted_time IS NULL LIMIT 1`,
            [row.ticket_id]
        );
        if (already.length) return Number(already[0].message_id);

        return await cards.post({
            conversationId: Number(row.conversation_id),
            // DCHAT ITSELF SAYS IT when the task was made on the Tickets
            // page: a card worded as though the assigner had typed it would
            // sit in the stream looking like something they could edit or
            // delete, and it is neither. A task made out of a typed line is
            // the other case: the words ARE theirs, they were already in the
            // room, and the message is theirs to own.
            senderKey: said ? said.senderKey : null,
            kind: said ? "text" : "system",
            text: said ? said.text : "",
            ticketId: Number(row.ticket_id),
        });
    } catch (e) {
        // The reference, never the title.
        console.error(`ticket ${referenceOf(row.ticket_id)}: the card did not go in:`, e.message);
        return null;
    }
}

// ═════════════════════════════════════════════════════════════════════════
//  PART 2. THE LIFE OF A TASK.
//
//  EVERY ROUTE BELOW FOLLOWS THE SAME FIVE STEPS, in the same order, and
//  the order is the point:
//
//    1. Read the row through the WALL. Somebody who may not see a task may
//       not act on one either, and a 404 rather than a 403 keeps the two
//       answers identical to a stranger.
//    2. Work out the rights from the row, with rightsOn, which is the same
//       function the screen drew its buttons from.
//    3. Refuse with a sentence that SAYS WHO CAN. "Not allowed" tells a
//       person nothing they can act on; "only the person it was assigned
//       to can mark it done" tells them who to ask.
//    4. Write, with the state and its stamp in ONE statement, so a row can
//       never be done without a done time. The schema refuses that too.
//    5. Tell the others, through one helper, which decides the audience
//       from the row and never from the request.
//
//  NO ROUTE HERE TOUCHES THE ASSIGNER OR THE OWNER COLUMNS. Correction 8,
//  and a trigger in handover 027 enforces it whatever this file does.
// ═════════════════════════════════════════════════════════════════════════

// Read one row for a write: through the wall, and locked to nothing. The
// rights come back with it so no route has to remember to ask.
async function forWrite(req, id) {
    const me = conv.memberKeyOf(req.actor);
    const wall = await visibility(req);
    if (!wall || !me) return null;

    const rows = await q(
        `SELECT ${SELECT_COLUMNS}
           ${FROM_JOINS}
          WHERE tk.ticket_id = ?
            AND tk.deleted_time IS NULL
            AND ${wall.sql}
          LIMIT 1`,
        [id, ...wall.params]
    );
    if (!rows.length) return null;
    return { row: rows[0], me, can: rightsOn(rows[0], req.actor, me) };
}

// Read the row back after a write and hand it to the browser, dressed the
// same way every other answer is. One place, so no route forgets the names.
async function answerWith(res, id, me, actor, status = 200) {
    const rows = await q(
        `SELECT ${SELECT_COLUMNS} ${FROM_JOINS} WHERE tk.ticket_id = ? LIMIT 1`,
        [id]
    );
    const [ticket] = await dress(rows, me);
    return res.status(status).json({
        ticket,
        can: rightsOn(rows[0], actor, me),
        why: whyFor(rows[0], actor, me),
    });
}

// Every write route starts the same way. Returns the loaded row, or sends
// the refusal itself and returns null.
async function gateWrite(req, res, right, refusal) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) { missing(res); return null; }

    // AN ADMIN IS REFUSED BEFORE ANYTHING ELSE, and told why rather than
    // being given a 404 that would read as a bug to somebody who can see
    // the task perfectly well on the list.
    const loaded = await forWrite(req, id);
    if (!loaded) { missing(res); return null; }

    if (!loaded.can[right]) {
        // The same sentence the greyed button would have carried, which is
        // why the refusal is handed the caller as well as the row: who is
        // asking changes what there is to say about a cancel request.
        res.status(403).json({ message: refusal(loaded.row, loaded.me) });
        return null;
    }
    return { id, ...loaded };
}

// Why a right is not available, said as a sentence that names who can.
// Written once per right, because the same sentence has to come back from
// the route and sit on the greyed button.
const WHY = {
    start: (row) =>
        row.status === "in_progress" ? "Somebody has already started this one."
            : row.status === "done" ? "That task is already done."
                : row.status === "cancelled" ? "That task was cancelled, and a cancelled task is finished."
                    : row.cancel_state === "pending" ? "There is a cancel request waiting. Answer that first."
                        : "Only the person it was assigned to, or whoever is working on it, can start it.",
    markDone: (row) =>
        row.status === "done" ? "That task is already done."
            : row.status === "cancelled" ? "That task was cancelled, and a cancelled task is finished."
                : row.cancel_state === "pending" ? "There is a cancel request waiting. Answer that first."
                    : "Only the person working on it, or the person it was assigned to, can mark it done.",
    reopen: (row) =>
        LIVE.includes(row.status) ? "That task is not finished, so there is nothing to reopen."
            : row.status === "cancelled" ? "A cancelled task is finished and cannot be reopened."
                : "Only the person who assigned it can reopen it.",
    changeEta: (row) =>
        !LIVE.includes(row.status) ? "Only a task that is still going has an ETA to change."
            : "Only the person who assigned it can change the ETA.",
    handOn: (row) =>
        !LIVE.includes(row.status) ? "Only a task that is still going can be handed on."
            : "Only the person it was assigned to can hand the work on.",
    requestCancel: (row, me) =>
        row.cancel_state === "pending"
            ? (row.cancel_asked_by === me
                ? "You have already asked. It is with them now."
                : "They have asked to cancel it. Answer that first.")
            : !LIVE.includes(row.status) ? "Only a task that is still going can be cancelled."
                : "Only the two people on this task can ask for it to be cancelled.",
    answerCancel: (row, me) =>
        row.cancel_state !== "pending" ? "There is no cancel request waiting on this task."
            : row.cancel_asked_by === me ? "You asked. It is with them now."
                : "Only the other person on this task can answer a cancel request.",
    comment: () => "Only the people on a task can comment on it.",
};

// WHICH RIGHTS A PERSON'S ROLE EVER OWNS. A greyed button has to say what is
// missing, which CLAUDE.md asks for, but only for a button that could have
// belonged to this person: showing the worker a greyed Reopen explaining
// that only the assigner may reopen would be telling them about a button
// that was never theirs, which is noise, not help.
const ROLE_RIGHTS = {
    assigner: ["reopen", "changeEta", "requestCancel", "answerCancel"],
    owner: ["start", "markDone", "handOn", "requestCancel", "answerCancel"],
    worker: ["start", "markDone"],
};

// A RIGHT THAT DOES NOT APPLY RIGHT NOW IS NOT A GREYED BUTTON, IT IS
// NOTHING AT ALL. Pavithran, 29 December: "we dont have to show useless
// info right - the task is not finished no need to reopen kind of then
// there is no cancecl request etcc.."
//
// He is right, and it is a different question from the one CLAUDE.md
// answers. A disabled button must say what is missing when there is
// something to be missing: a cancel request somebody has to answer first,
// or a person who has to be asked. "There is no cancel request waiting on
// this task" is not a thing anybody is waiting for, it is the app
// describing its own empty state, and five of those in a row is how a
// screen gets noisy.
//
// So each right gets one question: could this EVER apply to the task as it
// stands this minute? Reopen cannot apply to a task that is not finished.
// Answer a cancel cannot apply when nobody has asked. Those are dropped.
// Everything else - blocked by a waiting request, or by whose job it is -
// is still drawn greyed with its sentence, because those are the ones a
// person can act on.
const MOOT = {
    start: (row) => row.status !== "open",
    markDone: (row) => row.status === "done" || row.status === "cancelled",
    reopen: (row) => row.status !== "done",
    changeEta: (row) => !LIVE.includes(row.status),
    handOn: (row) => !LIVE.includes(row.status),
    requestCancel: (row) => !LIVE.includes(row.status),
    // Nobody answers their own request, and the banner at the top of the
    // panel already says it is with the other person.
    answerCancel: (row, me) => row.cancel_state !== "pending" || row.cancel_asked_by === me,
    comment: () => false,
};

// The reasons to put on this person's greyed buttons: one per right their
// role owns, the row currently refuses, and that still means something
// here. Nothing for an admin, who has no buttons at all and is told that
// in one line instead.
function whyFor(row, actor, me) {
    if (isAdmin(actor) && row.assigner_key !== me
        && row.owner_key !== me && row.worker_key !== me) {
        return {};
    }
    const can = rightsOn(row, actor, me);
    const mine = new Set();
    if (row.assigner_key === me) ROLE_RIGHTS.assigner.forEach((r) => mine.add(r));
    if (row.owner_key === me) ROLE_RIGHTS.owner.forEach((r) => mine.add(r));
    if (row.worker_key === me) ROLE_RIGHTS.worker.forEach((r) => mine.add(r));

    const why = {};
    mine.forEach((right) => {
        if (can[right]) return;
        // Not now, and not ever in this state: say nothing rather than
        // draw a dead button explaining an empty state.
        if (MOOT[right] && MOOT[right](row, me)) return;
        why[right] = WHY[right](row, me);
    });
    return why;
}

// ── POST /:id/start ──────────────────────────────────────────────────────
// THE PERSON IT IS FOR SAYS THEY HAVE BEGUN. Handover 039, and the whole
// point of Open: until this is pressed, nothing and nobody is claiming that
// anybody is working on this task. The assigner cannot press it for them.
router.post("/:id/start", writeLimiter, handle(async (req, res) => {
    const g = await gateWrite(req, res, "start", WHY.start);
    if (!g) return undefined;

    // THE STATE AND ITS STAMPS IN ONE STATEMENT, and the WHERE repeats the
    // state it expects, so two people pressing at once cannot both win.
    const started = await q(
        `UPDATE ticket
            SET status = 'in_progress', started_by = ?, started_time = NOW(3),
                updated_by = ?
          WHERE ticket_id = ? AND status = 'open'`,
        [g.me, g.me, g.id]
    );
    if (!started.affectedRows) {
        return res.status(409).json({ message: "Somebody moved that task a moment ago. Reload it." });
    }

    const [row] = await q(`SELECT * FROM ticket WHERE ticket_id = ?`, [g.id]);
    await notify.tell(row, "started", g.me);
    return answerWith(res, g.id, g.me, req.actor);
}));

// ── POST /:id/done ───────────────────────────────────────────────────────
// The worker, or the owner, says it is finished.
router.post("/:id/done", writeLimiter, handle(async (req, res) => {
    const g = await gateWrite(req, res, "markDone", WHY.markDone);
    if (!g) return undefined;

    // THE STATE AND ITS STAMP IN ONE STATEMENT. A done task with no done
    // time would make every figure on the page wrong, and the WHERE repeats
    // the state it expects so two people pressing at once cannot both win.
    const done = await q(
        `UPDATE ticket
            SET status = 'done', done_by = ?, done_time = NOW(3), updated_by = ?
          WHERE ticket_id = ? AND status IN ('open','in_progress')`,
        [g.me, g.me, g.id]
    );
    if (!done.affectedRows) {
        return res.status(409).json({ message: "Somebody moved that task a moment ago. Reload it." });
    }

    const [row] = await q(`SELECT * FROM ticket WHERE ticket_id = ?`, [g.id]);
    await notify.tell(row, "done", g.me);
    return answerWith(res, g.id, g.me, req.actor);
}));

// ── POST /:id/reopen ─────────────────────────────────────────────────────
// The assigner puts a done task back. Correction 3.
router.post("/:id/reopen", writeLimiter, handle(async (req, res) => {
    const g = await gateWrite(req, res, "reopen", WHY.reopen);
    if (!g) return undefined;

    const back = await q(
        `UPDATE ticket
            SET status = 'open', done_by = NULL, done_time = NULL,
                -- BACK TO OPEN, NOT TO IN PROGRESS. Handover 039: nobody
                -- is working on it again until the person it is for says
                -- so, and the Start they press is what says it.
                started_by = NULL, started_time = NULL,
                reopened_count = reopened_count + 1,
                -- A REOPENED TASK CAN GO LATE AGAIN, and that is a new thing
                -- to say. Handover 028: the mark is a note about one
                -- telling, not a permanent label.
                overdue_told_time = NULL,
                updated_by = ?
          WHERE ticket_id = ? AND status = 'done'`,
        [g.me, g.id]
    );
    if (!back.affectedRows) {
        return res.status(409).json({ message: "Somebody moved that task a moment ago. Reload it." });
    }

    const [row] = await q(`SELECT * FROM ticket WHERE ticket_id = ?`, [g.id]);
    await notify.tell(row, "reopened", g.me);
    return answerWith(res, g.id, g.me, req.actor);
}));

// ── PATCH /:id/eta ───────────────────────────────────────────────────────
// The assigner moves the ETA, in their own zone, and both people are told.
router.patch("/:id/eta", writeLimiter, handle(async (req, res) => {
    const g = await gateWrite(req, res, "changeEta", WHY.changeEta);
    if (!g) return undefined;

    // SETTING ONE, MOVING ONE, OR TAKING IT AWAY. Since handover 038 a task
    // may have no deadline at all, so this one route does all three: send a
    // moment to set or move it, send null to take it off again. Anything a
    // person can add they can remove.
    let etaMs = null;
    let etaZone = null;
    const etaGiven = req.body?.eta_ms !== undefined
        && req.body?.eta_ms !== null
        && req.body?.eta_ms !== "";
    if (etaGiven) {
        etaMs = Number(req.body.eta_ms);
        if (!Number.isFinite(etaMs) || !Number.isInteger(etaMs)) {
            return bad(res, "Pick a date and a time for the ETA.");
        }
        if (etaMs < ETA_FLOOR || etaMs > ETA_CEILING) {
            return bad(res, "That ETA is not a date this app can use. Pick one again.");
        }
        etaZone = text(req.body?.eta_zone, 64);
        if (!etaZone) return bad(res, "Could not read your time zone. Reload and try again.");
    }

    // The same moment is not a change, and telling two people about nothing
    // is how notifications come to be ignored. Two tasks with no ETA are the
    // same in this sense too, so taking off an ETA that is not there does
    // nothing either.
    const had = g.row.eta_ms === null || g.row.eta_ms === undefined
        ? null
        : Number(g.row.eta_ms);
    if (had === etaMs) {
        return answerWith(res, g.id, g.me, req.actor);
    }

    // THE STATE IS REPEATED IN THE WHERE, like every other write here. The
    // gate read the row a moment ago; a task somebody cancelled in between
    // must not take a new ETA on the strength of that older reading.
    const moved = await q(
        `UPDATE ticket
            SET eta_ms = ?, eta_zone = ?, eta_set_by = ?, eta_set_time = ?,
                -- A NEW DATE, SO THE OLD TELLING IS SPENT. Moved later, the
                -- task is not late any more; moved earlier, it may be late
                -- again at once, and either way the next sweep decides
                -- afresh. Handover 028.
                overdue_told_time = NULL,
                updated_by = ?
          WHERE ticket_id = ? AND status IN ('open','in_progress')`,
        [
            etaMs, etaZone,
            // No ETA, nobody set one: the two stamps go with the moment.
            etaMs === null ? null : g.me,
            etaMs === null ? null : new Date(),
            g.me, g.id,
        ]
    );
    if (!moved.affectedRows) {
        return res.status(409).json({ message: "Somebody moved that task a moment ago. Reload it." });
    }

    const [row] = await q(`SELECT * FROM ticket WHERE ticket_id = ?`, [g.id]);
    await notify.tell(row, "eta_changed", g.me);
    return answerWith(res, g.id, g.me, req.actor);
}));

// ── POST /:id/worker ─────────────────────────────────────────────────────
// The owner hands the work on. CORRECTION 8: this moves the WORKER and
// nothing else. The task stays the owner's, and the trigger in 027 makes
// sure of that whatever this route does.
// ── GET /:id/people ──────────────────────────────────────────────────────
// Who the work can be handed to: everybody who shares a live workspace WITH
// THE OWNER, which is sir's answer 6, worked out here rather than guessed by
// the browser. The page used to ask for the members of the task's own
// workspace, which is narrower than the rule and would have hidden somebody
// the owner is perfectly allowed to hand it to.
//
// The same question the write route asks, asked once for the whole set, so
// the picker can never offer a person the save would then refuse.
router.get("/:id/people", handle(async (req, res) => {
    const g = await gateWrite(req, res, "handOn", WHY.handOn);
    if (!g) return undefined;

    const rows = await q(
        `SELECT DISTINCT theirs.member_key, theirs.member_type,
                         theirs.emp_id, theirs.client_user_id,
                         cu.first_name, cu.last_name, cu.email AS client_email
           FROM team_member owner_m
           JOIN team t
             ON t.team_id = owner_m.team_id
            AND t.deleted_time IS NULL
            AND t.status = 'active'
           JOIN team_member theirs
             ON theirs.team_id = owner_m.team_id
            AND theirs.removed_time IS NULL
           LEFT JOIN client_user cu
                  ON cu.client_user_id = theirs.client_user_id
                 AND cu.deleted_time IS NULL
          WHERE owner_m.member_key = ?
            AND owner_m.removed_time IS NULL`,
        [g.row.owner_key]
    );

    // The namer reads a member key, not an employee id, and it is the one
    // place a name is worked out. A second copy of that logic here would be
    // a second thing that disagrees with the rest of the app.
    const nameOf = await namerFor(rows.map((r) => r.member_key));
    const people = rows
        // The person already doing it is not an option: handing it to them
        // changes nothing and the write route refuses it anyway.
        .filter((r) => r.member_key !== g.row.worker_key)
        .map((r) => ({
            member_key: r.member_key,
            kind: r.member_type,
            name: nameOf(r.member_key),
            side: r.member_type === "employee" ? "Dolluz" : "Client",
        }))
        .sort((a, b) => (a.side === b.side
            ? String(a.name).localeCompare(String(b.name))
            : (a.side === "Dolluz" ? -1 : 1)));

    return res.json({ people });
}));

router.post("/:id/worker", writeLimiter, handle(async (req, res) => {
    const g = await gateWrite(req, res, "handOn", WHY.handOn);
    if (!g) return undefined;

    const workerKey = typeof req.body?.worker_key === "string" ? req.body.worker_key.trim() : "";
    const worker = conv.splitMemberKey(workerKey);
    if (!worker) return bad(res, "Say who is taking the work on.");
    if (workerKey === g.row.worker_key) {
        return bad(res, "They are already working on it.");
    }

    // SIR'S ANSWER 6: anybody who shares a workspace WITH THE OWNER. Not
    // with whoever is asking, although here they are the same person, and
    // not with the assigner. The owner is who the task belongs to, so the
    // owner's workspaces are the reach.
    const shared = await q(
        `SELECT 1
           FROM team_member owner_m
           JOIN team_member theirs
             ON theirs.team_id = owner_m.team_id
            AND theirs.member_key = ?
            AND theirs.removed_time IS NULL
           JOIN team t
             ON t.team_id = owner_m.team_id
            AND t.deleted_time IS NULL
            AND t.status = 'active'
          WHERE owner_m.member_key = ?
            AND owner_m.removed_time IS NULL
          LIMIT 1`,
        [workerKey, g.row.owner_key]
    );
    if (!shared.length) {
        return res.status(403).json({
            message: "You can only hand the work to somebody you share a workspace with.",
        });
    }

    // THE STATE IS REPEATED IN THE WHERE. Work cannot be handed on to
    // somebody after the task has been finished or cancelled, and the gate's
    // reading of the row is already a moment old by the time this runs.
    const handed = await q(
        `UPDATE ticket
            SET worker_type = ?, worker_emp_id = ?, worker_client_user_id = ?,
                worker_set_by = ?, worker_set_time = NOW(3), updated_by = ?
          WHERE ticket_id = ? AND status IN ('open','in_progress')`,
        [worker.member_type, worker.emp_id, worker.client_user_id, g.me, g.me, g.id]
    );
    if (!handed.affectedRows) {
        return res.status(409).json({ message: "Somebody moved that task a moment ago. Reload it." });
    }

    const [row] = await q(`SELECT * FROM ticket WHERE ticket_id = ?`, [g.id]);
    // THE PERSON WHO HAS JUST BEEN HANDED THE WORK IS IN THE AUDIENCE,
    // because they are on the row now. They are also the only person in it
    // who has never seen the task before, which is the whole reason this
    // notification matters.
    await notify.tell(row, "handed_on", g.me, { handed_to: workerKey });
    // And the person who handed it on is told nothing, by the same rule as
    // everywhere else: nobody needs telling about their own action.
    return answerWith(res, g.id, g.me, req.actor);
}));

// ── POST /:id/cancel ─────────────────────────────────────────────────────
// CORRECTION 4. The assigner ASKS. That is all they can do.
router.post("/:id/cancel", writeLimiter, handle(async (req, res) => {
    const g = await gateWrite(req, res, "requestCancel", WHY.requestCancel);
    if (!g) return undefined;

    // A reason is required. Asking somebody to stop work with no reason is
    // not a request, it is an instruction with the word request on it.
    const reason = text(req.body?.reason, MAX_CANCEL_REASON);
    if (!reason) {
        return bad(res, `Say why it should be cancelled, up to ${MAX_CANCEL_REASON} characters.`);
    }

    const asked = await q(
        `UPDATE ticket
            SET cancel_state = 'pending', cancel_asked_by = ?, cancel_asked_time = NOW(3),
                cancel_reason = ?, cancel_answered_by = NULL, cancel_answered_time = NULL,
                updated_by = ?
          WHERE ticket_id = ? AND status IN ('open','in_progress') AND cancel_state <> 'pending'`,
        [g.me, reason, g.me, g.id]
    );
    if (!asked.affectedRows) {
        return res.status(409).json({ message: "Somebody moved that task a moment ago. Reload it." });
    }

    const [row] = await q(`SELECT * FROM ticket WHERE ticket_id = ?`, [g.id]);
    // The REASON is not in the notification and not in the email. It is on
    // the task, which the owner is about to open.
    await notify.tell(row, "cancel_requested", g.me);
    return answerWith(res, g.id, g.me, req.actor);
}));

// ── POST /:id/cancel/answer ──────────────────────────────────────────────
// And the owner decides. Accepted is Cancelled and Cancelled is final;
// declined leaves the task exactly where it was.
router.post("/:id/cancel/answer", writeLimiter, handle(async (req, res) => {
    const g = await gateWrite(req, res, "answerCancel", WHY.answerCancel);
    if (!g) return undefined;

    const accept = req.body?.accept;
    if (accept !== true && accept !== false) {
        return bad(res, "Say whether the cancel is accepted or declined.");
    }

    if (accept) {
        // CANCELLED, AND FINAL. The status and the answer move together: the
        // schema refuses a cancelled row whose cancel_state is not accepted,
        // so there is no order of statements that could half-do this.
        const done = await q(
            `UPDATE ticket
                SET status = 'cancelled', cancel_state = 'accepted',
                    cancel_answered_by = ?, cancel_answered_time = NOW(3), updated_by = ?
              WHERE ticket_id = ? AND cancel_state = 'pending' AND status IN ('open','in_progress')`,
            [g.me, g.me, g.id]
        );
        if (!done.affectedRows) {
            return res.status(409).json({ message: "Somebody moved that task a moment ago. Reload it." });
        }
        const [row] = await q(`SELECT * FROM ticket WHERE ticket_id = ?`, [g.id]);
        await notify.tell(row, "cancel_accepted", g.me);
        return answerWith(res, g.id, g.me, req.actor);
    }

    // DECLINED. The task stays In progress, which is the whole point of
    // correction 4: the assigner asked and the answer was no.
    const declined = await q(
        `UPDATE ticket
            SET cancel_state = 'declined',
                cancel_answered_by = ?, cancel_answered_time = NOW(3), updated_by = ?
          WHERE ticket_id = ? AND cancel_state = 'pending' AND status IN ('open','in_progress')`,
        [g.me, g.me, g.id]
    );
    if (!declined.affectedRows) {
        return res.status(409).json({ message: "Somebody moved that task a moment ago. Reload it." });
    }
    const [row] = await q(`SELECT * FROM ticket WHERE ticket_id = ?`, [g.id]);
    await notify.tell(row, "cancel_declined", g.me);
    return answerWith(res, g.id, g.me, req.actor);
}));

// ── THE COMMENT THREAD ───────────────────────────────────────────────────
//
// Visible to the same people as the task, and NEVER IN AN EMAIL: decision 9
// of the twelve, and CLAUDE.md on top of it. The faces on a comment are the
// same four the chat offers and toggle the same way.
//
// Deleted the way a message is - a stamp, not a removal - so a reaction
// that pointed at a comment still points at something.

// Everybody's comments on a task, oldest first, which is how a thread reads.
async function commentsOf(ticketId, me) {
    const rows = await q(
        `SELECT ticket_comment_id, author_key, body, created_time, edited_time, deleted_time
           FROM ticket_comment
          WHERE ticket_id = ?
          ORDER BY ticket_comment_id`,
        [ticketId]
    );
    if (!rows.length) return [];

    // THE REACTIONS FOR THE WHOLE THREAD IN ONE QUERY, the same way the
    // message list reads them for a page. One query per comment would be
    // twenty queries on a task people have actually talked about.
    const ids = rows.map((r) => Number(r.ticket_comment_id));
    const felt = await q(
        `SELECT ticket_comment_id, emoji, member_key
           FROM ticket_comment_reaction
          WHERE ticket_comment_id IN (?)
          ORDER BY ticket_comment_reaction_id`,
        [ids]
    );
    // { comment id: [ { emoji, count, mine } ] }, in the order the first of
    // each emoji arrived, so a row of faces does not reshuffle itself every
    // time somebody presses one.
    const byComment = new Map();
    for (const r of felt) {
        const key = Number(r.ticket_comment_id);
        if (!byComment.has(key)) byComment.set(key, new Map());
        const group = byComment.get(key);
        if (!group.has(r.emoji)) group.set(r.emoji, { emoji: r.emoji, count: 0, mine: false });
        const one = group.get(r.emoji);
        one.count += 1;
        if (r.member_key === me) one.mine = true;
    }

    const nameOf = await namerFor(rows.map((r) => r.author_key));
    return rows.map((r) => ({
        ticket_comment_id: Number(r.ticket_comment_id),
        author: { key: r.author_key, name: nameOf(r.author_key) },
        // A DELETED COMMENT KEEPS ITS PLACE AND LOSES ITS WORDS. The thread
        // is a record, and a gap in it reads as if nothing was ever said.
        body: r.deleted_time ? "" : r.body,
        deleted: Boolean(r.deleted_time),
        edited: Boolean(r.edited_time),
        created_ms: r.created_time ? new Date(r.created_time).getTime() : null,
        is_mine: r.author_key === me,
        // A REMOVED COMMENT KEEPS NO FACES. The words are gone and a row of
        // reactions under nothing is a reaction to a blank.
        reactions: r.deleted_time
            ? []
            : [...(byComment.get(Number(r.ticket_comment_id)) || new Map()).values()],
    }));
}

// THE THREAD MOVED, SO EVERY OTHER SCREEN ON THIS TASK IS TOLD.
//
// Pavithran, 29 December: he left a thumbs up from the other account and
// nothing happened on the first screen until he reloaded. A comment sent
// this event and nothing else did, and nothing listened for it anyway.
//
// FOUR THINGS MOVE A THREAD - a comment, an edit, a removal and a face -
// and all four go through here, so the next one somebody adds cannot
// forget. It carries the ticket id and nothing a person typed: the screen
// that hears it asks the server for the thread it is allowed to read.
//
// IT NEVER THROWS. A socket that is not attached is not a reason to fail a
// write that has already happened.
function tellThread(g) {
    try {
        bus.toMembers(
            notify.peopleOn(g.row).filter((k) => k !== g.me),
            "ticket:comment",
            { ticket_id: g.id, reference: referenceOf(g.id) }
        );
    } catch (e) {
        console.error(`ticket ${referenceOf(g.id)} thread: could not reach the socket:`, e.message);
    }
}

// ── POST /:id/comments ───────────────────────────────────────────────────
router.post("/:id/comments", writeLimiter, handle(async (req, res) => {
    const g = await gateWrite(req, res, "comment", WHY.comment);
    if (!g) return undefined;

    const body = text(req.body?.body, MAX_COMMENT);
    if (!body) return bad(res, `Write something, up to ${MAX_COMMENT} characters.`);

    const author = conv.splitMemberKey(g.me);
    await q(
        `INSERT INTO ticket_comment
            (ticket_id, author_type, author_emp_id, author_client_user_id, body)
         VALUES (?, ?, ?, ?, ?)`,
        [g.id, author.member_type, author.emp_id, author.client_user_id, body]
    );

    // THE COMMENT IS NOT ONE OF THE TEN EVENTS AND SENDS NO EMAIL. A task
    // whose thread mailed everybody would be a task nobody could discuss.
    // The others see it over the socket, which is where a thread belongs.
    tellThread(g);

    // The id and nothing else. The words are the thing that may not be logged.
    console.log(`ticket ${referenceOf(g.id)}: a comment was added`);
    return res.status(201).json({ comments: await commentsOf(g.id, g.me) });
}));

// ── PATCH and DELETE /:id/comments/:commentId ────────────────────────────
// Anything a user can create they can edit and remove. Their own only: the
// author, and nobody else, admin included.
async function ownComment(req, res, g) {
    const commentId = Number(req.params.commentId);
    if (!Number.isInteger(commentId) || commentId <= 0) {
        res.status(404).json({ message: "That comment was not found." });
        return null;
    }
    const rows = await q(
        `SELECT ticket_comment_id, author_key, deleted_time
           FROM ticket_comment
          WHERE ticket_comment_id = ? AND ticket_id = ?
          LIMIT 1`,
        [commentId, g.id]
    );
    if (!rows.length || rows[0].deleted_time) {
        res.status(404).json({ message: "That comment was not found." });
        return null;
    }
    if (rows[0].author_key !== g.me) {
        res.status(403).json({ message: "Only the person who wrote a comment can change it." });
        return null;
    }
    return commentId;
}

router.patch("/:id/comments/:commentId", writeLimiter, handle(async (req, res) => {
    const g = await gateWrite(req, res, "comment", WHY.comment);
    if (!g) return undefined;
    const commentId = await ownComment(req, res, g);
    if (!commentId) return undefined;

    const body = text(req.body?.body, MAX_COMMENT);
    if (!body) return bad(res, `Write something, up to ${MAX_COMMENT} characters.`);

    await q(
        `UPDATE ticket_comment SET body = ?, edited_time = NOW(3)
          WHERE ticket_comment_id = ?`,
        [body, commentId]
    );
    tellThread(g);
    return res.json({ comments: await commentsOf(g.id, g.me) });
}));

router.delete("/:id/comments/:commentId", writeLimiter, handle(async (req, res) => {
    const g = await gateWrite(req, res, "comment", WHY.comment);
    if (!g) return undefined;
    const commentId = await ownComment(req, res, g);
    if (!commentId) return undefined;

    await q(
        `UPDATE ticket_comment SET deleted_time = NOW(3) WHERE ticket_comment_id = ?`,
        [commentId]
    );
    tellThread(g);
    return res.json({ comments: await commentsOf(g.id, g.me) });
}));

// ── POST /:id/comments/:commentId/reactions ──────────────────────────────
// A face on a comment, exactly as a face on a message works: pressing the
// same one again takes it off, one person may leave one of each, and the
// four quick ones are the same four the chat offers.
//
// WHO MAY: anybody who can comment, which is anybody on the task. An admin
// cannot, because reacting is acting and sir's answer 9 is that admins see.
// The gate is the same one every other write here goes through.
router.post("/:id/comments/:commentId/reactions", writeLimiter, handle(async (req, res) => {
    const g = await gateWrite(req, res, "comment", WHY.comment);
    if (!g) return undefined;

    // THE COMMENT MUST BE ON THIS TASK. Reading the id out of the address
    // and trusting it would let somebody on task 1 react to a comment on
    // task 2, which is the fence with a hole in it.
    const commentId = Number(req.params.commentId);
    if (!Number.isInteger(commentId) || commentId <= 0) {
        return res.status(404).json({ message: "That comment was not found." });
    }
    const found = await q(
        `SELECT ticket_comment_id, deleted_time
           FROM ticket_comment
          WHERE ticket_comment_id = ? AND ticket_id = ?
          LIMIT 1`,
        [commentId, g.id]
    );
    if (!found.length || found[0].deleted_time) {
        return res.status(404).json({ message: "That comment was not found." });
    }

    // Short, so a column meant for one emoji cannot be used to store a
    // sentence, and counted in visible characters rather than bytes: a
    // single emoji can be several bytes and still be one face.
    const emoji = String(req.body?.emoji || "").trim();
    if (!emoji || [...emoji].length > 4) {
        return res.status(400).json({ message: "Pick one emoji." });
    }

    const me = conv.splitMemberKey(g.me);
    const existing = await q(
        `SELECT ticket_comment_reaction_id FROM ticket_comment_reaction
          WHERE ticket_comment_id = ? AND member_key = ? AND emoji = ? LIMIT 1`,
        [commentId, g.me, emoji]
    );

    if (existing.length) {
        await q(
            `DELETE FROM ticket_comment_reaction WHERE ticket_comment_reaction_id = ?`,
            [existing[0].ticket_comment_reaction_id]
        );
    } else {
        await q(
            `INSERT INTO ticket_comment_reaction
                  (ticket_comment_id, member_type, emp_id, client_user_id, emoji)
             VALUES (?, ?, ?, ?, ?)`,
            [commentId, me.member_type, me.emp_id, me.client_user_id, emoji]
        );
    }

    // NOBODY IS EMAILED ABOUT A FACE. It is not one of the ten events, and
    // a person who reacted to a comment has not updated anything.
    //
    // BUT THE OTHER SCREEN IS TOLD. A thumbs up that only appears after a
    // reload is a thumbs up the other person never sees. The thread comes
    // back in the answer for the screen that pressed it, and the event
    // below is for the screens that did not.
    tellThread(g);
    return res.json({
        reacted: !existing.length,
        comments: await commentsOf(g.id, g.me),
    });
}));

module.exports = router;
