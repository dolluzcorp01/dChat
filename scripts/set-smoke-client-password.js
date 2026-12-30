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
//  THE FENCE. It will only touch an account that is a client user of a client
//  named exactly "Smoke Test Client". Any other address, including a real
//  person who happens to be in e2e/accounts.json by mistake, is refused with
//  the reason on screen and nothing is written.
// ============================================================================

process.env.DOTENV_CONFIG_QUIET = "true";
require("dotenv").config();

const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");

const getDBConnection = require("../config/db");

const ACCOUNTS = path.join(__dirname, "..", "e2e", "accounts.json");
const SMOKE_CLIENT = "Smoke Test Client";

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

    const who = (file && file.client) || {};
    const email = String(who.email || "").trim().toLowerCase();
    const password = String(who.password || "");

    if (!email) stop("e2e/accounts.json has no client email.");
    if (!password) stop("e2e/accounts.json has no client password.");
    // PASSWORD_MIN in src/backend_routes/ClientLogin_server.js. Kept as a
    // number here rather than imported, so this script never loads the route
    // file and its mailer with it.
    if (password.length < 10) {
        stop("The client password in e2e/accounts.json is shorter than 10 characters. dChat refuses it at sign-in, so there is no point writing it.");
    }

    // 3. The account, and the fence around it.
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
        stop(
            `There is no account for ${email} in dchat. Run `
            + "sql/local/recreate_smoke_fixture.sql first: it creates the smoke "
            + "client, its team and this person."
        );
    }

    if (String(user.client_name) !== SMOKE_CLIENT) {
        stop(
            `${email} belongs to "${user.client_name}", not "${SMOKE_CLIENT}". `
            + "This script only ever touches the smoke fixture. Nothing was written."
        );
    }

    // 4. The write. Same hashing as the sign-in route: bcrypt, cost 10.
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

    // 5. And the lockout counter with it, so the next run starts clean.
    //    Every address is counted under 'unknown', real or not: see
    //    src/backend_routes/utils/login_attempts.js.
    const cleared = await q(
        `DELETE FROM login_attempt WHERE identity_type = 'unknown' AND identity = ?`,
        [email]
    );

    console.log("");
    console.log(`Password set on the smoke client account (${email}).`);
    console.log(`Status: active. It was "${user.status}" before.`);
    console.log(
        user.password_hash
            ? "It had a password before; this replaced it."
            : "It had no password before; this is its first."
    );
    console.log(
        (cleared && cleared.affectedRows)
            ? "The sign-in lockout for that address was cleared."
            : "There was no sign-in lockout to clear."
    );
    console.log("");
    console.log("The password itself was never printed and is not in any committed file.");
    console.log("");
}

main()
    .then(() => process.exit(0))
    .catch((e) => {
        // The message only, never the query and never the parameters: the
        // hash and the password are among them.
        console.error(`\nFailed: ${e.message}\n`);
        process.exit(1);
    });
