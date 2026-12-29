// ============================================================================
//  PEOPLE, AND MY PROFILE. F1 page 6.
//
//  TWO HALVES OF ONE SCREEN. On the left, the people on this person's teams,
//  grouped by team - "Your HCL Tech team" - each with a dot, their side of
//  the house, and the time it is where they are. On the right, this person's
//  own profile: their status, a status message, the time zone their team
//  sees, their three notification switches, and the way out.
//
//  WHAT A CLIENT IS TOLD, in sir's own words on that screen: "You see an
//  online or away dot only. Your Dolluz admin manages who is on your team."
//  So a client gets a dot and a name and nothing else: no email address, no
//  employee id, no hours, no last seen. A Dolluz person gets the email, the
//  same way every other staff screen does.
//
//  WHO IS ON THE LIST. Everybody who shares a live workspace with this
//  person, and nobody else - the same fence the chat list uses. A client
//  never sees another client, which is feature 6 of F1: "Clients see only
//  the Dolluz people aligned to them. No other clients, ever." Clients in
//  the SAME workspace are a different matter: they are on that person's own
//  team, so they are shown, as the screen shows George on his own team.
//
//  THE TIME IT IS WHERE THEY ARE, which is the "- 9:20 PM IST" on that
//  screen. Worked out from the device zone their own dChat last connected
//  from. Somebody dChat has never heard from has no time shown, never a
//  guess: the same rule as the scheduling hint.
//
//  STATUS IS A DECISION AND THE DOT IS A REPORT, and the two live in
//  different places on purpose. See the note at the top of
//  server/realtime/presence.js.
// ============================================================================

const express = require("express");
const { rateLimit } = require("express-rate-limit");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const conv = require("./utils/conversations");
const personPref = require("./utils/person_pref");
const presence = require("../../server/realtime/presence");
const bus = require("../../server/realtime/bus");
const dadmin = require("../../server/auth/dadmin");
const alwaysIn = require("./utils/always_in");

const router = express.Router();

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { message: "That is a lot of changes at once. Wait a moment." },
});

router.use(verifyJWT);

// The screen's "Do not disturb - 1 hour". One hour, because that is what it
// says: there is no "until I turn it off" on it, and an hour that ends by
// itself is the whole reason somebody is willing to press it.
const DND_MS = 60 * 60 * 1000;

const MAX_STATUS = 80;

const handle = (fn) => (req, res) => {
    Promise.resolve(fn(req, res)).catch((e) => {
        console.error("people failed:", e.message);
        if (!res.headersSent) {
            res.status(503).json({ message: "Could not load that. Try again shortly." });
        }
    });
};

// "9:20 PM IST" for one person, in THEIR zone, rendered on the server
// because only the server knows where they are. Empty when dChat has never
// heard from them, and the screen then draws nothing rather than a guess.
function clockIn(zone, now = new Date()) {
    if (!zone) return "";
    try {
        const parts = new Intl.DateTimeFormat("en-GB", {
            hour: "2-digit", minute: "2-digit", hour12: true,
            timeZoneName: "short", timeZone: zone,
        }).formatToParts(now);
        const got = {};
        for (const part of parts) got[part.type] = part.value;
        if (!got.hour) return "";
        const suffix = String(got.dayPeriod || "").toUpperCase().replace(/\./g, "");
        const tag = got.timeZoneName || "";
        return `${Number(got.hour)}:${got.minute}${suffix ? ` ${suffix}` : ""}${tag ? ` ${tag}` : ""}`;
    } catch (e) {
        // A zone this runtime will not format. No time, and no crash.
        return "";
    }
}

// ── GET / ────────────────────────────────────────────────────────────────
// The people on my teams, grouped by team, and my own profile with them.
router.get("/", handle(async (req, res) => {
    const me = conv.memberKeyOf(req.actor);
    const toStaff = req.actor.kind === "employee";

    const teams = req.teams.length
        ? await q(
            `SELECT t.team_id, t.name, c.name AS client_name
               FROM team t
               JOIN client c ON c.client_id = t.client_id
              WHERE t.team_id IN (?)
                AND t.deleted_time IS NULL
                AND t.status = 'active'
                AND c.deleted_time IS NULL
              ORDER BY c.name, t.name`,
            [req.teams]
        )
        : [];

    const rows = teams.length
        ? await q(
            `SELECT tm.team_id, tm.member_key, tm.member_type, tm.emp_id,
                    tm.client_user_id,
                    cu.first_name, cu.last_name, cu.email AS client_email,
                    cl.name AS client_of
               FROM team_member tm
               LEFT JOIN client_user cu
                      ON cu.client_user_id = tm.client_user_id
                     AND cu.deleted_time IS NULL
               LEFT JOIN client cl ON cl.client_id = cu.client_id
              WHERE tm.team_id IN (?) AND tm.removed_time IS NULL`,
            [teams.map((t) => Number(t.team_id))]
        )
        : [];

    const staff = rows.some((r) => r.member_type === "employee")
        ? await dadmin.listActiveEmployees()
        : [];
    const byEmp = new Map(staff.map((p) => [p.emp_id, p]));

    // THE LEADERSHIP LINE ON THAT SCREEN. Shoban reads "Dolluz leadership",
    // not "Dolluz", and he is the person the always-in setting names. It is
    // read from the setting rather than from a tier, because being in every
    // team is what the screen is describing.
    let leadership = [];
    try {
        leadership = await alwaysIn.alwaysInIds();
    } catch (e) {
        // No setting, no special line. Everybody reads "Dolluz".
        leadership = [];
    }

    const keys = [...new Set(rows.map((r) => r.member_key))];
    const zones = await personPref.zonesFor(keys);
    const dots = presence.statusFor(keys);
    const notes = presence.notesFor(keys);
    const now = new Date();

    const grouped = teams.map((t) => {
        const mine = rows
            .filter((r) => Number(r.team_id) === Number(t.team_id) && r.member_key !== me)
            .map((r) => {
                const employee = r.member_type === "employee";
                const person = employee ? byEmp.get(r.emp_id) : null;
                const name = employee
                    ? (person ? person.name : r.emp_id)
                    : (`${r.first_name || ""} ${r.last_name || ""}`.trim() || r.client_email || "");
                const note = notes[r.member_key] || {};
                return {
                    member_key: r.member_key,
                    kind: employee ? "employee" : "client",
                    name,
                    // "Dolluz", "Dolluz leadership", or the client's name.
                    side: employee
                        ? (leadership.includes(r.emp_id) ? "Dolluz leadership" : "Dolluz")
                        : (r.client_of || "Client"),
                    status: dots[r.member_key] || "offline",
                    status_message: note.status_message || "",
                    // "- 9:20 PM IST", or nothing at all.
                    their_time: clockIn(zones[r.member_key] || "", now),
                    // STAFF ONLY, every bit of it. A client is told who is
                    // on their team and nothing more about them, which is
                    // what the line on sir's screen promises.
                    ...(toStaff
                        ? {
                            id: employee ? r.emp_id : Number(r.client_user_id),
                            email: employee ? (person ? person.email : null) : r.client_email,
                            role: employee ? (person ? person.role : null) : null,
                        }
                        : {}),
                };
            })
            // Dolluz first, then clients, each alphabetically. The same
            // order the workspace member list uses, so two screens listing
            // the same people never disagree about their order.
            .sort((a, b) => (
                a.kind === b.kind
                    ? String(a.name).localeCompare(String(b.name))
                    : (a.kind === "employee" ? -1 : 1)
            ));

        return {
            team_id: Number(t.team_id),
            // "Your HCL Tech team", as the screen heads it.
            heading: `Your ${t.client_name} team`,
            team_name: t.name,
            people: mine,
        };
    });

    return res.json({ teams: grouped, me: await profileOf(req) });
}));

// ── My own profile ───────────────────────────────────────────────────────
// Built once and returned by both the list above and the write below, so a
// screen never has to guess what its own change did.
async function profileOf(req) {
    const me = conv.memberKeyOf(req.actor);
    const prefs = await personPref.prefsFor(me);
    const note = personPref.noteOf(prefs);

    let name = "";
    let email = "";
    let org = "";
    if (req.actor.kind === "employee") {
        const staff = await dadmin.listActiveEmployees();
        const person = staff.find((p) => p.emp_id === req.actor.emp_id);
        name = person ? person.name : req.actor.emp_id;
        email = person ? person.email : "";
        org = "Dolluz";
    } else {
        const rows = await q(
            `SELECT cu.first_name, cu.last_name, cu.email, c.name AS client_name
               FROM client_user cu
               LEFT JOIN client c ON c.client_id = cu.client_id
              WHERE cu.client_user_id = ? LIMIT 1`,
            [Number(req.actor.client_user_id)]
        );
        const person = rows[0];
        name = person ? `${person.first_name || ""} ${person.last_name || ""}`.trim() : "";
        email = person ? person.email : "";
        org = person ? (person.client_name || "") : "";
    }

    return {
        member_key: me,
        kind: req.actor.kind,
        name,
        email,
        org,
        // The three the Status card offers. `choice` is auto, away or dnd,
        // and `dnd_until_ms` is only ever set while the hour is running.
        choice: note.choice,
        dnd_until_ms: note.dnd_until_ms,
        status_message: note.status_message,
        // "Time zone (shown to your team)". DETECTED, NOT CHOSEN: it is
        // whatever this person's browser last reported, written on every
        // connection. There is nothing to pick here, and saying so on the
        // screen is better than a dropdown that silently loses whatever
        // somebody sets the next time they open their laptop.
        zone: prefs.device_zone || "",
        notify_browser: Boolean(prefs.notify_browser),
        notify_unread_email: Boolean(prefs.notify_unread_email),
        notify_escalations: Boolean(prefs.notify_escalations),
        hide_previews: Boolean(prefs.hide_previews),
    };
}

router.get("/me", handle(async (req, res) => res.json({ me: await profileOf(req) })));

// ── PATCH /me ────────────────────────────────────────────────────────────
// The Status card and the Notifications card, saved. Each field is optional:
// a screen that changed one switch sends one switch.
router.patch("/me", writeLimiter, handle(async (req, res) => {
    const me = conv.memberKeyOf(req.actor);
    if (!me) return res.status(401).json({ message: "Not signed in." });

    const body = req.body || {};
    const writes = [];

    if (body.choice !== undefined) {
        const choice = String(body.choice);
        if (!["auto", "away", "dnd"].includes(choice)) {
            return res.status(400).json({ message: "Pick Online, Away or Do not disturb." });
        }
        writes.push(["presence_choice", choice]);
        // THE HOUR IS THE SERVER'S TO SET, not the browser's. A client that
        // could name the moment could name one in 2040, and "Do not disturb
        // - 1 hour" would quietly become "for ever".
        writes.push(["dnd_until_ms", choice === "dnd" ? Date.now() + DND_MS : 0]);
    }

    if (body.status_message !== undefined) {
        const said = String(body.status_message || "").replace(/\s+/g, " ").trim();
        if (said.length > MAX_STATUS) {
            return res.status(400).json({
                message: `A status message is up to ${MAX_STATUS} characters.`,
            });
        }
        writes.push(["status_message", said]);
    }

    for (const key of ["notify_browser", "notify_unread_email", "notify_escalations",
        "hide_previews"]) {
        if (body[key] !== undefined) writes.push([key, Boolean(body[key])]);
    }

    if (!writes.length) return res.status(400).json({ message: "There is nothing to change." });

    for (const [key, value] of writes) {
        // eslint-disable-next-line no-await-in-loop
        const said = await personPref.setPref(me, key, value);
        if (!said.ok) return res.status(503).json({ message: said.message });
    }

    // ── THE DOT MOVES NOW, NOT AT THEIR NEXT CONNECTION ──────────────────
    // presence holds the fast copy and person_pref holds the truth, so the
    // copy is updated here and this person's own teams are told, the same
    // way a tab going quiet tells them. Without this, somebody pressing Do
    // not disturb would stay green to everybody until they next signed in.
    const prefs = await personPref.prefsFor(me);
    const note = personPref.noteOf(prefs);
    presence.setNote(me, note);
    try {
        for (const teamId of req.teams) {
            bus.toTeam(teamId, "presence:changed", {
                member_key: me,
                status: presence.statusOf(me),
                status_message: note.status_message,
                dnd_until_ms: note.dnd_until_ms,
            });
        }
    } catch (e) {
        // A socket that is not attached is not a reason to lose a setting
        // that is already saved.
        console.error("a status change did not reach the socket:", e.message);
    }

    // The key and which setting, NEVER the words: a status message is
    // something a person wrote and is treated like message text.
    console.log(`profile updated for ${me}: ${writes.map(([k]) => k).join(", ")}`);

    return res.json({ me: await profileOf(req) });
}));

module.exports = router;
