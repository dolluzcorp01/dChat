// SIGNING OUT, AND WHY IT IS LAST.
//
// Signing out of dChat ends the session for this account everywhere, not
// only in the window that pressed it: the shared Dolluz cookie goes and
// the server marks the session revoked, which every other tab notices
// within a minute. The stored session the rest of the suite borrows is
// one of those tabs. Run this check in the middle and the suite quietly
// signs itself out halfway down, with the failures landing on whichever
// check happened to be running a minute later.
//
// So it goes at the end, where there is nothing left to take down with
// it. That is a real property of the app being tested, written down,
// rather than an ordering nobody can explain.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { staff, MISSING } = require("./accounts");
const { signIn, signOut, settleBetweenTests, settleBeforeFile } = require("./helpers");

settleBetweenTests(test);
settleBeforeFile(test);

test("signing in and out ends the session", async ({ page }) => {
    test.skip(!staff.ready, MISSING);

    await signIn(page, staff);
    await signOut(page);

    // And the app is genuinely shut, not just hidden behind a card.
    await page.goto("/chats");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});
