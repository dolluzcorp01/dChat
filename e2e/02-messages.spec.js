// MESSAGES, BOTH SIDES AT ONCE. Two browsers, a staff one and a client
// one, in the same room: what one does the other must see without a
// reload, because "it works on my screen" is how a live app gets shipped
// broken.
//
// ONE PAIR OF BROWSERS FOR THE WHOLE FILE. Opening the app costs
// seventeen requests and the server allows 300 a minute from one
// machine, quite rightly; a fresh browser per check spent that budget on
// loading the same screen four times over.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { staff, client, sharedRoom, MISSING } = require("./accounts");
const { openRoom, say, remove, uniqueWords, STATE, settleBetweenTests } = require("./helpers");

settleBetweenTests(test, 3000);

// How long the other side may take to show something. Live means
// seconds, not milliseconds: there is a socket, a database write and a
// render between the two browsers.
const LIVE_WAIT = 25000;

test.describe("messages", () => {
    test.skip(!staff.ready || !client.ready, MISSING);

    let staffCtx;
    let clientCtx;
    let staffPage;
    let clientPage;

    test.beforeAll(async ({ browser }) => {
        staffCtx = await browser.newContext({ storageState: STATE.staff });
        clientCtx = await browser.newContext({ storageState: STATE.client });
        staffPage = await staffCtx.newPage();
        clientPage = await clientCtx.newPage();

        await openRoom(staffPage, sharedRoom);
        await openRoom(clientPage, sharedRoom);
        // A room on screen is not yet a room listening: the socket joins
        // after the page has drawn. Sending into that gap is the test
        // outrunning the app, not the app being slow.
        await clientPage.waitForTimeout(1500);
    });

    test.afterAll(async () => {
        if (staffCtx) await staffCtx.close();
        if (clientCtx) await clientCtx.close();
    });

    test("send, edit and delete, with the other side watching", async () => {
        // ── send ──
        const words = uniqueWords("send");
        await say(staffPage, words);
        await expect(clientPage.locator("article.dz-message", { hasText: words }))
            .toBeVisible({ timeout: LIVE_WAIT });

        // ── edit ──
        const mine = staffPage.locator("article.dz-message", { hasText: words }).last();
        // THE BUBBLE, NOT THE ROW. Since BIG 3 the toolbar only comes out
        // when the pointer is on the message itself: a row is as wide as
        // the window and hovering its empty half used to open a toolbar
        // over the message above.
        await mine.locator(".dz-message-main").hover();
        await mine.getByRole("button", { name: "Edit" }).click();
        const edited = `${words} edited`;
        await staffPage.getByLabel("Write a message").fill(edited);
        await staffPage.getByRole("button", { name: "Save", exact: true }).click();

        await expect(clientPage.locator("article.dz-message", { hasText: edited }))
            .toBeVisible({ timeout: LIVE_WAIT });
        await expect(clientPage.getByText("edited").last()).toBeVisible({ timeout: LIVE_WAIT });

        // ── delete ──
        const changed = staffPage.locator("article.dz-message", { hasText: edited }).last();
        await remove(staffPage, changed);
        await expect(clientPage.getByText("This message was deleted.").last())
            .toBeVisible({ timeout: LIVE_WAIT });
    });

    test("the hover toolbar can be reached, and a reaction goes on and off", async () => {
        const words = uniqueWords("react");
        const mine = await say(staffPage, words);

        // Hover the BUBBLE, then move up to the toolbar, which is the
        // journey that used to lose the hover halfway and take the
        // toolbar with it.
        await mine.locator(".dz-message-main").hover();
        const tools = mine.locator(".dz-message-tools");
        await expect(tools).toBeVisible();

        const thumb = tools.getByRole("button", { name: /React/ }).first();
        await thumb.hover();
        await expect(tools).toBeVisible();
        await thumb.click();

        const reaction = mine.locator(".dz-reaction").first();
        await expect(reaction).toBeVisible();

        // Off again. Anything somebody can do, they can undo.
        await reaction.click();
        await expect(mine.locator(".dz-reaction")).toHaveCount(0);

        // The room is left as it was found.
        await remove(staffPage, mine);
    });

    test("a message can be reached with a keyboard alone", async () => {
        const words = uniqueWords("keys");
        const mine = await say(staffPage, words);

        await mine.focus();
        await expect(mine.locator(".dz-message-tools")).toBeVisible();

        await remove(staffPage, mine);
    });

    // The frozen screens draw a 12 hour clock: "9:42 AM", "4:10 PM". The
    // sidebar is the one exception, where a row from today is the short
    // form with no suffix, as F1 page 2 shows it.
    test("every time on the screen is written the one way", async () => {
        const times = await staffPage.locator("article.dz-message time").allTextContents();
        for (const t of times) {
            // "9:42 AM", never "09:42", "9:42 pm" or "21:42".
            expect(t.trim(), `a message time reads "${t}"`)
                .toMatch(/^(1[0-2]|[1-9]):[0-5]\d(:[0-5]\d)? (AM|PM)$/);
        }

        const sidebar = await staffPage.locator(".dz-room-when").allTextContents();
        for (const t of sidebar) {
            // A room nobody has written in yet has no last message and so
            // no time, and says "No messages yet" where the preview goes.
            // An empty slot there is the room being new, not a time
            // written the wrong way.
            if (!t.trim()) continue;
            // F1 page 2 writes these as 11:02, 10:05, 09:50, then "Mon",
            // then "14 Dec". The hour is padded and there is no suffix.
            expect(t.trim(), `a chat list row reads "${t}"`)
                .toMatch(/^([01]\d|2[0-3]):[0-5]\d$|^[A-Z][a-z]{2}$|^\d{1,2} [A-Z][a-z]{2}$/);
        }
    });
});
