// ESCALATIONS. The reason this app exists: something is wrong and it has
// to reach leadership fast. Raised in one browser, seen in the other as a
// toast and a number on the rail, then acknowledged and resolved.
//
// IT LEAVES A RESOLVED ROW BEHIND, once per run, and that is the app
// being right rather than the test being untidy: only the person who
// raised an escalation may withdraw one, and only while it is still
// open. Nothing can delete a resolved escalation, which is the correct
// rule for a record leadership is accountable for. Point the fixture at
// a test client if the litter matters.

// `test` comes from the suite's own module, not from Playwright: it is
// Playwright's with the fence around it that fails a check which opens a
// chat outside the smoke client. See e2e/smoke-test.js.
const { test, expect } = require("./smoke-test");
const { staff, client, MISSING } = require("./accounts");
const { uniqueWords, STATE, settleBetweenTests, settleBeforeFile } = require("./helpers");

settleBetweenTests(test);
settleBeforeFile(test);

// The screen reloads its list after every action, which closes the open
// row. Rather than race that, each step starts from a known state: open
// the row, give the panel under it a moment to arrive, then act.
const SETTLE = 2500;

// Raising is two steps since R3: the form asks "Raise this escalation?"
// and nothing is sent until that is answered. An escalation cannot be
// unsent, so the second step is the point of it, not a formality, and
// the test goes through it the way a person does.
async function confirmRaise(page) {
    const yes = page.getByRole("button", { name: /Yes, raise it/i }).first();
    await expect(yes).toBeVisible({ timeout: 15000 });
    await yes.click();
}

test.describe("escalations", () => {
    test.skip(!staff.ready || !client.ready, MISSING);

    test("raise, see the badge and the toast, acknowledge, resolve", async ({ browser }) => {
        const one = await browser.newContext({ storageState: STATE.client });
        const two = await browser.newContext({ storageState: STATE.staff });
        const clientPage = await one.newPage();
        const staffPage = await two.newPage();

        const what = uniqueWords("escalation");

        const openRow = async (page) => {
            const item = page.locator(".dz-esc-item", { hasText: what }).first();
            await expect(item).toBeVisible({ timeout: 25000 });
            const head = item.locator(".dz-esc-row").first();
            if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
            await page.waitForTimeout(SETTLE);
            return item;
        };

        try {
            await staffPage.goto("/escalations");

            // raise it, as the client
            await clientPage.goto("/escalations");
            const start = clientPage.getByRole("button", { name: /Raise an escalation/i }).first();
            if (await start.isVisible().catch(() => false)) await start.click();

            await clientPage.locator("#dz-esc-what").fill(what);

            const team = clientPage.locator("select").first();
            if (await team.isVisible().catch(() => false)) {
                const values = await team.locator("option").evaluateAll(
                    (els) => els.map((e) => e.value).filter(Boolean)
                );
                if (values.length) await team.selectOption(values[0]);
            }

            const raise = clientPage.getByRole("button", { name: /Raise escalation/i });
            await expect(raise).toBeEnabled();
            await raise.click();
            await confirmRaise(clientPage);

            // the other side hears about it, without a reload
            const toast = staffPage.locator(".dz-toast, .dz-esc-toast").first();
            await expect(toast).toBeVisible({ timeout: 25000 });
            await expect(staffPage.locator(".dz-rail-badge").first()).toBeVisible();

            // The toast carries a reference and never the words somebody
            // typed, which may hold a patient detail.
            expect(await toast.textContent()).not.toContain(what);

            // acknowledge it
            await staffPage.goto("/escalations");
            let item = await openRow(staffPage);
            await item.getByRole("button", { name: "Acknowledge" }).click();
            await expect(staffPage.locator(".dz-esc-item", { hasText: what })
                .locator(".dz-esc-state--acknowledged")).toBeVisible({ timeout: 25000 });

            // a disabled button says what is missing
            await staffPage.goto("/escalations");
            item = await openRow(staffPage);
            const box = item.locator(".dz-esc-resolve");
            const resolve = box.getByRole("button", { name: "Mark resolved" });
            await expect(resolve).toBeDisabled();
            await expect(box.locator(".dz-esc-missing")).toBeVisible();

            // resolve it
            const note = "SMOKE resolution, test run.";
            await box.locator("textarea").fill(note);
            // Proof the note survived the last redraw: a click on a grey
            // button does nothing and looks exactly like a slow server.
            await expect(box.locator("textarea")).toHaveValue(note);
            await expect(resolve).toBeEnabled();
            await resolve.click();

            await expect(staffPage.locator(".dz-esc-item", { hasText: what })
                .locator(".dz-esc-state--resolved")).toBeVisible({ timeout: 25000 });
        } finally {
            await one.close();
            await two.close();
        }
    });

    test("the person who raised it can take it back", async ({ browser }) => {
        const ctx = await browser.newContext({ storageState: STATE.client });
        const page = await ctx.newPage();
        const what = uniqueWords("withdrawn");

        try {
            await page.goto("/escalations");
            const start = page.getByRole("button", { name: /Raise an escalation/i }).first();
            if (await start.isVisible().catch(() => false)) await start.click();

            await page.locator("#dz-esc-what").fill(what);
            const team = page.locator("select").first();
            if (await team.isVisible().catch(() => false)) {
                const values = await team.locator("option").evaluateAll(
                    (els) => els.map((e) => e.value).filter(Boolean)
                );
                if (values.length) await team.selectOption(values[0]);
            }
            await page.getByRole("button", { name: /Raise escalation/i }).click();
            await confirmRaise(page);

            const item = page.locator(".dz-esc-item", { hasText: what }).first();
            await expect(item).toBeVisible({ timeout: 25000 });

            // Anything somebody can create, they can take back, while it
            // is still theirs to take back. The control lives in the
            // detail panel, which is fetched after the row opens, so the
            // row is opened and the panel waited for rather than clicked
            // at blind. A row closed by a list reload is simply reopened.
            const head = item.locator(".dz-esc-row").first();
            const withdraw = item.getByRole("button", { name: /Withdraw it/i });
            for (let tries = 0; tries < 10; tries += 1) {
                if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
                if (await withdraw.count()) break;
                await page.waitForTimeout(SETTLE);
            }
            await expect(withdraw).toBeVisible({ timeout: 25000 });
            await withdraw.click();
            await expect(page.locator(".dz-esc-item", { hasText: what })).toHaveCount(0, { timeout: 25000 });
        } finally {
            await ctx.close();
        }
    });
});
