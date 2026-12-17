// Connection pools, one per database, created on first use.
//
// Copied from dSlip's config/db.js, which is the house pattern: the same
// factory shape, the same timezone and the same date handling, so dChat reads
// a date exactly the way every other dApp does.
//
// dChat opens three: `dchat` (its own), `dadmin` (read only, employees and the
// shared login tables) and `depr` (read only, client companies). The read-only
// part is enforced by MySQL grants as well as by code - see sql/handover.

const mysql = require('mysql2');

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
