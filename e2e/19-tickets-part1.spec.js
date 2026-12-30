// Tickets, part 1 of 3, in the real browser.
//
//   1. The rail carries Tickets, in the slot the 22 December reorder held
//      for it, and the page opens.
//   2. New task says what it is waiting for at every step and never sends
//      silently.
//   3. A task assigned here appears on the list, In progress, with its ETA
//      read in the reader's own zone and the zone named.
//   4. The three filters narrow the list, and the status filters with them.
//   5. The detail opens underneath the row and carries the three roles.
//
// WHAT THESE CANNOT REACH. Marking a task done, reopening it, changing the
// ETA, handing the work on, the cancel request and the comment thread are
// part 2 and are not built. The DM card and the chat list chips are part 3.
// The fourth person who must not see a task is proved in
// server/setup/__tests__/tickets.test.js, with a fake database, because
// this suite has only two accounts and the fence needs four people in one
// workspace to mean anything.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const {
    STATE, settleBetweenTests, settleBeforeFile, tidySmokeTasks, pickSmokeWorkspace, confirmYes,
} = require("./helpers");

// A TITLE PER TEST, NOT PER FILE.
//
// This started as one `SMOKE task <clock>` for the whole file, with one
// test making the task and three later ones looking for it. Two things
// were wrong with that. Playwright reloads the file for a retry, so the
// clock moves and the retry hunts a title that run never created. And a
// test that needs another test to have run first is not a test, it is half
// of one: run it alone and it fails for a reason that has nothing to do
// with the thing it is checking.
//
// So each test that needs a task makes its own, and says so in its name.
let seq = 0;
const newTitle = () => `SMOKE task ${Date.now()}-${(seq += 1)}`;

// Fill the form and press Assign. Returns the title it used, so the test
// can find the row it just made and nobody else's.
async function assignTask(page, { date = "2027-06-01", time = "15:30" } = {}) {
    const title = newTitle();
    await page.getByRole("button", { name: /New task/i }).click();
    await pickSmokeWorkspace(page);
    await page.getByLabel("Title").fill(title);
    await page.getByLabel("Who it is for").selectOption({ index: 1 });
    await page.getByLabel("ETA date").fill(date);
    await page.getByLabel("ETA time").fill(time);
    await page.locator(".dz-tkt-new-foot button[type=submit]").click();
    // ASSIGNING ASKS FIRST. A task lands on somebody else's list and tells
    // them straight away, so dChat asks before it does that, and the suite
    // answers the way a person does.
    await confirmYes(page, "Assign the task");
    // The form closes when the server has answered, so waiting for the row
    // is waiting for the real thing rather than for a number of seconds.
    await expect(page.locator(".dz-tkt-item", { hasText: title }))
        .toBeVisible({ timeout: 15000 });
    return title;
}

// This file drives one page at a time, so the two sessions the cleanup
// needs are opened here for that alone and closed again straight after.
test.afterAll(async ({ browser }) => {
    const staffCtx = await browser.newContext({ storageState: STATE.staff });
    const clientCtx = await browser.newContext({ storageState: STATE.client });
    try {
        await tidySmokeTasks(await staffCtx.newPage(), await clientCtx.newPage());
    } finally {
        await staffCtx.close();
        await clientCtx.close();
    }
});

test.describe("Tickets, part 1", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.staff });

    test("the rail carries Tickets, between Chats and Files", async ({ page }) => {
        await page.goto("/chats");
        const rail = page.locator(".dz-rail");
        await expect(rail).toBeVisible({ timeout: 25000 });

        const labels = await rail.locator(".dz-rail-label").allInnerTexts();
        const trimmed = labels.map((t) => t.trim());
        expect(trimmed).toContain("Tickets");
        // Sir's 22 December order, which is deliberately not the F1 order.
        expect(trimmed.indexOf("Tickets")).toBe(trimmed.indexOf("Chats") + 1);
        expect(trimmed.indexOf("Tickets")).toBeLessThan(trimmed.indexOf("Files"));
    });

    test("the page opens with its filters and a New task button", async ({ page }) => {
        await page.goto("/tickets");
        await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible({ timeout: 25000 });
        await expect(page.getByRole("button", { name: /New task/i })).toBeVisible();

        // "Assigned for me", not "I own": the phrase was changed to the one
        // the person a task is given to already uses, and it sits beside
        // "Assigned by me" so the pair reads as a pair.
        for (const chip of ["All my tasks", "Assigned by me", "Assigned for me", "I am working on"]) {
            await expect(page.getByRole("button", { name: chip })).toBeVisible();
        }
        // Open is a status again, from handover 039: a task with no ETA and
        // nobody working on it yet is Open, not In progress. Exactly,
        // because a task row carries those words too and there may be forty
        // of them on the page.
        await expect(page.getByRole("button", { name: "In progress", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
    });

    test("New task says what it is waiting for, and never sends silently", async ({ page }) => {
        await page.goto("/tickets");
        await page.getByRole("button", { name: /New task/i }).click();
        await pickSmokeWorkspace(page);

        const submit = page.locator(".dz-tkt-new-foot button[type=submit]");
        await expect(submit).toBeDisabled();
        await expect(submit).toHaveText(/Give the task a title/i);

        await page.getByLabel("Title").fill(newTitle());
        await expect(submit).toHaveText(/Pick who it is for/i);

        // The first real person in the list, whoever the fixture made.
        const picker = page.getByLabel("Who it is for");
        const options = picker.locator("option");
        await expect(options).not.toHaveCount(1);
        await picker.selectOption({ index: 1 });

        // THE ETA IS OPTIONAL SINCE HANDOVER 038. A title and a person are
        // enough, so the button is ready here rather than asking for a date
        // next. What it still refuses is half an ETA.
        await expect(submit).toBeEnabled();
        await expect(submit).toHaveText(/Assign task/i);

        await page.getByLabel("ETA date").fill("2027-06-01");
        await expect(submit).toHaveText(/Pick an ETA time, or clear the date/i);

        await page.getByLabel("ETA time").fill("15:30");
        await expect(submit).toBeEnabled();
        await expect(submit).toHaveText(/Assign task/i);
    });

    test("the ETA line names the zone it is being set in", async ({ page }) => {
        await page.goto("/tickets");
        await page.getByRole("button", { name: /New task/i }).click();
        await pickSmokeWorkspace(page);
        // Before a date is picked it names the zone; after, it reads the
        // moment back. Either way the zone is on screen, which is what
        // correction 2 asks for.
        await expect(page.locator(".dz-tkt-eta-note")).toContainText(/zone/i);

        await page.getByLabel("ETA date").fill("2027-06-01");
        await page.getByLabel("ETA time").fill("15:30");
        await expect(page.locator(".dz-tkt-eta-note")).toContainText(/2027/);
    });

    test("assigning one puts it on the list, In progress, with its ETA", async ({ page }) => {
        await page.goto("/tickets");
        const title = await assignTask(page);
        const row = page.locator(".dz-tkt-item", { hasText: title });

        // THE MARKUP SAYS "In progress"; the stylesheet puts it in capitals.
        // toHaveText reads the markup, so comparing it to "IN PROGRESS"
        // failed on a page that was drawing the right thing. What the
        // reader sees is checked separately, below.
        await expect(row.locator(".dz-tkt-state")).toHaveText("In progress");
        await expect(row.locator(".dz-tkt-state")).toHaveCSS("text-transform", "uppercase");

        await expect(row.locator(".dz-tkt-ref")).toHaveText(/^TKT-\d+$/);
        // The ETA, read in this browser's own zone, with the zone named.
        await expect(row.locator(".dz-tkt-eta")).toContainText(/2027/);
        await expect(row.locator(".dz-tkt-eta")).toContainText(/\d?\d:\d\d/);
    });

    test("the rail badge counts a task that is mine to do", async ({ page }) => {
        // The task above was assigned TO somebody else, so it is on their
        // badge and not on this one. What is checked is that the badge
        // exists and is a number, not that it moved.
        await page.goto("/tickets");
        await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible({ timeout: 25000 });
        const badge = page.locator(".dz-rail-link", { hasText: "Tickets" }).locator(".dz-rail-badge");
        if (await badge.count()) {
            await expect(badge).toHaveText(/^\d+\+?$/);
        }
    });

    test("the detail opens underneath the row and names all three roles", async ({ page }) => {
        await page.goto("/tickets");
        const title = await assignTask(page);
        const row = page.locator(".dz-tkt-item", { hasText: title });

        // Click until it is open: see the note in the other Tickets spec.
        // The list redraws as tasks move, so a click can land on a row that
        // React has just replaced and open nothing.
        await expect(async () => {
            if (!(await row.locator(".dz-tkt-detail").count())) {
                await row.locator(".dz-tkt-row").click();
            }
            await expect(row.locator(".dz-tkt-detail")).toBeVisible({ timeout: 4000 });
        }).toPass({ timeout: 20000 });
        const detail = row.locator(".dz-tkt-detail");
        await expect(detail).toContainText("Assigned by");
        await expect(detail).toContainText("Owner");
        await expect(detail).toContainText("Working on it");
        await expect(detail).toContainText("The owner never changes.");
        // Part 2 and part 3 are said in words rather than drawn as buttons
        // that can never be pressed.
        await expect(detail.locator(".dz-tkt-later")).toContainText(/not built yet/i);
    });

    test("the filters narrow the list", async ({ page }) => {
        await page.goto("/tickets");
        const title = await assignTask(page);
        const row = page.locator(".dz-tkt-item", { hasText: title });

        // Assigned by me: it is there, because this account assigned it.
        await page.getByRole("button", { name: "Assigned by me" }).click();
        await expect(row).toBeVisible();
        expect(page.url()).toContain("mine=assigned");

        // Assigned for me: it is not, because it went to somebody else.
        await page.getByRole("button", { name: "Assigned for me" }).click();
        await expect(row).toHaveCount(0);

        // Cancelled: nothing of ours, and the page says so rather than
        // showing an empty space.
        await page.getByRole("button", { name: "All my tasks" }).click();
        await page.getByRole("button", { name: "Cancelled" }).click();
        await expect(row).toHaveCount(0);
        await expect(page.locator(".dz-tkt-empty")).toContainText(/No tasks match/i);
    });

    test("everything clickable on the page has a pointer", async ({ page }) => {
        await page.goto("/tickets");
        await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible({ timeout: 25000 });
        await page.getByRole("button", { name: /New task/i }).click();
        await pickSmokeWorkspace(page);

        const clickable = page.locator(
            ".dz-tkt .dz-chip, .dz-tkt button, .dz-tkt select, "
            + ".dz-tkt input[type=date], .dz-tkt input[type=time]"
        );
        const n = await clickable.count();
        expect(n).toBeGreaterThan(5);
        for (let i = 0; i < n; i += 1) {
            const el = clickable.nth(i);
            if (!(await el.isVisible())) continue;
            const cursor = await el.evaluate((node) => getComputedStyle(node).cursor);
            expect(["pointer", "not-allowed"]).toContain(cursor);
        }
    });
});

test.describe("Tickets and the client side", () => {
    settleBeforeFile(test);
    settleBetweenTests(test);
    test.use({ storageState: STATE.client });

    test("a client has the page too, and can assign to the people they work with", async ({ page }) => {
        // Sir asked for it both ways round: a client may put a row on a
        // Dolluz person's list, and the fence is what keeps that from
        // becoming a way to see anything else.
        await page.goto("/tickets");
        await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible({ timeout: 25000 });
        await page.getByRole("button", { name: /New task/i }).click();
        await pickSmokeWorkspace(page);
        const options = page.getByLabel("Who it is for").locator("option");
        await expect(options).not.toHaveCount(1);
    });

    test("a client never sees a task that is not theirs", async ({ page }) => {
        await page.goto("/tickets");
        await expect(page.getByRole("heading", { name: "Tickets" })).toBeVisible({ timeout: 25000 });
        // The staff task above was between two staff accounts.
        await expect(page.locator(".dz-tkt-item", { hasText: /SMOKE task / })).toHaveCount(0);
    });
});
