// Who the smoke test signs in as, and what to do when nobody has said.
//
// NO CREDENTIAL IS EVER IN THE REPO. The shape is in accounts.example.json
// with empty values; the real thing is e2e/accounts.json, which git ignores.
// A check that needs an account it has not been given is SKIPPED with the
// reason on screen, never failed: a missing local file is not a broken app,
// and a suite that cries wolf is one nobody runs.

const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "accounts.json");

function read() {
    try {
        const raw = JSON.parse(fs.readFileSync(FILE, "utf8"));
        return raw && typeof raw === "object" ? raw : {};
    } catch (e) {
        return {};
    }
}

const file = read();

function personOf(which) {
    const p = (file && file[which]) || {};
    const email = String(p.email || "").trim();
    const password = String(p.password || "").trim();
    return {
        which,
        email,
        password,
        name: String(p.name || "").trim(),
        ready: Boolean(email && password),
    };
}

const staff = personOf("staff");
const client = personOf("client");

// THE EXTRA FIXTURE ACCOUNTS, added 30 December with
// sql/local/test_accounts_fixture.sql. One client account cannot answer
// "does Can invite decide who sees Invite people" and no single client can
// answer "can one client see another's work", so there are now three more:
//
//   clientLead   Can invite ON, in the smoke team
//   clientPlain  Can invite OFF, in the same team
//   clientB      the one person at Smoke Test Client B, which shares no
//                team, no room, no domain and no employee with the first
//
// Each is optional, like everything else in this file: a check that needs
// one it has not been given is SKIPPED with the reason on screen.
const clientLead = personOf("client_lead");
const clientPlain = personOf("client_plain");
const clientB = personOf("client_b");

// The dAdmin sign-in, used ONLY to screenshot and check the dChat pages that
// live inside dAdmin: the Settings page, the Teams page and the new
// Escalation recipients list. It is kept apart from `staff` because it is a
// different app on a different port with a different session, and because it
// needs the Admin tier where the dChat staff account does not.
//
// Empty means every dAdmin check and screenshot is SKIPPED with the reason on
// screen, like everything else in this file. A missing local fixture is not a
// broken app.
const dadmin = (() => {
    const d = (file && file.dadmin) || {};
    const email = String(d.email || "").trim();
    const password = String(d.password || "").trim();
    return {
        which: "dadmin",
        email,
        password,
        // Where the local dAdmin front end answers. 3001 is where it runs
        // beside dChat's 3000; a value in the file wins.
        url: String(d.url || "").trim() || "http://localhost:3001",
        ready: Boolean(email && password),
    };
})();

// The conversation both of them are in, by name, for the two-sided checks.
// Empty means "whichever room is at the top of the list", which is what
// somebody opening dChat does anyway.
const sharedRoom = String((file && file.conversation) || "").trim();

// THE FENCE. The suite sends messages, uploads files and raises
// escalations that nobody can delete afterwards, so it is not allowed to
// do that in a real client's workspace. This is the name of the team it
// may work in, and openRoom refuses any room whose tag is not this.
const team = String((file && file.team) || "").trim();

const MISSING = "No e2e/accounts.json. Copy e2e/accounts.example.json to e2e/accounts.json and fill in a test staff and a test client login. Nothing in that file is committed.";

module.exports = {
    staff, client, clientLead, clientPlain, clientB,
    dadmin, sharedRoom, team, MISSING, FILE,
};
