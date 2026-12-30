// FILES. Upload one in a chat, see it listed, open the preview, download
// it, then take it off again. Anything somebody can put in, they can take
// out.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { staff, sharedRoom, MISSING } = require("./accounts");
const { openRoom, remove, uniqueWords, STATE, settleBetweenTests, settleBeforeFile } = require("./helpers");

settleBetweenTests(test);
settleBeforeFile(test);

// A real PNG, one pixel, written here rather than committed: a binary
// fixture in the repo is one more thing to explain.
const ONE_PIXEL_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
);

test.describe("files", () => {
    test.skip(!staff.ready, MISSING);

    test("upload it, see it, download it, delete it", async ({ browser }) => {
        const ctx = await browser.newContext({ acceptDownloads: true, storageState: STATE.staff });
        const page = await ctx.newPage();

        const name = `smoke-${Date.now().toString(36)}.png`;
        const temp = path.join(os.tmpdir(), name);
        fs.writeFileSync(temp, ONE_PIXEL_PNG);

        try {
            await openRoom(page, sharedRoom);

            // ── upload ──
            await page.setInputFiles('input[type="file"]', temp);
            const words = uniqueWords("file");
            await page.getByLabel("Write a message").fill(words);
            await page.getByRole("button", { name: "Send", exact: true }).click();

            const sent = page.locator("article.dz-message", { hasText: words }).last();
            await expect(sent).toBeVisible();
            await expect(sent.getByText(name)).toBeVisible({ timeout: 20000 });

            // ── it reaches the Files page ──
            await page.goto("/files");
            await expect(page.getByText(name).first()).toBeVisible({ timeout: 20000 });

            // ── download ──
            const row = page.locator(".dz-filerow", { hasText: name }).first();
            const [download] = await Promise.all([
                page.waitForEvent("download", { timeout: 20000 }),
                row.getByRole("button", { name: /Download/ }).first().click(),
            ]);
            expect(await download.suggestedFilename()).toBeTruthy();

            // ── take it off again, from the message it came on ──
            // Through the row's own "Open in chat", which is both the
            // thing a person would press and one page load fewer than
            // walking back to the chat list.
            await row.getByRole("button", { name: /Open in chat/i }).click();
            await expect(page.getByLabel("Write a message")).toBeVisible({ timeout: 25000 });
            const mine = page.locator("article.dz-message", { hasText: words }).last();
            await expect(mine).toBeVisible({ timeout: 25000 });
            await remove(page, mine);
        } finally {
            fs.unlinkSync(temp);
            await ctx.close();
        }
    });
});
