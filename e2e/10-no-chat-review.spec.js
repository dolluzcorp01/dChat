// THE PRIVATE CHAT REVIEW IS GONE, AND MUST STAY GONE.
//
// Until phase 5 a super admin could ask to read a one to one chat they
// were not in: with consent, with a reason, against an open escalation,
// and with every opening recorded. It worked. Shoban decided it should
// not exist, and that nothing in dChat may let anybody read another
// person's chat.
//
// This file is what notices if any of it comes back. It is deliberately
// not a test of the removal diff, which the server tests cover; it is a
// test of the running app, in a browser, signed in as the one person who
// used to be allowed.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { STATE, settleBetweenTests, settleBeforeFile } = require("./helpers");

// WHERE THE API IS. The app is served from 3000 and the API answers on
// 4015, so a bare relative /api/... from inside the page goes to the React
// dev server, which answers 200 with index.html for anything it does not
// know. That is not the API saying yes, and a test that believed it would
// pass whatever the server did. The same base the app itself uses.
const API = (process.env.REACT_APP_API || "").trim() || "http://localhost:4015";

// Every address the flow used to answer on. A 404 is the right answer for
// all of them now, including for the super admin.
const GONE = [
    ["GET", "/api/v1/reviews"],
    ["GET", "/api/v1/admin/dm-review"],
    ["POST", "/api/v1/admin/dm-review"],
    ["GET", "/api/v1/admin/dm-review/escalations"],
    ["POST", "/api/v1/admin/dm-review/1/open"],
    ["POST", "/api/v1/admin/dm-review/1/close"],
];

test.describe("nobody can read a chat they are not in", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);

    test.describe("staff", () => {
        test.use({ storageState: STATE.staff });

        test("the Command centre has three views and no fourth", async ({ page }) => {
            await page.goto("/command-centre");

            // The three that are left, in the order the screen draws them.
            for (const name of ["Overview", "Presence report", "Audit log"]) {
                await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
            }

            // And nothing offering to read somebody's chat.
            await expect(page.getByRole("button", { name: /review/i })).toHaveCount(0);
            await expect(page.getByText(/private chat/i)).toHaveCount(0);
        });

        test("typing the old view address lands somewhere sensible, not a blank", async ({ page }) => {
            await page.goto("/command-centre?view=review");

            // An unknown view falls back to the overview rather than
            // drawing nothing. A bookmark from last week must not look
            // like the page is broken.
            await expect(page.getByRole("button", { name: "Overview", exact: true })).toBeVisible();
            await expect(page.getByText(/private chat/i)).toHaveCount(0);
            await expect(page.locator(".dz-cc-review")).toHaveCount(0);
        });

        test("every address the review used is gone, for the super admin too", async ({ page }) => {
            // page.request, not fetch inside the page. It carries this
            // context's real session cookie, which an unauthenticated
            // probe would not (the session gate answers before the router
            // does, so a bare curl gets 401 and proves nothing), and it is
            // not subject to CORS, which a route that no longer exists
            // cannot answer for anyway.
            await page.goto("/chats");
            for (const [method, url] of GONE) {
                const r = await page.request.fetch(`${API}${url}`, {
                    method,
                    data: method === "GET" ? undefined : {
                        conversation_id: 1, escalation_id: 1, reason: "a reason that is long enough",
                    },
                });
                expect(r.status(), `${method} ${url} answered ${r.status()}`).toBe(404);
            }
        });

        test("no chat shows a banner asking to read it", async ({ page }) => {
            await page.goto("/chats");
            await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
            await expect(page.locator(".dz-rv-banner")).toHaveCount(0);
            await expect(page.getByText(/asked to read this chat/i)).toHaveCount(0);
        });
    });

    test.describe("client", () => {
        test.use({ storageState: STATE.client });

        test("a client is never asked to allow a reading, and the addresses 404", async ({ page }) => {
            await page.goto("/chats");
            await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
            await expect(page.getByText(/allow/i).filter({ hasText: /read/i })).toHaveCount(0);

            const r = await page.request.fetch(`${API}/api/v1/reviews`);
            expect(r.status()).toBe(404);
        });
    });
});
