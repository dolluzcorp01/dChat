// THE UNREAD BADGE. A number on the Chats icon in the rail and the same
// number in the browser tab title, for somebody who is reading another
// page while a message arrives.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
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

        // SMOKE STEP. The read marker used to send the id of the optimistic
        // copy drawn while a message is being sent, "pending-<nonce>", and
        // the server answered 400 to every one of them. Nothing showed on
        // screen, because a failed read marker is swallowed on purpose, so
        // it lived in the log for as long as nobody read the log. Both
        // sides are watched, because sending is what caused it.
        const refused = [];
        for (const page of [senderPage, readerPage]) {
            page.on("response", (res) => {
                if (!/\/messages\/read$/.test(new URL(res.url()).pathname)) return;
                if (res.status() >= 400) refused.push(`${res.status()} ${res.url()}`);
            });
        }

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

            expect(
                refused,
                "a read marker was refused by the server. The screen hides that, "
                + "so it has to be caught here or not at all."
            ).toEqual([]);
        } finally {
            await one.close();
            await two.close();
        }
    });
});
