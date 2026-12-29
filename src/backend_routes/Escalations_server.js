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
const recipients = require("./utils/escalation_recipients");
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

    const me = conv.memberKeyOf(actor);

    if (actor.kind === "employee") {
        // R3b. AN ESCALATION NOW GOES TO A NAMED AUDIENCE, and the audience
        // is who may see it. Before R3b every employee in the team could see
        // every escalation in it, which is how "raise it quietly with the two
        // people who can fix it" was impossible.
        //
        // THREE CLAUSES, AND THE FIRST IS THE OLD RULE KEPT ON PURPOSE.
        //
        //   audience_set = 0 is a row raised BEFORE R3b. Handover 024
        //   backfills nothing, so those rows keep exactly the visibility they
        //   were raised under: the team sees them. Narrowing them now would
        //   hide escalations from people who have been reading them for
        //   weeks, on the strength of an audience nobody ever recorded.
        //
        //   The raiser always sees their own, whatever the audience says.
        //   Recorded in escalation_audience too, with reason 'raiser', but
        //   said here as well because the row the raise wrote is not worth
        //   trusting with the one case that can never be wrong.
        //
        //   And the audience itself. THE PEOPLE A RESOURCE ESCALATION NAMES
        //   ARE NOT IN IT: sir's answer 2. escalation_resource says who it is
        //   about and grants nothing; escalation_audience says who it went
        //   to. Two tables because they are two facts.
        //
        // An admin never reaches this line: they came back from the branch
        // above with their own scope, which is how sir sees every escalation
        // in the Command centre whether or not he was picked. Sir's answer 3.
        return {
            sql: `(
                    (e.audience_set = 0 AND e.team_id IN (?))
                    OR e.raised_by_key = ?
                    OR EXISTS (SELECT 1 FROM escalation_audience ea
                                WHERE ea.escalation_id = e.escalation_id
                                  AND ea.member_key = ?)
                  )`,
            params: [req.teams, me, me],
        };
    }

    // A client. Theirs, or raised in a room they are in. The team check is
    // kept as well as the membership one, so a membership left behind on a
    // team somebody was removed from cannot reach past the wall.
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

// ── Who is told, and who may act ────────────────────────────
//
// R3b. The audience is DECIDED WHEN THE ESCALATION IS RAISED and written
// into escalation_audience, and from then on it is read rather than worked
// out again. An audience recalculated later would answer with today's
// recipient list and today's reporting lines, and an escalation would
// silently change who it was for months after the fact.
//
// THE RULES, IN SIR'S WORDS AND IN THE ORDER HE GAVE THEM:
//
//   general    the always-included person, and nobody else. LOCKED.
//   team       the always-included person, plus anybody the raiser picked
//              from the company recipient list.
//   resource   the same, plus the CURRENT MANAGER of each person the
//              escalation names, read from dAdmin at raise time. Somebody
//              with no manager recorded is skipped.
//
//   The raiser is on it, whoever they are, client or Dolluz.
//
//   THE NAMED RESOURCES ARE NOT ON IT. Sir's answer 2: the people a
//   resource escalation is about do not see it.
//
// Returns [{ member_key, reason }], de-duplicated, first reason wins.
async function planAudience({ scope, raiserKey, picked = [], resources = [] }) {
    const out = new Map();
    const add = (key, reason) => {
        if (key && !out.has(key)) out.set(key, reason);
    };

    // The raiser first, so that if everything else below fails the
    // escalation still belongs to somebody. A raise that recorded nobody
    // would be an escalation its own author could not open.
    add(raiserKey, "raiser");

    const always = await recipients.alwaysIncludedIds();
    for (const id of always) add(`e:${id}`, "always");

    if (scope !== "general") {
        // Checked against the live list rather than taken as given. An id in
        // a request is an id somebody could change, and a name typed into
        // this field must not be a way to put an arbitrary employee on an
        // escalation and then read their name back off the detail screen.
        const allowed = new Set(await recipients.recipientIds());
        for (const id of picked) {
            if (allowed.has(id)) add(`e:${id}`, "picked");
        }
    }

    if (scope === "resource" && resources.length) {
        // The one thing dChat cannot work out from its own database. See
        // handover 025 and server/auth/dadmin.js: SELECT only, one column,
        // and a missing manager is an ordinary answer.
        const bosses = await dadmin.managersOf(resources);
        for (const boss of bosses.values()) add(`e:${boss}`, "manager");
    }

    // And never the people it is about, even if one of them is also a
    // recipient or somebody else's manager. Said last, out loud, because it
    // is the one rule a later change is most likely to break by accident.
    for (const id of resources) out.delete(`e:${id}`);

    // ... except the raiser, who may well have named themselves. Taking the
    // author off their own escalation would be worse than the leak the line
    // above prevents.
    if (raiserKey && !out.has(raiserKey)) out.set(raiserKey, "raiser");

    return [...out.entries()].map(([member_key, reason]) => ({ member_key, reason }));
}

// The audience of an escalation that already exists, as member keys.
//
// For a row raised BEFORE R3b there is nothing in escalation_audience, and
// the answer is the old one: the always-included people. Not the whole Admin
// tier, which is what escalation_alerts_to used to decide and what handover
// 024 retires; one rule for who is told, not two.
async function audienceKeysOf(row, { forActing = false } = {}) {
    const keys = new Set();

    if (Number(row.audience_set) === 1) {
        try {
            const rows = await q(
                "SELECT member_key, reason FROM escalation_audience WHERE escalation_id = ?",
                [row.escalation_id]
            );
            for (const r of rows) {
                // THE RAISER IS TOLD AND DOES NOT ACT. They are on the
                // audience so that they see it, get the event and read every
                // update - that is the whole point of recording them - but
                // acknowledging and resolving are what sir handed to the
                // Escalate To people and the managers, and an escalation
                // somebody can raise and close themselves is a form, not an
                // escalation.
                //
                // An admin still can, and so can a raiser who is ALSO on it
                // for another reason: being sent one does not stop counting
                // because you raised it.
                if (forActing && r.reason === "raiser") continue;
                keys.add(r.member_key);
            }
        } catch (e) {
            console.error("the escalation audience could not be read:", e.message);
        }
    }

    // The always-included people are added whatever the row says. Somebody
    // put on that list after an escalation was raised still answers for it,
    // and this is also what keeps a pre-R3b row reaching anybody at all.
    //
    // alwaysIncludedIds never throws: a directory that cannot be read means
    // fewer people told rather than none, which is far better than failing
    // closed on the one feature that exists to stop things being missed.
    for (const id of await recipients.alwaysIncludedIds()) keys.add(`e:${id}`);

    return [...keys];
}

// May this person acknowledge or resolve? Sir's answer 5: the Escalate To
// people and the managers can, not only a dChat Admin.
//
// A CLIENT NEVER CAN, whatever list they are on, and they cannot be on one:
// escalation_recipient holds employee ids. The check is written against the
// kind as well as the list, because "a client who raised it is on its
// audience" is true and must not become "the client who raised it may
// resolve it".
function mayAct(row, actor, audienceKeys) {
    if (isAdmin(actor)) return true;
    if (!actor || actor.kind !== "employee") return false;
    // A row raised before R3b stays admin-only. It never had an audience,
    // so there is nobody to widen it to, and widening it to its team would
    // hand six people a button they did not have yesterday.
    if (Number(row.audience_set) !== 1) return false;
    return audienceKeys.includes(conv.memberKeyOf(actor));
}

// The email, and what is NOT in it: no title, no message text, no file name,
// no client name, no team name. "There is an escalation, open dChat." That
// is the whole rule and this is the function it has to survive.
//
// ONE MOMENT SENDS MAIL AND ONLY ONE: an escalation being raised.
// Pavithran, 29 December. Acknowledge, owner, urgency, resolve and reopen
// all pass email: false, because every one of them lands on the open
// screens through the socket below and the people on an escalation are
// already watching it. A setting can turn the one that is left off too.
async function tellThem(escalation, kinds) {
    // R3b: the recorded audience of THIS escalation, not a list worked out
    // from the settings. A client on it gets the socket event and no email:
    // they have no employee record to read an address from, and the only
    // mail a client gets about dChat comes from the invite and notification
    // routes.
    const keys = await audienceKeysOf(escalation);
    if (!keys.length) return [];

    const empIds = keys
        .filter((k) => k.startsWith("e:"))
        .map((k) => k.slice(2));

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
    // R3b: NO MORE toTeam. Until now every escalation event went to the
    // whole team, which was the right thing when the whole team could see
    // every escalation and is a leak now that they cannot: a toast naming a
    // reference is a toast about an escalation somebody is not on. The
    // audience is told, and nobody else.
    //
    // The raiser is in the audience, so their own tab still learns the
    // status changed; payload.raised_by_key is what stops it popping a
    // toast at the person who pressed the button.
    bus.toMembers(keys, kinds.person, payload);

    if (!kinds.email) return keys;

    const copy = String(await getSetting("escalation_email_copy") || "1");
    if (copy !== "1") return keys;

    let people = [];
    try {
        const wanted = new Set(empIds);
        people = (await dadmin.listLiveEmployees()).filter((p) => wanted.has(p.emp_id));
    } catch (e) {
        console.error("escalation email could not read the directory:", e.message);
        return keys;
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
    return keys;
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
        // R3b. Whether this row was raised under the audience rules at all.
        // The screen says "the team can see this one" on an older
        // escalation rather than claiming a list it does not have.
        audience_set: Number(row.audience_set) === 1,
        // WHO IT WENT TO. Employees only: see decorate(). A client reads
        // their own escalation and never the internal recipient list, the
        // same rule the internal notes follow.
        sent_to: Array.isArray(row.sent_to) ? row.sent_to : [],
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

    // WHO EACH ESCALATION WENT TO, for the people who may see that. One
    // query for the whole page.
    //
    // EMPLOYEES ONLY. A client never learns who inside Dolluz was told, for
    // the same reason they never learn an internal note exists: it is how
    // the company organises itself and it is not theirs to read. Filtered
    // here rather than in present(), so the names are never fetched for a
    // client at all.
    const told = actor && actor.kind === "employee"
        ? rows.filter((r) => Number(r.audience_set) === 1).map((r) => Number(r.escalation_id))
        : [];

    if (told.length) {
        try {
            const sent = await q(
                `SELECT escalation_id, member_key, reason
                   FROM escalation_audience
                  WHERE escalation_id IN (?)
                  ORDER BY escalation_id, member_key`,
                [told]
            );
            const whoTold = await namerFor([...new Set(sent.map((x) => x.member_key))]);
            const byId = new Map();
            for (const x of sent) {
                const list = byId.get(Number(x.escalation_id)) || [];
                list.push({
                    // The key, not an employee id, because a client raiser
                    // is on this list too and has no employee id. The screen
                    // only ever draws the name and the reason.
                    name: whoTold(x.member_key) || x.member_key,
                    reason: x.reason,
                });
                byId.set(Number(x.escalation_id), list);
            }
            for (const r of rows) r.sent_to = byId.get(Number(r.escalation_id)) || [];
        } catch (e) {
            // A row that cannot list who it went to is still a row worth
            // drawing, exactly like the resources above.
            console.error("the escalation audience could not be read:", e.message);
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
    // NO TEAM MEANS EVERY TEAM THIS PERSON IS IN. A resource escalation is
    // about named people, not about a team, so the form does not ask which
    // team first: it offers everybody this person may chat with. The wall
    // is the same either way, because the list of teams is this request's
    // own and never comes from the body.
    let ids = req.teams;
    const asked = String(teamId ?? "").trim();
    if (asked) {
        const id = Number(asked);
        if (!Number.isInteger(id) || id <= 0) return null;

        // THE TEAM IS CHECKED AGAINST THIS REQUEST, not taken on trust. A
        // team id in a body is a team id somebody could change.
        if (!req.teams.includes(id)) return null;
        ids = [id];
    }
    if (!ids.length) return [];

    const rows = await q(
        `SELECT emp_id, MIN(team_id) AS team_id
           FROM team_member
          WHERE team_id IN (?)
            AND member_type = 'employee'
            AND removed_time IS NULL
          GROUP BY emp_id
          ORDER BY emp_id`,
        [ids]
    );
    if (!rows.length) return [];

    const names = await namerFor(rows.map((r) => `e:${r.emp_id}`));
    return rows
        .map((r) => ({
            emp_id: r.emp_id,
            name: names(`e:${r.emp_id}`) || r.emp_id,
            // Which team the row is anchored to when this person is
            // picked: see the raise route. Somebody in two of the
            // caller's teams is anchored to the lower of them, so the
            // answer does not change from one request to the next.
            team_id: Number(r.team_id),
        }))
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
    // escalation still carries a team.
    const scope = String(req.body?.scope || "").trim();
    if (!["general", "team", "resource"].includes(scope)) {
        return bad(res, "Say who this escalation is for.");
    }

    // ── WHICH TEAM ───────────────────────────────────────────────────────
    //
    // A GENERAL ESCALATION IS NOT ABOUT ONE TEAM, so the form does not ask
    // for one and the body does not carry one. The row still gets a team,
    // because every index and every scope check on this table starts with
    // that column (handover 022). The server fills it with the raiser's
    // own team rather than making somebody choose a team the escalation is
    // not about. For the other two shapes it is a real answer and is
    // checked against the teams this person is in.
    let teamId = Number(req.body?.team_id);
    const anchorsItself = scope === "general" || scope === "resource";
    if (anchorsItself && !Number.isInteger(teamId)) {
        teamId = req.teams.length ? Math.min(...req.teams) : NaN;
        if (!Number.isInteger(teamId)) {
            return bad(res, "You are not in a team yet, so there is nothing to raise this against.");
        }
    }
    if (!Number.isInteger(teamId) || !req.teams.includes(teamId)) {
        return bad(res, "Pick which team this is about.");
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

        // EVERYBODY THIS PERSON MAY CHAT WITH, across all of their teams,
        // because a resource escalation names people rather than a team.
        const allowed = await peopleFor(req);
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

        // The row is anchored to a team of the named people's own, when
        // the body did not name one. Every index and every access check
        // on this table starts with team_id (handover 022), so the row
        // needs one; nobody is asked to choose it.
        if (!Number.isInteger(Number(req.body?.team_id))) {
            const first = allowed.find((p) => p.emp_id === picked[0]);
            if (first && req.teams.includes(first.team_id)) teamId = first.team_id;
        }
    }

    // ── WHO IT GOES TO ───────────────────────────────────────
    //
    // R3b, and a different question from who it is ABOUT. Multi-select,
    // which is sir's answer 1, and chosen from the one company-wide
    // recipient list.
    //
    // A GENERAL ESCALATION IGNORES THIS FIELD rather than refusing it. It
    // goes to the always-included person and nobody else, the screen locks
    // the field, and a stale tab that still sends a list should not meet an
    // error it cannot do anything about. planAudience is where that is
    // enforced, so there is one place to read rather than two to keep in
    // step.
    const wantedTo = Array.isArray(req.body?.recipients) ? req.body.recipients : [];
    const sendTo = [...new Set(
        wantedTo.map((v) => String(v || "").trim().toUpperCase()).filter(Boolean)
    )].slice(0, 50);

    const me = req.actor;
    const employee = me.kind === "employee";

    const audience = await planAudience({
        scope,
        raiserKey: conv.memberKeyOf(me),
        picked: sendTo,
        resources: picked,
    });

    const made = await q(
        `INSERT INTO escalation
              (team_id, scope, audience_set, conversation_id, message_id, title, urgency, status,
               raised_by_type, raised_by_emp_id, raised_by_client_user_id)
         VALUES (?, ?, 1, ?, ?, ?, ?, 'open', ?, ?, ?)`,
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

    // The audience, written in one statement for the same reason the picks
    // are: a half-written audience is an escalation half the people can see.
    //
    // IT IS WRITTEN EVEN WHEN IT HOLDS ONLY THE RAISER. audience_set is
    // already 1 on the row above, and a row marked "raised under R3b" with
    // no audience at all would be an escalation nobody including its author
    // could open.
    if (audience.length) {
        await q(
            "INSERT INTO escalation_audience (escalation_id, member_key, reason) VALUES ?",
            [audience.map((a) => [id, a.member_key, a.reason])]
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
        // How many it went to, and how many of those are a manager dChat
        // worked out rather than somebody the raiser chose. Counts, never
        // ids: see above.
        told: audience.length,
        managers: audience.filter((a) => a.reason === "manager").length || undefined,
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
        audience: audience.length,
        managers: audience.filter((a) => a.reason === "manager").length || undefined,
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

// ── GET /recipients ─────────────────────────────────────────
// What the "Escalate to" checkboxes offer: the one company-wide list, with
// the always-included people marked so the form can lock them on a general
// escalation and pre-tick them on the other two.
//
// DECLARED BEFORE GET /:id, for the same reason /people is: Express matches
// in order and "/recipients" would otherwise be read as an escalation id.
//
// NAME, EMPLOYEE ID AND POSITION. No email, ever. A client raises
// escalations too and reads this list to choose who to send one to, and the
// member list already refuses to send a client an address.
router.get("/recipients", handle(async (req, res) => {
    const people = await recipients.listRecipients();
    res.json({
        recipients: people,
        // Said rather than left for the screen to work out from the flag,
        // because "who is locked on" is a rule and not a property of a row.
        always: people.filter((p) => p.always_included).map((p) => p.emp_id),
    });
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
            // R3b, sir's answer 5. Acknowledge and resolve are no longer
            // the same button as owner, reopen and the internal notes: the
            // people this escalation was sent to may do the first two and
            // not the last three. The screen draws them from here rather
            // than from the role, so a recipient who is not an admin sees
            // the two buttons they actually have.
            act: mayAct(row, req.actor, await audienceKeysOf(row, { forActing: true })),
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

    // The audience, not the team. R3b: see the note in tellThem. The people
    // who were told it was raised are the people who are told it is gone.
    bus.toMembers(await audienceKeysOf(row), "escalation:updated", {
        escalation_id: Number(row.escalation_id),
        reference: referenceOf(row.escalation_id),
        team_id: Number(row.team_id),
        status: "withdrawn",
        urgency: row.urgency,
        raised_by_key: row.raised_by_key,
    });

    res.json({ ok: true });
}));

// Everything below this line is an act on somebody else's escalation. One
// middleware rather than a check at the top of six routes, because the
// seventh is the one somebody forgets.
//
// TWO MIDDLEWARES NOW, AND THE DIFFERENCE IS SIR'S ANSWER 5.
//
//   requireAdmin   setting an owner, reopening, and the internal notes.
//                  Still a dChat Admin only. None of these was asked for
//                  and a permission change that was not asked for is the
//                  kind that hands somebody a button by accident.
//
//   requireActor   acknowledging and resolving. A dChat Admin, OR anybody
//                  on this escalation's audience: the Escalate To people
//                  and the managers dChat worked out. That is the whole
//                  point of R3b, and an escalation sent to two people who
//                  then cannot acknowledge it is an escalation sent to
//                  nobody.
//
// requireActor has to LOAD THE ROW to answer, which requireAdmin does not,
// so it leaves the loaded row on the request rather than making the route
// read it a second time.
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

// NOT wrapped in handle(): that helper takes (req, res) and would drop
// next, and a middleware that never calls next is a route that hangs.
const requireActor = (req, res, next) => {
    Promise.resolve(gateActor(req, res, next)).catch((e) => {
        console.error(`escalations gate ${req.method} ${req.path} failed:`, e.message);
        if (!res.headersSent) {
            res.status(503).json({ message: "Could not do that. Try again shortly." });
        }
    });
};

async function gateActor(req, res, next) {
    // Through the wall first. Somebody who may not SEE it gets the same 404
    // as somebody asking about an id that does not exist, before any
    // question about what they may do to it is even asked.
    const row = await load(req, req.params.id);
    if (!row) return missing(res);

    const audience = await audienceKeysOf(row, { forActing: true });
    if (!mayAct(row, req.actor, audience)) {
        // A CLIENT GETS A 404, EVEN FOR AN ESCALATION THEY CAN READ. The
        // existence of this route is not their business, which is the rule
        // the whole file follows, and acknowledging or resolving is Dolluz
        // work: a client never sees either button. They lose nothing by the
        // 404 and it keeps one answer for "may a client do this" rather than
        // one per route.
        if (req.actor.kind === "client") return missing(res);
        return res.status(403).json({
            message: row.audience_set
                ? "This escalation was not sent to you. Only the people on it, or a dChat admin, can do that."
                : "Only a dChat admin can do that.",
        });
    }

    req.escalation = row;
    req.escalationAudience = audience;
    next();
}

// ── POST /:id/acknowledge ────────────────────────────────────────────────
router.post("/:id/acknowledge", requireActor, handle(async (req, res) => {
    const row = req.escalation;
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
router.post("/:id/resolve", requireActor, handle(async (req, res) => {
    const row = req.escalation;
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

    // AN ESCALATION NO LONGER WRITES INTO A CHAT, and this is where it used
    // to. R3b removes it.
    //
    // Until now, resolving an escalation that had been raised from a chat
    // posted "ESC-062 resolved: <the resolution note>" into that chat as a
    // system message. It was written for the frozen F2 screen's own label,
    // "shared in the chat", and it was wrong in two ways that only showed up
    // once somebody read a real one:
    //
    //   1. IT PUT THE RESOLUTION NOTE IN FRONT OF EVERYBODY IN THE ROOM.
    //      A DM between two people would carry the words somebody typed into
    //      an escalation about a third, and an escalation is now sent to a
    //      named audience precisely so that it is not read by the room.
    //
    //   2. A room is not where an escalation lives. It has its own page,
    //      its own timeline and its own notification; a line in a chat was
    //      a fourth copy of the status, and the one nobody could correct.
    //
    // The resolution note is still REQUIRED, and the person who raised it
    // still reads it: on the escalation, where the rest of it is.
    //
    // Nothing here posts a message, and the test in
    // server/setup/__tests__/r3b.test.js asserts that this file writes no
    // row into the message table at all, so it cannot quietly come back.

    await logIt(req, row, "escalation_resolved", {
        minutes: minutesSince(row.raised_time),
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
    // NO MAIL ON A REOPEN. Pavithran, 29 December: mail goes out when an
    // escalation is raised and at no other moment. A reopened one is
    // already on every open screen through the socket above, and the
    // people on it are the people who were there the first time.
    await tellThem(fresh, { team: "escalation:updated", person: "escalation:updated", email: false });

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
