// ============================================================================
//  THE ROW YOU ACTED ON IS STILL IN FRONT OF YOU.
//
//  Pavithran, 31 December. Acknowledge an escalation while standing on the
//  Open chip and it used to vanish, card and all, leaving "Nothing is open
//  right now" on the screen and no way to tell that from a deletion. These
//  steps drive the real screens and watch where the row and the card go.
//
//  NOT RUN UNTIL THE END OF PHASE 4. CLAUDE.md: the step is written in the
//  round that builds the thing, and the suite runs once, at the end.
//
//  WHAT IT LEAVES BEHIND. It raises its own escalation inside the Smoke
//  Test Client's team, moves it through acknowledge and resolve, and
//  raises a second one only to withdraw it. Both are its own and neither
//  touches anything that was there before.
// ============================================================================

const { test, expect } = require("./smoke-test");
const { staff, MISSING } = require("./accounts");
const { STATE, settleBetweenTests, settleBeforeFile, uniqueWords } = require("./helpers");

test.describe("A row that moves takes its tab with it", () => {
    test.skip(!staff.ready, MISSING);
    settleBeforeFile(test);
    settleBetweenTests(test);

    let ctx;
    let page;
    let title;

    test.beforeAll(async ({ browser }) => {
        ctx = await browser.newContext({ storageState: STATE.staff });
        page = await ctx.newPage();
    });

    test.afterAll(async () => {
        if (ctx) await ctx.close();
    });

    // Raise one of our own, so nothing that was already on the page is
    // moved about by this file.
    async function raise(what) {
        await page.goto("/escalations");
        const form = page.locator(".dz-esc-raise");
        await form.locator("textarea").first().fill(what);
        await form.getByRole("button", { name: /Raise escalation/i }).click();
        await expect(page.locator(".dz-esc-item", { hasText: what })).toBeVisible();
    }

    test("acknowledging on the Open chip moves to Acknowledged and keeps the card open", async () => {
        title = uniqueWords("follow the row");
        await raise(title);

        // Stand on Open, which is the only list this escalation is in.
        await page.getByRole("button", { name: /^Open \d+$/ }).click();
        await expect(page).toHaveURL(/status=open/);

        const row = page.locator(".dz-esc-item", { hasText: title });
        await row.locator(".dz-esc-row").click();
        await expect(row.locator(".dz-esc-detail")).toBeVisible();

        await row.getByRole("button", { name: "Acknowledge" }).click();

        // THE BUG: this used to be an empty page saying nothing is open.
        // The chip follows, the card is still open, and the page says why.
        await expect(page).toHaveURL(/status=acknowledged/);
        await expect(page.getByRole("button", { name: /^Acknowledged \d+$/ }))
            .toHaveAttribute("aria-pressed", "true");
        await expect(page.locator(".dz-esc-told")).toContainText("acknowledged");

        const moved = page.locator(".dz-esc-item", { hasText: title });
        await expect(moved).toBeVisible();
        await expect(moved.locator(".dz-esc-detail")).toBeVisible();
        await expect(moved.locator(".dz-esc-state")).toContainText("Acknowledged");
    });

    test("resolving on the Acknowledged chip moves to Resolved", async () => {
        const row = page.locator(".dz-esc-item", { hasText: title });
        await expect(row.locator(".dz-esc-detail")).toBeVisible();

        await row.locator(".dz-esc-textarea").fill("Closed by the smoke suite.");
        await row.getByRole("button", { name: /Mark resolved/i }).click();

        await expect(page).toHaveURL(/status=resolved/);
        // A resolution is good news and the line is green for it, where
        // acknowledging and withdrawing keep the orange.
        await expect(page.locator(".dz-esc-told")).toHaveClass(/is-done/);

        const moved = page.locator(".dz-esc-item", { hasText: title });
        await expect(moved.locator(".dz-esc-detail")).toBeVisible();
        await expect(moved.locator(".dz-esc-state")).toContainText("Resolved");
    });

    test("withdrawing says so instead of letting the row disappear", async () => {
        const gone = uniqueWords("withdraw me");
        await raise(gone);

        const row = page.locator(".dz-esc-item", { hasText: gone });
        await row.locator(".dz-esc-row").click();
        await row.getByRole("button", { name: /Withdraw it/i }).click();

        // There is no tab for a withdrawn escalation, so this is the one
        // case where the row really does go. It is said in words.
        await expect(page.locator(".dz-esc-told")).toContainText("withdrawn");
        await expect(page.locator(".dz-esc-told")).not.toHaveClass(/is-done/);
        await expect(page.locator(".dz-esc-item", { hasText: gone })).toHaveCount(0);
        await expect(page).not.toHaveURL(/open=/);
    });

    test("a task marked done on the Open chip moves to Done", async () => {
        // The same rule on the other page that has these chips.
        await page.goto("/tickets?status=open");
        const first = page.locator(".dz-tkt-item").first();
        if (await first.count() === 0) test.skip(true, "no open task to move");

        await first.locator(".dz-tkt-row").click();
        const done = first.getByRole("button", { name: /^Done$/ });
        if (await done.count() === 0) test.skip(true, "this task is not mine to finish");

        await done.click();
        await expect(page).toHaveURL(/status=done/);
        await expect(page.locator(".dz-tkt-told")).toContainText("done");
        await expect(page.locator(".dz-tkt-told")).toHaveClass(/is-done/);
    });
});
