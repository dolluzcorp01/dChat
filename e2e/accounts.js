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

module.exports = { staff, client, sharedRoom, team, MISSING, FILE };
