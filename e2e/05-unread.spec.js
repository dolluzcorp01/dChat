// THE UNREAD BADGE. A number on the Chats icon in the rail and the same
// number in the browser tab title, for somebody who is reading another
// page while a message arrives.

const { test, expect } = require("@playwright/test");
const { staff, client, sharedRoom, MISSING } = require("./accounts");
const { openRoom, say, uniqueWords, STATE, settleBetweenTests, settleBeforeFile } = require("./helpers");

settleBetweenTests(test);
settleBeforeFile(test);

test.describe("unread", () => {
    test.skip(!staff.ready || !client.ready, MISSING);

    test("the rail and the tab title count, and clear when it is read", async ({ browser }) => {
        const one = await browser.newContext({ storageState: STATE.client });
        const two = await browser.newContext({ storageState: STATE.staff });
        const senderPage = await one.newPage();
        const readerPage = await two.newPage();

        try {
            // The reader is somewhere else in the app, which is the whole
            // point: the rail is the only thing that can tell them.
            await readerPage.goto("/escalations");
            await openRoom(senderPage, sharedRoom);
            await senderPage.waitForTimeout(1500);

            const words = uniqueWords("unread");
            await say(senderPage, words);

            const chats = readerPage.locator('a[href="/chats"] .dz-rail-badge').first();
            await expect(chats).toBeVisible({ timeout: 20000 });
            await expect(chats).not.toHaveText("");

            // The tab title says it too, for dChat in a background tab.
            await expect
                .poll(() => readerPage.title(), { timeout: 20000 })
                .toMatch(/^\(\d+\) dChat$/);

            // ── reading it clears both ──
            await openRoom(readerPage, sharedRoom);
            await expect(readerPage.locator("article.dz-message", { hasText: words })).toBeVisible();
            await expect(chats).toBeHidden({ timeout: 20000 });
        } finally {
            await one.close();
            await two.close();
        }
    });
});
