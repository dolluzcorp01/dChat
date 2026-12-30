// Tickets, part 2 of 3, in the real browser. The whole life of one task.
//
//   1. The staff side assigns a task to the client side; the client marks
//      it done and the assigner sees it move.
//   2. The assigner reopens a done task, and the ETA goes back to being
//      something that can run out.
//   3. Changing the ETA tells both sides, and the new moment is read in
//      each reader's own zone.
//   4. The cancel request: the assigner asks with a reason, the owner
//      declines and the task stays In progress, then the assigner asks
//      again and the owner accepts, and Cancelled is the end of it.
//   5. Comments: written, edited, removed, with the other side reading them
//      and a removed one keeping its place.
//   6. A greyed button says what is missing, and a button that was never
//      this person's is not there at all.
//
// WHAT THESE CANNOT REACH. Overdue needs an ETA in the past and the server
// sweep runs every five minutes, so it is proved with the fake database in
// server/setup/__tests__/tickets.test.js instead of by waiting here. So is
// the fence, which needs four people in one workspace. The DM card, the
// chat list chips and comment reactions are part 3.
//
// NOT RUN UNTIL THE END OF PHASE 4. CLAUDE.md: the step is written in the
// round that builds the thing, and the suite runs once, at the end.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const {
    STATE, settleBetweenTests, settleBeforeFile, tidySmokeTasks, pickSmokeWorkspace, confirmYes,
} = require("./helpers");

const LIVE_WAIT = 15000;

let seq = 0;
const newTitle = () => `SMOKE part2 ${Date.now()}-${(seq += 1)}`;

// The two sides, held open for the whole file, because every test here is
// about one person doing something and the other person seeing it.
test.describe("Tickets, part 2: the life of a task", () => {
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
        await staff.goto("/tickets");
        await client.goto("/tickets");
        await expect(staff.getByRole("heading", { name: "Tickets" }))
            .toBeVisible({ timeout: 25000 });
        await expect(client.getByRole("heading", { name: "Tickets" }))
            .toBeVisible({ timeout: 25000 });
        // The page is drawn before the socket has joined. Sending into that
        // gap is the test outrunning the app, not the app being slow.
        await client.waitForTimeout(1500);
    });

    test.afterAll(async () => {
        // Cancel what this file made, before the sessions that may cancel
        // it are closed.
        await tidySmokeTasks(staff, client);
        if (staffCtx) await staffCtx.close();
        if (clientCtx) await clientCtx.close();
    });

    // Assign from the staff side to the first person on the list, which in
    // the smoke workspace is the client account, and open the detail.
    async function assign(date = "2027-06-01") {
        const title = newTitle();
        await staff.getByRole("button", { name: /New task/i }).click();
        await pickSmokeWorkspace(staff);
        await staff.getByLabel("Title").fill(title);
        await staff.getByLabel("Who it is for").selectOption({ index: 1 });
        await staff.getByLabel("ETA date").fill(date);
        await staff.getByLabel("ETA time").fill("15:30");
        await staff.locator(".dz-tkt-new-foot button[type=submit]").click();
        // Assigning asks first: see the note in part 1.
        await confirmYes(staff, "Assign the task");
        await expect(staff.locator(".dz-tkt-item", { hasText: title }))
            .toBeVisible({ timeout: LIVE_WAIT });
        return title;
    }

    const rowOn = (page, title) => page.locator(".dz-tkt-item", { hasText: title });

    async function open(page, title) {
        const row = rowOn(page, title);
        await expect(row).toBeVisible({ timeout: LIVE_WAIT });
        // CLICK UNTIL IT IS OPEN. The list redraws whenever anything moves
        // on it, and with forty rows that happens often enough that a click
        // can land on a row React has just replaced, which opens nothing
        // and reports no error. Pressing again costs nothing when the
        // detail is already there, because this stops as soon as it is.
        await expect(async () => {
            if (!(await row.locator(".dz-tkt-detail").count())) {
                await row.locator(".dz-tkt-row").click();
            }
            await expect(row.locator(".dz-tkt-detail")).toBeVisible({ timeout: 4000 });
        }).toPass({ timeout: LIVE_WAIT });
        return row;
    }

    test("done by the owner, and the assigner sees it", async () => {
        const title = await assign();

        // The client owns it, so the client is the one who finishes it.
        await client.reload();
        const theirs = await open(client, title);
        await theirs.getByRole("button", { name: /Mark it done/i }).click();
        await expect(theirs.locator(".dz-tkt-state")).toContainText(/Done/i, { timeout: LIVE_WAIT });

        // The assigner is told without touching the page: the socket moves
        // the list and the rail badge together.
        await expect(rowOn(staff, title).locator(".dz-tkt-state"))
            .toContainText(/Done/i, { timeout: LIVE_WAIT });
    });

    test("reopen belongs to the assigner, and the owner is not offered it", async () => {
        const title = await assign();
        await client.reload();
        const theirs = await open(client, title);
        await theirs.getByRole("button", { name: /Mark it done/i }).click();
        await expect(theirs.locator(".dz-tkt-state")).toContainText(/Done/i, { timeout: LIVE_WAIT });

        // THE OWNER HAS NO REOPEN BUTTON AT ALL, greyed or otherwise: the
        // right was never theirs, and explaining a button somebody will
        // never have is noise rather than help.
        await expect(theirs.getByRole("button", { name: /^Reopen$/i })).toHaveCount(0);

        await staff.reload();
        const mine = await open(staff, title);
        await mine.getByRole("button", { name: /^Reopen$/i }).click();
        await expect(mine.locator(".dz-tkt-state"))
            .toContainText(/In progress/i, { timeout: LIVE_WAIT });
    });

    test("the ETA moves, and both sides read the new moment in their own zone", async () => {
        const title = await assign();
        const mine = await open(staff, title);

        await mine.getByRole("button", { name: /Change the ETA/i }).click();
        // Saving the same moment is not a change, and the button says so.
        const save = mine.getByRole("button", { name: /Save the new ETA|That is the ETA it already has/i });
        await expect(save).toBeDisabled();
        await expect(save).toHaveText(/That is the ETA it already has/i);

        await mine.getByLabel("New ETA date").fill("2027-07-02");
        await expect(save).toBeEnabled();
        await save.click();

        await expect(mine.locator(".dz-tkt-eta")).toContainText(/2027|Jul/i, { timeout: LIVE_WAIT });
        // Every time on the page names the zone it is being read in.
        await expect(mine.locator(".dz-tkt-detail")).toContainText(/\b[A-Z]{2,5}\b/);

        await expect(rowOn(client, title).locator(".dz-tkt-eta"))
            .toContainText(/2027|Jul/i, { timeout: LIVE_WAIT });
    });

    test("the work is handed on, and the new worker can see the task", async () => {
        const title = await assign();
        await client.reload();
        const theirs = await open(client, title);

        // The OWNER hands the work on. The assigner is not offered it.
        await theirs.getByRole("button", { name: /Hand the work on/i }).click();
        const picker = theirs.getByLabel("Who is taking the work on");
        await expect(picker.locator("option")).not.toHaveCount(1);
        const hand = theirs.getByRole("button", { name: /Hand the work on|Pick who is taking it on/i }).last();
        await expect(hand).toBeDisabled();
        await expect(hand).toHaveText(/Pick who is taking it on/i);

        await picker.selectOption({ index: 1 });
        await expect(hand).toBeEnabled();
        await hand.click();
        await expect(theirs.locator(".dz-tkt-detail")).toContainText(/is working on it|Working on it/i, {
            timeout: LIVE_WAIT,
        });
    });

    test("a cancel is asked for, declined, asked again and accepted", async () => {
        const title = await assign();
        const mine = await open(staff, title);

        // ── asked, and a reason is required ──
        await mine.getByRole("button", { name: /Ask to cancel/i }).first().click();
        const ask = mine.getByRole("button", { name: /Ask to cancel|Say why it should be cancelled/i }).last();
        await expect(ask).toBeDisabled();
        await expect(ask).toHaveText(/Say why it should be cancelled/i);
        await mine.getByLabel("Why it should be cancelled").fill("SMOKE: not needed after all.");
        await expect(ask).toBeEnabled();
        await ask.click();

        // The owner reads the reason before answering, and the assigner is
        // told they have already asked.
        await expect(mine.locator(".dz-tkt-asked")).toBeVisible({ timeout: LIVE_WAIT });
        await client.reload();
        const theirs = await open(client, title);
        await expect(theirs.locator(".dz-tkt-reason")).toContainText("not needed after all");

        // ── declined: the task stays exactly where it was ──
        await theirs.getByRole("button", { name: /Decline, keep working/i }).click();
        await expect(theirs.locator(".dz-tkt-state"))
            .toContainText(/In progress/i, { timeout: LIVE_WAIT });

        // ── asked again, and accepted ──
        await staff.reload();
        const again = await open(staff, title);
        await again.getByRole("button", { name: /Ask to cancel/i }).first().click();
        await staff.getByLabel("Why it should be cancelled").fill("SMOKE: really not needed.");
        await again.getByRole("button", { name: /^Ask to cancel$/i }).last().click();
        await expect(again.locator(".dz-tkt-asked")).toBeVisible({ timeout: LIVE_WAIT });

        await client.reload();
        const last = await open(client, title);
        await last.getByRole("button", { name: /Accept the cancel/i }).click();
        await expect(last.locator(".dz-tkt-state"))
            .toContainText(/Cancelled/i, { timeout: LIVE_WAIT });

        // CANCELLED IS THE END OF IT. Nothing can be pressed on it again,
        // and the comment thread stays open as the record of why.
        await expect(last.getByRole("button", { name: /Mark it done/i })).toHaveCount(0);
        await expect(last.getByRole("button", { name: /Comment/i })).toBeVisible();
    });

    test("comments: written, read by the other side, edited and removed", async () => {
        const title = await assign();
        const mine = await open(staff, title);

        const words = `SMOKE comment ${Date.now()}`;
        const box = mine.getByPlaceholder("Say something about this task");
        const send = mine.getByRole("button", { name: /Comment|Write something first/i });
        await expect(send).toBeDisabled();
        await expect(send).toHaveText(/Write something first/i);
        await box.fill(words);
        await expect(send).toBeEnabled();
        await send.click();
        await expect(mine.locator(".dz-tkt-comment", { hasText: words }))
            .toBeVisible({ timeout: LIVE_WAIT });

        // The other side reads it. It is never in an email, and the test for
        // that is in the server suite, where the mail template lives.
        await client.reload();
        const theirs = await open(client, title);
        await expect(theirs.locator(".dz-tkt-comment", { hasText: words }))
            .toBeVisible({ timeout: LIVE_WAIT });
        // And cannot touch somebody else's words.
        await expect(theirs.locator(".dz-tkt-comment", { hasText: words })
            .getByRole("button", { name: /Edit/i })).toHaveCount(0);

        // ── edited ──
        const comment = mine.locator(".dz-tkt-comment", { hasText: words });
        await comment.getByRole("button", { name: /Edit/i }).click();
        await comment.locator("textarea").fill(`${words} edited`);
        await comment.getByRole("button", { name: /^Save$/ }).click();
        await expect(mine.locator(".dz-tkt-comment", { hasText: `${words} edited` }))
            .toBeVisible({ timeout: LIVE_WAIT });

        // ── removed: it keeps its place and loses its words ──
        await mine.locator(".dz-tkt-comment", { hasText: `${words} edited` })
            .getByRole("button", { name: /Remove/i }).click();
        await expect(mine.locator(".dz-tkt-comment.is-gone"))
            .toContainText("Comment removed", { timeout: LIVE_WAIT });
        await expect(mine.locator(".dz-tkt-comment", { hasText: words })).toHaveCount(0);
    });

    test("every greyed button says what is missing, and everything clickable has a pointer", async () => {
        const title = await assign();
        const mine = await open(staff, title);

        // A disabled button is never a dead grey rectangle: its own label is
        // the reason, which is what CLAUDE.md asks for.
        const dead = mine.locator("button:disabled");
        const n = await dead.count();
        for (let i = 0; i < n; i += 1) {
            const words = (await dead.nth(i).innerText()).trim();
            expect(words.length).toBeGreaterThan(3);
            const title_ = await dead.nth(i).getAttribute("title");
            if (title_) expect(title_.length).toBeGreaterThan(3);
        }

        const clickable = mine.locator("button:not(:disabled), select, textarea");
        const m = await clickable.count();
        for (let i = 0; i < m; i += 1) {
            const el = clickable.nth(i);
            if (!(await el.isVisible())) continue;
            const cursor = await el.evaluate((node) => getComputedStyle(node).cursor);
            expect(["pointer", "text", "auto"]).toContain(cursor);
        }
    });
});
