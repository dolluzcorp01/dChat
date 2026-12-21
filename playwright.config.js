// The smoke test's settings.
//
// IT DRIVES THE CHROME THAT IS ALREADY ON THE MACHINE, channel "chrome",
// rather than downloading a browser of its own: nobody should have to wait
// for a 300MB download to run the basics, and the browser people actually
// use is the one worth checking in.
//
// IT STARTS NOTHING. The front end on 3000 and the API on 4015 are already
// running while anybody is working, and a test run that started a second
// copy of either would fight the first for the port. If they are not up,
// the first check says so in one line instead of failing twenty times.

const { defineConfig } = require("@playwright/test");

const FRONT = process.env.SMOKE_URL || "http://localhost:3000";

module.exports = defineConfig({
    testDir: "./e2e",
    // One at a time. Two of these would sign the same person in twice and
    // read each other's unread counts.
    workers: 1,
    fullyParallel: false,
    timeout: 90000,
    // One retry, for one reason: dChat allows 300 requests a minute from
    // one machine, and a suite driving two browsers can spend that in a
    // burst through no fault of the app. A real fault fails twice. If a
    // check only ever passes on the retry, treat that as a finding and
    // not as a pass.
    retries: 1,
    expect: { timeout: 10000 },
    reporter: process.env.CI ? [["list"]] : [["list"]],
    projects: [
        // One sign-in each, kept for the rest of the run.
        { name: "setup", testMatch: /auth\.setup\.js/ },
        {
            name: "dchat",
            testIgnore: /auth\.setup\.js/,
            dependencies: ["setup"],
        },
    ],
    use: {
        baseURL: FRONT,
        channel: "chrome",
        headless: process.env.SMOKE_HEADED ? false : true,
        viewport: { width: 1280, height: 900 },
        actionTimeout: 10000,
        trace: "retain-on-failure",
        video: "off",
    },
});
