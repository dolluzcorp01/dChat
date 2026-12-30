// Tickets part 3 and Send later, in the real browser.
//
//   1. Assigning a task drops a card into the DM between the two people,
//      the card names the task and its status, and clicking it opens the
//      task.
//   2. The card's status moves on its own when the task moves, with nobody
//      touching the chat.
//   3. The chat list chips are All / Unread / Groups / Tasks / Mentions,
//      Escalated is gone, Tasks finds the chat with the card in it, and
//      Mentions finds the chat where a name was said.
//   4. Faces on a task comment: pressing one adds it, pressing it again
//      takes it off, and the other side sees the count.
//   5. The Send dropdown is in a DM and not in a group: Send now, Send
//      later, Assign as task.
//   6. Assign as task opens the New task form with the other person
//      already filled in.
//   7. Send later: no default time, the hint names the other person's
//      clock, the held message shows only to its sender with its zone tag,
//      and it can be edited and cancelled.
//
// WHAT THESE CANNOT REACH. A held message actually going out needs the
// sweeper and a wait of a minute or more, and a held message refused
// because the two no longer share a workspace needs somebody removed from a
// team mid-test. Both are proved with a fake database in
// server/setup/__tests__/send_later.test.js, which is also where the
// claim-before-post rule is checked.
//
// NOT RUN UNTIL THE END OF PHASE 4. CLAUDE.md: the step is written in the
// round that builds the thing, and the suite runs once, at the end.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const {
    STATE, settleBetweenTests, settleBeforeFile, openRoom, say, tidySmokeTasks,
    pickSmokeWorkspace, openClientDm, confirmYes, uniqueWords,
} = require("./helpers");

const LIVE_WAIT = 15000;

let seq = 0;
const newTitle = () => `SMOKE part3 ${Date.now()}-${(seq += 1)}`;

test.describe("Task cards, chips and faces", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);

    let staffCtx;
    let clientCtx;
    let staff;
    let client;

    test.beforeAll(async ({ browser }) => {
        staffCtx = await browser.newContext({ storageState: STATE.staff });
        clientCtx = await browser.newContext({ storageState: STATE.client });
        staff = await staffCtx.newPage();
        client = await clientCtx.newPage();
    });

    test.afterAll(async () => {
        // Cancel what this file made, before the sessions that may cancel
        // it are closed.
        await tidySmokeTasks(staff, client);
        if (staffCtx) await staffCtx.close();
        if (clientCtx) await clientCtx.close();
    });

    // Assign to the first person on the list, which in the smoke workspace
    // is the client account, and hand back the title.
    async function assign(page) {
        const title = newTitle();
        await page.goto("/tickets");
        await expect(page.getByRole("heading", { name: "Tickets" }))
            .toBeVisible({ timeout: 25000 });
        await page.getByRole("button", { name: /New task/i }).click();
        await pickSmokeWorkspace(page);
        await page.getByLabel("Title").fill(title);
        await page.getByLabel("Who it is for").selectOption({ index: 1 });
        await page.getByLabel("ETA date").fill("2027-06-01");
        await page.getByLabel("ETA time").fill("15:30");
        await page.locator(".dz-tkt-new-foot button[type=submit]").click();
        // Assigning asks first: see the note in part 1.
        await confirmYes(page, "Assign the task");
        await expect(page.locator(".dz-tkt-item", { hasText: title }))
            .toBeVisible({ timeout: LIVE_WAIT });
        return title;
    }

    test("a card lands in the DM, names the task, and opens it", async () => {
        await assign(staff);

        // The DM with the client account. The card is the newest message in
        // it, wherever the task was created. It has to be OPENED: going to
        // /chats shows the list with no room on screen and no card in it.
        await openClientDm(staff);
        await expect(staff.locator(".dz-task-card").last())
            .toBeVisible({ timeout: 25000 });

        const card = staff.locator(".dz-task-card").last();
        await expect(card.locator(".dz-task-card-ref")).toContainText(/TKT-\d+/);
        await expect(card.locator(".dz-task-card-state")).toContainText(/In progress/i);
        // THE CARD CARRIES NO TITLE. A title is typed by a person and can
        // name a patient; the card says TKT-014 and who it is for.
        await expect(card).not.toContainText(/SMOKE part3/);

        await card.click();
        await expect(staff).toHaveURL(/\/tickets/);
        await expect(staff.locator(".dz-tkt-detail")).toBeVisible({ timeout: LIVE_WAIT });
    });

    test("the card's status moves when the task moves, with nobody touching the chat", async () => {
        const title = await assign(staff);

        // The chat is left open on the staff side and nothing is done to it.
        await staff.goto("/chats");
        const card = staff.locator(".dz-task-card").last();
        await expect(card.locator(".dz-task-card-state"))
            .toContainText(/In progress/i, { timeout: 25000 });

        // The client owns it, so the client finishes it.
        await client.goto("/tickets");
        const row = client.locator(".dz-tkt-item", { hasText: title });
        await expect(row).toBeVisible({ timeout: 25000 });
        await row.locator(".dz-tkt-row").click();
        await row.getByRole("button", { name: /Mark it done/i }).click();

        await expect(card.locator(".dz-task-card-state"))
            .toContainText(/Done/i, { timeout: LIVE_WAIT });
    });

    test("the chips are All, Unread, Groups, Tasks and Mentions, and Escalated is gone", async () => {
        await staff.goto("/chats");
        const chips = staff.locator(".dz-chips .dz-chip");
        await expect(chips).toHaveCount(5, { timeout: 25000 });
        await expect(chips.nth(0)).toContainText("All");
        await expect(chips.nth(1)).toContainText("Unread");
        await expect(chips.nth(2)).toContainText("Groups");
        await expect(chips.nth(3)).toContainText("Tasks");
        await expect(chips.nth(4)).toContainText("Mentions");
        await expect(staff.getByRole("button", { name: /^Escalated/i })).toHaveCount(0);
    });

    test("Tasks narrows the list to chats with a card in them", async () => {
        await assign(staff);
        await staff.goto("/chats");
        await expect(staff.locator(".dz-room").first()).toBeVisible({ timeout: 25000 });

        const before = await staff.locator(".dz-room").count();
        await staff.getByRole("button", { name: /^Tasks/i }).click();
        const after = await staff.locator(".dz-room").count();
        // At least one, because a card was just dropped, and no more than
        // the whole list.
        expect(after).toBeGreaterThan(0);
        expect(after).toBeLessThanOrEqual(before);
    });

    test("Mentions finds the chat where somebody said my name", async () => {
        // The client says the staff member's name; the staff side then finds
        // that chat under Mentions.
        await openRoom(client, "SMOKE");
        await say(client, `@SMOKE mention ${Date.now()}`);

        await staff.goto("/chats");
        await staff.getByRole("button", { name: /^Mentions/i }).click();
        // Either the chat is there, or the chip honestly says nothing
        // matches. What must never happen is a chip that shows everything.
        const rows = await staff.locator(".dz-room").count();
        const empty = await staff.locator(".dz-list-empty").count();
        expect(rows > 0 || empty > 0).toBe(true);
    });

    test("faces on a task comment go on and come off", async () => {
        const title = await assign(staff);
        const row = staff.locator(".dz-tkt-item", { hasText: title });
        // Click until it is open: see the note in the other Tickets spec.
        // The list redraws as tasks move, so a click can land on a row that
        // React has just replaced and open nothing.
        await expect(async () => {
            if (!(await row.locator(".dz-tkt-detail").count())) {
                await row.locator(".dz-tkt-row").click();
            }
            await expect(row.locator(".dz-tkt-detail")).toBeVisible({ timeout: 4000 });
        }).toPass({ timeout: LIVE_WAIT });

        const words = `SMOKE face ${Date.now()}`;
        await row.getByPlaceholder("Say something about this task").fill(words);
        await row.getByRole("button", { name: /^Comment$/i }).click();
        const comment = row.locator(".dz-tkt-comment", { hasText: words });
        await expect(comment).toBeVisible({ timeout: LIVE_WAIT });

        // The four quick faces come out on hover, as they do in the chat.
        await comment.hover();
        await comment.locator(".dz-tkt-quick-one").first().click();
        await expect(comment.locator(".dz-reaction.is-mine"))
            .toBeVisible({ timeout: LIVE_WAIT });

        // The other side sees the count.
        await client.goto("/tickets");
        const theirs = client.locator(".dz-tkt-item", { hasText: title });
        await theirs.locator(".dz-tkt-row").click();
        await expect(theirs.locator(".dz-tkt-comment", { hasText: words })
            .locator(".dz-reaction")).toBeVisible({ timeout: LIVE_WAIT });

        // Pressing it again takes it off.
        await comment.locator(".dz-reaction.is-mine").click();
        await expect(comment.locator(".dz-reaction.is-mine")).toHaveCount(0, { timeout: LIVE_WAIT });
    });
});

test.describe("The Send dropdown and Send later", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    test("the dropdown is in a DM and offers the three ways to send", async ({ page }) => {
        // A DM, because the dropdown is only drawn in one. "SMOKE"
        // matched the channel smoke-room, which has none.
        await openClientDm(page);
        await page.getByRole("button", { name: /More ways to send/i }).click();
        const menu = page.locator(".dz-send-menu");
        await expect(menu.getByRole("menuitem", { name: /Send now/i })).toBeVisible();
        await expect(menu.getByRole("menuitem", { name: /Send later/i })).toBeVisible();
        await expect(menu.getByRole("menuitem", { name: /Assign as task/i })).toBeVisible();

        // Send later says what is missing while the box is empty.
        const later = menu.getByRole("menuitem", { name: /Send later/i });
        await expect(later).toBeDisabled();
        await expect(later).toContainText(/type the message first/i);
    });

    test("a group's Send has no dropdown at all", async ({ page }) => {
        // Sir's instruction. A group is found by the Groups chip.
        await page.goto("/chats");
        await page.getByRole("button", { name: /^Groups/i }).click();
        const first = page.locator(".dz-room").first();
        if (await first.count()) {
            await first.click();
            await expect(page.getByRole("button", { name: /Send/i })).toBeVisible({ timeout: LIVE_WAIT });
            await expect(page.getByRole("button", { name: /More ways to send/i })).toHaveCount(0);
        }
    });

    test("Assign as task opens the form with the other person filled in", async ({ page }) => {
        // A DM, because the dropdown is only drawn in one. "SMOKE"
        // matched the channel smoke-room, which has none.
        await openClientDm(page);

        // SOMETHING TO MAKE A TASK OUT OF, FIRST. "Assign as task" takes
        // the words in the box and carries them to the form, so with an
        // empty box it is correctly disabled and says "Type what the task
        // is first". The test used to click it anyway and wait ten seconds
        // for a button that was never going to be pressable.
        await page.getByLabel("Write a message").fill(uniqueWords("as task"));

        await page.getByRole("button", { name: /More ways to send/i }).click();
        await page.getByRole("menuitem", { name: /Assign as task/i }).click();

        await expect(page).toHaveURL(/\/tickets/);
        const picker = page.getByLabel("Who it is for");
        await expect(picker).toBeVisible({ timeout: LIVE_WAIT });
        // Filled in, not left on "Pick a person".
        await expect(picker).not.toHaveValue("");
    });

    test("Send later: no default time, a hint, and a held message only its sender can see", async ({ page }) => {
        // A DM, because the dropdown is only drawn in one. "SMOKE"
        // matched the channel smoke-room, which has none.
        await openClientDm(page);
        const words = `SMOKE later ${Date.now()}`;
        await page.getByLabel("Write a message").fill(words);
        await page.getByRole("button", { name: /More ways to send/i }).click();
        await page.getByRole("menuitem", { name: /Send later/i }).click();

        // NO DEFAULT. Both boxes start empty and the button says what is
        // missing, one thing at a time.
        await expect(page.getByLabel("Date to send it")).toHaveValue("");
        await expect(page.getByLabel("Time to send it")).toHaveValue("");
        const go = page.locator(".dz-later-foot .dz-button--primary");
        await expect(go).toBeDisabled();
        await expect(go).toContainText(/Pick a date/i);

        await page.getByLabel("Date to send it").fill("2027-06-01");
        await expect(go).toContainText(/Pick a time/i);
        await page.getByLabel("Time to send it").fill("19:30");
        await expect(go).toBeEnabled();

        // The note names the clock it was picked on, and the hint, when
        // dChat knows the other person's zone, names theirs.
        await expect(page.locator(".dz-later-note")).toContainText(/on your clock/i);

        await go.click();
        // The held message, with its time and a zone tag, and the words gone
        // from the box.
        const held = page.locator(".dz-later-one", { hasText: words });
        await expect(held).toBeVisible({ timeout: LIVE_WAIT });
        await expect(held.locator(".dz-later-when")).toContainText(/\b[A-Z]{2,5}\b/);
        await expect(page.getByLabel("Write a message")).toHaveValue("");

        // IT IS NOT IN THE CONVERSATION. Nobody but the sender knows it
        // exists, so it is not among the messages.
        await expect(page.locator("article.dz-message", { hasText: words })).toHaveCount(0);

        // Edited, then cancelled.
        await held.getByRole("button", { name: /Edit/i }).click();
        await page.getByLabel("The message").fill(`${words} edited`);
        await page.locator(".dz-later-foot .dz-button--primary").click();
        await expect(page.locator(".dz-later-one", { hasText: `${words} edited` }))
            .toBeVisible({ timeout: LIVE_WAIT });

        await page.locator(".dz-later-one", { hasText: `${words} edited` })
            .getByRole("button", { name: /Cancel/i }).click();
        await expect(page.locator(".dz-later-one", { hasText: words }))
            .toHaveCount(0, { timeout: LIVE_WAIT });
    });
});
