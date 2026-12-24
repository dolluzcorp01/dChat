// HOW LONG A MESSAGE MAY BE.
//
// The limit is one setting in dAdmin now, read by the server and by the
// box you type in, so the box refuses exactly what the route refuses.
// These drive the real app in a real browser and read the limit from the
// server rather than assuming a number.

const { test, expect } = require("@playwright/test");
const { STATE, settleBetweenTests, settleBeforeFile } = require("./helpers");

// In development the API is a separate origin on 4015, so a relative
// fetch from the page would reach the React dev server and come back as
// HTML. Every call below goes through page.request, which also carries
// the session cookie without needing credentials: "include".
const API = (process.env.REACT_APP_API || "").trim() || "http://localhost:4015";

const SIZES = [
    { tag: "1920x1080", width: 1920, height: 960 },
    { tag: "1366x768", width: 1366, height: 648 },
    { tag: "1366x768 at 125%", width: 1093, height: 518 },
];

test.describe("R3 add-on, how long a message may be", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    test("the composer counts down near the limit and refuses over it", async ({ page }) => {
        await page.goto("/chats");
        const rooms = page.locator(".dz-room");
        await expect(rooms.first()).toBeVisible({ timeout: 25000 });
        await rooms.first().click();

        const box = page.locator(".dz-composer textarea").first();
        await expect(box).toBeVisible();

        const limit = await page.request.get(`${API}/api/v1/login/me`)
            .then(async (r) => (await r.json()).messageMaxChars);
        console.log(`  limit in force: ${limit}`);
        expect(limit).toBeGreaterThanOrEqual(500);
        expect(limit).toBeLessThanOrEqual(10000);

        // Nothing while there is plenty of room.
        await box.fill("a".repeat(10));
        await expect(page.locator(".dz-composer-count")).toHaveCount(0);

        // The counter appears as the end comes into view.
        await box.fill("a".repeat(limit - 20));
        await expect(page.locator(".dz-composer-count")).toContainText("20 characters left");

        // Over it: the warning replaces the counter, and says the TRUE
        // size rather than the clamped one, which is the fix in this
        // round. Send goes grey.
        const over = limit + 2500;
        await box.fill("a".repeat(over));
        await expect(page.locator(".dz-composer-count")).toHaveCount(0);
        const warn = page.locator(".dz-composer-warn");
        await expect(warn).toContainText(String(over));
        await expect(warn).toContainText("2500");
        await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();

        await box.fill("");
    });

    for (const size of SIZES) {
        test(`the counter sits inside the composer at ${size.tag}`, async ({ page }) => {
            await page.setViewportSize({ width: size.width, height: size.height });
            await page.goto("/chats");
            const rooms = page.locator(".dz-room");
            await expect(rooms.first()).toBeVisible({ timeout: 25000 });
            await rooms.first().click();

            const box = page.locator(".dz-composer textarea").first();
            await expect(box).toBeVisible();
            const limit = await page.request.get(`${API}/api/v1/login/me`)
                .then(async (r) => (await r.json()).messageMaxChars);
            await box.fill("a".repeat(limit - 5));

            const count = page.locator(".dz-composer-count");
            await expect(count).toBeVisible();
            const fits = await page.evaluate(() => {
                const c = document.querySelector(".dz-composer-count");
                const shell = document.querySelector(".dz-composer");
                if (!c || !shell) return null;
                const a = c.getBoundingClientRect();
                const b = shell.getBoundingClientRect();
                return a.left >= b.left - 1 && a.right <= b.right + 1;
            });
            expect(fits, "the counter runs outside the composer").toBe(true);
            await box.fill("");
        });
    }
});

// The counter's threshold, after a first sitting with it said it should
// stay out of the way until the very end.
test.describe("how long a message may be, the fix round", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    test("the box stays quiet until the last tenth, then counts", async ({ page }) => {
        await page.goto("/chats");
        const rooms = page.locator(".dz-room");
        await expect(rooms.first()).toBeVisible({ timeout: 25000 });
        await rooms.first().click();

        const box = page.locator(".dz-composer textarea").first();
        await expect(box).toBeVisible();
        const limit = await page.request.get(`${API}/api/v1/login/me`)
            .then(async (r) => (await r.json()).messageMaxChars);

        // Four fifths of the way and still nothing. Almost no message ever
        // comes near the limit, and a counter that is there all the way up
        // is a budget nobody asked for.
        await box.fill("a".repeat(Math.round(limit * 0.8)));
        await expect(page.locator(".dz-composer-count")).toHaveCount(0);

        // The last tenth: now it counts down.
        await box.fill("a".repeat(Math.round(limit * 0.9) + 5));
        await expect(page.locator(".dz-composer-count")).toBeVisible();

        // Over: the red line and a grey Send, before anybody clicks it.
        await box.fill("a".repeat(limit + 1200));
        await expect(page.locator(".dz-composer-warn")).toContainText("1200");
        await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();

        await box.fill("");
    });
});
