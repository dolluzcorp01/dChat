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
const { signIn, STATE, wearKnownDevice, rememberDevice } = require("./helpers");

// THE BROWSER REMEMBERS WHICH BROWSER IT IS.
//
// A trusted browser is one browser: dChat names it with a cookie of its
// own and a sign-in from anywhere else is sent a code. Playwright starts
// with an empty profile every run, so without this every run would need a
// code read off the disk, and the first failure of the 29 December run was
// exactly that.
//
// So the name is put back before signing in, and kept again afterwards. A
// first run still takes a code, ticks "do not ask again", and pays for
// itself from the second run on.
setup("sign in as the test staff account", async ({ page }) => {
    setup.skip(!staff.ready, MISSING);
    await wearKnownDevice(page.context());
    await signIn(page, staff);
    await rememberDevice(page.context());
    fs.mkdirSync(path.dirname(STATE.staff), { recursive: true });
    await page.context().storageState({ path: STATE.staff });
});

setup("sign in as the test client account", async ({ page }) => {
    setup.skip(!client.ready, MISSING);
    await signIn(page, client);
    fs.mkdirSync(path.dirname(STATE.client), { recursive: true });
    await page.context().storageState({ path: STATE.client });
});
