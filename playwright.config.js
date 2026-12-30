// The smoke test's settings.
//
// IT DRIVES THE CHROME THAT IS ALREADY ON THE MACHINE, channel "chrome",
// rather than downloading a browser of its own: nobody should have to wait
// for a 300MB download to run the basics, and the browser people actually
// use is the one worth checking in.
//
// IT STARTS NOTHING OF THE DEVELOPER'S. The front end on 3000 and the API
// on 4015 are already running while anybody is working, and a test run
// that started a second copy of either would fight the first for the port.
// If they are not up, the first check says so in one line instead of
// failing twenty times.
//
// THE FAST RUNNER IS THE EXCEPTION AND IT USES ITS OWN PORTS. It serves
// the built bundle on 3100 and stands a second copy of the API on 4115,
// with no SendGrid key so the sign-in codes land in .mail-dev where the
// suite can read them. Both are started here and both are stopped when
// the run ends. 3000 and 4015 are never touched.

const { defineConfig } = require("@playwright/test");

const FRONT = process.env.SMOKE_URL || "http://localhost:3000";

// The suite's own API, when the fast runner asks for one. Not 4015: see
// the note above and e2e/serve-api.js.
const API = (process.env.REACT_APP_API || "").trim()
    || `http://localhost:${process.env.SMOKE_API_PORT || 4115}`;

// A number from the environment, or the default. Written out rather than
// read inline so a typo in a variable name cannot quietly turn a guard off.
const num = (name, fallback) => {
    const given = Number(process.env[name]);
    return Number.isFinite(given) && given >= 0 ? given : fallback;
};

module.exports = defineConfig({
    testDir: "./e2e",
    // One at a time. Two of these would sign the same person in twice and
    // read each other's unread counts.
    workers: 1,
    fullyParallel: false,
    // NINETY SECONDS WAS FOR A SERVER THAT MADE EVERYTHING WAIT. The limit
    // counted requests per machine, so the suite spent its own allowance and
    // then sat out the minute. It counts per person now, nothing waits on
    // the limiter, and a test that needs more than forty-five seconds is
    // telling us something rather than being unlucky.
    timeout: num("SMOKE_TIMEOUT", 45000),

    // NO RETRY WHILE FIXING. A retry doubles the cost of every real failure,
    // which is exactly when the run is slowest and when the answer is
    // wanted soonest. The final full run sets SMOKE_RETRIES=1, and there a
    // check that only ever passes on the retry is a finding, not a pass.
    retries: num("SMOKE_RETRIES", 0),

    // STOP WHEN IT IS CLEARLY BROKEN. One wrong column name in a shared
    // query failed sixty-nine tests over two hours and twice; ten failures
    // say the same thing in minutes. Set SMOKE_MAX_FAILURES=0 for the whole
    // picture when that is what is wanted.
    maxFailures: num("SMOKE_MAX_FAILURES", 10),

    expect: { timeout: num("SMOKE_EXPECT", 10000) },
    // The list as it goes, and a one line per spec summary at the end, which
    // is what says where the time went.
    reporter: [["list"], ["json", { outputFile: "e2e/last-run.json" }]],
    projects: [
        // One sign-in each, kept for the rest of the run.
        { name: "setup", testMatch: /auth\.setup\.js/ },
        {
            name: "dchat",
            testIgnore: /auth\.setup\.js/,
            dependencies: ["setup"],
        },
    ],
    // THE BUILT APP, when the fast runner asks for it. Playwright starts the
    // static server, waits for it, and stops it at the end. It is never the
    // developer's own 3000 or 4015: see e2e/serve-build.js.
    webServer: process.env.SMOKE_BUILD
        ? [
            {
                command: "node e2e/serve-build.js",
                url: FRONT,
                reuseExistingServer: true,
                timeout: 30000,
            },
            {
                command: "node e2e/serve-api.js",
                url: `${API}/api/health`,
                // NEVER REUSE THIS ONE. Something already answering on this
                // port is not known to be a copy with the key unset, and the
                // whole point of it is what it is missing.
                reuseExistingServer: false,
                timeout: 30000,
                stdout: "pipe",
                stderr: "pipe",
            },
        ]
        : undefined,

    use: {
        baseURL: FRONT,
        channel: "chrome",
        headless: process.env.SMOKE_HEADED ? false : true,
        viewport: { width: 1280, height: 900 },
        actionTimeout: num("SMOKE_ACTION", 10000),
        trace: "retain-on-failure",
        video: "off",
    },
});
