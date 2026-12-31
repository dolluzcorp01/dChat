// ============================================================================
//  Put the smoke client's password on the smoke client's account.
//
//      npm run smoke:set-client-password
//
//  LOCAL ONLY. It refuses to run against a production database.
//
//  WHY THIS EXISTS. The fixture SQL creates the smoke client user with no
//  password at all, because CLAUDE.md forbids a password in any committed
//  file and that file is committed. The password the suite uses lives in
//  e2e/accounts.json, which git ignores. This reads it from there and writes
//  it onto the account with the same bcrypt call the sign-in route uses, so
//  nobody has to type it into a SQL file, paste it into a chat or say it out
//  loud. It is never printed and never logged.
//
//  IT ALSO CLEARS THE LOCKOUT. Five wrong tries lock an address for fifteen
//  minutes, and a suite run that cannot sign in spends five tries in a few
//  seconds and then renews the lock on every run after that. Setting the
//  password without clearing the counter would leave the next run failing for
//  the old reason.
//
//  MORE THAN ONE ACCOUNT NOW. The fixture grew on 30 December: a client
//  lead with Can invite, an ordinary client user without it, and one person
//  at a second client that shares nothing with the first. Each of them needs
//  a password the same way, and typing the command four times with four
//  different files would be four chances to point it at the wrong one. So
//  it reads every client account the file names and sets each in turn.
//
//  EVERY ONE IS OPTIONAL BUT THE FIRST. An account the file does not name is
//  skipped with a line saying so, because a fixture half built is the normal
//  state of a machine somebody has just cloned onto.
//
//  THE FENCE. It will only touch an account that is a client user of a
//  client named exactly "Smoke Test Client" or "Smoke Test Client B". Any
//  other address, including a real person who happens to be in
//  e2e/accounts.json by mistake, is refused with the reason on screen and
//  NOTHING IS WRITTEN FOR THAT ACCOUNT. One refusal does not stop the
//  others: they are separate accounts and a typo in one is not a reason to
//  leave the rest without passwords.
// ============================================================================

process.env.DOTENV_CONFIG_QUIET = "true";
require("dotenv").config();

const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");

const getDBConnection = require("../config/db");

const ACCOUNTS = path.join(__dirname, "..", "e2e", "accounts.json");

// The two clients this script is allowed to touch, and nothing else ever.
const SMOKE_CLIENTS = ["Smoke Test Client", "Smoke Test Client B"];

// Which entries in e2e/accounts.json are client sign-ins, in the order they
// are reported. The first is required; the rest are the fixture's extras and
// are skipped when the file does not name them.
//
// The words beside each one are what gets printed, so somebody reading the
// output knows which account they are looking at without opening the file.
const CLIENT_KEYS = [
    ["client", "the original smoke client user"],
    ["client_lead", "the client lead, Can invite ON"],
    ["client_plain", "an ordinary client user, Can invite OFF"],
    ["client_b", "the person at Smoke Test Client B"],
];

const db = () => getDBConnection(process.env.DB_NAME);

const q = (sql, params = []) =>
    new Promise((resolve, reject) =>
        db().query(sql, params, (e, r) => (e ? reject(e) : resolve(r)))
    );

function stop(why) {
    console.error(`\nSTOPPED. ${why}\n`);
    process.exit(1);
}

async function main() {
    // 1. Never in production. The check is on the environment and on the
    //    database host, because either one being wrong is enough.
    if (process.env.NODE_ENV === "production") {
        stop("NODE_ENV is production. This script is local only.");
    }
    const host = String(process.env.DB_HOST || "").trim().toLowerCase();
    if (host && !["localhost", "127.0.0.1", "::1"].includes(host)) {
        stop(`DB_HOST is ${host}, not this machine. This script is local only.`);
    }

    // 2. The password, from the file git ignores.
    if (!fs.existsSync(ACCOUNTS)) {
        stop(
            "There is no e2e/accounts.json. Copy e2e/accounts.example.json to "
            + "e2e/accounts.json and fill in the smoke staff and smoke client "
            + "logins first. Nothing in that file is committed."
        );
    }

    let file = {};
    try {
        file = JSON.parse(fs.readFileSync(ACCOUNTS, "utf8")) || {};
    } catch (e) {
        stop("e2e/accounts.json is not valid JSON. Fix the file and run this again.");
    }

    // ── ONE ACCOUNT ──────────────────────────────────────────────────────
    //  Everything that can go wrong with one of them, in order, and each
    //  one reported rather than thrown: a bad entry is skipped and the
    //  next account is still done.
    async function setOne(key, what) {
        const who = (file && file[key]) || {};
        const email = String(who.email || "").trim().toLowerCase();
        const password = String(who.password || "");
        const label = `${key} (${what})`;

        if (!email && !password) return { key, label, skipped: "not in e2e/accounts.json" };
        if (!email) return { key, label, refused: "an entry with a password and no address" };
        if (!password) return { key, label, refused: "an entry with an address and no password" };

        // PASSWORD_MIN in src/backend_routes/ClientLogin_server.js. Kept as a
        // number here rather than imported, so this script never loads the
        // route file and its mailer with it.
        if (password.length < 10) {
            return {
                key,
                label,
                refused: "the password is shorter than 10 characters, and dChat "
                    + "refuses it at sign-in, so there is no point writing it",
            };
        }

        const rows = await q(
            `SELECT cu.client_user_id, cu.status, cu.password_hash, c.name AS client_name
               FROM client_user cu
               JOIN client c ON c.client_id = cu.client_id
              WHERE cu.email = ?
              LIMIT 1`,
            [email]
        );

        const user = rows[0];
        if (!user) {
            return {
                key,
                label,
                refused: "there is no such account in dchat. Run "
                    + "sql/local/recreate_smoke_fixture.sql and then "
                    + "sql/local/test_accounts_fixture.sql first",
            };
        }

        // THE FENCE. The name of the client this person belongs to, read from
        // the database, not from the file that named the address.
        if (!SMOKE_CLIENTS.includes(String(user.client_name))) {
            return {
                key,
                label,
                refused: `it belongs to "${user.client_name}", which is not a smoke `
                    + "fixture client. Nothing was written for it",
            };
        }

        // The write. Same hashing as the sign-in route: bcrypt, cost 10.
        const hash = bcrypt.hashSync(password, 10);

        await q(
            `UPDATE client_user
                SET password_hash = ?,
                    status        = 'active',
                    deleted_time  = NULL,
                    updated_by    = 'SMOKE FIXTURE'
              WHERE client_user_id = ?`,
            [hash, user.client_user_id]
        );

        // And the lockout counter with it, so the next run starts clean.
        // Every address is counted under 'unknown', real or not: see
        // src/backend_routes/utils/login_attempts.js.
        const cleared = await q(
            `DELETE FROM login_attempt WHERE identity_type = 'unknown' AND identity = ?`,
            [email]
        );

        return {
            key,
            label,
            email,
            client: user.client_name,
            wasStatus: user.status,
            hadPassword: Boolean(user.password_hash),
            lockoutCleared: Boolean(cleared && cleared.affectedRows),
        };
    }

    // ── EVERY ACCOUNT THE FILE NAMES ─────────────────────────────────────
    //  In order, one at a time. Not in parallel: four bcrypt hashes at once
    //  on a slow laptop is four seconds of nothing happening, and the order
    //  of the output is what makes it readable.
    const results = [];
    for (const [key, what] of CLIENT_KEYS) {
        // eslint-disable-next-line no-await-in-loop
        results.push(await setOne(key, what));
    }

    const first = results.find((r) => r.key === "client");
    if (first && (first.refused || first.skipped)) {
        stop(
            `The main smoke client account could not be set: ${first.refused || first.skipped}. `
            + "Nothing else was attempted for it."
        );
    }

    console.log("");
    for (const r of results) {
        if (r.skipped) {
            console.log(`- ${r.label}: skipped, ${r.skipped}.`);
            continue;
        }
        if (r.refused) {
            console.log(`- ${r.label}: REFUSED, ${r.refused}.`);
            continue;
        }
        console.log(`- ${r.label}: password set on ${r.email} (${r.client}).`);
        console.log(`    Status: active. It was "${r.wasStatus}" before.`);
        console.log(
            r.hadPassword
                ? "    It had a password before; this replaced it."
                : "    It had no password before; this is its first."
        );
        if (r.lockoutCleared) console.log("    The sign-in lockout for that address was cleared.");
    }

    const done = results.filter((r) => !r.skipped && !r.refused).length;
    const refused = results.filter((r) => r.refused).length;

    console.log("");
    console.log(`${done} account${done === 1 ? "" : "s"} set, ${refused} refused.`);
    console.log("No password was printed, and none is in any committed file.");
    console.log("");

    // A refusal is not a crash, and it is not a success either: the suite
    // will skip whatever that account was for, and the person running this
    // should know before the suite tells them.
    if (refused) process.exitCode = 1;
}

main()
    // process.exitCode is 1 when an account was refused. Exiting with a
    // hard 0 here would throw that away and report a clean run.
    .then(() => process.exit(process.exitCode || 0))
    .catch((e) => {
        // The message only, never the query and never the parameters: the
        // hash and the password are among them.
        console.error(`\nFailed: ${e.message}\n`);
        process.exit(1);
    });
