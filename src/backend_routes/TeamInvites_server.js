// ============================================================================
//  INVITE PEOPLE, FROM INSIDE dCHAT. Sir's F1 page 12.
//
//  A client lead invites colleagues at their own company into their own
//  workspace, without anybody at Dolluz having to do it for them. That is
//  the whole of what these routes are for, and every rule below exists to
//  keep it to exactly that.
//
//  WHO MAY. A CLIENT USER, in THIS team, with can_invite ticked on their own
//  team_member row by an admin on dAdmin's Teams and Mapping. Nobody else:
//
//    - A Dolluz employee cannot invite from here at all, however senior.
//      Employees are switched on in Access Center and told from Invites and
//      Access, and an employee inviting a client user from inside a chat
//      window would be an account created with no admin anywhere near it.
//    - A client user without the tick gets no route and no button.
//    - can_invite is read from the database on every call. A tick taken
//      away in dAdmin stops the next invite, not the next sign-in.
//
//  WHAT THEY MAY. One team: their own, the one named in the URL and checked
//  against req.teams. The invited person lands in that team and nowhere
//  else. "They will join HCL Tech - Team 1 only", in sir's own words.
//
//  WHICH ADDRESSES. Only the client's own allowed domains, typed. A client
//  lead gets NO dEpr bypass: an admin on Configure Clients may add somebody
//  whose address dEpr has vetted, because an admin can see dEpr and judge
//  it. A client lead cannot see dEpr and is not being asked to judge
//  anything, so the rule they get is the simple one on their own screen,
//  "@hcltech.com only", and it is the one the server enforces.
//
//  AND THE SAME THREE REFUSALS EVERY OTHER INVITE GETS. A blocked address,
//  an address that belongs to a Dolluz employee, and somebody who already
//  has an account. Those live in Setup_server's addressCheck, which is
//  reached through the setup API; here they are asked directly, in the same
//  order, against the same tables.
//
//  DOLLUZ IS TOLD. Every invite made here writes to setup_history and shows
//  up on Invites and Access like any other, where an admin can revoke it or
//  block the address. That is sir's "admins are notified and can revoke or
//  block": the trail and the page, not an email nobody reads.
//
//  NO TOKEN IS EVER LOGGED, returned, or put in the trail. Only its hash is
//  stored, exactly as for an admin's invite.
// ============================================================================

const express = require("express");
const crypto = require("crypto");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const dadmin = require("../../server/auth/dadmin");
const mailer = require("./utils/mailer");
const { getSetting } = require("./utils/settings");
const history = require("./utils/setup_history");

const router = express.Router();

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

router.use(verifyJWT);

// The same shape Setup_server uses, so an address judged here and an address
// judged there cannot be judged differently.
const emailOf = (v) => {
    if (typeof v !== "string") return null;
    const e = v.trim().toLowerCase();
    if (e.length < 6 || e.length > 180) return null;
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e)) return null;
    return e;
};

const domainOf = (email) => String(email).split("@")[1] || "";

// ── MAY THIS PERSON INVITE INTO THIS TEAM? ───────────────────────────────
//
//  Read fresh on every call, never from the token. A token lives seven days
//  and a tick box is changed in a second.
async function inviterFor(req, teamId) {
    if (req.actor.kind !== "client" || !req.actor.client_user_id) return null;
    if (!Number.isInteger(teamId) || !req.teams.includes(teamId)) return null;

    const rows = await q(
        `SELECT tm.team_member_id, tm.can_invite,
                t.team_id, t.name AS team_name, t.status AS team_status,
                c.client_id, c.name AS client_name,
                cu.first_name, cu.last_name, cu.email
           FROM team_member tm
           JOIN team t        ON t.team_id = tm.team_id
           JOIN client c      ON c.client_id = t.client_id
           JOIN client_user cu ON cu.client_user_id = tm.client_user_id
          WHERE tm.team_id = ?
            AND tm.member_type = 'client_user'
            AND tm.client_user_id = ?
            AND tm.removed_time IS NULL
            AND t.deleted_time IS NULL
            AND c.deleted_time IS NULL
            AND cu.deleted_time IS NULL
          LIMIT 1`,
        [teamId, req.actor.client_user_id]
    );
    const me = rows[0];
    if (!me || !Number(me.can_invite)) return null;
    return me;
}

async function allowedDomains(clientId) {
    const rows = await q(
        `SELECT domain FROM client_domain
          WHERE client_id = ? AND removed_time IS NULL
          ORDER BY is_primary DESC, domain`,
        [clientId]
    );
    return rows.map((r) => r.domain);
}

// How long a link lasts. The same setting the admin side reads, so one
// number governs every invite in the product.
//
//  THIS ASKED THE SETTINGS TABLE BY HAND AND ASKED IT WRONG. The columns
//  are setting_key and setting_value; this read `key` and `value`, which
//  do not exist, so MySQL answered "unknown column" and the whole route
//  turned that into a 503. The panel reads may_invite off that answer, so
//  a client lead with the tick in dAdmin saw no "Invite people" item at
//  all - not a refusal, nothing - and a reload changed nothing because
//  the next call failed the same way. Found by Pavithran on 30 December.
//
//  So it goes through the one helper every other setting in the product
//  is read through, which knows the column names, knows the default and
//  caches the answer. Nothing in dChat should be writing this query a
//  second time, and a test now says so.
//
//  AND IT CANNOT THROW. A number on a sentence under a box is not a
//  reason to refuse somebody a button they have been given. If the
//  setting cannot be read at all, the product's own default stands.
async function inviteHours() {
    try {
        const raw = Number(await getSetting("invite_expiry_hours"));
        return Number.isFinite(raw) && raw >= 1 && raw <= 720 ? Math.floor(raw) : 72;
    } catch (e) {
        console.error("invite expiry setting could not be read:", e.message);
        return 72;
    }
}

// ── GET /:teamId ─────────────────────────────────────────────────────────
//  What the Invite people panel draws: whether this person may invite, the
//  domains they may invite at, and their own invites so far.
//
//  THEIR OWN. Not the team's and not the client's. An invite made by an
//  admin, or by another lead, is none of this person's business: showing it
//  would tell them who else at their company has been approached, which is
//  not theirs to know.
router.get("/:teamId", async (req, res) => {
    const teamId = Number(req.params.teamId);
    try {
        const me = await inviterFor(req, teamId);
        if (!me) return res.json({ may_invite: false, domains: [], invites: [], hours: 72 });

        //  WHETHER THEY MAY INVITE IS ALREADY DECIDED. Everything below is
        //  detail for the panel - which domains, how long a link lasts,
        //  what they have sent before - and not one of those is a reason
        //  to say no to somebody an admin has said yes to. Each is read
        //  with its own fallback so a slow table or a missing row cannot
        //  turn the answer into may_invite false and take the menu item
        //  off the screen, which is exactly what used to happen.
        const [domains, hours, mine] = await Promise.all([
            allowedDomains(me.client_id).catch((err) => {
                console.error("invite domains could not be read:", err.message);
                return [];
            }),
            inviteHours(),
            q(
                `SELECT ci.invite_id, ci.email, ci.status, ci.created_time, ci.joined_time,
                        ci.expires_at, ci.expires_at < NOW() AS expired,
                        TIMESTAMPDIFF(HOUR, NOW(), ci.expires_at) AS hours_left,
                        (SELECT COUNT(*) FROM blocked_email b
                          WHERE b.client_id = ci.client_id AND b.email = ci.email
                            AND b.unblocked_time IS NULL) AS blocked
                   FROM client_invite ci
                  WHERE ci.invited_by = ? AND ci.client_id = ?
                  ORDER BY ci.created_time DESC
                  LIMIT 50`,
                [`c:${req.actor.client_user_id}`, me.client_id]
            ).catch((err) => {
                console.error("a lead's own invites could not be read:", err.message);
                return [];
            }),
        ]);

        res.json({
            may_invite: true,
            team_id: me.team_id,
            label: `${me.client_name} - ${me.team_name}`,
            team_live: me.team_status === "active",
            domains,
            hours,
            reply_to: me.email,
            invites: mine.map((r) => ({
                invite_id: r.invite_id,
                email: r.email,
                // Blocked beats everything, then the calendar, then the row.
                // The same order of authority the admin page uses.
                status: Number(r.blocked) > 0
                    ? "blocked"
                    : (r.status === "sent" && Number(r.expired) === 1 ? "expired" : r.status),
                created_time: r.created_time,
                joined_time: r.joined_time,
                hours_left: Math.max(0, Number(r.hours_left) || 0),
            })),
        });
    } catch (e) {
        console.error("team invite list failed:", e.message);
        res.status(503).json({ message: "Could not load your invites. Try again shortly." });
    }
});

// One address, judged. Returns a refusal sentence or null.
//
// EVERY ONE OF THESE IS ASKED HERE, on the server, whatever the panel
// believed when it drew its chips.
async function refuse({ email, clientId, domains }) {
    if (!domains.includes(domainOf(email))) {
        return `${email} can't be invited. Only ${domains.map((d) => `@${d}`).join(" or ")}`
            + " addresses can join this workspace.";
    }

    // A colleague of ours is never a client user. Fails closed: if the
    // directory cannot be read we cannot tell a colleague from a customer,
    // and guessing wrong builds a second account for a real person.
    try {
        const colleague = await dadmin.employeeWithEmail(email);
        if (colleague) {
            return `${email} is a Dolluz address. Ask your Dolluz contact to add them instead.`;
        }
    } catch (e) {
        console.error("team invite: directory unreachable:", e.message);
        return "dChat cannot check that address right now. Try again shortly.";
    }

    const blocked = await q(
        `SELECT block_id FROM blocked_email
          WHERE client_id = ? AND email = ? AND unblocked_time IS NULL
          LIMIT 1`,
        [clientId, email]
    );
    // DELIBERATELY VAGUE. A client lead is not told that Dolluz has blocked
    // somebody at their company, because that is a decision about a person
    // and it is not theirs to read. They are told it cannot be done and who
    // to ask.
    if (blocked.length) {
        return `${email} can't be invited. Ask your Dolluz contact.`;
    }

    const existing = await q(
        `SELECT client_user_id, status FROM client_user
          WHERE email = ? AND deleted_time IS NULL
          LIMIT 1`,
        [email]
    );
    if (existing[0]) {
        return `${email} already has a dChat account.`;
    }

    return null;
}

// ── POST /:teamId ────────────────────────────────────────────────────────
//  Send one or more invites. Sir's panel takes several addresses and one
//  Send, so this does too, and it answers per address rather than stopping
//  at the first bad one: a typo in the third address must not throw away
//  the two that were right.
router.post("/:teamId", async (req, res) => {
    const teamId = Number(req.params.teamId);
    try {
        const me = await inviterFor(req, teamId);
        if (!me) return res.status(404).json({ message: "Workspace not found." });
        if (me.team_status !== "active") {
            return res.status(400).json({ message: "This workspace is archived, so nobody can be invited to it." });
        }

        const wanted = Array.isArray(req.body?.emails) ? req.body.emails : [];
        if (!wanted.length) return res.status(400).json({ message: "Enter at least one email address." });
        // A ceiling, so one request cannot post a mailing list.
        if (wanted.length > 10) {
            return res.status(400).json({ message: "Ten addresses at a time at most." });
        }

        const domains = await allowedDomains(me.client_id);
        if (!domains.length) {
            return res.status(400).json({ message: "This workspace has no allowed email domain yet. Ask your Dolluz contact." });
        }
        const hours = await inviteHours();
        const myName = `${me.first_name || ""} ${me.last_name || ""}`.trim() || me.email;

        const sent = [];
        const refused = [];

        for (const raw of wanted) {
            const email = emailOf(raw);
            if (!email) {
                refused.push({ email: String(raw).slice(0, 180), why: "That is not an email address." });
                continue;
            }
            if (sent.some((s) => s.email === email)) continue;

            const why = await refuse({ email, clientId: me.client_id, domains });
            if (why) { refused.push({ email, why }); continue; }

            const token = crypto.randomBytes(32).toString("base64url");
            const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

            // Any live invite to this address at this client is retired, so
            // a second attempt cannot leave two working links.
            await q(
                `UPDATE client_invite SET status = 'revoked', updated_by = ?
                  WHERE client_id = ? AND email = ? AND status = 'sent'`,
                [`c:${req.actor.client_user_id}`, me.client_id, email]
            );

            const made = await q(
                `INSERT INTO client_invite
                     (client_id, team_id, email, invited_by, token_hash, expires_at, status)
                 VALUES (?, ?, ?, ?, ?, NOW() + INTERVAL ? HOUR, 'sent')`,
                [me.client_id, me.team_id, email, `c:${req.actor.client_user_id}`, tokenHash, hours]
            );

            const user = await q(
                `INSERT INTO client_user (client_id, email, status, created_by)
                 VALUES (?, ?, 'invited', ?)`,
                [me.client_id, email, `c:${req.actor.client_user_id}`]
            );

            // Into the team from the start, so the link opens on a workspace
            // rather than on "you are not in a team yet".
            await q(
                `INSERT INTO team_member (team_id, member_type, client_user_id, added_by)
                 VALUES (?, 'client_user', ?, ?)
                 ON DUPLICATE KEY UPDATE removed_time = NULL, removed_by = NULL, added_time = NOW(3)`,
                [me.team_id, user.insertId, `c:${req.actor.client_user_id}`]
            );

            // REPLY-TO IS THE LEAD, as sir's page says: sent as the lead
            // via dChat, with replies going to the lead's own address. A
            // confused invitee reaches the colleague who asked for them,
            // not a noreply box.
            let mailed = true;
            try {
                await mailer.sendTemplate({
                    to: email,
                    template: "client_invite",
                    replyTo: me.email,
                    vars: {
                        inviterName: myName,
                        clientName: me.client_name,
                        hours,
                        link: `${String(process.env.DCHAT_APP_URL || "https://dchat.dolluzcorp.com").replace(/\/+$/, "")}/invite/${token}`,
                    },
                });
            } catch (e) {
                console.error("team invite email could not be sent:", e.message);
                mailed = false;
            }

            // DOLLUZ IS TOLD. The trail carries who invited whom and when,
            // and the invite appears on Invites and Access, where an admin
            // can revoke it or block the address.
            await history.record(req, {
                actor: { emp_id: `c:${req.actor.client_user_id}`, name: myName },
                action: "User invited",
                entity_type: "client_invite",
                entity_id: String(made.insertId),
                client_id: me.client_id,
                team_id: me.team_id,
                summary: `${email} invited to ${me.team_name} by ${myName}, a client lead,`
                    + ` link valid ${hours} hours`,
            });

            sent.push({ email, invite_id: made.insertId, mailed });
        }

        res.status(sent.length ? 201 : 400).json({ sent, refused, hours });
    } catch (e) {
        console.error("team invite failed:", e.message);
        res.status(503).json({ message: "Could not send that invite. Try again shortly." });
    }
});

// ── POST /:teamId/:inviteId/resend and /cancel ───────────────────────────
//  "Resend" and "Cancel" under Your invites, on sir's page.
//
//  THEIR OWN INVITES ONLY, checked by invited_by. A lead cannot resend or
//  cancel an invite an admin made, or one another lead made: it is not
//  theirs, and cancelling somebody else's is a way to quietly keep a person
//  out of a workspace they were meant to be in.
async function myInvite(req, teamId, inviteId) {
    const me = await inviterFor(req, teamId);
    if (!me) return null;
    const rows = await q(
        `SELECT invite_id, email, status, client_id, team_id
           FROM client_invite
          WHERE invite_id = ? AND invited_by = ? AND client_id = ?
          LIMIT 1`,
        [inviteId, `c:${req.actor.client_user_id}`, me.client_id]
    );
    return rows[0] ? { me, invite: rows[0] } : null;
}

router.post("/:teamId/:inviteId/resend", async (req, res) => {
    const teamId = Number(req.params.teamId);
    const inviteId = Number(req.params.inviteId);
    try {
        const found = await myInvite(req, teamId, inviteId);
        if (!found) return res.status(404).json({ message: "Invite not found." });
        const { me, invite } = found;
        if (invite.status === "joined") {
            return res.status(400).json({ message: "They have already joined." });
        }
        if (invite.status === "blocked") {
            return res.status(400).json({ message: "That address cannot be invited. Ask your Dolluz contact." });
        }

        const domains = await allowedDomains(me.client_id);
        const blocked = await q(
            `SELECT block_id FROM blocked_email
              WHERE client_id = ? AND email = ? AND unblocked_time IS NULL LIMIT 1`,
            [me.client_id, invite.email]
        );
        if (blocked.length || !domains.includes(domainOf(invite.email))) {
            return res.status(400).json({ message: "That address cannot be invited. Ask your Dolluz contact." });
        }

        const hours = await inviteHours();
        const token = crypto.randomBytes(32).toString("base64url");
        const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
        const myName = `${me.first_name || ""} ${me.last_name || ""}`.trim() || me.email;

        await q(
            `UPDATE client_invite
                SET token_hash = ?, expires_at = NOW() + INTERVAL ? HOUR,
                    status = 'sent', updated_by = ?
              WHERE invite_id = ?`,
            [tokenHash, hours, `c:${req.actor.client_user_id}`, invite.invite_id]
        );

        let mailed = true;
        try {
            await mailer.sendTemplate({
                to: invite.email,
                template: "client_invite",
                replyTo: me.email,
                vars: {
                    inviterName: myName,
                    clientName: me.client_name,
                    hours,
                    link: `${String(process.env.DCHAT_APP_URL || "https://dchat.dolluzcorp.com").replace(/\/+$/, "")}/invite/${token}`,
                },
            });
        } catch (e) {
            console.error("team invite resend could not be sent:", e.message);
            mailed = false;
        }

        await history.record(req, {
            actor: { emp_id: `c:${req.actor.client_user_id}`, name: myName },
            action: "Invite resent",
            entity_type: "client_invite",
            entity_id: String(invite.invite_id),
            client_id: me.client_id,
            team_id: me.team_id,
            summary: `${invite.email} invited again by ${myName}, a client lead, link valid ${hours} hours`,
        });

        res.json({ invite_id: invite.invite_id, mailed, hours });
    } catch (e) {
        console.error("team invite resend failed:", e.message);
        res.status(503).json({ message: "Could not resend that invite. Try again shortly." });
    }
});

router.post("/:teamId/:inviteId/cancel", async (req, res) => {
    const teamId = Number(req.params.teamId);
    const inviteId = Number(req.params.inviteId);
    try {
        const found = await myInvite(req, teamId, inviteId);
        if (!found) return res.status(404).json({ message: "Invite not found." });
        const { me, invite } = found;
        if (invite.status !== "sent") {
            return res.status(400).json({ message: "Only an invite that is still waiting can be cancelled." });
        }

        await q(
            `UPDATE client_invite SET status = 'revoked', updated_by = ? WHERE invite_id = ?`,
            [`c:${req.actor.client_user_id}`, invite.invite_id]
        );

        // The placeholder account goes with it, unless they have somehow set
        // a password already. A lead cancelling an invite they sent by
        // mistake must not leave a person in the client's list.
        await q(
            `UPDATE client_user
                SET deleted_time = NOW(3), updated_by = ?
              WHERE email = ? AND client_id = ? AND status = 'invited'
                AND password_hash IS NULL AND deleted_time IS NULL`,
            [`c:${req.actor.client_user_id}`, invite.email, me.client_id]
        );

        const myName = `${me.first_name || ""} ${me.last_name || ""}`.trim() || me.email;
        await history.record(req, {
            actor: { emp_id: `c:${req.actor.client_user_id}`, name: myName },
            action: "Invite revoked",
            entity_type: "client_invite",
            entity_id: String(invite.invite_id),
            client_id: me.client_id,
            team_id: me.team_id,
            summary: `${invite.email} cancelled by ${myName}, a client lead, before joining ${me.team_name}`,
        });

        res.json({ invite_id: invite.invite_id, cancelled: true });
    } catch (e) {
        console.error("team invite cancel failed:", e.message);
        res.status(503).json({ message: "Could not cancel that invite. Try again shortly." });
    }
});

module.exports = router;
