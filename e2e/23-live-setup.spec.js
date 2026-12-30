// WHAT dAdmin CHANGES, dChat SHOWS, WITHOUT A RELOAD. Round 1.
//
// Two halves, and only one of them can be driven from here.
//
// THE HALF THIS FILE PROVES is the backup: coming back to the tab makes
// the open screens re-ask the server. That needs no second app and no
// socket, so it is checked against the real screen in a real browser.
//
// THE HALF IT CANNOT is the event itself. The push comes out of dAdmin's
// setup pages, which are not in this suite and are not pointed at the
// smoke client's database, and the smoke suite may never open a room
// outside the Smoke Test Client. The wiring either side of the socket is
// proved in server/setup/__tests__/live_setup.test.js instead: that the
// four routes emit, that the payload carries the news and not the
// answer, and that the browser re-asks rather than patching what it
// already had.
//
// NOT RUN UNTIL THE END OF PHASE 4. CLAUDE.md: the step is written in the
// round that builds the thing, and the suite runs once, at the end.

const fs = require("fs");
const path = require("path");
const os = require("os");

const { test, expect } = require("./smoke-test");
const { staff, client, sharedRoom, MISSING } = require("./accounts");
const {
    STATE, settleBetweenTests, settleBeforeFile, openRoom, remove, uniqueWords,
} = require("./helpers");

// One pixel, written here rather than committed, exactly as the files spec
// does it: a binary fixture in the repo is one more thing to explain.
const ONE_PIXEL_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
);

test.describe("Coming back to the tab catches up", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);

    let ctx;
    let page;

    test.beforeAll(async ({ browser }) => {
        ctx = await browser.newContext({ storageState: STATE.staff });
        page = await ctx.newPage();
    });

    test.afterAll(async () => {
        if (ctx) await ctx.close();
    });

    test("the chat list re-asks the server when the tab comes back", async () => {
        await page.goto("/chats");
        await expect(page.locator(".dz-room").first()).toBeVisible({ timeout: 25000 });

        let asked = 0;
        const count = (req) => {
            if (req.url().includes("/api/v1/conversations")) asked += 1;
        };
        page.on("request", count);

        // The throttle is ten seconds, and the page has just loaded.
        await page.waitForTimeout(10500);

        // A tab that is hidden and then shown again: the same pair of
        // events the browser sends when somebody switches back.
        await page.evaluate(() => {
            document.dispatchEvent(new Event("visibilitychange"));
            window.dispatchEvent(new Event("focus"));
        });

        await expect.poll(() => asked, { timeout: 10000 }).toBeGreaterThan(0);
        page.off("request", count);
    });

    test("and it does not ask again straight away", async () => {
        let asked = 0;
        const count = (req) => {
            if (req.url().includes("/api/v1/conversations")) asked += 1;
        };
        page.on("request", count);

        // Three in a row, inside the ten seconds. One refetch at most,
        // or a person moving between two windows would hammer the server.
        for (let i = 0; i < 3; i += 1) {
            await page.evaluate(() => window.dispatchEvent(new Event("focus")));
            await page.waitForTimeout(300);
        }
        await page.waitForTimeout(1500);
        expect(asked, "the focus refetch is not throttled").toBeLessThanOrEqual(1);
        page.off("request", count);
    });

    test("a hidden tab asks for nothing at all", async () => {
        let asked = 0;
        const count = (req) => {
            if (req.url().includes("/api/v1/conversations")) asked += 1;
        };
        page.on("request", count);

        // Hidden, and past the throttle: still nothing, because a tab
        // nobody is looking at has nothing to catch up on yet.
        await page.evaluate(() => {
            Object.defineProperty(document, "visibilityState", {
                configurable: true, get: () => "hidden",
            });
            document.dispatchEvent(new Event("visibilitychange"));
        });
        await page.waitForTimeout(11000);
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await page.waitForTimeout(1500);
        expect(asked, "a hidden tab is polling the server").toBe(0);

        await page.evaluate(() => {
            delete document.visibilityState;
        });
        page.off("request", count);
    });
});

// ── ROUND 3: THE FILES PAGE, WHILE SOMEBODY ELSE IS SENDING ─────────────
//
// The only one of rounds 2 and 3 a browser can drive on its own. The
// People roster needs somebody added to a team, the Apps rail needs a
// grant in Access Center, and every round 2 action is an admin screen in
// dAdmin: all of those are proved in
// server/setup/__tests__/live_setup_r2_r3.test.js and
// server/realtime/__tests__/apps_watch.test.js instead.

test.describe("The Files page keeps up while somebody else sends", () => {
    test.skip(!staff.ready || !client.ready, MISSING);
    settleBeforeFile(test);
    settleBetweenTests(test);

    test("a file sent in a chat appears in the other side's Files page", async ({ browser }) => {
        const staffCtx = await browser.newContext({ storageState: STATE.staff });
        const clientCtx = await browser.newContext({ storageState: STATE.client });
        const sender = await staffCtx.newPage();
        const watcher = await clientCtx.newPage();

        const name = `live-${Date.now().toString(36)}.png`;
        const temp = path.join(os.tmpdir(), name);
        fs.writeFileSync(temp, ONE_PIXEL_PNG);

        try {
            // The watcher sits on Files and never reloads it again.
            await watcher.goto("/files");
            await expect(watcher.getByRole("heading", { name: "Files" }))
                .toBeVisible({ timeout: 25000 });
            await expect(watcher.getByText(name)).toHaveCount(0);

            await openRoom(sender, sharedRoom);
            await sender.setInputFiles('input[type="file"]', temp);
            const words = uniqueWords("live file");
            await sender.getByLabel("Write a message").fill(words);
            await sender.getByRole("button", { name: "Send", exact: true }).click();

            // No reload, no click: the page is listening to the same
            // message event the conversation listens to.
            await expect(watcher.getByText(name).first()).toBeVisible({ timeout: 20000 });

            // And it goes again when the message carrying it goes.
            await remove(sender, words);
            await expect(watcher.getByText(name)).toHaveCount(0, { timeout: 20000 });
        } finally {
            fs.unlinkSync(temp);
            await staffCtx.close();
            await clientCtx.close();
        }
    });

    test("the list does not jump while somebody is deep in it", async ({ browser }) => {
        const ctx = await browser.newContext({ storageState: STATE.staff });
        const page = await ctx.newPage();
        try {
            await page.goto("/files");
            await expect(page.getByRole("heading", { name: "Files" }))
                .toBeVisible({ timeout: 25000 });

            const more = page.getByRole("button", { name: /Show more/i });
            // Only worth checking when the smoke client has enough files
            // for a second page. With fewer, there is no deep to be in.
            if (await more.count()) {
                const before = await page.locator(".dz-filerow").count();
                await more.first().click();
                await expect.poll(() => page.locator(".dz-filerow").count())
                    .toBeGreaterThan(before);
                const deep = await page.locator(".dz-filerow").count();

                // Sitting there with pages open: nothing collapses it back.
                await page.waitForTimeout(3000);
                expect(await page.locator(".dz-filerow").count()).toBe(deep);
            }
        } finally {
            await ctx.close();
        }
    });
});
