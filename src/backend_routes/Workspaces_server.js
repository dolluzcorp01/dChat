// ============================================================================
//  WORKSPACES. The teams a person is in, and who else is in them.
//
//  Mounted at /api/v1/workspaces, behind verifyJWT. One team is one
//  workspace, as the build prompt puts it, and this is the top of the
//  sidebar: without it the conversation list is a set of rooms with no
//  building around them.
//
//  TWO ROUTES AND ONE RULE. req.teams was read from the database on this
//  request by verifyJWT. The list route returns exactly those teams. The
//  member route refuses any team id that is not in it, with the same "not
//  found" a team that does not exist would get.
//
//  WHY THE MEMBER LIST IS SHOWN TO CLIENTS AT ALL. v6: a client user sees
//  only their own workspace and only the employees aligned to their account.
//  That is this list. A client who cannot see who is in the room cannot
//  judge what to put in it, which in a HIPAA-ready app is the difference
//  between a considered message and a careless one.
//
//  WHAT A CLIENT IS NOT TOLD: no employee id, no email address, no role, no
//  tier. A name and which side they are on, which is what a chat window
//  needs and the least that will do. Staff see the ids, because staff screens
//  use them.
// ============================================================================

const express = require("express");

const getDBConnection = require("../../config/db");
const { verifyJWT } = require("./Login_server");
const dadmin = require("../../server/auth/dadmin");
const conv = require("./utils/conversations");

const router = express.Router();

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

router.use(verifyJWT);

// ── GET / ────────────────────────────────────────────────────────────────
// The teams this person is in, with the client each one belongs to.
router.get("/", async (req, res) => {
    try {
        if (!req.teams.length) return res.json({ workspaces: [] });

        const rows = await q(
            `SELECT t.team_id, t.name, t.client_id, c.name AS client_name,
                    c.short_code
               FROM team t
               JOIN client c ON c.client_id = t.client_id
              WHERE t.team_id IN (?)
                AND t.deleted_time IS NULL
                AND t.status = 'active'
                AND c.deleted_time IS NULL
              ORDER BY c.name, t.name`,
            [req.teams]
        );

        res.json({
            workspaces: rows.map((r) => ({
                team_id: Number(r.team_id),
                name: r.name,
                client_id: Number(r.client_id),
                client_name: r.client_name,
                // "HCL Tech - Team 1", the way the build prompt writes it.
                label: `${r.client_name} - ${r.name}`,
            })),
        });
    } catch (e) {
        console.error("workspace list failed:", e.message);
        res.status(503).json({ message: "Could not load your workspaces. Try again shortly." });
    }
});

// ── GET /:id/members ─────────────────────────────────────────────────────
// Everybody in one team. This is the people picker behind starting a DM or a
// group, so it is also the list of who somebody is allowed to message at all.
router.get("/:id/members", async (req, res) => {
    const teamId = Number(req.params.id);
    if (!Number.isInteger(teamId) || !req.teams.includes(teamId)) {
        return res.status(404).json({ message: "Workspace not found." });
    }

    try {
        const rows = await q(
            `SELECT tm.member_key, tm.member_type, tm.emp_id, tm.client_user_id,
                    tm.can_invite, tm.auto_added,
                    cu.first_name, cu.last_name, cu.email AS client_email,
                    cu.status AS client_status
               FROM team_member tm
               LEFT JOIN client_user cu
                      ON cu.client_user_id = tm.client_user_id
                     AND cu.deleted_time IS NULL
              WHERE tm.team_id = ? AND tm.removed_time IS NULL`,
            [teamId]
        );

        const staff = rows.some((r) => r.member_type === "employee")
            ? await dadmin.listActiveEmployees()
            : [];
        const byEmp = new Map(staff.map((p) => [p.emp_id, p]));

        const toStaff = req.actor.kind === "employee";
        // Built by the helper, never by hand here. The key format is what the
        // generated columns in the schema are keyed on, so a second copy of
        // it in a second file is a second thing that can drift from them.
        const me = conv.memberKeyOf(req.actor);

        const members = rows.map((r) => {
            const employee = r.member_type === "employee";
            const person = employee ? byEmp.get(r.emp_id) : null;
            const name = employee
                ? (person ? person.name : r.emp_id)
                : (`${r.first_name || ""} ${r.last_name || ""}`.trim() || r.client_email || "");

            return {
                member_key: r.member_key,
                kind: employee ? "employee" : "client",
                name,
                side: employee ? "Dolluz" : "Client",
                is_me: r.member_key === me,
                auto_added: Boolean(r.auto_added),
                // Staff only, every one of them. A client is told who is in
                // the room and nothing more about them.
                ...(toStaff
                    ? {
                        id: employee ? r.emp_id : Number(r.client_user_id),
                        email: employee ? (person ? person.email : null) : r.client_email,
                        role: employee ? (person ? person.role : null) : null,
                        can_invite: employee ? undefined : Boolean(r.can_invite),
                        status: employee ? undefined : r.client_status,
                    }
                    : {}),
            };
        });

        // Dolluz first, then clients, each alphabetically. The same order on
        // every screen, so a picker and a member list never disagree.
        members.sort((a, b) =>
            a.side === b.side
                ? String(a.name).localeCompare(String(b.name))
                : (a.side === "Dolluz" ? -1 : 1)
        );

        res.json({ team_id: teamId, members });
    } catch (e) {
        console.error("workspace member list failed:", e.message);
        res.status(503).json({ message: "Could not load the people in this workspace. Try again shortly." });
    }
});

module.exports = router;
