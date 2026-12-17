// Connection pools, one per database, created on first use.
//
// Copied from dSlip's config/db.js, which is the house pattern: the same
// factory shape, the same timezone and the same date handling, so dChat reads
// a date exactly the way every other dApp does.
//
// dChat opens three: `dchat` (its own), `dadmin` (read only, employees and the
// shared login tables) and `depr` (read only, client companies). The read-only
// part is enforced by MySQL grants as well as by code - see sql/handover.

const fs = require('fs');
const mysql = require('mysql2');

const isProd = process.env.NODE_ENV === 'production';

// ── TLS ──────────────────────────────────────────────────────────────────
// Every connection to MySQL is encrypted. Three reasons, in order of how much
// they matter here:
//
//   1. dChat is being built HIPAA-ready. A database link carrying employee
//      records and, later, who-said-what-to-whom across a machine boundary in
//      the clear is not something to leave until an audit asks about it.
//   2. MySQL 8's default authentication plugin, caching_sha2_password, will
//      only send a password it has not cached over a channel it trusts. Off a
//      TLS connection it asks the client to fetch the server's public key
//      first, and the driver refuses to do that unless told to, which is how
//      this surfaced: PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED on a user whose login
//      had never been cached. Root only worked because its login HAD been.
//   3. It is already on. MySQL 8 generates a certificate and enables TLS at
//      install time, so this costs nothing to switch on.
//
// Two things deliberately NOT done, both of which would also have cleared the
// error and both of which are worse:
//   - allowPublicKeyRetrieval. That fetches the server's key from whoever
//      answers on that port and then encrypts the password to it. On an
//      unauthenticated channel there is nothing to say the answer came from
//      the real server, so it hands the password to whatever is listening.
//   - Moving the user back to mysql_native_password. That is the old, weaker
//      plugin, deprecated in MySQL 8.0 and removed in 9.0, and it would make
//      the password easier to attack to avoid encrypting the link. Backwards.
//
// Local and production differ on ONE point, and it is the right one to differ
// on: whether the certificate is checked. Locally the certificate is the
// self-signed one MySQL made for itself, over a connection to this same
// machine, so there is no third party in the path to impersonate anything and
// nothing to check it against. In production the link crosses a network and
// the certificate is verified against a CA file that has to be configured, so
// a server that cannot prove who it is gets no password.
function sslOptions() {
    if (!isProd) {
        // Encrypted, not verified. Local only, and the server refuses to
        // start in production without a CA file, so this branch cannot be
        // reached there by forgetting something.
        return { rejectUnauthorized: false, minVersion: 'TLSv1.2' };
    }

    const ca = String(process.env.DB_SSL_CA || '').trim();
    if (!ca) {
        // Should be unreachable: server.js checks DB_SSL_CA at start-up in
        // production. Thrown rather than quietly downgraded, because the one
        // thing that must never happen is production silently accepting any
        // certificate at all.
        throw new Error('DB_SSL_CA is required in production. Refusing to connect without a CA to verify against.');
    }

    return {
        ca: fs.readFileSync(ca, 'utf8'),
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        // If the certificate names a host that is not what DB_HOST says,
        // which happens when connecting by IP, set DB_SSL_SERVERNAME to the
        // name on the certificate rather than switching verification off.
        ...(process.env.DB_SSL_SERVERNAME
            ? { servername: String(process.env.DB_SSL_SERVERNAME).trim() }
            : {}),
    };
}

// Store active pools in an object
const pools = {};

// Function to get or create a pool for a given database
function getDBConnection(database) {
    if (!pools[database]) {
        pools[database] = mysql.createPool({
            connectionLimit: 100,
            host: process.env.DB_HOST,
            user: process.env.DB_USER,
            password: process.env.DB_PASSWORD,
            database: database,
            waitForConnections: true,
            queueLimit: 1000,

            // OFF, and deliberately different from dSlip, which has it on.
            //
            // With this on, any value that reaches a statement's text instead
            // of being passed as a parameter can close that statement and run
            // further ones - which turns a single interpolation mistake into
            // "run anything you like" rather than "write the wrong column".
            // dAdmin made the same choice for the same reason.
            //
            // dChat stores messages written by people outside the company, so
            // the cost of being wrong here is higher than anywhere else in the
            // suite. Nothing in dChat sends more than one statement per call.
            // If a future caller genuinely needs a batch, give it its own pool
            // rather than switching this back on for every query in the app.
            multipleStatements: false,

            charset: "utf8mb4",

            // See sslOptions above. Encrypted everywhere, verified in
            // production. Never allowPublicKeyRetrieval.
            ssl: sslOptions(),

            // Everything is India time, like the rest of the suite. DATE
            // columns come back as plain "YYYY-MM-DD" strings - a calendar
            // date, never a JS Date that shifts with a timezone. DATETIME and
            // TIMESTAMP values are read and written as IST.
            timezone: "+05:30",
            dateStrings: ["DATE"],
        });

        console.log(`🔗 Created new connection pool for database: ${database}`);
    }
    return pools[database];
}

module.exports = getDBConnection;

// Exposed so anything that has to open a connection outside the pool factory
// uses the SAME TLS decision rather than its own. Only the grant test does,
// because it connects with no database selected in order to ask MySQL what it
// is refused. One source of truth, so a connection cannot end up unencrypted
// because a second file was written later and forgot.
module.exports.sslOptions = sslOptions;
