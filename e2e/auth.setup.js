// Sign both people in once, and keep the session for the rest of the run.
//
// dChat allows twenty sign-ins from one machine in ten minutes, which is
// the right limit and exactly the one a test suite trips over: signing in
// afresh inside every check locked the suite out of its own app halfway
// down. So it happens here, once, and every other check borrows the
// cookie.

const { test: setup, expect } = require("@playwright/test");
const fs = require("fs");
const path = require("path");
const { staff, client, MISSING } = require("./accounts");
const { signIn, STATE } = require("./helpers");

setup("sign in as the test staff account", async ({ page }) => {
    setup.skip(!staff.ready, MISSING);
    await signIn(page, staff);
    fs.mkdirSync(path.dirname(STATE.staff), { recursive: true });
    await page.context().storageState({ path: STATE.staff });
});

setup("sign in as the test client account", async ({ page }) => {
    setup.skip(!client.ready, MISSING);
    await signIn(page, client);
    fs.mkdirSync(path.dirname(STATE.client), { recursive: true });
    await page.context().storageState({ path: STATE.client });
});
