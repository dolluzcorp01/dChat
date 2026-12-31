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

    // SPELLCHECK, 30 December. The browser underlines a misspelt word in
    // the box you write a message in, and nowhere else. A right click in
    // that box has to reach the browser, because that is where the
    // suggestions are, so dChat's own message menu must not open there.
    // AUTOCORRECT, 30 December. Off for everybody until the switch in My
    // profile is turned on, so the first thing to prove is that a typo
    // survives an ordinary run untouched. The suite never turns it on:
    // every other check here types exact words and compares them.
    test("a typo is left exactly as typed while the switch is off", async () => {
        const box = staffPage.locator(".dz-composer-box");
        await box.click();
        await box.fill("");
        // Typed a key at a time, because the fixer watches for the space
        // and a fill would never give it one.
        await box.pressSequentially("seperate ", { delay: 10 });

        await expect(box).toHaveValue("seperate ");
        await expect(staffPage.locator(".dz-composer-fix")).toHaveCount(0);

        // And nothing was downloaded for it: the word lists are only
        // fetched once somebody opts in.
        const fetched = await staffPage.evaluate(() =>
            performance.getEntriesByType("resource").filter((r) => r.name.includes("/dict/")).length);
        expect(fetched, "the word lists were downloaded with the switch off").toBe(0);

        await box.fill("");
    });

    test("My profile offers the switch, and says where the words are kept", async () => {
        const people = await staffCtx.newPage();
        await people.goto("/people");

        const card = people.locator(".dz-people-card", { hasText: "Writing" });
        await expect(card).toBeVisible();

        const toggle = card.locator("input[type='checkbox']");
        await expect(toggle).not.toBeChecked();

        // The promise the card makes, in the card's own words.
        await expect(card).toContainText("nothing you type is sent anywhere");
        await expect(card).toContainText("kept in this browser only");
        await expect(card).toContainText("cleared");

        // Add is refused until there is a word to add, and says so.
        const add = card.getByRole("button", { name: "Add" });
        await expect(add).toBeDisabled();
        await expect(add).toHaveAttribute("title", "Type a word first");

        await people.close();
    });

    // MY WORDS CORRECT TOWARDS THEMSELVES, 31 December. The only step in
    // the suite that turns the fixer on, and it puts the switch and the
    // list back exactly as it found them before it leaves. Nothing is
    // sent: the words are typed into the box and the box is emptied.
    test("a word I added is what my typo of it becomes", async () => {
        const people = await staffCtx.newPage();
        await people.goto("/people");
        const card = people.locator(".dz-people-card", { hasText: "Writing" });

        // The card has to say so where the word is added, or the first
        // fix is a surprise.
        await expect(card).toContainText("corrects towards");
        await expect(card).toContainText("one slip");

        const toggle = card.locator("input[type='checkbox']");
        const wasOn = await toggle.isChecked();
        if (!wasOn) await toggle.check();

        const word = "zylovex";
        await card.locator(".dz-people-input").fill(word);
        await card.getByRole("button", { name: "Add" }).click();
        await expect(card.locator(".dz-people-word", { hasText: word })).toBeVisible();

        try {
            const box = staffPage.locator(".dz-composer-box");
            await box.click();
            await box.fill("");

            // One letter out, and three letters is close enough for a word
            // of my own where the dictionary would still need four.
            await box.pressSequentially("zylovexx ", { delay: 10 });
            await expect(box).toHaveValue(`${word} `);

            // The chip says what changed and offers Undo, and Undo puts
            // the typo back exactly as typed.
            const chip = staffPage.locator(".dz-composer-fix");
            await expect(chip).toContainText(word);
            await chip.getByRole("button", { name: /Undo/i }).click();
            await expect(box).toHaveValue("zylovexx ");

            // A word that is spelt right is never touched, even when one
            // of my words is a slip away from it.
            await box.fill("");
            await box.pressSequentially("about ", { delay: 10 });
            await expect(box).toHaveValue("about ");

            await box.fill("");
        } finally {
            // Back exactly as it was, whatever happened above.
            await people.reload();
            const back = people.locator(".dz-people-card", { hasText: "Writing" });
            const row = back.locator(".dz-people-word", { hasText: word });
            if (await row.count()) await row.getByRole("button").click();
            await expect(back.locator(".dz-people-word", { hasText: word })).toHaveCount(0);
            if (!wasOn) await back.locator("input[type='checkbox']").uncheck();
            await people.close();
        }
    });

    test("the message box is spellchecked and the rest of the screen is not", async () => {
        const body = staffPage.locator("body");
        await expect(body).toHaveAttribute("spellcheck", "false");

        const box = staffPage.locator(".dz-composer-box");
        await expect(box).toHaveAttribute("spellcheck", "true");
        await expect(box).toHaveAttribute("autocorrect", "off");

        // The search box sits under the same page attribute and must not
        // have switched itself back on.
        const search = staffPage.locator("input[type='search'], .dz-search input").first();
        if (await search.count()) {
            expect(await search.evaluate((el) => el.spellcheck), "the chat search box is spellchecked")
                .toBe(false);
        }
    });

    test("a right click in the message box leaves the browser its own menu", async () => {
        const box = staffPage.locator(".dz-composer-box");
        await box.click();
        await box.fill(uniqueWords("teh speling"));
        await box.click({ button: "right" });

        // dChat's message menu belongs to a message. If it opens over the
        // box, the browser's menu was taken away and with it every
        // spelling suggestion.
        await expect(staffPage.locator(".dz-msg-menu")).toHaveCount(0);

        // And the words are still there: nothing swallowed the click.
        await expect(box).not.toHaveValue("");
        await box.fill("");
        await staffPage.keyboard.press("Escape");
    });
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
